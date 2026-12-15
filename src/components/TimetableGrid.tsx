'use client';

import React, { useState, useMemo, useRef, useEffect, useCallback, useLayoutEffect } from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
import { DayOfWeek, RoutineClass, SectionMeta, FacultyMeta, ActiveRoutineTarget, CompareState, FreeTimeSlot } from '@/types/schedule';
import {
  Clock,
  MapPin,
  FlaskConical,
  LayoutGrid,
  CalendarDays,
  Info,
  ChevronLeft,
  ChevronRight,
  X,
  User,
  ArrowUpRight,
  GraduationCap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getFacultyByCode, registerDynamicFaculty } from '@/data/faculty';
import { getCourseShortTitle, getLabSubsectionBadge, parseRoomParts, extractSubSectionId } from '@/lib/course-utils';
import { COURSE_CATALOG } from '@/lib/courses';
import { formatTime12, getDhakaClock, DhakaClockState, getUpcomingDays, getCurrentWeekScheduleDays, WeekScheduleDay, ContinuousScheduleDay, getContinuousScheduleDays, timeToMinutes, isAfterSemesterClassEnd } from '@/lib/time-utils';
import { HOURLY_MARKS, layoutDayEvents, getCurrentTimeTopPercent, PositionedEvent, TIMELINE_START_HOUR, TIMELINE_END_HOUR } from '@/lib/timeline-layout';
import { getTimelinePercentForInterval, getTargetLabel } from '@/lib/compare-utils';
import { VersionBadge } from './VersionBadge';
import { ClassEventOverride } from '@/types/events';
import { getDepartmentHoliday } from '@/data/holidays';
import { isMidtermExamPeriod } from '@/data/midterm-exams';
import { isFinalExamPeriod } from '@/data/final-exams-data';

interface TimetableGridProps {
  section?: SectionMeta | null;
  subSection?: '1' | '2' | 'all';
  activeTarget?: ActiveRoutineTarget | null;
  classes: RoutineClass[];
  eventOverrides?: ClassEventOverride[];
  compareState?: CompareState;
  secondaryClasses?: RoutineClass[];
  sharedFreeSlotsMap?: Record<DayOfWeek, FreeTimeSlot[]>;
  viewMode?: 'matrix' | 'agenda';
  onViewModeChange?: (mode: 'matrix' | 'agenda') => void;
  activeDay?: DayOfWeek;
  onActiveDayChange?: (day: DayOfWeek) => void;
  routineVersion?: string;
  onVersionChange?: (newVersion: string) => void;
  onOpenFacultyInfo?: (facultyCode: string, originPoint?: { x: number; y: number } | null) => void;
  onOpenSectionInfo?: (sectionId: string) => void;
}

export interface AugmentedPositionedEvent extends PositionedEvent {
  isHighPriority?: boolean;
  isBlockMode?: boolean;
  targetBadge?: string;
  isPrimaryTarget?: boolean;
  override?: ClassEventOverride;
}

const DAYS: { key: DayOfWeek; label: string; short: string; colIndex: number }[] = [
  { key: 'SATURDAY', label: 'Saturday', short: 'Sat', colIndex: 2 },
  { key: 'SUNDAY', label: 'Sunday', short: 'Sun', colIndex: 3 },
  { key: 'MONDAY', label: 'Monday', short: 'Mon', colIndex: 4 },
  { key: 'TUESDAY', label: 'Tuesday', short: 'Tue', colIndex: 5 },
  { key: 'WEDNESDAY', label: 'Wednesday', short: 'Wed', colIndex: 6 },
  { key: 'THURSDAY', label: 'Thursday', short: 'Thu', colIndex: 7 },
];

function formatDateRangeTitle(
  days: ContinuousScheduleDay[],
  startIdx: number,
  endIdx: number
): string {
  if (days.length === 0) return 'October 2026';
  const first = days[startIdx] || days[0];
  const last = days[endIdx] || first;
  if (first && last) {
    if (first.monthShort === last.monthShort) {
      return `${first.monthLong} ${first.year}`;
    }
    return `${first.monthShort} – ${last.monthShort} ${last.year}`;
  }
  return 'October 2026';
}

export function TimetableGrid({
  section,
  subSection,
  activeTarget,
  classes,
  eventOverrides = [],
  compareState,
  secondaryClasses,
  sharedFreeSlotsMap,
  viewMode,
  onViewModeChange,
  onActiveDayChange,
  routineVersion = 'v4.1',
  onVersionChange,
  onOpenFacultyInfo,
  onOpenSectionInfo,
}: TimetableGridProps) {
  const isFaculty = activeTarget?.type === 'faculty';
  const faculty = isFaculty ? activeTarget.faculty : null;

  // Default to agenda on mobile screens (< 768px), matrix (week view) on desktop unless ?view=agenda is passed in URL
  const [internalViewMode, setInternalViewMode] = useState<'matrix' | 'agenda'>('matrix');
  const effectiveViewMode = viewMode !== undefined ? viewMode : internalViewMode;
  const setEffectiveViewMode = onViewModeChange || setInternalViewMode;

  const cleanVersion = (() => {
    const match = (routineVersion || '').match(/\bv?([0-9]+(?:\.[0-9]+)?)\b/i);
    return match ? `v${match[1]}` : (routineVersion || 'v4.1');
  })();

  useEffect(() => {
    const timer = setTimeout(() => {
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const rawV = (params.get('view') || params.get('v'))?.toLowerCase();
        if (rawV === 'agenda' || rawV === 'day' || rawV === 'matrix') {
          setInternalViewMode(rawV === 'matrix' ? 'matrix' : 'agenda');
        } else {
          setInternalViewMode(window.innerWidth < 768 ? 'agenda' : 'matrix');
        }
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  // Determine current day & minute in Asia/Dhaka with 1-second precision
  const [currentDhakaTime, setCurrentDhakaTime] = useState<DhakaClockState>(() => getDhakaClock());

  // Update clock every second for exact minute transitions
  useEffect(() => {
    const updateTime = () => {
      setCurrentDhakaTime(getDhakaClock());
    };

    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  const todayDay = currentDhakaTime.day;

  // Continuous multi-week strip (from week -2 to week +8: 11 full weeks = 77 consecutive days)
  const continuousDays = useMemo(() => {
    void currentDhakaTime.day;
    return getContinuousScheduleDays(-2, 8);
  }, [currentDhakaTime.day]);

  // Current visible week offset based on horizontal scroll position
  const [visibleWeekOffset, setVisibleWeekOffset] = useState<number>(0);
  const visibleWeekOffsetRef = useRef<number>(0);

  // Whether Today is currently present onscreen inside the matrix scroll viewport
  const [isTodayVisible, setIsTodayVisible] = useState<boolean>(true);
  const isTodayVisibleRef = useRef<boolean>(true);

  // Formatted date range title for visible days onscreen (only triggers React re-render if title string changes)
  const [matrixDateTitle, setMatrixDateTitle] = useState<string>(() => {
    const todayIdx = continuousDays.findIndex((d) => d.isToday);
    const start = todayIdx >= 0 ? todayIdx : 0;
    const end = Math.min(continuousDays.length - 1, start + 2);
    return formatDateRangeTitle(continuousDays, start, end);
  });
  const matrixDateTitleRef = useRef<string>(matrixDateTitle);

  // Matrix view scroll reference and GPU-composited sticky header track ref
  const matrixScrollRef = useRef<HTMLDivElement>(null);
  const headerTrackRef = useRef<HTMLDivElement>(null);
  const headerTouchRef = useRef<{
    startX: number;
    startY: number;
    startLeft: number;
    axis: 'x' | 'y' | null;
  } | null>(null);
  const scrollMetaTimerRef = useRef<NodeJS.Timeout | null>(null);

  const syncHeaderTransform = useCallback((left: number) => {
    if (headerTrackRef.current) {
      headerTrackRef.current.style.transform = `translate3d(${-left}px, 0, 0)`;
    }
  }, []);

  // Mouse grab-to-scroll navigation for Week View (desktop mouse grab & drag)
  const isPointerDownRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const startClientXRef = useRef(0);
  const startClientYRef = useRef(0);
  const startScrollLeftRef = useRef(0);
  const lastClientXRef = useRef(0);
  const lastTimestampRef = useRef(0);
  const velocityXRef = useRef(0);
  const hasDraggedRef = useRef(false);
  const dragJustEndedRef = useRef(false);

  // In-place expanding card state (blooms in-place in every direction from center, reveals full details)
  const [expandedCard, setExpandedCard] = useState<{
    cardKey: string;
    classItem: RoutineClass;
    isBlockMode?: boolean;
    targetBadge?: string;
    isPrimaryTarget?: boolean;
    dayLabel: string;
    override?: ClassEventOverride;
    alignRight?: boolean;
    style?: {
      top: number;
      left: number;
      width: number;
      height: number;
    };
  } | null>(null);

  const [expandedFacultyDetails, setExpandedFacultyDetails] = useState<FacultyMeta | null>(null);
  const [isLoadingFacultyDetails, setIsLoadingFacultyDetails] = useState<boolean>(false);

  useEffect(() => {
    if (!expandedCard || !expandedCard.classItem.teacherCode) {
      setExpandedFacultyDetails(null);
      setIsLoadingFacultyDetails(false);
      return;
    }

    const code = expandedCard.classItem.teacherCode.trim().toUpperCase();
    const local = getFacultyByCode(code);
    if (local?.room) {
      setExpandedFacultyDetails(local);
      setIsLoadingFacultyDetails(false);
      return;
    }

    setExpandedFacultyDetails(local || null);
    setIsLoadingFacultyDetails(true);

    let isCancelled = false;
    fetch(`/api/faculty/info?code=${encodeURIComponent(code)}`)
      .then((res) => res.json())
      .then((data) => {
        if (!isCancelled && data.success && data.faculty) {
          registerDynamicFaculty(data.faculty);
          setExpandedFacultyDetails(data.faculty);
        }
      })
      .catch((err) => {
        console.warn('Expanded card faculty info fetch error:', err);
      })
      .finally(() => {
        if (!isCancelled) {
          setIsLoadingFacultyDetails(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [expandedCard]);

  // Outside click to collapse expanded card
  useEffect(() => {
    if (!expandedCard) return;
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (!target.closest('[data-expanded-card="true"]')) {
        setExpandedCard(null);
      }
    };
    document.addEventListener('pointerdown', handleClickOutside);
    return () => document.removeEventListener('pointerdown', handleClickOutside);
  }, [expandedCard]);

  useEffect(() => {
    if (!expandedCard) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExpandedCard(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [expandedCard]);

  // Fluid Zoom Level: 1.0 (1 day view) to 7.0 (full week view: 7 grids)
  const [zoomDays, setZoomDays] = useState<number>(7);
  const zoomDaysRef = useRef(zoomDays);
  useEffect(() => {
    zoomDaysRef.current = zoomDays;
  }, [zoomDays]);

  // Compression limit:
  // On mobile (< 640px), limit to 7 days (1 week) so columns stay readable on phones.
  // On tablet / desktop (>= 640px), dynamically compute maximum readable days based on container width:
  // min readable column is ~70px.
  // E.g. at 1200px width: (1200 - 68) / 70 ≈ 16 days (fits 14 days / 2 full weeks).
  // At 1600px width (2K/4K): (1600 - 68) / 70 ≈ 21 days (3 full weeks).
  const getCompressionLimit = useCallback(() => {
    if (typeof window === 'undefined') return 7.0;
    if (window.innerWidth < 640) return 7.0;
    const el = matrixScrollRef.current;
    const containerWidth = el?.clientWidth || window.innerWidth;
    const timeWidth = window.innerWidth < 640 ? 38 : 68;
    const dayAreaWidth = Math.max(1, containerWidth - timeWidth);
    const maxDays = Math.floor(dayAreaWidth / 70);
    return Math.max(7.0, Math.min(21.0, maxDays));
  }, []);

  const minZoomLimit = 1.0;

  const measureTimeColWidth = useCallback(() => {
    if (typeof window === 'undefined') return 68;
    return window.innerWidth < 640 ? 38 : 68;
  }, []);

  const getTimeColWidth = useCallback(() => {
    if (typeof window === 'undefined') return 68;
    return window.innerWidth < 640 ? 38 : 68;
  }, []);

  const ensureCardVisible = useCallback(
    (cardElement: HTMLElement) => {
      const container = matrixScrollRef.current;
      if (!container) return;
      const timeWidth = getTimeColWidth();
      requestAnimationFrame(() => {
        const containerRect = container.getBoundingClientRect();
        const cardRect = cardElement.getBoundingClientRect();
        const visibleLeft = containerRect.left + timeWidth + 12;
        const visibleRight = containerRect.right - 12;

        if (cardRect.left < visibleLeft) {
          const scrollDiff = cardRect.left - visibleLeft;
          container.scrollBy({ left: scrollDiff, behavior: 'smooth' });
        } else if (cardRect.right > visibleRight) {
          const scrollDiff = cardRect.right - visibleRight;
          container.scrollBy({ left: scrollDiff, behavior: 'smooth' });
        }
      });
    },
    [getTimeColWidth]
  );

  const getCardExpansionStyle = useCallback(
    (cardElement: HTMLElement, hasNotice?: boolean) => {
      const container = matrixScrollRef.current;
      const eveningStripCol = cardElement.closest('[data-evening-strip-col="true"]') as HTMLElement | null;
      const dayColumn = eveningStripCol
        || (cardElement.closest('[data-day-column="true"]') as HTMLElement)
        || (cardElement.offsetParent as HTMLElement)
        || cardElement.parentElement;
      if (!dayColumn) return undefined;

      const parentRect = dayColumn.getBoundingClientRect();
      const cardRect = cardElement.getBoundingClientRect();

      // Determine visible matrix boundaries
      const timeWidth = getTimeColWidth();
      let visibleLeft = 12;
      let visibleRight = typeof window !== 'undefined' ? window.innerWidth - 12 : 1200;

      if (container) {
        const containerRect = container.getBoundingClientRect();
        // Visible viewport area: strictly to the right of sticky time column and within container / screen
        visibleLeft = Math.max(12, containerRect.left + timeWidth + 6);
        visibleRight = Math.min(
          typeof window !== 'undefined' ? window.innerWidth - 12 : containerRect.right - 12,
          containerRect.right - 6
        );
      }

      // Target size for expanded card:
      // Width: comfortably fits information without exceeding visible frame
      const maxAllowedWidth = Math.max(180, Math.min(270, visibleRight - visibleLeft - 8));
      const targetWidth = Math.round(maxAllowedWidth);
      // Height: based on content (whether description/override notice is present)
      const maxViewportHeight = typeof window !== 'undefined' ? window.innerHeight - 32 : 600;
      const targetHeight = Math.min(hasNotice ? 380 : 215, maxViewportHeight);

      // Visual center of the unexpanded card in screen coordinates
      const cardCenterX = cardRect.left + cardRect.width / 2;
      const cardCenterY = cardRect.top + cardRect.height / 2;

      // Ideal bounds expanding simultaneously in all directions from center
      let idealLeft = cardCenterX - targetWidth / 2;
      let idealRight = cardCenterX + targetWidth / 2;
      let idealTop = cardCenterY - targetHeight / 2;
      let idealBottom = cardCenterY + targetHeight / 2;

      // Horizontal boundary clamping: keep card completely within visible area
      if (idealRight > visibleRight) {
        const shiftX = visibleRight - idealRight;
        idealLeft += shiftX;
        idealRight += shiftX;
      }
      if (idealLeft < visibleLeft) {
        const shiftX = visibleLeft - idealLeft;
        idealLeft += shiftX;
        idealRight += shiftX;
      }

      if (eveningStripCol) {
        idealBottom = cardRect.bottom;
        idealTop = idealBottom - targetHeight;

        const boundsTop = container ? container.getBoundingClientRect().top + 4 : 12;
        const boundsBottom = container
          ? container.getBoundingClientRect().bottom - 4
          : (typeof window !== 'undefined' ? window.innerHeight - 12 : 700);

        if (idealTop < boundsTop) {
          const shiftY = boundsTop - idealTop;
          idealTop += shiftY;
          idealBottom += shiftY;
        }
        if (idealBottom > boundsBottom) {
          const shiftY = boundsBottom - idealBottom;
          idealTop += shiftY;
          idealBottom += shiftY;
        }
      } else {
        // Vertical boundary clamping: keep card within day column boundaries (parentRect)
        const colTop = parentRect.top + 4;
        const colBottom = parentRect.bottom - 4;

        if (idealBottom > colBottom) {
          const shiftY = colBottom - idealBottom;
          idealTop += shiftY;
          idealBottom += shiftY;
        }
        if (idealTop < colTop) {
          const shiftY = colTop - idealTop;
          idealTop += shiftY;
          idealBottom += shiftY;
        }
      }

      // Convert to local coordinates relative to the day column parent
      const localLeft = Math.round(idealLeft - parentRect.left);
      const localTop = Math.round(idealTop - parentRect.top);

      return {
        top: localTop,
        left: localLeft,
        width: targetWidth,
        height: targetHeight,
      };
    },
    [getTimeColWidth]
  );

  useEffect(() => {
    measureTimeColWidth();
  }, [measureTimeColWidth]);

  // Zoom anchor: keeps the exact day coordinate static under the user's cursor / touch midpoint
  const zoomAnchorRef = useRef<{
    dayUnits: number;
    viewportX: number;
  } | null>(null);

  const prevZoomDaysRef = useRef<number>(zoomDays);

  // Synchronous layout adjustment so the focal point never shifts or drifts
  useIsomorphicLayoutEffect(() => {
    const container = matrixScrollRef.current;
    const prevZoom = prevZoomDaysRef.current;
    prevZoomDaysRef.current = zoomDays;

    if (!container || prevZoom === zoomDays) return;

    const timeWidth = getTimeColWidth();
    const dayAreaWidth = Math.max(1, container.clientWidth - timeWidth);

    let anchor = zoomAnchorRef.current;
    if (!anchor) {
      // Prefer anchoring around Today if Today is visible or near onscreen
      const todayIdx = continuousDays.findIndex((d) => d.isToday);
      if (todayIdx >= 0) {
        const todayDayX = todayIdx * (dayAreaWidth / prevZoom);
        const relativeX = todayDayX - container.scrollLeft;
        if (relativeX >= -dayAreaWidth * 0.1 && relativeX <= dayAreaWidth * 1.1) {
          anchor = {
            dayUnits: todayIdx,
            viewportX: Math.max(timeWidth, Math.min(container.clientWidth, timeWidth + relativeX)),
          };
        }
      }
      if (!anchor) {
        // Fallback: anchor around the center of the visible day area
        const centerOffsetX = dayAreaWidth / 2;
        const centerViewportX = timeWidth + centerOffsetX;
        const dayX = container.scrollLeft + centerOffsetX;
        const dayUnits = Math.max(0, Math.min(continuousDays.length, (dayX * prevZoom) / dayAreaWidth));
        anchor = {
          dayUnits,
          viewportX: centerViewportX,
        };
      }
    }

    const targetOffsetX = Math.max(0, anchor.viewportX - timeWidth);
    const currentDayWidth = dayAreaWidth / zoomDays;
    const newDayX = anchor.dayUnits * currentDayWidth;
    const newScrollLeft = newDayX - targetOffsetX;

    const maxScroll = Math.max(0, dayAreaWidth * (continuousDays.length / zoomDays - 1));
    const clampedLeft = Math.max(0, Math.min(maxScroll, newScrollLeft));
    container.scrollLeft = clampedLeft;
    syncHeaderTransform(clampedLeft);
  }, [zoomDays, getTimeColWidth, continuousDays.length, syncHeaderTransform]);

  // Spring animation ref for realistic damped bounce effect
  const springRafRef = useRef<number | null>(null);

  // High-performance spring bounce physics simulation
  const triggerSpringBounce = useCallback((targetZoom: number) => {
    if (springRafRef.current !== null) {
      cancelAnimationFrame(springRafRef.current);
      springRafRef.current = null;
    }

    const stiffness = 220; // Tension / responsiveness
    const damping = 16;    // Damping / friction for organic bounce oscillation
    let current = zoomDaysRef.current;
    let velocity = 0;
    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.032);
      lastTime = now;

      const displacement = current - targetZoom;
      const springForce = -stiffness * displacement;
      const dampingForce = -damping * velocity;
      const acceleration = springForce + dampingForce;

      velocity += acceleration * dt;
      current += velocity * dt;

      // When settled, clamp cleanly to target and finish
      if (Math.abs(displacement) < 0.005 && Math.abs(velocity) < 0.02) {
        setZoomDays(targetZoom);
        springRafRef.current = null;
        zoomAnchorRef.current = null;
        return;
      }

      setZoomDays(Math.round(current * 100) / 100);
      springRafRef.current = requestAnimationFrame(step);
    };

    springRafRef.current = requestAnimationFrame(step);
  }, []);

  // Step-wise Zoom Out (e.g., 1 -> 3 -> 5 -> 7 -> 10 -> 14 -> limit)
  const handleZoomOut = useCallback(() => {
    const limit = getCompressionLimit();
    const current = zoomDaysRef.current;
    if (current >= limit) return;
    const steps = [1, 3, 5, 7, 10, 14, limit].filter((s) => s <= limit);
    const nextStep = steps.find((s) => s > current + 0.25) ?? limit;
    triggerSpringBounce(Math.min(limit, nextStep));
  }, [getCompressionLimit, triggerSpringBounce]);

  // Step-wise Zoom In (e.g., limit -> 14 -> 10 -> 7 -> 5 -> 3 -> 1)
  const handleZoomIn = useCallback(() => {
    const limit = getCompressionLimit();
    const current = zoomDaysRef.current;
    if (current <= minZoomLimit) return;
    const steps = [minZoomLimit, 3, 5, 7, 10, 14, limit].filter((s) => s <= limit).reverse();
    const prevStep = steps.find((s) => s < current - 0.25) ?? minZoomLimit;
    triggerSpringBounce(Math.max(minZoomLimit, prevStep));
  }, [getCompressionLimit, triggerSpringBounce, minZoomLimit]);

  // Reset to default 1-week (7 days) view
  const handleZoomReset = useCallback(() => {
    triggerSpringBounce(7.0);
  }, [triggerSpringBounce]);

  // Clean up spring animation on unmount
  useEffect(() => {
    return () => {
      if (springRafRef.current !== null) {
        cancelAnimationFrame(springRafRef.current);
      }
    };
  }, []);

  // Render all 6 days continuously so horizontal scroll / bar movement is always possible
  const visibleGridDays = DAYS;

  const scrollToDay = useCallback((dayKey: DayOfWeek, smooth = true) => {
    if (!matrixScrollRef.current) return;
    const container = matrixScrollRef.current;
    let targetIdx = continuousDays.findIndex(
      (d) => d.weekOffset === visibleWeekOffsetRef.current && d.dayKey === dayKey
    );
    if (targetIdx < 0) {
      targetIdx = continuousDays.findIndex(
        (d) => d.weekOffset === 0 && d.dayKey === dayKey
      );
    }
    if (targetIdx >= 0) {
      const timeWidth = getTimeColWidth();
      const dayAreaWidth = Math.max(1, container.clientWidth - timeWidth);
      const dayWidth = dayAreaWidth / zoomDaysRef.current;
      container.scrollTo({
        left: targetIdx * dayWidth,
        behavior: smooth ? 'smooth' : 'auto',
      });
    }
  }, [continuousDays, getTimeColWidth]);

  // Compute and commit settled metadata (month title, Today visibility, week offset) without mid-fling React re-renders
  const syncScrollMetaNow = useCallback(
    (notifyActiveDay = false) => {
      const container = matrixScrollRef.current;
      if (!container) return;

      const timeWidth = getTimeColWidth();
      const dayAreaWidth = Math.max(1, container.clientWidth - timeWidth);
      const dayWidth = dayAreaWidth / zoomDaysRef.current;
      const scrollLeft = container.scrollLeft;

      const centerScrollLeft = scrollLeft + dayAreaWidth / 2;
      const centerDayIdx = Math.max(
        0,
        Math.min(continuousDays.length - 1, Math.floor(centerScrollLeft / dayWidth))
      );
      const centerDay = continuousDays[centerDayIdx];

      const startDayIdx = Math.max(
        0,
        Math.min(continuousDays.length - 1, Math.floor((scrollLeft + 20) / dayWidth))
      );
      const endDayIdx = Math.max(
        0,
        Math.min(
          continuousDays.length - 1,
          Math.floor((scrollLeft + dayAreaWidth - 20) / dayWidth)
        )
      );

      const todayIdx = continuousDays.findIndex((d) => d.isToday);
      const todayOnScreen = todayIdx >= 0 && todayIdx >= startDayIdx && todayIdx <= endDayIdx;
      if (todayOnScreen !== isTodayVisibleRef.current) {
        isTodayVisibleRef.current = todayOnScreen;
        setIsTodayVisible(todayOnScreen);
      }

      const nextTitle = formatDateRangeTitle(continuousDays, startDayIdx, endDayIdx);
      if (nextTitle !== matrixDateTitleRef.current) {
        matrixDateTitleRef.current = nextTitle;
        setMatrixDateTitle(nextTitle);
      }

      if (centerDay && centerDay.weekOffset !== visibleWeekOffsetRef.current) {
        visibleWeekOffsetRef.current = centerDay.weekOffset;
        setVisibleWeekOffset(centerDay.weekOffset);
      }

      if (notifyActiveDay && !isPointerDownRef.current && !hasDraggedRef.current) {
        const leftDayIdx = Math.max(
          0,
          Math.min(continuousDays.length - 1, Math.round(scrollLeft / dayWidth))
        );
        const leftDay = continuousDays[leftDayIdx];
        if (leftDay && leftDay.dayKey !== 'FRIDAY') {
          onActiveDayChange?.(leftDay.dayKey as DayOfWeek);
        }
      }
    },
    [continuousDays, getTimeColWidth, onActiveDayChange]
  );

  // Sync sticky header track on GPU via native passive scroll listener + trailing debounce for metadata
  useEffect(() => {
    const el = matrixScrollRef.current;
    if (!el) return;

    const onNativeScroll = () => {
      syncHeaderTransform(el.scrollLeft);
      if (scrollMetaTimerRef.current) {
        clearTimeout(scrollMetaTimerRef.current);
      }
      scrollMetaTimerRef.current = setTimeout(() => {
        syncScrollMetaNow(true);
      }, 100);
    };

    el.addEventListener('scroll', onNativeScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onNativeScroll);
      if (scrollMetaTimerRef.current) {
        clearTimeout(scrollMetaTimerRef.current);
      }
    };
  }, [syncHeaderTransform, syncScrollMetaNow]);

  // Also refresh date title immediately when zoomDays settles
  useEffect(() => {
    syncScrollMetaNow(false);
  }, [zoomDays, syncScrollMetaNow]);

  // Forward horizontal-only touch swipes on the sticky date header row directly to the timeline scroller
  const handleHeaderTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1 || !matrixScrollRef.current) return;
    const t = e.touches[0];
    headerTouchRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      startLeft: matrixScrollRef.current.scrollLeft,
      axis: null,
    };
  };

  const handleHeaderTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!headerTouchRef.current || e.touches.length !== 1 || !matrixScrollRef.current) return;
    const t = e.touches[0];
    const dx = t.clientX - headerTouchRef.current.startX;
    const dy = t.clientY - headerTouchRef.current.startY;

    if (!headerTouchRef.current.axis) {
      if (Math.hypot(dx, dy) < 6) return;
      headerTouchRef.current.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }

    if (headerTouchRef.current.axis === 'x') {
      const el = matrixScrollRef.current;
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      const nextLeft = Math.max(0, Math.min(maxScroll, headerTouchRef.current.startLeft - dx));
      el.scrollLeft = nextLeft;
      syncHeaderTransform(nextLeft);
    }
  };

  const handleHeaderTouchEnd = () => {
    headerTouchRef.current = null;
  };

  // Handle window resize compression bounds
  useEffect(() => {
    const handleResize = () => {
      setExpandedCard(null);
      measureTimeColWidth();
      const limit = getCompressionLimit();
      if (zoomDaysRef.current > limit) {
        triggerSpringBounce(limit);
      }
      if (matrixScrollRef.current) {
        syncHeaderTransform(matrixScrollRef.current.scrollLeft);
      }
      syncScrollMetaNow(false);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [getCompressionLimit, triggerSpringBounce, measureTimeColWidth, syncHeaderTransform, syncScrollMetaNow]);

  // Continuous pinch & wheel zoom handlers attached with { passive: false }
  const initialTouchDistRef = useRef<number | null>(null);
  const initialZoomDaysRef = useRef<number>(3);
  const touchAnchorRef = useRef<{
    dayUnits: number;
  } | null>(null);

  useEffect(() => {
    const el = matrixScrollRef.current;
    if (!el) return;

    let wheelTimer: NodeJS.Timeout | null = null;

    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        if (springRafRef.current !== null) {
          cancelAnimationFrame(springRafRef.current);
          springRafRef.current = null;
        }

        const rect = el.getBoundingClientRect();
        const viewportX = e.clientX - rect.left;
        const timeWidth = getTimeColWidth();
        const dayAreaWidth = Math.max(1, el.clientWidth - timeWidth);
        const offsetX = Math.max(0, viewportX - timeWidth);

        // Update or establish anchor at the cursor's location
        if (
          !zoomAnchorRef.current ||
          Math.abs(viewportX - zoomAnchorRef.current.viewportX) > 15
        ) {
          const currentDayX = el.scrollLeft + offsetX;
          const dayUnits = Math.max(0, Math.min(continuousDays.length, (currentDayX * zoomDaysRef.current) / dayAreaWidth));
          zoomAnchorRef.current = {
            dayUnits,
            viewportX,
          };
        }

        const delta = (e.deltaY / 100) * 0.4;
        const limit = getCompressionLimit();
        const next = Math.max(0.8, Math.min(limit + 0.4, zoomDaysRef.current + delta));
        setZoomDays(Math.round(next * 100) / 100);

        if (wheelTimer) clearTimeout(wheelTimer);
        wheelTimer = setTimeout(() => {
          const current = zoomDaysRef.current;
          if (current > limit) {
            triggerSpringBounce(limit);
          } else if (current < minZoomLimit) {
            triggerSpringBounce(minZoomLimit);
          } else {
            zoomAnchorRef.current = null;
          }
        }, 150);
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (springRafRef.current !== null) {
        cancelAnimationFrame(springRafRef.current);
        springRafRef.current = null;
      }

      if (e.touches.length === 2) {
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
        const midX = (t0.clientX + t1.clientX) / 2;

        initialTouchDistRef.current = dist;
        initialZoomDaysRef.current = zoomDaysRef.current;

        const rect = el.getBoundingClientRect();
        const viewportX = midX - rect.left;
        const timeWidth = getTimeColWidth();
        const dayAreaWidth = Math.max(1, el.clientWidth - timeWidth);
        const offsetX = Math.max(0, viewportX - timeWidth);

        const currentDayX = el.scrollLeft + offsetX;
        const dayUnits = Math.max(0, Math.min(continuousDays.length, (currentDayX * zoomDaysRef.current) / dayAreaWidth));

        touchAnchorRef.current = {
          dayUnits,
        };

        zoomAnchorRef.current = {
          dayUnits,
          viewportX,
        };
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (
        e.touches.length === 2 &&
        initialTouchDistRef.current !== null &&
        touchAnchorRef.current
      ) {
        if (e.cancelable) {
          e.preventDefault();
        }

        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const currentDist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
        const currentMidX = (t0.clientX + t1.clientX) / 2;

        const scale = currentDist / initialTouchDistRef.current;
        const rawZoom = initialZoomDaysRef.current / scale;

        const limit = getCompressionLimit();
        let nextZoom = rawZoom;

        // Over-compression past limit: allow peeking with elastic rubber-band resistance
        if (rawZoom > limit) {
          const over = rawZoom - limit;
          nextZoom = limit + over * 0.45;
          nextZoom = Math.min(limit + 0.4, nextZoom);
        } else if (rawZoom < minZoomLimit) {
          const under = minZoomLimit - rawZoom;
          nextZoom = minZoomLimit - under * 0.45;
          nextZoom = Math.max(0.7, nextZoom);
        }

        const rect = el.getBoundingClientRect();
        const currentViewportX = currentMidX - rect.left;

        zoomAnchorRef.current = {
          dayUnits: touchAnchorRef.current.dayUnits,
          viewportX: currentViewportX,
        };

        setZoomDays(Math.round(nextZoom * 100) / 100);
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      // Only spring bounce if a 2-finger pinch was actively in progress.
      // Single-finger taps or scrolls must NEVER trigger a spring bounce or zoom jump.
      if (e.touches.length < 2 && initialTouchDistRef.current !== null) {
        initialTouchDistRef.current = null;
        touchAnchorRef.current = null;

        const limit = getCompressionLimit();
        const current = zoomDaysRef.current;

        if (current > limit) {
          triggerSpringBounce(limit);
        } else if (current < minZoomLimit) {
          triggerSpringBounce(minZoomLimit);
        } else {
          zoomAnchorRef.current = null;
        }
      } else if (e.touches.length < 2) {
        initialTouchDistRef.current = null;
        touchAnchorRef.current = null;
        zoomAnchorRef.current = null;
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    el.addEventListener('touchstart', handleTouchStart, { passive: true });
    el.addEventListener('touchmove', handleTouchMove, { passive: false });
    el.addEventListener('touchend', handleTouchEnd, { passive: true });
    el.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      el.removeEventListener('wheel', handleWheel);
      el.removeEventListener('touchstart', handleTouchStart);
      el.removeEventListener('touchmove', handleTouchMove);
      el.removeEventListener('touchend', handleTouchEnd);
      el.removeEventListener('touchcancel', handleTouchEnd);
      if (wheelTimer) clearTimeout(wheelTimer);
    };
  }, [getCompressionLimit, getTimeColWidth, triggerSpringBounce]);

  const [isDragging, setIsDragging] = useState(false);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Only handle primary left click (button === 0) for mouse/pen input.
    // Native touch scrolling and multi-touch pinch-to-zoom handle touch devices.
    if (e.button !== 0 || e.pointerType === 'touch') return;
    if (!matrixScrollRef.current) return;

    isPointerDownRef.current = true;
    hasDraggedRef.current = false;
    dragJustEndedRef.current = false;
    startClientXRef.current = e.clientX;
    startClientYRef.current = e.clientY;
    startScrollLeftRef.current = matrixScrollRef.current.scrollLeft;
    lastClientXRef.current = e.clientX;
    lastTimestampRef.current = performance.now();
    velocityXRef.current = 0;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPointerDownRef.current || !matrixScrollRef.current) return;
    if (e.pointerType === 'touch') return;

    const deltaX = e.clientX - startClientXRef.current;
    const deltaY = e.clientY - startClientYRef.current;

    // Deadband check: don't engage drag for micro-movements < 4px so pure clicks work reliably
    if (!hasDraggedRef.current) {
      if (Math.hypot(deltaX, deltaY) < 4) return;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
        pointerIdRef.current = e.pointerId;
      } catch {
        // Fallback if setPointerCapture is unsupported
      }
      hasDraggedRef.current = true;
      setIsDragging(true);
      setExpandedCard(null);
    }

    e.preventDefault();

    // 1:1 direct anchor grab-to-scroll: grabbed point stays glued under cursor
    const maxScroll = Math.max(0, matrixScrollRef.current.scrollWidth - matrixScrollRef.current.clientWidth);
    const targetScroll = Math.max(0, Math.min(maxScroll, startScrollLeftRef.current - deltaX));
    matrixScrollRef.current.scrollLeft = targetScroll;
    syncHeaderTransform(targetScroll);

    // Track smoothed horizontal velocity (px / ms) for flick momentum
    const now = performance.now();
    const dt = now - lastTimestampRef.current;
    if (dt > 10) {
      const dx = e.clientX - lastClientXRef.current;
      velocityXRef.current = 0.7 * (dx / dt) + 0.3 * velocityXRef.current;
      lastClientXRef.current = e.clientX;
      lastTimestampRef.current = now;
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPointerDownRef.current) return;
    isPointerDownRef.current = false;

    if (pointerIdRef.current !== null) {
      try {
        e.currentTarget.releasePointerCapture(pointerIdRef.current);
      } catch {
        // Ignore
      }
      pointerIdRef.current = null;
    }

    if (hasDraggedRef.current && matrixScrollRef.current) {
      dragJustEndedRef.current = true;
      const container = matrixScrollRef.current;
      const v = velocityXRef.current;

      // Natural momentum coasting without artificial snapping (Industry standard):
      // If user flicked with noticeable velocity, glide smoothly with momentum decay
      if (Math.abs(v) > 0.15) {
        const momentumDistance = v * 140;
        const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
        const targetLeft = Math.max(0, Math.min(maxScroll, container.scrollLeft - momentumDistance));

        container.scrollTo({
          left: targetLeft,
          behavior: 'smooth',
        });
      }

      setIsDragging(false);

      setTimeout(() => {
        dragJustEndedRef.current = false;
        hasDraggedRef.current = false;
      }, 150);
    } else {
      setIsDragging(false);
      hasDraggedRef.current = false;
    }
  };

  const handleClickCapture = (e: React.MouseEvent) => {
    if (dragJustEndedRef.current || hasDraggedRef.current) {
      e.stopPropagation();
      e.preventDefault();
      dragJustEndedRef.current = false;
    }
  };

  const upcomingDays = useMemo(() => {
    void currentDhakaTime.minuteInt;
    return getUpcomingDays(21);
  }, [currentDhakaTime.minuteInt]);


  const relativeWeekLabel = useMemo(() => {
    if (visibleWeekOffset === 0) return null;
    if (visibleWeekOffset === 1) return 'Next week';
    if (visibleWeekOffset === -1) return 'Last week';
    if (visibleWeekOffset > 1) return `+${visibleWeekOffset} wks`;
    return `${visibleWeekOffset} wks`;
  }, [visibleWeekOffset]);

  const scrollToToday = useCallback((smooth = true) => {
    if (!matrixScrollRef.current) return;
    const container = matrixScrollRef.current;
    const todayIdx = continuousDays.findIndex((d) => d.isToday);
    if (todayIdx < 0) return;

    // Place Today in view with one day behind Today (yesterday) on the left and other days after Today to the right
    const targetIdx = Math.max(0, todayIdx - 1);

    const timeWidth = getTimeColWidth();
    const dayAreaWidth = Math.max(1, container.clientWidth - timeWidth);
    const dayWidth = dayAreaWidth / zoomDaysRef.current;
    const targetLeft = Math.max(0, targetIdx * dayWidth);
    container.scrollTo({
      left: targetLeft,
      behavior: smooth ? 'smooth' : 'auto',
    });
    if (!smooth) {
      syncHeaderTransform(targetLeft);
    }
    const weekOffset = continuousDays[todayIdx]?.weekOffset ?? 0;
    visibleWeekOffsetRef.current = weekOffset;
    setVisibleWeekOffset(weekOffset);
    isTodayVisibleRef.current = true;
    setIsTodayVisible(true);
  }, [continuousDays, getTimeColWidth, syncHeaderTransform]);

  const handlePrev = useCallback(() => {
    if (!matrixScrollRef.current) return;
    const container = matrixScrollRef.current;
    const timeWidth = getTimeColWidth();
    const dayAreaWidth = Math.max(1, container.clientWidth - timeWidth);
    const dayWidth = dayAreaWidth / zoomDaysRef.current;
    const shift = Math.max(1, Math.round(zoomDaysRef.current));
    container.scrollBy({
      left: -shift * dayWidth,
      behavior: 'smooth',
    });
  }, [getTimeColWidth]);

  const handleNext = useCallback(() => {
    if (!matrixScrollRef.current) return;
    const container = matrixScrollRef.current;
    const timeWidth = getTimeColWidth();
    const dayAreaWidth = Math.max(1, container.clientWidth - timeWidth);
    const dayWidth = dayAreaWidth / zoomDaysRef.current;
    const shift = Math.max(1, Math.round(zoomDaysRef.current));
    container.scrollBy({
      left: shift * dayWidth,
      behavior: 'smooth',
    });
  }, [getTimeColWidth]);

  // Initial jump directly to Today / current week on mount
  const initialScrollDoneRef = useRef(false);
  useEffect(() => {
    if (initialScrollDoneRef.current || !matrixScrollRef.current || continuousDays.length === 0) return;
    const container = matrixScrollRef.current;

    const performInitialScroll = () => {
      if (!container || container.clientWidth < 100) return false;

      const todayIdx = continuousDays.findIndex((d) => d.isToday);
      if (todayIdx < 0) return false;

      const currentZoom = zoomDaysRef.current;
      // Place Today in view with one day behind Today (yesterday) on the left and other days after Today to the right
      const targetIdx = Math.max(0, todayIdx - 1);

      const timeWidth = getTimeColWidth();
      const dayAreaWidth = Math.max(1, container.clientWidth - timeWidth);
      const dayWidth = dayAreaWidth / currentZoom;
      const targetLeft = Math.max(0, targetIdx * dayWidth);

      container.scrollLeft = targetLeft;
      syncHeaderTransform(targetLeft);
      const weekOffset = continuousDays[todayIdx]?.weekOffset ?? 0;
      visibleWeekOffsetRef.current = weekOffset;
      setVisibleWeekOffset(weekOffset);
      initialScrollDoneRef.current = true;

      const startDayIdx = targetIdx;
      const endDayIdx = Math.min(
        continuousDays.length - 1,
        targetIdx + Math.max(1, Math.round(currentZoom)) - 1
      );
      const nextTitle = formatDateRangeTitle(continuousDays, startDayIdx, endDayIdx);
      if (nextTitle !== matrixDateTitleRef.current) {
        matrixDateTitleRef.current = nextTitle;
        setMatrixDateTitle(nextTitle);
      }
      isTodayVisibleRef.current = true;
      setIsTodayVisible(true);
      return true;
    };

    if (performInitialScroll()) return;

    let rafId: number;
    const checkFrame = () => {
      if (!performInitialScroll()) {
        rafId = requestAnimationFrame(checkFrame);
      }
    };
    rafId = requestAnimationFrame(checkFrame);

    const ro = new ResizeObserver(() => {
      if (performInitialScroll()) {
        ro.disconnect();
      }
    });
    ro.observe(container);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [continuousDays, getTimeColWidth, syncHeaderTransform]);

  // Maintain position at Today / Week 0 if toggled from agenda to matrix
  useEffect(() => {
    if (effectiveViewMode === 'matrix' && matrixScrollRef.current) {
      const container = matrixScrollRef.current;
      if (container.clientWidth > 100 && container.scrollLeft === 0) {
        scrollToToday(false);
      }
      syncHeaderTransform(container.scrollLeft);
      syncScrollMetaNow(false);
    }
  }, [effectiveViewMode, scrollToToday, syncHeaderTransform, syncScrollMetaNow]);

  // Dynamic Notion Calendar Date Title based on visible days onscreen
  const notionDateTitle = useMemo(() => {
    if (effectiveViewMode === 'agenda') {
      const firstUpcoming = upcomingDays[0];
      return firstUpcoming ? `${firstUpcoming.monthLong} ${firstUpcoming.year || 2026}` : 'Schedule';
    }
    return matrixDateTitle;
  }, [effectiveViewMode, upcomingDays, matrixDateTitle]);

  // Calendar View Keyboard Shortcuts: W for Week, D/A for Day, Arrows/J/K for Week Navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }

      if (e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        setEffectiveViewMode('matrix');
      } else if (e.key === 'd' || e.key === 'D' || e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        setEffectiveViewMode('agenda');
      } else if (effectiveViewMode === 'matrix' && (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'J' || e.key === 'PageDown' || e.key === 'ArrowRight')) {
        e.preventDefault();
        handleNext();
      } else if (effectiveViewMode === 'matrix' && (e.key === 'ArrowUp' || e.key === 'k' || e.key === 'K' || e.key === 'PageUp' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        handlePrev();
      } else if (effectiveViewMode === 'matrix' && (e.key === 't' || e.key === 'T')) {
        e.preventDefault();
        scrollToToday(true);
      } else if (effectiveViewMode === 'matrix' && (e.key === '-' || e.key === '_')) {
        e.preventDefault();
        handleZoomOut();
      } else if (effectiveViewMode === 'matrix' && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        handleZoomIn();
      } else if (effectiveViewMode === 'matrix' && e.key === '0') {
        e.preventDefault();
        handleZoomReset();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [effectiveViewMode, setEffectiveViewMode, handleNext, handlePrev, scrollToToday, handleZoomOut, handleZoomIn, handleZoomReset]);



  const isComparing = !!compareState?.active;
  const isSecondaryPriority = compareState?.priority === 'secondary';
  const isBlockVisible = compareState?.secondaryVisibility === 'block';

  const highTarget = isComparing
    ? (isSecondaryPriority ? compareState.secondaryTarget : compareState.primaryTarget)
    : activeTarget;
  const highBadge = highTarget ? getTargetLabel(highTarget).badge : (section?.id || 'Class');

  const lowTarget = isComparing
    ? (isSecondaryPriority ? compareState.primaryTarget : compareState.secondaryTarget)
    : null;
  const lowBadge = lowTarget ? getTargetLabel(lowTarget).badge : '';

  // Memoize positioned events and off-grid overrides for each continuous day
  // Any standalone event that fits within the timeline (8 AM - 6 PM) follows the grid!
  const continuousDayEventsMap = useMemo(() => {
    const highClasses = isComparing
      ? (isSecondaryPriority ? (secondaryClasses || []) : classes)
      : classes;

    const lowClasses = isComparing && isBlockVisible
      ? (isSecondaryPriority ? classes : (secondaryClasses || []))
      : [];

    const primaryIdSet = new Set((classes || []).map((c) => c.id));

    const map: Record<
      number,
      {
        positionedEvents: AugmentedPositionedEvent[];
        offGridOverrides: ClassEventOverride[];
      }
    > = {};

    for (const d of continuousDays) {
      const isFinalPeriod = isFinalExamPeriod(d.isoDate);
      const isAfterClasses = isAfterSemesterClassEnd(d.isoDate);
      if (getDepartmentHoliday(d.isoDate) || (isAfterClasses && !isFinalPeriod)) {
        map[d.globalDayIndex] = { positionedEvents: [], offGridOverrides: [] };
        continue;
      }

      const isExamPeriod = isMidtermExamPeriod(d.isoDate) || isFinalPeriod;
      const highDay = (d.isFriday || isExamPeriod || isAfterClasses) ? [] : highClasses.filter((c) => c.dayOfWeek === d.dayKey);
      const lowDay = (d.isFriday || isExamPeriod || isAfterClasses) ? [] : lowClasses.filter((c) => c.dayOfWeek === d.dayKey);

      // Filter active overrides for this specific date
      const activeDayOverrides = (eventOverrides || []).filter((ev) => {
        if (ev.status === 'CANCELLED') return false;
        if (ev.date) {
          const matchesIso = d.isoDate && ev.date.trim() === d.isoDate.trim();
          const dayNum = String(parseInt(ev.date.split('-')[2] || '0', 10));
          const matchesDayNum = d.dayNumber === dayNum && (!ev.dayOfWeek || d.dayKey === ev.dayOfWeek);
          if (!matchesIso && !matchesDayNum) return false;
        } else if (ev.dayOfWeek && ev.dayOfWeek !== d.dayKey) {
          return false;
        }
        return true;
      });

      // Filter by subsection if active (works universally across all batches and section letters)
      // Exam overrides always apply to the entire parent section regardless of lab subsection
      const filteredDayOverrides = activeDayOverrides.filter((ev) => {
        if (ev.type === 'exam') return true;
        if (!subSection || subSection === 'all') return true;
        const evSub = extractSubSectionId(ev, section?.sectionLetter);
        if (evSub && evSub !== subSection) return false;
        return true;
      });

      // An override matches a regular class slot if it shares course code, start time, and compatible subsection
      const isMatchingRegularClass = (ev: ClassEventOverride) => {
        const evClean = (ev.courseCode || '').split('(')[0].trim().toUpperCase();
        const evSub = extractSubSectionId(ev, section?.sectionLetter);
        return [...highDay, ...lowDay].some((c) => {
          const cClean = c.courseCode.split('(')[0].trim().toUpperCase();
          if (cClean !== evClean) return false;
          if (ev.startTime && c.startTime && ev.startTime !== c.startTime) return false;
          const cSub = c.subSection || extractSubSectionId(c, section?.sectionLetter);
          if (evSub && cSub && evSub !== cSub) return false;
          return true;
        });
      };

      const standaloneOverrides = filteredDayOverrides.filter((ev) => !isMatchingRegularClass(ev));

      // Separate standalone overrides into on-grid (fits in 8 AM - 6 PM timeline) and off-grid (e.g. evening classes >= 18:00)
      const onGridOverrides: ClassEventOverride[] = [];
      const offGridOverrides: ClassEventOverride[] = [];

      for (const ev of standaloneOverrides) {
        if (!ev.startTime) {
          offGridOverrides.push(ev);
          continue;
        }
        const sMin = timeToMinutes(ev.startTime);
        if (isNaN(sMin)) {
          offGridOverrides.push(ev);
          continue;
        }
        const eMin = ev.endTime ? timeToMinutes(ev.endTime) : sMin + 90;
        // Check overlap with timeline bounds (8:00 AM / 480 to 6:00 PM / 1080)
        if (sMin < TIMELINE_END_HOUR * 60 && eMin > TIMELINE_START_HOUR * 60) {
          onGridOverrides.push(ev);
        } else {
          offGridOverrides.push(ev);
        }
      }

      // Create synthetic RoutineClass objects for on-grid overrides so they can be positioned on the grid
      const syntheticHighClasses: { routineClass: RoutineClass; override: ClassEventOverride }[] = onGridOverrides.map((ev) => {
        const isLab = ev.courseCode.toLowerCase().includes('lab') || ev.title.toLowerCase().includes('lab');
        const extractedSub = ev.type === 'exam' ? null : extractSubSectionId(ev, section?.sectionLetter);
        const startMin = timeToMinutes(ev.startTime!);
        const endMin = ev.endTime ? timeToMinutes(ev.endTime) : startMin + 90;
        const endH = Math.floor(endMin / 60);
        const endM = endMin % 60;
        const defaultEndTime = `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
        const evClean = ev.courseCode.split('(')[0].trim().toUpperCase();
        const matchedClass = classes.find((c) => c.courseCode.split('(')[0].trim().toUpperCase() === evClean);

        const rClass: RoutineClass = {
          id: ev.id,
          batch: section?.batch || '',
          section: section?.sectionLetter || '',
          sectionId: ev.sectionId,
          subSection: extractedSub,
          courseCode: ev.courseCode,
          courseTitle: matchedClass?.courseTitle || ev.title || ev.courseCode,
          teacherCode: (ev.type === 'exam' ? ev.teacher : undefined) || matchedClass?.teacherCode || '',
          room: ev.room || 'TBD',
          dayOfWeek: d.dayKey as DayOfWeek,
          startTime: ev.startTime!,
          endTime: ev.endTime || defaultEndTime,
          type: isLab ? 'Lab' : 'Theory',
          color: ev.type === 'exam' ? 'rose' : (ev.type === 'quiz' || ev.type === 'ct' ? 'amber' : 'sky'),
        };
        return { routineClass: rClass, override: ev };
      });

      const combined = [
        ...highDay,
        ...syntheticHighClasses.map((s) => s.routineClass),
        ...lowDay,
      ];

      const positioned = layoutDayEvents(combined);

      const overrideMap = new Map(syntheticHighClasses.map((s) => [s.routineClass.id, s.override]));
      const highIdSet = new Set([
        ...highDay.map((c) => c.id),
        ...syntheticHighClasses.map((s) => s.routineClass.id),
      ]);

      const positionedEvents: AugmentedPositionedEvent[] = positioned.map((pe) => {
        const override = overrideMap.get(pe.event.id);
        const isHigh = !isComparing || highIdSet.has(pe.event.id);
        const isPrimary = primaryIdSet.has(pe.event.id) || !!override;
        return {
          ...pe,
          isHighPriority: isHigh,
          isBlockMode: isComparing && !isHigh,
          targetBadge: isHigh ? highBadge : lowBadge,
          isPrimaryTarget: isPrimary,
          override,
        };
      });

      map[d.globalDayIndex] = { positionedEvents, offGridOverrides };
    }

    return map;
  }, [
    continuousDays,
    classes,
    secondaryClasses,
    eventOverrides,
    isComparing,
    isSecondaryPriority,
    isBlockVisible,
    highBadge,
    lowBadge,
    subSection,
    section,
  ]);

  const hasAnyOffGridOverrides = useMemo(() => {
    return continuousDays.some(
      (d) => (continuousDayEventsMap[d.globalDayIndex]?.offGridOverrides.length || 0) > 0
    );
  }, [continuousDays, continuousDayEventsMap]);

  // Google Calendar style current time bar metrics
  const isClassHours = currentDhakaTime.totalMinutes >= 480 && currentDhakaTime.totalMinutes <= 1080;
  const currentTimeTopPercent = useMemo(() => {
    return getCurrentTimeTopPercent(currentDhakaTime.totalMinutes);
  }, [currentDhakaTime.totalMinutes]);

  // In-place expanded card content renderer (shows full unabbreviated course title, room, teacher & office details)
  const renderExpandedCardBody = ({
    item,
    targetBadge,
    isPrimaryTarget: _isPrimaryTarget,
    isBlockMode: _isBlockMode,
    override,
    dayLabel,
    isLiveNow,
  }: {
    item: RoutineClass;
    targetBadge?: string;
    isPrimaryTarget?: boolean;
    isBlockMode?: boolean;
    override?: ClassEventOverride;
    dayLabel: string;
    isLiveNow?: boolean;
  }) => {
    const isLab = item.type === 'Lab';
    const cleanCode = item.courseCode.split('(')[0].trim().toUpperCase();
    const fac = expandedFacultyDetails || (item.teacherCode ? getFacultyByCode(item.teacherCode) : null);

    const rawItemTitle = (item.courseTitle || '').trim();
    const cleanItemTitleCode = rawItemTitle.replace(/\s*lab\s*/i, '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const isItemTitleJustCode = !rawItemTitle ||
      rawItemTitle.toLowerCase() === 'unknown' ||
      cleanItemTitleCode === cleanCode.replace(/[^A-Za-z0-9]/g, '');
    const displayCourseTitle = isItemTitleJustCode
      ? (COURSE_CATALOG[cleanCode]?.name || item.courseTitle || cleanCode)
      : item.courseTitle;

    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex flex-col h-full min-h-0 space-y-2 text-left select-text"
      >
        {/* Top Header: Badge, Type & Close Button */}
        <div className="shrink-0 flex items-center justify-between gap-1 pb-1 border-b border-slate-200/70 dark:border-slate-800">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            {targetBadge && isComparing && (
              <span className="px-1.5 py-0.2 rounded font-mono text-[9.5px] font-bold bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200">
                {targetBadge}
              </span>
            )}
            {override ? (
              <span className={`px-1.5 py-0.2 rounded font-mono text-[9.5px] font-bold uppercase border ${
                override.type === 'online'
                  ? 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-300 border-sky-300/60 dark:border-sky-700/60'
                  : override.type === 'cancelled'
                  ? 'bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-300 border-rose-300/60 dark:border-rose-700/60'
                  : override.type === 'exam'
                  ? 'bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-300 border-blue-300/60 dark:border-blue-700/60'
                  : 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300 border-amber-300/60 dark:border-amber-700/60'
              }`}>
                {override.type === 'ct'
                  ? 'CT'
                  : override.type === 'quiz'
                  ? 'Quiz'
                  : override.type === 'online'
                  ? 'Online'
                  : override.type === 'exam'
                  ? (override.id.startsWith('final-') || override.title.toLowerCase().includes('final') ? 'Final Exam' : 'Midterm Exam')
                  : (override.type?.toUpperCase() || 'Event')}
              </span>
            ) : (
              <span className={`px-1.5 py-0.2 rounded font-mono text-[9.5px] font-bold ${
                isLab
                  ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
                  : 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-300'
              }`}>
                {isLab ? 'Lab' : 'Theory'}
              </span>
            )}
            {isFaculty ? (
              (() => {
                const secBadge = item.sectionId && item.sectionId !== 'Common'
                  ? (item.subSection && !item.sectionId.endsWith(item.subSection) ? `${item.sectionId}${item.subSection}` : item.sectionId)
                  : (item.batch && item.section ? `${item.batch}_${item.section}` : (item.batch && item.batch !== 'Batch' ? item.batch : null));
                if (!secBadge) return null;
                const targetSec = item.sectionId && item.sectionId !== 'Common'
                  ? item.sectionId
                  : (item.batch && item.section ? `${item.batch}_${item.section}` : item.batch?.replace(/([A-Za-z]+)[12]$/, '$1'));
                return (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedCard(null);
                      if (targetSec) onOpenSectionInfo?.(targetSec);
                    }}
                    title={`View ${secBadge}`}
                    className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded font-mono text-[9.5px] font-bold bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-300 border border-emerald-300/60 dark:border-emerald-700/60 hover:underline cursor-pointer"
                  >
                    <GraduationCap className="h-2.5 w-2.5 shrink-0 opacity-80" />
                    <span>{secBadge}</span>
                  </button>
                );
              })()
            ) : null}
            {(() => {
              const labBadge = getLabSubsectionBadge(item, section);
              if (!labBadge) return null;
              return (
                <span className="px-1.5 py-0.2 rounded font-mono text-[9.5px] font-bold bg-amber-400 text-amber-950 border border-amber-500/60 shadow-2xs">
                  {labBadge}
                </span>
              );
            })()}
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpandedCard(null);
            }}
            aria-label="Close"
            className="flex items-center justify-center h-5 w-5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Course Title & Code */}
        <div className="shrink-0">
          <h3 className="font-bold text-xs sm:text-[13px] text-slate-900 dark:text-white leading-snug">
            {displayCourseTitle}
          </h3>
          <div className="font-mono text-[10.5px] text-emerald-700 dark:text-emerald-400 font-semibold">
            {cleanCode}
          </div>
        </div>

        {/* Schedule & Room Info: Clean, concise 2 lines */}
        <div className="shrink-0 space-y-1 font-mono text-[10.5px] text-slate-700 dark:text-slate-300 bg-slate-100/75 dark:bg-slate-800/60 rounded-lg p-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Clock className="h-3 w-3 text-slate-400 shrink-0" />
            <span className="font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
              {formatTime12(item.startTime)} – {formatTime12(item.endTime)}
            </span>
            <span className="text-slate-400 shrink-0">•</span>
            <span className="truncate min-w-0 text-slate-500 dark:text-slate-400">{dayLabel}</span>
          </div>

          <div className="flex items-start gap-1.5 min-w-0">
            <MapPin className="h-3 w-3 mt-0.5 text-slate-400 shrink-0" />
            <span className="font-bold text-slate-900 dark:text-slate-100 break-words min-w-0">
              {(() => {
                if (!item.room) return 'TBA';
                const { prefix, number } = parseRoomParts(item.room);
                return prefix ? `${prefix} ${number}` : number;
              })()}
            </span>
          </div>
        </div>

        {/* Live indicator if active right now */}
        {isLiveNow && (
          <div className="shrink-0 flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-[10px] font-mono font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse shrink-0" />
            <span>Live now</span>
          </div>
        )}

        {/* Override Notice if present */}
        {override?.description && override.type !== 'regular' && (
          <div className={`min-h-0 flex-1 overflow-y-auto rounded-lg border p-2 text-[10.5px] font-sans leading-snug whitespace-pre-line ${
            override.type === 'cancelled'
              ? 'border-rose-300 dark:border-rose-800 bg-rose-50/90 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200'
              : override.type === 'exam'
              ? 'border-blue-300 dark:border-blue-800 bg-blue-50/90 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200'
              : 'border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/40 text-slate-700 dark:text-slate-300'
          }`}>
            {override.description}
          </div>
        )}

        {/* Footer info: For faculty view show student Section with Routine button; for student view show faculty info with Profile button */}
        {isFaculty ? (
          (() => {
            const secBadge = item.sectionId && item.sectionId !== 'Common'
              ? (item.subSection && !item.sectionId.endsWith(item.subSection) ? `${item.sectionId}${item.subSection}` : item.sectionId)
              : (item.batch && item.section ? `${item.batch}_${item.section}` : (item.batch && item.batch !== 'Batch' ? item.batch : null));
            if (!secBadge) return null;
            const targetSec = item.sectionId && item.sectionId !== 'Common'
              ? item.sectionId
              : (item.batch && item.section ? `${item.batch}_${item.section}` : item.batch?.replace(/([A-Za-z]+)[12]$/, '$1'));
            return (
              <div className="shrink-0 flex items-center justify-between gap-1.5 pt-1.5 border-t border-slate-200/80 dark:border-slate-800 text-[10.5px] font-mono">
                <div className="min-w-0 flex items-center gap-1.5 truncate">
                  <GraduationCap className="h-3 w-3 text-slate-400 shrink-0" />
                  <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                    {secBadge}
                  </span>
                </div>

                {onOpenSectionInfo && targetSec && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedCard(null);
                      onOpenSectionInfo(targetSec);
                    }}
                    className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] font-semibold text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors shrink-0 cursor-pointer"
                  >
                    <span>Routine</span>
                    <ArrowUpRight className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            );
          })()
        ) : item.teacherCode && (
          <div className="shrink-0 flex items-center justify-between gap-1.5 pt-1.5 border-t border-slate-200/80 dark:border-slate-800 text-[10.5px] font-mono">
            <div className="min-w-0 flex items-center gap-1 truncate">
              <User className="h-3 w-3 text-slate-400 shrink-0" />
              <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                {fac?.name || item.teacherName || item.teacherCode}
              </span>
              <span className="text-slate-400 shrink-0">({item.teacherCode})</span>
              {fac?.room && (
                <span className="text-emerald-700 dark:text-emerald-400 font-semibold truncate">
                  • {fac.room}
                </span>
              )}
            </div>

            {onOpenFacultyInfo && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setExpandedCard(null);
                  onOpenFacultyInfo(item.teacherCode, {
                    x: Math.round(rect.left + rect.width / 2),
                    y: Math.round(rect.top + rect.height / 2),
                  });
                }}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium text-slate-600 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors shrink-0 cursor-pointer"
              >
                <span>Profile</span>
                <ArrowUpRight className="h-2.5 w-2.5" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <section
      aria-labelledby="timetable-heading"
      className="w-full space-y-3 sm:space-y-4 transition-colors"
    >
      {/* Calendar Header & View Switcher (ONLY Week and Agenda) */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-2.5 print:hidden select-none">
        {/* Mobile Row 1 / Desktop Left: Month Title & (on mobile) View Switcher */}
        <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0 w-full sm:w-auto sm:flex-1">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white tracking-tight flex items-center gap-1 shrink-0">
              <span>{notionDateTitle}</span>
            </h2>

            {/* Desktop Navigation Controls: Hidden on phone (< 640px) */}
            <div
              className={`overflow-hidden transition-all duration-500 ease-out hidden sm:flex items-center gap-1.5 shrink-0 ${
                effectiveViewMode === 'matrix'
                  ? 'max-w-[500px] opacity-100'
                  : 'max-w-0 opacity-0 pointer-events-none'
              }`}
            >
              <div className="inline-flex items-center rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-950 p-0.5 shadow-2xs shrink-0">
                <button
                  type="button"
                  onClick={handlePrev}
                  title="Previous (or scroll left / ←)"
                  aria-label="Previous days"
                  className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-white dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleNext}
                  title="Next (or scroll right / →)"
                  aria-label="Next days"
                  className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-white dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Desktop Today button */}
              <button
                type="button"
                onClick={() => scrollToToday(true)}
                title="Jump to Today (or press T)"
                aria-label="Jump to Today"
                className="inline-flex items-center px-2 py-1 sm:px-2.5 sm:py-1 text-[11px] sm:text-xs font-medium rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 shadow-2xs transition-colors cursor-pointer active:scale-95 whitespace-nowrap"
              >
                Today
              </button>

              {/* Zoom Out / Zoom In desktop controls */}
              <div className="inline-flex items-center rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-950 p-0.5 shadow-2xs shrink-0">
                <button
                  type="button"
                  onClick={handleZoomOut}
                  title="Zoom Out to view more days / weeks (or press - / Ctrl+Scroll)"
                  aria-label="Zoom Out"
                  className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-white dark:hover:bg-slate-800 transition-colors cursor-pointer active:scale-95"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleZoomIn}
                  title="Zoom In (or press + / Ctrl+Scroll)"
                  aria-label="Zoom In"
                  className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-white dark:hover:bg-slate-800 transition-colors cursor-pointer active:scale-95"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Multi-week span indicator badge when zoomed out past 7 days */}
              {zoomDays > 7.5 && (
                <button
                  type="button"
                  onClick={handleZoomReset}
                  title="Click to reset to 1-Week view (or press 0)"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 hover:bg-emerald-500/20 transition-colors cursor-pointer select-none whitespace-nowrap active:scale-95"
                >
                  <span>{Math.round(zoomDays)}d</span>
                  <span className="opacity-70">({Math.round((zoomDays / 7) * 10) / 10}w)</span>
                </button>
              )}

              {/* Relative week badge when not on current week */}
              <div
                className={`overflow-hidden transition-all duration-500 ease-out hidden md:flex items-center ${
                  relativeWeekLabel && !isTodayVisible
                    ? 'max-w-[90px] opacity-100'
                    : 'max-w-0 opacity-0 pointer-events-none'
                }`}
              >
                <span className="inline-flex items-center text-[10px] font-mono font-medium text-slate-500 dark:text-slate-400 bg-slate-100/70 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-800/60 px-1.5 py-0.5 rounded-md select-none shrink-0 whitespace-nowrap">
                  {relativeWeekLabel}
                </span>
              </div>
            </div>

            {/* Desktop-only VersionBadge placement inline with title */}
            <div className="hidden sm:inline-flex items-center shrink-0 relative z-30">
              <VersionBadge
                routineVersion={cleanVersion}
                onVersionChange={onVersionChange}
              />
            </div>
          </div>

          {/* Mobile-only view switcher on Row 1 (Right) */}
          <div className="sm:hidden flex items-center shrink-0 w-[132px]">
            <div className="w-full inline-flex items-center justify-between gap-0.5 rounded-xl border border-slate-200 bg-slate-100/90 dark:border-slate-800 dark:bg-slate-950 p-0.5 shadow-2xs">
              <button
                type="button"
                onClick={() => setEffectiveViewMode('matrix')}
                aria-pressed={effectiveViewMode === 'matrix'}
                className={`flex-1 flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold transition-colors cursor-pointer min-h-[28px] ${
                  effectiveViewMode === 'matrix'
                    ? 'bg-white text-slate-900 shadow-xs border border-slate-200/80 dark:bg-slate-800 dark:text-white dark:border-slate-700 font-bold'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <LayoutGrid className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                <span>Week</span>
              </button>

              <button
                type="button"
                onClick={() => setEffectiveViewMode('agenda')}
                aria-pressed={effectiveViewMode === 'agenda'}
                className={`flex-1 flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold transition-colors cursor-pointer min-h-[28px] ${
                  effectiveViewMode === 'agenda'
                    ? 'bg-white text-slate-900 shadow-xs border border-slate-200/80 dark:bg-slate-800 dark:text-white dark:border-slate-700 font-bold'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <CalendarDays className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                <span>Day</span>
              </button>
            </div>
          </div>
        </div>

        {/* Mobile Row 2 / Desktop Center: Section/Faculty Indicator & (on mobile) Today button */}
        <div
          className={`flex items-center justify-between sm:justify-center gap-2 min-w-0 w-full sm:w-auto transition-all duration-500 ease-out ${
            effectiveViewMode === 'matrix' ? 'sm:translate-x-1.5' : 'sm:-translate-x-1.5'
          }`}
        >
          {/* Left info: VersionBadge + Routine name */}
          <div className="flex items-center gap-2 min-w-0 flex-1 truncate">
            {/* Mobile-only VersionBadge placement on Row 2 */}
            <div className="sm:hidden inline-flex items-center shrink-0 relative z-30">
              <VersionBadge
                routineVersion={cleanVersion}
                onVersionChange={onVersionChange}
              />
            </div>

            {isFaculty && faculty ? (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 max-w-[200px] sm:max-w-none transition-all duration-500 ease-out truncate">
                <span className="truncate">{faculty.name}</span>
                {onOpenFacultyInfo && (
                  <button
                    type="button"
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      onOpenFacultyInfo(faculty.code, {
                        x: Math.round(rect.left + rect.width / 2),
                        y: Math.round(rect.top + rect.height / 2),
                      });
                    }}
                    title={`View details & contact info for ${faculty.name}`}
                    aria-label={`View details for ${faculty.name}`}
                    className="inline-flex items-center justify-center p-0.5 rounded text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                  >
                    <Info className="h-3.5 w-3.5" />
                  </button>
                )}
              </span>
            ) : section ? (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-mono font-medium text-slate-500 dark:text-slate-400 max-w-[200px] sm:max-w-none transition-all duration-500 ease-out truncate">
                <span className="truncate">
                  {section.id}
                  {subSection && subSection !== 'all' ? ` (${section.sectionLetter}${subSection})` : ''}
                </span>
                {onOpenSectionInfo && (
                  <button
                    type="button"
                    onClick={() => onOpenSectionInfo(section.id)}
                    title={`Section ${section.id} info`}
                    aria-label={`Section ${section.id} info`}
                    className="inline-flex items-center justify-center p-0.5 rounded text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                  >
                    <Info className="h-3.5 w-3.5" />
                  </button>
                )}
              </span>
            ) : null}
          </div>

          {/* Mobile-only Today button directly below Week/Day switcher (matching 132px width) */}
          {effectiveViewMode === 'matrix' && (
            <div className="sm:hidden flex items-center shrink-0 w-[132px]">
              <button
                type="button"
                onClick={() => scrollToToday(true)}
                title="Jump to Today"
                aria-label="Jump to Today"
                className="w-full inline-flex items-center justify-center py-1 text-xs font-semibold rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-100/90 dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 shadow-2xs transition-colors cursor-pointer active:scale-95 min-h-[28px]"
              >
                Today
              </button>
            </div>
          )}
        </div>

        {/* Desktop-only: View switcher on the right */}
        <div className="hidden sm:flex items-center justify-end shrink-0 sm:flex-1">
          <div className="inline-flex items-center gap-0.5 rounded-xl border border-slate-200 bg-slate-100/90 dark:border-slate-800 dark:bg-slate-950 p-0.5 shadow-2xs">
            {/* Week View */}
            <button
              type="button"
              onClick={() => setEffectiveViewMode('matrix')}
              aria-pressed={effectiveViewMode === 'matrix'}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer min-h-[32px] ${
                effectiveViewMode === 'matrix'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200/80 dark:bg-slate-800 dark:text-white dark:border-slate-700 font-bold'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Week</span>
            </button>

            {/* Day View */}
            <button
              type="button"
              onClick={() => setEffectiveViewMode('agenda')}
              aria-pressed={effectiveViewMode === 'agenda'}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer min-h-[32px] ${
                effectiveViewMode === 'agenda'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200/80 dark:bg-slate-800 dark:text-white dark:border-slate-700 font-bold'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Day</span>
            </button>
          </div>
        </div>
      </div>

      {/* Informative notice if faculty member has 0 classes scheduled in active routine */}
      {isFaculty && classes.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-900/60 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
            <Info className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>
              No classes for <strong>{faculty?.code || activeTarget?.faculty.code}</strong> in <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">{cleanVersion}</span>.
            </span>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* 1. Zoomable Google Calendar Timeline Grid (1 Day to 6 Days Full Week) */}
      {/* ============================================================== */}
      <div className={effectiveViewMode === 'matrix' ? 'block' : 'hidden print:block'}>

        {/* Sticky Date Header Row: GPU-composited track stays pinned directly beneath Navbar on vertical scroll */}
        <div
          data-sticky-date-row="true"
          className={`calendar-header-bar sticky z-[35] mt-1 sm:mt-2 bg-slate-50 dark:bg-[#080d1a] print:static print:bg-transparent ${
            isDragging ? 'is-dragging cursor-grabbing select-none' : 'cursor-grab'
          }`}
          style={{
            top: 'var(--navbar-height, 53px)',
            containerType: 'inline-size',
          }}
        >
          <div className="flex w-full select-none">
            {/* ROW 1: HEADER - Col 1 is UTC+6 Timezone Label (Top Corner) */}
            <div
              className="shrink-0 relative z-20 flex items-center justify-center p-1 bg-slate-50 dark:bg-[#080d1a] border-b border-r border-slate-200 dark:border-slate-800 shadow-[2px_0_4px_-1px_rgba(0,0,0,0.06)] dark:shadow-[2px_0_4px_-1px_rgba(0,0,0,0.3)]"
              style={{ width: 'var(--col-time)' }}
            >
              <span className="text-[9px] sm:text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                UTC+6
              </span>
            </div>

            {/* ROW 1: HEADER - Clipped viewport translating GPU track horizontally */}
            <div
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUpOrCancel}
              onPointerCancel={handlePointerUpOrCancel}
              onClickCapture={handleClickCapture}
              onTouchStart={handleHeaderTouchStart}
              onTouchMove={handleHeaderTouchMove}
              onTouchEnd={handleHeaderTouchEnd}
              onTouchCancel={handleHeaderTouchEnd}
              className="flex-1 min-w-0 overflow-hidden print:overflow-visible"
              style={{ touchAction: 'pan-y' }}
            >
              <div
                ref={headerTrackRef}
                className="grid will-change-transform print:!transform-none"
                style={{
                  gridTemplateColumns: `repeat(${continuousDays.length}, calc((100cqw - var(--col-time)) / ${zoomDays}))`,
                  gridTemplateRows: 'auto',
                  width: `calc(${continuousDays.length} * ((100cqw - var(--col-time)) / ${zoomDays}))`,
                }}
              >
                {continuousDays.map((d, vIdx) => {
                  const isToday = d.isToday;
                  const isFriday = d.isFriday;
                  const isWeekStart = d.isWeekStart;
                  const holiday = getDepartmentHoliday(d.isoDate);

                  return (
                    <div
                      key={`hdr-${d.globalDayIndex}-${d.dayKey}-${d.formattedDate}`}
                      id={`matrix-col-${d.weekOffset}-${d.dayKey}`}
                      className={`relative z-10 flex flex-col items-center justify-center py-1.5 px-1 text-center border-b ${
                        isToday
                          ? 'bg-emerald-500/[0.04] dark:bg-emerald-500/[0.07] border-b-emerald-500/40 dark:border-b-emerald-500/40'
                          : holiday
                          ? 'bg-amber-500/[0.03] dark:bg-amber-500/[0.05] border-b-amber-500/30 dark:border-b-amber-500/30'
                          : 'bg-slate-50 dark:bg-[#080d1a] border-b-slate-200 dark:border-b-slate-800'
                      } ${
                        isWeekStart
                          ? 'border-l-2 border-l-slate-300 dark:border-l-slate-700'
                          : 'border-l border-l-slate-200 dark:border-l-slate-800'
                      }`}
                      style={{
                        gridColumn: vIdx + 1,
                        gridRow: 1,
                      }}
                    >
                      <div className="flex items-center justify-center gap-1 min-w-0">
                        <span
                          className={`text-[10.5px] sm:text-[11px] font-semibold uppercase tracking-wider truncate ${
                            isToday
                              ? 'text-emerald-600 dark:text-emerald-400 font-bold'
                              : holiday
                              ? 'text-amber-600 dark:text-amber-400 font-bold'
                              : isFriday
                              ? 'text-slate-400 dark:text-slate-500'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {zoomDays <= 1.5 ? d.dayLabel : d.dayShort}
                        </span>
                        {d.dayNumber === '1' && (
                          <span className="hidden sm:inline text-[9px] font-mono font-bold text-emerald-600 dark:text-emerald-400">
                            {d.monthShort}
                          </span>
                        )}
                      </div>
                      <span
                        className={`mt-0.5 inline-flex items-center justify-center font-bold text-xs sm:text-sm h-7 w-7 rounded-full ${
                          isToday
                            ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-white shadow-xs ring-2 ring-emerald-500/25 dark:ring-emerald-400/30'
                            : holiday
                            ? 'bg-amber-100 text-amber-850 dark:bg-amber-950/60 dark:text-amber-300 ring-1 ring-amber-500/40 font-bold'
                            : isFriday
                            ? 'text-slate-400 dark:text-slate-500 hover:bg-slate-200/50 dark:hover:bg-slate-800/40'
                            : 'text-slate-800 dark:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        {d.dayNumber}
                      </span>

                      {/* All-Day / Holiday Pill under day number */}
                      {holiday ? (
                        <span
                          title={`${holiday.name} - University Closed`}
                          className="mt-1 inline-flex items-center justify-center px-1.5 py-0.5 rounded text-[8px] sm:text-[9px] font-mono font-bold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/35 truncate max-w-full leading-none select-none shadow-2xs"
                        >
                          {holiday.name}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Timetable Grid Container: Sideways scrollable + Draggable scrollbar + Pinch to zoom */}
        <div
          ref={matrixScrollRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUpOrCancel}
          onPointerCancel={handlePointerUpOrCancel}
          onClickCapture={handleClickCapture}
          className={`calendar-matrix-scroll pb-2 print:overflow-visible print:pb-0 ${
            isDragging
              ? 'is-dragging cursor-grabbing select-none'
              : 'cursor-grab'
          }`}
          style={{
            containerType: 'inline-size',
            scrollPaddingLeft: 'var(--col-time, 38px)',
          }}
        >
          <div
            className="timeline-grid-layout relative print:min-w-0"
            style={{
              gridTemplateColumns: `var(--col-time) repeat(${continuousDays.length}, calc((100cqw - var(--col-time)) / ${zoomDays}))`,
              gridTemplateRows: hasAnyOffGridOverrides ? '600px auto' : '600px',
              width: `calc(var(--col-time) + ${continuousDays.length} * ((100cqw - var(--col-time)) / ${zoomDays}))`,
            }}
          >
            {/* ROW 1: TIMELINE - TIME Y-AXIS LABELS (Col 1 - Topest Element Above Scrolling Cards) */}
            <div
              className="sticky left-0 z-30 relative h-[600px] bg-slate-50 dark:bg-[#080d1a] border-r border-slate-200/80 dark:border-slate-800/80 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.08)] dark:shadow-[2px_0_6px_-2px_rgba(0,0,0,0.4)]"
              style={{ gridColumn: 1, gridRow: 1 }}
            >
              {HOURLY_MARKS.map((mark, mIdx) => {
                const isFirst = mIdx === 0;
                const isLast = mIdx === HOURLY_MARKS.length - 1;

                return (
                  <div
                    key={`time-lbl-${mark.hour}`}
                    className={`absolute right-0 pr-1 sm:pr-2 select-none pointer-events-none ${
                      isFirst
                        ? 'top-1 translate-y-0'
                        : isLast
                        ? hasAnyOffGridOverrides
                          ? 'bottom-0.5 translate-y-0'
                          : '-bottom-1 translate-y-0'
                        : '-translate-y-1/2'
                    }`}
                    style={isFirst || isLast ? undefined : { top: `${mark.topPercent}%` }}
                  >
                    <span className="text-[9px] sm:text-[11px] font-mono font-medium text-slate-400 dark:text-slate-500 whitespace-nowrap">
                      {mark.label}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* ROW 1: DAY TIMELINE COLUMNS (Cols 2 to continuousDays.length + 1) */}
            {continuousDays.map((d, vIdx) => {
              const isToday = d.isToday;
              const isFriday = d.isFriday;
              const isWeekStart = d.isWeekStart;
              const holiday = getDepartmentHoliday(d.isoDate);
              const dayData = continuousDayEventsMap[d.globalDayIndex] || {
                positionedEvents: [],
                offGridOverrides: [],
              };
              const positionedEvents = dayData.positionedEvents;
              const dayOffGridOverrides = dayData.offGridOverrides;

              const isAnyCardExpandedInDay = !!expandedCard && !expandedCard.cardKey.startsWith('offgrid-') && expandedCard.cardKey.includes(`-${d.globalDayIndex}-`);

              return (
                <div
                  key={`timeline-${d.globalDayIndex}-${d.dayKey}-${d.formattedDate}`}
                  data-day-column="true"
                  className={`relative h-[600px] timeline-hour-grid ${isAnyCardExpandedInDay ? 'z-40' : 'z-10'} ${
                    isWeekStart
                      ? 'border-l-2 border-l-slate-300 dark:border-l-slate-700'
                      : 'border-l border-slate-200 dark:border-slate-800/80'
                  } ${isToday ? 'bg-emerald-500/[0.015] dark:bg-emerald-500/[0.025]' : ''} ${
                    isFriday ? 'bg-slate-100/30 dark:bg-slate-900/20' : ''
                  } ${holiday ? 'bg-amber-500/[0.015] dark:bg-amber-500/[0.025]' : ''}`}
                  style={{
                    gridColumn: vIdx + 2,
                    gridRow: 1,
                  }}
                >
                  {/* Floating Event Blocks (Google Calendar Style) + Shared Free Time Highlights */}
                  <div className="absolute inset-0">
                    {/* Subtle holiday watermark for holidays without scheduled overrides */}
                    {holiday && positionedEvents.length === 0 && dayOffGridOverrides.length === 0 && (
                      <div className="absolute top-4 inset-x-1 text-center pointer-events-none select-none z-0">
                        <span className="text-[9px] font-mono font-bold text-amber-600/40 dark:text-amber-400/30 uppercase tracking-wider">
                          {holiday.name}
                        </span>
                      </div>
                    )}

                    {/* Midterm / Final Exam Week subtle indicator when no exam is scheduled for this section today */}
                    {!holiday && !d.isFriday && (isMidtermExamPeriod(d.isoDate) || isFinalExamPeriod(d.isoDate)) && positionedEvents.length === 0 && dayOffGridOverrides.length === 0 && (
                      <div className="absolute top-4 inset-x-1 text-center pointer-events-none select-none z-0">
                        <span className="text-[9px] font-mono font-bold text-blue-600/50 dark:text-blue-400/40 uppercase tracking-wider block">
                          No Exam Today
                        </span>
                        <span className="text-[8px] font-mono text-blue-500/40 dark:text-blue-400/30">
                          {isFinalExamPeriod(d.isoDate) ? 'Final Week' : 'Midterm Week'}
                        </span>
                      </div>
                    )}

                    {/* Shared Free Time Highlights - only rendered when there are active classes on this day */}
                    {compareState?.active && compareState.showFreeTimeHighlight && positionedEvents.length > 0 && !d.isFriday && !getDepartmentHoliday(d.isoDate) && (sharedFreeSlotsMap?.[d.dayKey as DayOfWeek] || []).map((fs, fIdx) => {
                      const { topPercent, heightPercent } = getTimelinePercentForInterval(fs.startMinutes, fs.endMinutes);
                      const durationHours = Math.round((fs.durationMinutes / 60) * 10) / 10;

                      return (
                        <div
                          key={`free-${d.globalDayIndex}-${fIdx}`}
                          title={`Shared Free Time: ${fs.formattedRange} (${durationHours}h)`}
                          className="absolute rounded-lg border border-emerald-700/20 bg-emerald-600 dark:border-emerald-500/30 dark:bg-emerald-600 z-0 flex items-center justify-center p-1 pointer-events-auto cursor-default transition-all shadow-xs"
                          style={{
                            top: `calc(${topPercent}% + 2px)`,
                            height: `calc(${heightPercent}% - 4px)`,
                            left: '2px',
                            right: '2px',
                          }}
                        >
                          <span className="font-mono font-bold text-[9.5px] sm:text-[10px] text-white tracking-tight select-none">
                            {durationHours}h free
                          </span>
                        </div>
                      );
                    })}

                    {positionedEvents.map((pe) => {
                      const c = pe.event;
                      const cleanCode = c.courseCode.split('(')[0].trim();
                      const durationMins = pe.endMinutes - pe.startMinutes;

                      // 1. Render Block Mode (Low-Priority Background Routine in Compare Mode)
                      if (pe.isBlockMode) {
                        const blockStyle = pe.isPrimaryTarget
                          ? 'border border-emerald-500/65 bg-emerald-100/80 text-emerald-950 hover:border-emerald-600 dark:border-emerald-600/75 dark:bg-emerald-900/50 dark:text-emerald-100 dark:hover:border-emerald-500'
                          : 'border border-dashed border-emerald-500/45 bg-emerald-500/[0.05] text-emerald-800/90 hover:border-emerald-500/75 dark:border-emerald-500/35 dark:bg-emerald-500/[0.05] dark:text-emerald-300/85 dark:hover:border-emerald-400/60';

                        const badgeStyle = pe.isPrimaryTarget
                          ? 'border border-emerald-500/50 bg-emerald-200/80 text-emerald-950 dark:bg-emerald-800/70 dark:border-emerald-600/80 dark:text-emerald-100'
                          : 'border border-emerald-500/35 bg-emerald-500/10 text-emerald-900 dark:border-emerald-500/35 dark:bg-emerald-500/10 dark:text-emerald-300';

                        const isBlockLiveNow =
                          isToday &&
                          currentDhakaTime.totalMinutes >= pe.startMinutes &&
                          currentDhakaTime.totalMinutes < pe.endMinutes;

                        const blockLineTopPercent = isBlockLiveNow
                          ? Math.max(
                              0,
                              Math.min(
                                100,
                                ((currentDhakaTime.totalMinutes - pe.startMinutes) /
                                  (pe.endMinutes - pe.startMinutes)) *
                                  100
                              )
                            )
                          : 0;

                        const blockLineTopOffsetPx = (2 - 4 * (blockLineTopPercent / 100)).toFixed(1);
                        const cardKey = `block-${d.globalDayIndex}-${c.id}`;
                        const isCardExpanded = expandedCard?.cardKey === cardKey;
                        const dayLabel = `${d.dayLabel || d.dayShort}, ${d.monthShort} ${d.dayNumber}`;
                        return (
                          <div
                            key={cardKey}
                            data-expanded-card={isCardExpanded ? 'true' : undefined}
                            title={!isCardExpanded ? `Tap to view full info: ${pe.targetBadge} - ${c.courseCode} (${pe.formattedRange}) in ${c.room}` : undefined}
                            onClick={(e) => {
                              if (hasDraggedRef.current || dragJustEndedRef.current) return;
                              e.stopPropagation();
                              if (isCardExpanded) {
                                setExpandedCard(null);
                              } else {
                                const expansionStyle = getCardExpansionStyle(e.currentTarget);
                                setExpandedCard({
                                  cardKey,
                                  classItem: c,
                                  isBlockMode: true,
                                  targetBadge: pe.targetBadge,
                                  isPrimaryTarget: pe.isPrimaryTarget,
                                  dayLabel,
                                  style: expansionStyle,
                                });
                              }
                            }}
                            className={`absolute select-none ${
                              isCardExpanded
                                ? 'transition-all duration-200 ease-out'
                                : 'transition-shadow duration-150'
                            } ${
                              isCardExpanded
                                ? 'z-[60] rounded-xl shadow-xl p-2.5 sm:p-3 ring-1 ring-emerald-500/30 cursor-default bg-white text-slate-900 border border-slate-200 dark:bg-slate-900 dark:text-slate-100 dark:border-slate-800 overflow-y-auto'
                                : `rounded-lg overflow-hidden flex flex-col justify-between p-1 sm:p-1.5 z-20 shadow-2xs opacity-85 hover:opacity-100 cursor-pointer hover:shadow-md hover:scale-[1.01] ${blockStyle}`
                            }`}
                            style={
                              isCardExpanded && expandedCard?.style
                                ? {
                                    top: `${expandedCard.style.top}px`,
                                    left: `${expandedCard.style.left}px`,
                                    width: `${expandedCard.style.width}px`,
                                    height: `${expandedCard.style.height}px`,
                                    maxHeight: '360px',
                                  }
                                : {
                                    top: `calc(${pe.topPercent}% + 2px)`,
                                    height: `calc(${pe.heightPercent}% - 4px)`,
                                    left: `calc(${pe.leftPercent}% + 2px)`,
                                    width: `calc(${pe.widthPercent}% - 4px)`,
                                  }
                            }
                          >
                            {isCardExpanded ? (
                              renderExpandedCardBody({
                                item: c,
                                targetBadge: pe.targetBadge,
                                isPrimaryTarget: pe.isPrimaryTarget,
                                isBlockMode: true,
                                dayLabel,
                                isLiveNow: isBlockLiveNow,
                              })
                            ) : (
                              <>
                                {/* Current Time Indicator line inside block mode card (above card bg, below text) */}
                                {isBlockLiveNow && (
                                  <div
                                    className="absolute left-0 right-0 h-[2px] bg-red-500 dark:bg-red-500 pointer-events-none z-0 -translate-y-1/2 shadow-xs"
                                    style={{
                                      top: `calc(${blockLineTopPercent}% - ${blockLineTopOffsetPx}px)`,
                                    }}
                                  />
                                )}
                                <div className="space-y-0.5 min-w-0 relative z-10">
                                  <div className="flex items-center gap-0.5 flex-wrap">
                                    <span className={`font-mono font-bold text-[8.5px] px-1 py-0.2 rounded shrink-0 leading-none ${badgeStyle}`}>
                                      {pe.targetBadge}
                                    </span>
                                    {(() => {
                                      const labBadge = getLabSubsectionBadge(c, section);
                                      if (!labBadge) return null;
                                      return (
                                        <span className="font-mono font-bold text-[8.5px] px-1 py-0.2 rounded shrink-0 leading-none bg-amber-400 text-amber-950 border border-amber-500/60 shadow-2xs">
                                          {labBadge}
                                        </span>
                                      );
                                    })()}
                                  </div>
                                  <div className="font-ui font-semibold text-[10.5px] sm:text-[11.5px] leading-[1.25] break-normal overflow-hidden line-clamp-2 opacity-90">
                                    <span>{getCourseShortTitle(cleanCode, c.courseTitle, c.type === 'Lab')}</span>
                                  </div>
                                </div>
                                <div className={`mt-auto pt-0.5 border-t flex items-center justify-between gap-1 leading-none opacity-90 relative z-10 min-w-0 ${pe.isPrimaryTarget ? 'border-emerald-400/50 dark:border-emerald-700/70 text-emerald-900 dark:text-emerald-200' : 'border-emerald-500/20 dark:border-emerald-500/20 text-emerald-800/85 dark:text-emerald-300/80'}`}>
                                  {(() => {
                                    const { prefix: roomPrefix, number: roomNumber } = parseRoomParts(c.room);
                                    return (
                                      <div className="flex flex-wrap items-baseline gap-x-1 font-ui leading-none min-w-0">
                                        {roomPrefix && zoomDays <= 11 && (
                                          <span className="text-[9px] sm:text-[9.5px] font-normal opacity-70 tracking-tight shrink-0 select-none">
                                            {roomPrefix}
                                          </span>
                                        )}
                                        <span className="text-[10px] sm:text-[10.5px] font-normal tracking-tight truncate max-w-full" title={c.room}>
                                          {roomNumber}
                                        </span>
                                      </div>
                                    );
                                  })()}
                                  {c.teacherCode && (
                                    <span className="hidden sm:inline-block font-mono font-normal opacity-75 shrink-0 text-[9px]">{c.teacherCode}</span>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        );
                      }

                      // 1.5. Render On-Grid Event Override Card (e.g. Daytime Quiz, Makeup, CT)
                      if (pe.override) {
                        const ev = pe.override;
                        const isOnline = ev.type === 'online';
                        const isExam = ev.type === 'exam';
                        const isFinalExam = isExam && (ev.id.startsWith('final-') || ev.title.toLowerCase().includes('final'));
                        const badgeLabel = ev.type === 'ct' ? 'CT' : isOnline ? 'ONLINE' : isExam ? (isFinalExam ? 'FINAL' : 'MIDTERM') : (ev.type?.toUpperCase() || 'QUIZ');

                        const isOverrideLiveNow =
                          isToday &&
                          currentDhakaTime.totalMinutes >= pe.startMinutes &&
                          currentDhakaTime.totalMinutes < pe.endMinutes;

                        const overrideLineTopPercent = isOverrideLiveNow
                          ? Math.max(
                              0,
                              Math.min(
                                100,
                                ((currentDhakaTime.totalMinutes - pe.startMinutes) /
                                  (pe.endMinutes - pe.startMinutes)) *
                                  100
                              )
                            )
                          : 0;

                        const overrideLineTopOffsetPx = (2 - 4 * (overrideLineTopPercent / 100)).toFixed(1);

                        const overrideCardTheme = isComparing
                          ? 'border border-emerald-500/65 bg-emerald-100/80 text-emerald-950 hover:border-emerald-600 dark:border-emerald-600/75 dark:bg-emerald-900/50 dark:text-emerald-100 dark:hover:border-emerald-500 shadow-2xs'
                          : isExam
                          ? 'bg-blue-600 hover:bg-blue-500 text-white dark:bg-blue-600 dark:hover:bg-blue-500 dark:text-white border border-blue-700/20 dark:border-blue-500/30 shadow-xs'
                          : isOnline
                          ? 'bg-sky-600 hover:bg-sky-500 text-white dark:bg-sky-600 dark:hover:bg-sky-500 dark:text-white border border-sky-700/25 dark:border-sky-500/30 shadow-xs'
                          : 'bg-emerald-600 hover:bg-emerald-500 text-white dark:bg-emerald-600 dark:hover:bg-emerald-500 dark:text-white border border-emerald-700/20 dark:border-emerald-500/30 shadow-xs';

                        const badgeClass = isOnline
                          ? 'bg-sky-400 text-sky-950 border border-sky-500/60'
                          : 'bg-amber-400 text-amber-950 border border-amber-500/60';

                        const cardKey = `override-${d.globalDayIndex}-${ev.id}`;
                        const isCardExpanded = expandedCard?.cardKey === cardKey;
                        const dayLabel = `${d.dayLabel || d.dayShort}, ${d.monthShort} ${d.dayNumber}`;
                        return (
                          <div
                            key={cardKey}
                            data-expanded-card={isCardExpanded ? 'true' : undefined}
                            onClick={(e) => {
                              if (hasDraggedRef.current || dragJustEndedRef.current) return;
                              if ((e.target as HTMLElement).closest('button')) return;
                              e.stopPropagation();
                              if (isCardExpanded) {
                                setExpandedCard(null);
                              } else {
                                const expansionStyle = getCardExpansionStyle(e.currentTarget, !!ev.description);
                                setExpandedCard({
                                  cardKey,
                                  classItem: {
                                    ...c,
                                    courseTitle: ev.title ? `${ev.courseCode} - ${ev.title}` : c.courseTitle,
                                    room: ev.room || c.room,
                                  },
                                  isBlockMode: false,
                                  targetBadge: pe.targetBadge,
                                  isPrimaryTarget: pe.isPrimaryTarget,
                                  dayLabel,
                                  override: ev,
                                  style: expansionStyle,
                                });
                              }
                            }}
                            className={`absolute select-none ${
                              isCardExpanded
                                ? 'transition-all duration-200 ease-out'
                                : 'transition-shadow duration-150'
                            } ${
                              isCardExpanded
                                ? `z-[60] rounded-xl shadow-xl p-2.5 sm:p-3 ring-1 ${isOnline ? 'ring-sky-500/30' : isExam ? 'ring-blue-500/30' : 'ring-emerald-500/30'} cursor-default bg-white text-slate-900 border border-slate-200 dark:bg-slate-900 dark:text-slate-100 dark:border-slate-800 overflow-hidden`
                                : `rounded-lg overflow-hidden flex flex-col justify-between p-1 sm:p-1.5 cursor-pointer group z-20 hover:z-25 hover:shadow-md ${overrideCardTheme}`
                            }`}
                            style={
                              isCardExpanded && expandedCard?.style
                                ? {
                                    top: `${expandedCard.style.top}px`,
                                    left: `${expandedCard.style.left}px`,
                                    width: `${expandedCard.style.width}px`,
                                    height: `${expandedCard.style.height}px`,
                                    maxHeight: '420px',
                                  }
                                : {
                                    top: `calc(${pe.topPercent}% + 2px)`,
                                    height: `calc(${pe.heightPercent}% - 4px)`,
                                    left: `calc(${pe.leftPercent}% + 2px)`,
                                    width: `calc(${pe.widthPercent}% - 4px)`,
                                  }
                            }
                          >
                            {isCardExpanded ? (
                              renderExpandedCardBody({
                                item: {
                                  ...c,
                                  courseTitle: ev.title ? `${ev.courseCode} - ${ev.title}` : c.courseTitle,
                                  room: ev.room || c.room,
                                },
                                override: ev,
                                targetBadge: pe.targetBadge,
                                isPrimaryTarget: pe.isPrimaryTarget,
                                dayLabel,
                                isLiveNow: isOverrideLiveNow,
                              })
                            ) : (
                              <>
                                {/* Live progress indicator line */}
                                {isOverrideLiveNow && (
                                  <div
                                    className="absolute left-0 right-0 h-[2px] bg-red-500 dark:bg-red-500 pointer-events-none z-0 -translate-y-1/2 shadow-xs"
                                    style={{
                                      top: `calc(${overrideLineTopPercent}% - ${overrideLineTopOffsetPx}px)`,
                                    }}
                                  />
                                )}

                                <div className="space-y-0.5 min-w-0 relative z-10">
                                  {/* Micro-badge row */}
                                  <div className="flex items-center gap-0.5 flex-wrap">
                                    {isComparing && pe.targetBadge && (
                                      <span className="text-[8.5px] font-mono font-bold px-1 py-0.2 rounded shrink-0 leading-none border border-emerald-500/50 bg-emerald-200/80 text-emerald-950 dark:bg-emerald-800/70 dark:border-emerald-600/80 dark:text-emerald-100">
                                        {pe.targetBadge}
                                      </span>
                                    )}
                                    <span className={`text-[8.5px] font-mono font-bold uppercase px-1 py-0.2 rounded shrink-0 leading-none shadow-2xs ${badgeClass}`}>
                                      {badgeLabel}
                                    </span>
                                  </div>

                                  {/* Course Title */}
                                  <div className="font-ui font-semibold tracking-tight text-[11px] sm:text-xs leading-[1.25] break-normal overflow-hidden line-clamp-2">
                                    <span>{getCourseShortTitle(cleanCode, c.courseTitle, c.type === 'Lab')}</span>
                                  </div>

                                  {ev.title && !ev.title.toLowerCase().includes(ev.type?.toLowerCase() || '') && (
                                    <div className="font-ui text-[9.5px] font-medium leading-tight break-normal opacity-90 line-clamp-1">
                                      {ev.title}
                                    </div>
                                  )}
                                </div>

                                {/* Bottom Row: Room Number & Teacher Button */}
                                <div className={`mt-auto pt-0.5 border-t flex items-center justify-between gap-1 leading-none min-w-0 relative z-10 ${isComparing ? 'border-emerald-400/50 dark:border-emerald-700/70 text-emerald-900 dark:text-emerald-200' : 'border-white/15 text-white'}`}>
                                  {(() => {
                                    const { prefix: roomPrefix, number: roomNumber } = parseRoomParts(ev.room || c.room);
                                    return (
                                      <div className="flex flex-wrap items-baseline gap-x-1 font-ui leading-none min-w-0">
                                        {roomPrefix && zoomDays <= 11 && (
                                          <span className="text-[9px] sm:text-[9.5px] font-normal opacity-70 tracking-tight shrink-0 select-none">
                                            {roomPrefix}
                                          </span>
                                        )}
                                        <span className="text-[10px] sm:text-[10.5px] font-normal tracking-tight truncate max-w-full" title={ev.room || c.room}>
                                          {roomNumber}
                                        </span>
                                      </div>
                                    );
                                  })()}
                                  {c.teacherCode && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        onOpenFacultyInfo?.(c.teacherCode, {
                                          x: Math.round(rect.left + rect.width / 2),
                                          y: Math.round(rect.top + rect.height / 2),
                                        });
                                      }}
                                      title={`Click to view info for ${c.teacherCode}`}
                                      className={`hidden sm:inline-block shrink-0 max-w-[76px] truncate rounded-md px-1.5 py-0.5 font-ui font-medium text-[9px] sm:text-[9.5px] leading-none border transition-all cursor-pointer active:scale-95 ${
                                        isComparing
                                          ? 'bg-emerald-900/10 hover:bg-emerald-900/20 text-emerald-950 border-emerald-700/25 dark:bg-emerald-800/60 dark:hover:bg-emerald-700/70 dark:text-emerald-100 dark:border-emerald-600/70 shadow-2xs'
                                          : 'bg-white/15 hover:bg-white/25 text-white/95 hover:text-white border-white/20 hover:border-white/30'
                                      }`}
                                    >
                                      {c.teacherCode}
                                    </button>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        );
                      }

                      // 2. Render Full Info Card (High-Priority Active Routine)
                      const isLab = c.type === 'Lab';
                      const shortTitle = getCourseShortTitle(cleanCode, c.courseTitle, isLab);
                      const labSubBadge = getLabSubsectionBadge(c, section);

                      // Determine card theme:
                      // If comparing, BOTH sections are washed out with in-theme dark/muted neutral distinctions; only Free Time is solid primary emerald!
                      // When not comparing, uses the full solid emerald Google Calendar theme.
                      let cardTheme =
                        'bg-emerald-600 hover:bg-emerald-500 text-white dark:bg-emerald-600 dark:hover:bg-emerald-500 dark:text-white border border-emerald-700/20 dark:border-emerald-500/30 shadow-xs';
                      let buttonBadgeClass =
                        'bg-white/15 hover:bg-white/25 text-white/95 border-white/20 hover:border-white/30 backdrop-blur-xs';

                      if (isComparing) {
                        if (pe.isPrimaryTarget) {
                          // Primary Target: Clear solid-bordered tonal emerald
                          cardTheme =
                            'border border-emerald-500/65 bg-emerald-100/80 text-emerald-950 hover:border-emerald-600 dark:border-emerald-600/75 dark:bg-emerald-900/50 dark:text-emerald-100 dark:hover:border-emerald-500 shadow-2xs';
                          buttonBadgeClass =
                            'bg-emerald-900/10 hover:bg-emerald-900/20 text-emerald-950 border-emerald-700/25 dark:bg-emerald-800/60 dark:hover:bg-emerald-700/70 dark:text-emerald-100 dark:border-emerald-600/70 shadow-2xs';
                        } else {
                          // Secondary Target: Faint dashed translucent emerald
                          cardTheme =
                            'border border-dashed border-emerald-500/45 bg-emerald-500/[0.05] text-emerald-800/90 hover:border-emerald-500/75 dark:border-emerald-500/35 dark:bg-emerald-500/[0.05] dark:text-emerald-300/85 dark:hover:border-emerald-400/60 shadow-2xs';
                          buttonBadgeClass =
                            'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-900 border-emerald-500/30 dark:bg-emerald-500/10 dark:hover:bg-emerald-500/20 dark:text-emerald-200 dark:border-emerald-500/30 shadow-2xs';
                        }
                      }

                      const isLiveNow =
                        isToday &&
                        currentDhakaTime.totalMinutes >= pe.startMinutes &&
                        currentDhakaTime.totalMinutes < pe.endMinutes;



                      const cardLineTopPercent = isLiveNow
                        ? Math.max(
                            0,
                            Math.min(
                              100,
                              ((currentDhakaTime.totalMinutes - pe.startMinutes) /
                                (pe.endMinutes - pe.startMinutes)) *
                                100
                            )
                          )
                        : 0;

                      const cardLineTopOffsetPx = (2 - 4 * (cardLineTopPercent / 100)).toFixed(1);

                      const cardKey = `class-${d.globalDayIndex}-${c.id}`;
                      const isCardExpanded = expandedCard?.cardKey === cardKey;
                      const dayLabel = `${d.dayLabel || d.dayShort}, ${d.monthShort} ${d.dayNumber}`;

                      const cardOverride = eventOverrides.find((ev) => {
                        if (ev.status === 'CANCELLED') return false;
                        if (ev.date) {
                          const matchesIso = d.isoDate && ev.date.trim() === d.isoDate.trim();
                          const dayNum = String(parseInt(ev.date.split('-')[2] || '0', 10));
                          const matchesDayNum = d.dayNumber === dayNum && (!ev.dayOfWeek || d.dayKey === ev.dayOfWeek);
                          if (!matchesIso && !matchesDayNum) return false;
                        } else if (ev.dayOfWeek && ev.dayOfWeek !== d.dayKey) {
                          return false;
                        }
                        const cClean = (cleanCode || c.courseCode || '').split('(')[0].trim().toUpperCase();
                        const evClean = (ev.courseCode || '').split('(')[0].trim().toUpperCase();
                        if (cClean !== evClean) return false;
                        if (ev.startTime && c.startTime && ev.startTime !== c.startTime) return false;
                        if (ev.type !== 'exam') {
                          const evSub = extractSubSectionId(ev, section?.sectionLetter);
                          const cSub = c.subSection || extractSubSectionId(c, section?.sectionLetter);
                          if (evSub && cSub && evSub !== cSub) return false;
                          if (subSection && subSection !== 'all' && evSub && evSub !== subSection) return false;
                        }
                        return true;
                      });

                      if (cardOverride?.type === 'exam' || c.id.startsWith('midterm-') || c.id.startsWith('final-')) {
                        cardTheme = 'bg-blue-600 hover:bg-blue-500 text-white dark:bg-blue-600 dark:hover:bg-blue-500 dark:text-white border border-blue-700/20 dark:border-blue-500/30 shadow-xs';
                        buttonBadgeClass = 'bg-white/15 hover:bg-white/25 text-white/95 border-white/20 hover:border-white/30 backdrop-blur-xs';
                      }

                      return (
                        <div
                          key={cardKey}
                          data-expanded-card={isCardExpanded ? 'true' : undefined}
                          onClick={(e) => {
                            if (hasDraggedRef.current || dragJustEndedRef.current) return;
                            if ((e.target as HTMLElement).closest('button')) return;
                            e.stopPropagation();
                            if (isCardExpanded) {
                              setExpandedCard(null);
                            } else {
                              const expansionStyle = getCardExpansionStyle(e.currentTarget, !!cardOverride?.description);
                              setExpandedCard({
                                cardKey,
                                classItem: c,
                                isBlockMode: false,
                                targetBadge: pe.targetBadge,
                                isPrimaryTarget: pe.isPrimaryTarget,
                                dayLabel,
                                override: cardOverride,
                                style: expansionStyle,
                              });
                            }
                          }}
                          className={`absolute select-none ${
                              isCardExpanded
                                ? 'transition-all duration-200 ease-out'
                                : 'transition-shadow duration-150'
                            } ${
                            isCardExpanded
                              ? 'z-[60] rounded-xl shadow-xl p-2.5 sm:p-3 ring-1 ring-emerald-500/30 cursor-default bg-white text-slate-900 border border-slate-200 dark:bg-slate-900 dark:text-slate-100 dark:border-slate-800 overflow-y-auto'
                              : `rounded-lg overflow-hidden flex flex-col justify-between p-1 sm:p-1.5 cursor-pointer group z-20 hover:z-25 hover:shadow-md ${cardTheme}`
                          }`}
                          style={
                            isCardExpanded && expandedCard?.style
                              ? {
                                  top: `${expandedCard.style.top}px`,
                                  left: `${expandedCard.style.left}px`,
                                  width: `${expandedCard.style.width}px`,
                                  height: `${expandedCard.style.height}px`,
                                  maxHeight: '360px',
                                }
                              : {
                                  top: `calc(${pe.topPercent}% + 2px)`,
                                  height: `calc(${pe.heightPercent}% - 4px)`,
                                  left: `calc(${pe.leftPercent}% + 2px)`,
                                  width: `calc(${pe.widthPercent}% - 4px)`,
                                }
                          }
                        >
                          {isCardExpanded ? (
                            renderExpandedCardBody({
                              item: c,
                              targetBadge: pe.targetBadge,
                              isPrimaryTarget: pe.isPrimaryTarget,
                              override: cardOverride,
                              dayLabel,
                              isLiveNow,
                            })
                          ) : (
                            <>
                              {/* Current Time Indicator line inside live card (above card bg, below text) */}
                              {isLiveNow && (
                                <div
                                  className="absolute left-0 right-0 h-[2px] bg-red-500 dark:bg-red-500 pointer-events-none z-0 -translate-y-1/2 shadow-xs"
                                  style={{
                                    top: `calc(${cardLineTopPercent}% - ${cardLineTopOffsetPx}px)`,
                                  }}
                                />
                              )}

                              <div className="flex flex-col h-full justify-between gap-1 min-w-0 relative z-10">
                                <div className="space-y-0.5 min-w-0">
                                  {/* Micro-badges Row (Override Quiz / CT / Online / Cancelled, Lab Subsection, Compare Target) */}
                                  {((cardOverride && cardOverride.type !== 'regular') || labSubBadge || (isComparing && pe.targetBadge)) && (
                                    <div className="flex items-center gap-0.5 flex-wrap">
                                      {isComparing && pe.targetBadge && (
                                        <span
                                          className={`shrink-0 rounded px-1 py-0.2 text-[8.5px] font-mono font-bold leading-none ${
                                            pe.isPrimaryTarget
                                              ? 'border border-emerald-500/50 bg-emerald-200/80 text-emerald-950 dark:bg-emerald-800/70 dark:border-emerald-600/80 dark:text-emerald-100'
                                              : 'border border-emerald-500/35 bg-emerald-500/10 text-emerald-900 dark:border-emerald-500/35 dark:bg-emerald-500/10 dark:text-emerald-300'
                                          }`}
                                        >
                                          {pe.targetBadge}
                                        </span>
                                      )}
                                      {cardOverride && cardOverride.type !== 'regular' && (
                                        <span
                                          title={`${cardOverride.title}${cardOverride.description ? `: ${cardOverride.description}` : ''}`}
                                          className={`shrink-0 rounded px-1 py-0.2 text-[8.5px] font-bold font-mono uppercase shadow-2xs leading-none relative z-10 ${
                                            cardOverride.type === 'online'
                                              ? 'bg-sky-400 text-sky-950 border border-sky-500/60'
                                              : cardOverride.type === 'cancelled'
                                              ? 'bg-rose-400 text-rose-950 border border-rose-500/60'
                                              : 'bg-amber-400 text-amber-950 border border-amber-500/60'
                                          }`}
                                        >
                                          {cardOverride.type === 'ct'
                                            ? 'CT'
                                            : cardOverride.type === 'online'
                                            ? 'ONLINE'
                                            : cardOverride.type === 'cancelled'
                                            ? 'CANCELLED'
                                            : cardOverride.type === 'exam'
                                            ? (cardOverride.id.startsWith('final-') || cardOverride.title.toLowerCase().includes('final') ? 'FINAL' : 'MIDTERM')
                                            : (cardOverride.type?.toUpperCase() || 'QUIZ')}
                                        </span>
                                      )}
                                      {labSubBadge && (
                                        <span
                                          title={`Lab Subsection ${labSubBadge}`}
                                          className="shrink-0 rounded px-1 py-0.2 text-[8.5px] font-bold font-mono border leading-none relative z-10 bg-amber-400 text-amber-950 border-amber-500/60 dark:bg-amber-400 dark:text-amber-950 shadow-2xs"
                                        >
                                          {labSubBadge.replace('Lab ', 'L')}
                                        </span>
                                      )}
                                    </div>
                                  )}

                                  {/* Course Title (Proper font, legible, clean line height, no mid-word breaking) */}
                                  <div className={`font-ui font-semibold tracking-tight text-[11px] sm:text-xs leading-[1.25] break-normal overflow-hidden line-clamp-2 ${cardOverride?.type === 'cancelled' ? 'line-through opacity-75' : ''}`}>
                                    <span>{shortTitle}</span>
                                  </div>
                                </div>

                                {/* Bottom Row: Room Number (Horizontal KT- and number, thinner font) & Teacher Button */}
                                <div className={`mt-auto pt-0.5 border-t flex items-center justify-between gap-1 leading-none min-w-0 relative z-10 ${
                                  isComparing
                                    ? pe.isPrimaryTarget
                                      ? 'border-emerald-400/50 dark:border-emerald-700/70 text-emerald-900 dark:text-emerald-200'
                                      : 'border-emerald-500/20 dark:border-emerald-500/20 text-emerald-800/85 dark:text-emerald-300/80'
                                    : 'border-white/15 dark:border-white/15 text-white'
                                }`}>
                                  {/* Room Number - Separated horizontally with thinner font to fit cleanly */}
                                  {(() => {
                                    const { prefix: roomPrefix, number: roomNumber } = parseRoomParts(c.room);
                                    return (
                                      <div className="flex flex-wrap items-baseline gap-x-1 font-ui leading-none min-w-0">
                                        {roomPrefix && zoomDays <= 11 && (
                                          <span className="text-[9px] sm:text-[9.5px] font-normal opacity-70 tracking-tight shrink-0 select-none">
                                            {roomPrefix}
                                          </span>
                                        )}
                                        <span className="text-[10px] sm:text-[10.5px] font-normal tracking-tight truncate max-w-full" title={c.room}>
                                          {roomNumber}
                                        </span>
                                      </div>
                                    );
                                  })()}

                                  {/* Teacher or Section Button (Dropped on mobile as requested, visible on tablet/desktop) */}
                                  {(() => {
                                    const cardTarget = isComparing
                                      ? (pe.isPrimaryTarget ? compareState?.primaryTarget : compareState?.secondaryTarget)
                                      : activeTarget;
                                    const isCardFromFaculty = cardTarget?.type === 'faculty';

                                    if (isCardFromFaculty) {
                                      const sectionBadge = (() => {
                                        const sec = c.sectionId && c.sectionId !== 'Common'
                                          ? (c.subSection && !c.sectionId.endsWith(c.subSection) ? `${c.sectionId}${c.subSection}` : c.sectionId)
                                          : (c.batch && c.section ? `${c.batch}_${c.section}` : (c.batch && c.batch !== 'Batch' ? c.batch : null));
                                        return sec || null;
                                      })();

                                      const sectionTargetId = (() => {
                                        if (c.sectionId && c.sectionId !== 'Common') return c.sectionId;
                                        if (c.batch && c.section) return `${c.batch}_${c.section}`;
                                        if (c.batch && c.batch !== 'Batch') return c.batch.replace(/([A-Za-z]+)[12]$/, '$1');
                                        return null;
                                      })();

                                      if (!sectionBadge) return null;

                                      return (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            if (sectionTargetId) onOpenSectionInfo?.(sectionTargetId);
                                          }}
                                          title={`Click to view info for ${sectionBadge}`}
                                          className={`hidden sm:inline-block shrink-0 rounded-md px-1.5 py-0.5 font-ui font-medium text-[9px] sm:text-[9.5px] leading-none border transition-all cursor-pointer relative z-10 active:scale-95 ${buttonBadgeClass}`}
                                        >
                                          {sectionBadge}
                                        </button>
                                      );
                                    }

                                    if (!c.teacherCode) return null;

                                    return (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const rect = e.currentTarget.getBoundingClientRect();
                                          onOpenFacultyInfo?.(c.teacherCode, {
                                            x: Math.round(rect.left + rect.width / 2),
                                            y: Math.round(rect.top + rect.height / 2),
                                          });
                                        }}
                                        title={`Click to view info for ${c.teacherCode}`}
                                        className={`hidden sm:inline-block shrink-0 rounded-md px-1.5 py-0.5 font-ui font-medium text-[9px] sm:text-[9.5px] leading-none border transition-all cursor-pointer relative z-10 active:scale-95 ${buttonBadgeClass}`}
                                      >
                                        {c.teacherCode}
                                      </button>
                                    );
                                  })()}
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Current Time Indicator across Today's column */}
                  {isToday && currentTimeTopPercent !== null && (
                    <>
                      {/* Column Red Line (z-10, behind cards; card's own line at z-0 handles the line inside cards below card text) */}
                      <div
                        className="absolute left-0 right-0 pointer-events-none flex items-center -translate-y-1/2 z-10"
                        style={{ top: `${currentTimeTopPercent}%` }}
                      >
                        <div className="h-[2px] w-full bg-red-500 dark:bg-red-500 shadow-xs" />
                      </div>

                      {/* Current Time Red Dot (z-25, firmly on top of cards, borders, and rounded corners) */}
                      <div
                        className="absolute left-0 pointer-events-none flex items-center -translate-y-1/2 z-25"
                        style={{ top: `${currentTimeTopPercent}%` }}
                      >
                        <span className="h-2.5 w-2.5 rounded-full bg-red-500 ring-2 ring-white dark:ring-[#080d1a] -ml-1.5 shrink-0 shadow-xs" />
                      </div>
                    </>
                  )}
                </div>
              );
            })}

            {/* ROW 2 (optional): EVENING / OFF-GRID STRIP AT BOTTOM OF GRID */}
            {hasAnyOffGridOverrides && (
              <>
                <div
                  className="sticky left-0 z-30 flex items-center justify-end pr-1 sm:pr-2 py-1 bg-slate-50 dark:bg-[#080d1a] border-t border-b border-r border-slate-200 dark:border-slate-800 shadow-[2px_0_4px_-1px_rgba(0,0,0,0.06)] dark:shadow-[2px_0_4px_-1px_rgba(0,0,0,0.3)] select-none"
                  style={{ gridColumn: 1, gridRow: 2 }}
                >
                  <span className="text-[8.5px] sm:text-[9.5px] font-mono font-medium uppercase tracking-tight text-slate-400 dark:text-slate-500 whitespace-nowrap">
                    6 PM+
                  </span>
                </div>

                {continuousDays.map((d, vIdx) => {
                  const isToday = d.isToday;
                  const isFriday = d.isFriday;
                  const isWeekStart = d.isWeekStart;
                  const holiday = getDepartmentHoliday(d.isoDate);
                  const dayOffGridOverrides = continuousDayEventsMap[d.globalDayIndex]?.offGridOverrides || [];
                  const isEveningCardExpandedInDay = !!expandedCard && expandedCard.cardKey.startsWith(`offgrid-${d.globalDayIndex}-`);

                  return (
                    <div
                      key={`evening-strip-${d.globalDayIndex}-${d.dayKey}-${d.formattedDate}`}
                      data-evening-strip-col="true"
                      className={`relative py-1 px-0.5 flex flex-col gap-1 min-h-[28px] border-b border-slate-200 dark:border-slate-800 ${
                        isEveningCardExpandedInDay ? 'z-50' : 'z-20'
                      } ${
                        isWeekStart
                          ? 'border-l-2 border-l-slate-300 dark:border-l-slate-700'
                          : 'border-l border-l-slate-200 dark:border-l-slate-800/80'
                      } ${isToday ? 'bg-emerald-500/[0.015] dark:bg-emerald-500/[0.025]' : ''} ${
                        isFriday ? 'bg-slate-100/30 dark:bg-slate-900/20' : ''
                      } ${holiday ? 'bg-amber-500/[0.015] dark:bg-amber-500/[0.025]' : ''}`}
                      style={{
                        gridColumn: vIdx + 2,
                        gridRow: 2,
                      }}
                    >
                      {dayOffGridOverrides.map((ev) => {
                        const cardKey = `offgrid-${d.globalDayIndex}-${ev.id}`;
                        const isCardExpanded = expandedCard?.cardKey === cardKey;
                        const evClean = ev.courseCode.split('(')[0].trim().toUpperCase();
                        const matchedClass = classes.find((c) => c.courseCode.split('(')[0].trim().toUpperCase() === evClean);
                        const resolvedTeacher = matchedClass?.teacherCode || '';
                        const resolvedCourseTitle = matchedClass?.courseTitle || (ev.title ? `${ev.courseCode} - ${ev.title}` : ev.courseCode);
                        const shortTitle = getCourseShortTitle(evClean, resolvedCourseTitle, false);

                        const isOnline = ev.type === 'online';
                        const isExam = ev.type === 'exam';
                        const badgeLabel = ev.type === 'ct' ? 'CT' : isOnline ? 'ONLINE' : isExam ? 'EXAM' : ev.type === 'presentation' ? 'PRES' : (ev.type?.toUpperCase() || 'EVENT');
                        const compactTime = ev.startTime ? formatTime12(ev.startTime).replace(':00 ', '').replace(' ', '') : '';

                        const barTheme = isComparing
                          ? 'border border-emerald-500/65 bg-emerald-100/80 text-emerald-950 hover:border-emerald-600 dark:border-emerald-600/75 dark:bg-emerald-900/50 dark:text-emerald-100 dark:hover:border-emerald-500 shadow-2xs'
                          : isExam
                          ? 'bg-blue-600 hover:bg-blue-500 text-white border border-blue-700/20 dark:border-blue-500/30 shadow-xs'
                          : isOnline
                          ? 'bg-sky-600 hover:bg-sky-500 text-white border border-sky-700/25 dark:border-sky-500/30 shadow-xs'
                          : 'bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-700/20 dark:border-emerald-500/30 shadow-xs';

                        const barBadgeClass = isComparing
                          ? 'border border-emerald-500/50 bg-emerald-200/80 text-emerald-950 dark:bg-emerald-800/70 dark:border-emerald-600/80 dark:text-emerald-100'
                          : isOnline
                          ? 'bg-sky-400 text-sky-950 border border-sky-500/60'
                          : 'bg-amber-400 text-amber-950 border border-amber-500/60';

                        const classItem: RoutineClass = {
                          id: ev.id,
                          batch: section?.batch || '',
                          section: section?.sectionLetter || '',
                          sectionId: ev.sectionId || section?.id || '',
                          courseCode: ev.courseCode,
                          courseTitle: resolvedCourseTitle,
                          teacherCode: resolvedTeacher,
                          room: ev.room || 'Online',
                          dayOfWeek: d.dayKey as DayOfWeek,
                          startTime: ev.startTime || '19:00',
                          endTime: ev.endTime || '20:00',
                          type: 'Theory',
                        };
                        const dayLabel = `${d.dayLabel || d.dayShort}, ${d.monthShort} ${d.dayNumber}`;

                        return (
                          <React.Fragment key={cardKey}>
                            <div
                              title={!isCardExpanded ? (ev.description || ev.title) : undefined}
                              onClick={(e) => {
                                if (hasDraggedRef.current || dragJustEndedRef.current) return;
                                e.stopPropagation();
                                if (isCardExpanded) {
                                  setExpandedCard(null);
                                } else {
                                  const expansionStyle = getCardExpansionStyle(e.currentTarget, !!ev.description);
                                  setExpandedCard({
                                    cardKey,
                                    classItem,
                                    isBlockMode: false,
                                    dayLabel,
                                    override: ev,
                                    style: expansionStyle,
                                  });
                                }
                              }}
                              className={`min-h-[24px] sm:h-[24px] rounded-md px-1 sm:px-1.5 py-0.5 sm:py-0 flex flex-col sm:flex-row items-start sm:items-center justify-center sm:justify-between gap-0.5 sm:gap-1 cursor-pointer select-none transition-colors overflow-hidden ${barTheme} ${
                                isCardExpanded ? 'opacity-0 pointer-events-none' : ''
                              }`}
                            >
                              <div className="flex items-center gap-1 min-w-0 w-full sm:w-auto">
                                <span className={`hidden sm:inline-block shrink-0 rounded px-1 py-0.2 text-[8px] font-mono font-bold uppercase leading-none ${barBadgeClass}`}>
                                  {badgeLabel}
                                </span>
                                <span className="font-ui font-semibold text-[9.5px] sm:text-[11px] leading-[1.15] sm:leading-normal tracking-tight line-clamp-2 sm:truncate">
                                  {shortTitle}
                                </span>
                              </div>
                              {compactTime && (
                                <span className="font-mono font-medium text-[8.5px] sm:text-[9.5px] opacity-85 sm:opacity-90 tabular-nums shrink-0 leading-none">
                                  {compactTime}
                                </span>
                              )}
                            </div>

                            {isCardExpanded && (
                              <div
                                data-expanded-card="true"
                                onClick={(e) => e.stopPropagation()}
                                className={`absolute z-[60] rounded-xl shadow-xl p-2.5 sm:p-3 ring-1 ${
                                  isOnline ? 'ring-sky-500/30' : isExam ? 'ring-blue-500/30' : 'ring-emerald-500/30'
                                } bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800 overflow-y-auto cursor-default select-none`}
                                style={
                                  expandedCard?.style
                                    ? {
                                        top: `${expandedCard.style.top}px`,
                                        left: `${expandedCard.style.left}px`,
                                        width: `${expandedCard.style.width}px`,
                                        height: `${expandedCard.style.height}px`,
                                        maxHeight: '360px',
                                      }
                                    : {
                                        bottom: '2px',
                                        left: '2px',
                                        width: '240px',
                                        maxHeight: '360px',
                                      }
                                }
                              >
                                {renderExpandedCardBody({
                                  item: classItem,
                                  override: ev,
                                  dayLabel,
                                })}
                              </div>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </div>
      </div>

      {/* ============================================================== */}
      {/* 2. Continuous Agenda View (Multi-Day Upcoming Stream) */}
      {/* ============================================================== */}
      <div className={`space-y-4 max-w-2xl mx-auto print:hidden ${effectiveViewMode === 'agenda' ? 'block' : 'hidden'}`}>
        {/* Continuous Stream of Upcoming Days - Google Calendar Schedule Widget Layout */}
        <div className="space-y-4">
          {upcomingDays.map((d) => {
            // Compare mode is ONLY for week view, not on agenda mode.
            const targetBadge = activeTarget ? getTargetLabel(activeTarget).badge : (section?.id || 'Class');

            const holiday = getDepartmentHoliday(d.isoDate);
            const isFinalPeriod = isFinalExamPeriod(d.isoDate);
            const isExamPeriod = isMidtermExamPeriod(d.isoDate) || isFinalPeriod;
            const isAfterSemesterEnd = isAfterSemesterClassEnd(d.isoDate);

            const regularClasses = (d.isFriday || holiday || isExamPeriod || isAfterSemesterEnd)
              ? []
              : classes.filter((c) => c.dayOfWeek === d.dayKey);

            // Standalone overrides (e.g. online/makeup classes not matching a regular routine slot, or final exams)
            const standaloneOverrides = (holiday || (isAfterSemesterEnd && !isFinalPeriod) ? [] : (eventOverrides || [])).filter((ev) => {
              if (ev.status === 'CANCELLED') return false;
              if (ev.date) {
                const matchesIso = d.isoDate && ev.date.trim() === d.isoDate.trim();
                const dayNum = String(parseInt(ev.date.split('-')[2] || '0', 10));
                const matchesDayNum = d.dayNumber === dayNum && (!ev.dayOfWeek || d.dayKey === ev.dayOfWeek);
                if (!matchesIso && !matchesDayNum) return false;
              } else if (ev.dayOfWeek && ev.dayOfWeek !== d.dayKey) {
                return false;
              }
              const evClean = (ev.courseCode || '').split('(')[0].trim().toUpperCase();
              const evSub = extractSubSectionId(ev, section?.sectionLetter);
              const matchesRegular = regularClasses.some((c) => {
                const cClean = c.courseCode.split('(')[0].trim().toUpperCase();
                if (cClean !== evClean) return false;
                if (ev.startTime && c.startTime && ev.startTime !== c.startTime) return false;
                const cSub = c.subSection || extractSubSectionId(c, section?.sectionLetter);
                if (evSub && cSub && evSub !== cSub) return false;
                return true;
              });
              return !matchesRegular;
            });

            const syntheticClasses: RoutineClass[] = standaloneOverrides
              .filter((ev) => {
                if (ev.type === 'exam') return true;
                if (!subSection || subSection === 'all') return true;
                const evSub = extractSubSectionId(ev, section?.sectionLetter);
                if (evSub && evSub !== subSection) return false;
                return true;
              })
              .map((ev) => {
                const isLab = ev.courseCode.toLowerCase().includes('lab') || ev.title.toLowerCase().includes('lab');
                const extractedSub = ev.type === 'exam' ? null : extractSubSectionId(ev, section?.sectionLetter);
                const evClean = ev.courseCode.split('(')[0].trim().toUpperCase();
                const matchedClass = classes.find((c) => c.courseCode.split('(')[0].trim().toUpperCase() === evClean);
                const resolvedTeacher = (ev.type === 'exam' ? ev.teacher : undefined) || matchedClass?.teacherCode || 'TBA';
                const resolvedTitle = matchedClass?.courseTitle || ev.title || ev.courseCode;

                return {
                  id: ev.id,
                  batch: section?.batch || '66',
                  section: section?.sectionLetter || 'O',
                  sectionId: ev.sectionId,
                  subSection: extractedSub,
                  courseCode: ev.courseCode,
                  courseTitle: resolvedTitle,
                  teacherCode: resolvedTeacher,
                  room: ev.room || 'Online',
                  dayOfWeek: d.dayKey as DayOfWeek,
                  startTime: ev.startTime || '19:00',
                  endTime: ev.endTime || '20:00',
                  type: isLab ? 'Lab' : 'Theory',
                  color: 'indigo',
                };
              });

            const dayClassList = [...regularClasses, ...syntheticClasses].sort((a, b) =>
              a.startTime.localeCompare(b.startTime)
            );

            // Standalone indicator if today, during class hours, and before the first class of the day
            const showStandaloneBeforeFirst =
              d.isToday &&
              isClassHours &&
              dayClassList.length > 0 &&
              currentDhakaTime.totalMinutes < timeToMinutes(dayClassList[0].startTime);

            return (
              <div
                key={`agenda-day-${d.dayKey}-${d.formattedDate}`}
                id={`agenda-day-${d.dayKey}`}
                className="flex items-start gap-3 scroll-mt-20 pt-1"
              >
                {/* Left Date Pillar (Google Calendar Schedule Widget style) */}
                <div className="w-12 shrink-0 pt-0.5 text-center flex flex-col items-center">
                  <span
                    className={`text-[11px] font-mono font-bold uppercase tracking-wider ${
                      d.isToday ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {d.dayShort}
                  </span>
                  <div
                    className={`mt-0.5 flex items-center justify-center font-bold text-base font-mono ${
                      d.isToday
                        ? 'h-9 w-9 rounded-full bg-emerald-600 text-white shadow-xs'
                        : 'h-9 w-9 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {d.dayNumber}
                  </div>
                  {d.isToday && (
                    <span className="mt-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300 border border-emerald-300/60 dark:border-emerald-700/60 px-1.5 py-0.2 text-[9px] font-mono font-bold tracking-tight">
                      TODAY
                    </span>
                  )}
                  {d.isFriday && (
                    <span className="mt-1 rounded-full bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-300/60 dark:border-slate-700/60 px-1 py-0.2 text-[8px] font-mono font-bold tracking-tight">
                      OFF
                    </span>
                  )}
                  {holiday && (
                    <span className="mt-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/80 dark:text-amber-300 border border-amber-300/60 dark:border-amber-700/60 px-1 py-0.2 text-[8px] font-mono font-bold tracking-tight">
                      OFF
                    </span>
                  )}
                </div>

                {/* Right Content Column: Stack of Events / Empty Day */}
                <div className="flex-1 min-w-0 space-y-2 pb-3">
                  {/* Standalone Current Time Indicator if before first class today */}
                  {showStandaloneBeforeFirst && (
                    <div className="flex items-center gap-2.5 py-1.5 pointer-events-none select-none my-0.5">
                      <div className="flex items-center px-2.5 py-0.5 rounded-full bg-red-500 text-white text-xs font-mono font-bold tracking-tight shrink-0 shadow-xs">
                        <span>Now {currentDhakaTime.formatted12}</span>
                      </div>
                      <div className="h-[2px] flex-1 bg-red-500 dark:bg-red-500/90 rounded-full shadow-xs" />
                    </div>
                  )}

                  {holiday ? (
                    <div className="py-1 flex items-center">
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200/80 bg-amber-50/70 px-2.5 py-0.5 text-[11px] font-mono font-medium text-amber-800 dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" />
                        <span>{holiday.name}</span>
                      </span>
                    </div>
                  ) : d.isFriday && dayClassList.length === 0 ? (
                    <div className="py-1 flex items-center">
                      <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-100/70 px-2.5 py-0.5 text-[11px] font-mono font-medium text-slate-500 dark:border-slate-800/80 dark:bg-slate-900/60 dark:text-slate-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-slate-400 dark:bg-slate-500 shrink-0" />
                        <span>Weekend</span>
                      </span>
                    </div>
                  ) : dayClassList.length === 0 ? (
                    <div className="py-1 flex items-center">
                      {isExamPeriod ? (
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200/80 bg-blue-50/70 px-2.5 py-0.5 text-[11px] font-mono font-medium text-blue-700 dark:border-blue-800/80 dark:bg-blue-950/40 dark:text-blue-300">
                          <span className="h-1.5 w-1.5 rounded-full bg-blue-500 shrink-0" />
                          <span>No exam today</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-100/70 px-2.5 py-0.5 text-[11px] font-mono font-medium text-slate-500 dark:border-slate-800/80 dark:bg-slate-900/60 dark:text-slate-400">
                          <span className="h-1.5 w-1.5 rounded-full bg-slate-400 dark:bg-slate-500 shrink-0" />
                          <span>No classes</span>
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {dayClassList.map((classItem, idx) => {
                        const [startH, startM] = classItem.startTime.split(':').map(Number);
                        const [endH, endM] = classItem.endTime.split(':').map(Number);
                        const classStartMins = startH * 60 + startM;
                        const classEndMins = endH * 60 + endM;
                        const durationMinutes = classEndMins - classStartMins;
                        const isDoubleSlot = durationMinutes >= 150;
                        const isLab = classItem.type === 'Lab';
                        const cleanCourseCode = classItem.courseCode.split('(')[0].trim();
                        const shortTitle = getCourseShortTitle(cleanCourseCode, classItem.courseTitle, isLab);
                        const agendaLabSubBadge = getLabSubsectionBadge(classItem, section);

                        const isLiveNow =
                          d.isToday &&
                          currentDhakaTime.totalMinutes >= classStartMins &&
                          currentDhakaTime.totalMinutes < classEndMins;

                        const classProgress = isLiveNow
                          ? Math.min(
                              100,
                              Math.max(
                                0,
                                ((currentDhakaTime.totalMinutes - classStartMins) /
                                  (classEndMins - classStartMins)) *
                                  100
                              )
                            )
                          : null;

                        const nextClass = dayClassList[idx + 1];
                        const nextClassStartMins = nextClass
                          ? timeToMinutes(nextClass.startTime)
                          : Infinity;

                        // Check if current minute is after this class and before the next
                        const showStandaloneAfterThis =
                          d.isToday &&
                          isClassHours &&
                          currentDhakaTime.totalMinutes >= classEndMins &&
                          currentDhakaTime.totalMinutes < nextClassStartMins;

                        const cardOverride = (eventOverrides || []).find((ev) => {
                          if (ev.status === 'CANCELLED') return false;
                          if (ev.date) {
                            const matchesIso = d.isoDate && ev.date.trim() === d.isoDate.trim();
                            const dayNum = String(parseInt(ev.date.split('-')[2] || '0', 10));
                            const matchesDayNum = d.dayNumber === dayNum && (!ev.dayOfWeek || d.dayKey === ev.dayOfWeek);
                            if (!matchesIso && !matchesDayNum) return false;
                          } else if (ev.dayOfWeek && ev.dayOfWeek !== d.dayKey) {
                            return false;
                          }
                          const cClean = (cleanCourseCode || classItem.courseCode || '').split('(')[0].trim().toUpperCase();
                          const evClean = (ev.courseCode || '').split('(')[0].trim().toUpperCase();
                          if (cClean !== evClean) return false;
                          if (ev.startTime && classItem.startTime && ev.startTime !== classItem.startTime) return false;
                          if (ev.type !== 'exam') {
                            const evSub = extractSubSectionId(ev, section?.sectionLetter);
                            const cSub = classItem.subSection || extractSubSectionId(classItem, section?.sectionLetter);
                            if (evSub && cSub && evSub !== cSub) return false;
                            if (subSection && subSection !== 'all' && evSub && evSub !== subSection) return false;
                          }
                          return true;
                        });

                        // Consistent vibrant styling across light and dark modes
                        const cardThemeClass = cardOverride?.type === 'cancelled'
                          ? 'bg-rose-900/90 text-rose-100 dark:bg-rose-950/90 dark:text-rose-100 border border-rose-800/60 shadow-xs'
                          : cardOverride?.type === 'exam'
                          ? 'bg-blue-600 text-white dark:bg-blue-600 dark:text-white border border-blue-700/20 dark:border-blue-500/30 shadow-xs'
                          : cardOverride?.type === 'online'
                          ? 'bg-sky-600 text-white dark:bg-sky-600 dark:text-white border border-sky-700/25 dark:border-sky-500/30 shadow-xs'
                          : 'bg-emerald-600 text-white dark:bg-emerald-600 dark:text-white border border-emerald-700/20 dark:border-emerald-500/30 shadow-xs';

                        const cardKey = `agenda-class-${classItem.id}`;
                        const isAgendaExpanded = expandedCard?.cardKey === cardKey;
                        const dayLabel = `${d.dayLabel}, ${d.monthLong} ${d.dayNumber}`;

                        return (
                          <React.Fragment key={cardKey}>
                            <div
                              data-expanded-card={isAgendaExpanded ? 'true' : undefined}
                              aria-label={`${shortTitle} in Room ${classItem.room}, ${formatTime12(classItem.startTime)} to ${formatTime12(classItem.endTime)}`}
                              onClick={(e) => {
                                if ((e.target as HTMLElement).closest('button')) return;
                                if (isAgendaExpanded) {
                                  setExpandedCard(null);
                                } else {
                                  setExpandedCard({
                                    cardKey,
                                    classItem: classItem,
                                    isBlockMode: false,
                                    targetBadge: targetBadge,
                                    dayLabel,
                                    override: cardOverride,
                                  });
                                }
                              }}
                              className={`transition-all duration-300 ease-out flex flex-col justify-center cursor-pointer ${
                                isAgendaExpanded
                                  ? 'relative rounded-2xl p-3.5 sm:p-4 z-30 shadow-xl ring-2 ring-emerald-500/40 bg-white/98 dark:bg-slate-900/98 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 cursor-default space-y-2'
                                  : `relative overflow-hidden rounded-xl p-2.5 sm:p-3 hover:shadow-md hover:scale-[1.005] ${cardThemeClass} gap-1.5 ${
                                      isLiveNow ? 'pb-4 sm:pb-4.5' : ''
                                    }`
                              }`}
                            >
                              {isAgendaExpanded ? (
                                renderExpandedCardBody({
                                  item: classItem,
                                  targetBadge,
                                  dayLabel,
                                  isLiveNow,
                                  override: cardOverride,
                                })
                              ) : (
                                <>
                                  {/* Class progress bar along bottom edge - inset to prevent clipping on rounded corners */}
                                  {isLiveNow && classProgress !== null && (
                                    <div className="absolute bottom-2 left-4 right-4 h-1 bg-black/25 dark:bg-black/35 rounded-full overflow-hidden">
                                      <div
                                        className="h-full bg-white dark:bg-emerald-950 transition-all duration-500 rounded-full"
                                        style={{ width: `${classProgress}%` }}
                                      />
                                    </div>
                                  )}

                                  {/* Line 1: Course Title (Once!), Code & Badges */}
                                  <div className="flex items-center justify-between gap-2 min-w-0">
                                    <div className="flex items-center gap-2 min-w-0">
                                      {isLab && (
                                        <FlaskConical className="h-3.5 w-3.5 text-emerald-200 dark:text-emerald-900 shrink-0" />
                                      )}
                                      <span className={`font-ui font-semibold text-sm tracking-tight truncate ${cardOverride?.type === 'cancelled' ? 'line-through opacity-70' : ''}`}>
                                        {shortTitle}
                                      </span>
                                    </div>

                                    <div className="flex items-center gap-1.5 shrink-0">
                                      {cardOverride && cardOverride.type !== 'regular' && (
                                        <span
                                          title={`${cardOverride.title}${cardOverride.description ? `: ${cardOverride.description}` : ''}`}
                                          className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-bold font-mono uppercase shadow-2xs ${
                                            cardOverride.type === 'online'
                                              ? 'bg-sky-400 text-sky-950 border border-sky-500/60'
                                              : cardOverride.type === 'cancelled'
                                              ? 'bg-rose-400 text-rose-950 border border-rose-500/60'
                                              : 'bg-amber-400 text-amber-950 border border-amber-500/60'
                                          }`}
                                        >
                                          {cardOverride.type === 'ct'
                                            ? 'CT'
                                            : cardOverride.type === 'online'
                                            ? 'ONLINE'
                                            : cardOverride.type === 'cancelled'
                                            ? 'CANCELLED'
                                            : cardOverride.type === 'exam'
                                            ? (cardOverride.id.startsWith('final-') || cardOverride.title.toLowerCase().includes('final') ? 'FINAL' : 'MIDTERM')
                                            : (cardOverride.type?.toUpperCase() || 'QUIZ')}
                                        </span>
                                      )}
                                      {isDoubleSlot && (
                                        <span className="text-[10px] font-mono font-semibold bg-black/25 text-white border border-white/20 dark:bg-black/15 dark:text-emerald-950 dark:border-black/20 px-1.5 py-0.5 rounded">
                                          3h Lab
                                        </span>
                                      )}
                                      {agendaLabSubBadge && (
                                        <span className="text-[10px] font-mono font-bold bg-amber-400 text-amber-950 border border-amber-500/60 px-1.5 py-0.5 rounded shadow-2xs shrink-0">
                                          {agendaLabSubBadge}
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {/* Line 2: Single Compact Meta Row: Time • Room • Faculty/Section */}
                                  <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs font-mono">
                                    <div className="flex items-center gap-1 shrink-0 font-medium opacity-95">
                                      <Clock className="h-3 w-3 opacity-75" />
                                      <span>
                                        {formatTime12(classItem.startTime)} – {formatTime12(classItem.endTime)}
                                      </span>
                                    </div>
                                    <span className="opacity-40">•</span>
                                    <div className="flex items-start gap-1 min-w-0 opacity-90">
                                      <MapPin className="h-3 w-3 mt-0.5 shrink-0 opacity-75" />
                                      {(() => {
                                        const { prefix: roomPrefix, number: roomNumber } = parseRoomParts(classItem.room);
                                        return (
                                          <span className="font-ui font-normal break-words min-w-0">
                                            {roomPrefix && <span className="opacity-75">{roomPrefix} </span>}
                                            <span>{roomNumber}</span>
                                          </span>
                                        );
                                      })()}
                                    </div>
                                    <span className="opacity-40">•</span>
                                    {isFaculty ? (
                                      (() => {
                                        const sectionBadge = classItem.sectionId && classItem.sectionId !== 'Common'
                                          ? (classItem.subSection && !classItem.sectionId.endsWith(classItem.subSection) ? `${classItem.sectionId}${classItem.subSection}` : classItem.sectionId)
                                          : (classItem.batch && classItem.section ? `${classItem.batch}_${classItem.section}` : (classItem.batch && classItem.batch !== 'Batch' ? classItem.batch : null));

                                        const sectionTargetId = classItem.sectionId && classItem.sectionId !== 'Common'
                                          ? classItem.sectionId
                                          : (classItem.batch && classItem.section ? `${classItem.batch}_${classItem.section}` : classItem.batch?.replace(/([A-Za-z]+)[12]$/, '$1'));

                                        if (!sectionBadge) return null;

                                        return (
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              if (sectionTargetId) onOpenSectionInfo?.(sectionTargetId);
                                            }}
                                            title={`Click to view info for ${sectionBadge}`}
                                            className="opacity-90 hover:opacity-100 font-ui font-medium shrink-0 hover:underline hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer"
                                          >
                                            {sectionBadge}
                                          </button>
                                        );
                                      })()
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const rect = e.currentTarget.getBoundingClientRect();
                                          onOpenFacultyInfo?.(classItem.teacherCode, {
                                            x: Math.round(rect.left + rect.width / 2),
                                            y: Math.round(rect.top + rect.height / 2),
                                          });
                                        }}
                                        title={`Click to view info for ${classItem.teacherCode}`}
                                        className="opacity-90 hover:opacity-100 font-ui font-medium shrink-0 hover:underline hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer"
                                      >
                                        {classItem.teacherCode}
                                      </button>
                                    )}
                                  </div>
                                </>
                              )}
                            </div>

                            {/* Standalone Current Time Indicator between classes */}
                            {showStandaloneAfterThis && (
                              <div className="flex items-center gap-2.5 py-1.5 pointer-events-none select-none my-0.5">
                                <div className="flex items-center px-2.5 py-0.5 rounded-full bg-red-500 text-white text-xs font-mono font-bold tracking-tight shrink-0 shadow-xs">
                                  <span>Now {currentDhakaTime.formatted12}</span>
                                </div>
                                <div className="h-[2px] flex-1 bg-red-500 dark:bg-red-500/90 rounded-full shadow-xs" />
                              </div>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
