'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Link from 'next/link';
import { Navbar } from '@/components/Navbar';
import { SectionSelector } from '@/components/SectionSelector';
import { SubscriptionActions } from '@/components/SubscriptionActions';
import { TimetableGrid } from '@/components/TimetableGrid';
import { TimetableSkeleton } from '@/components/TimetableSkeleton';
import { StickySyncBar } from '@/components/StickySyncBar';
import { RoomFinderModal } from '@/components/RoomFinderModal';
import { FacultyInfoModal } from '@/components/FacultyInfoModal';
import { SectionInfoModal } from '@/components/SectionInfoModal';
import { ALL_SECTIONS, getSectionById, splitSectionAndSubSection, normalizeParentSectionId } from '@/data/sections';
import { buildFinalExamsForSection } from '@/data/final-exams-data';
import { getFacultyByCode } from '@/data/faculty';
import {
  DayOfWeek,
  RoutineClass,
  SectionMeta,
  FacultyMeta,
  ActiveRoutineTarget,
  CompareState,
  FreeTimeSlot,
} from '@/types/schedule';
import { ClassEventOverride } from '@/types/events';
import {
  calculateSharedFreeTime,
  parseTargetParam,
  targetToParamString,
  isSameEntity,
} from '@/lib/compare-utils';
import {
  loadCompactBundleFromStorage,
  saveCompactBundleToStorage,
  getOfflineScheduleFromBundle,
  CompactRoutineBundle,
} from '@/lib/offline-bundle';
import { fetchRoutineVersionClient } from '@/lib/routine-version-client';
import { Search, Sparkles, CalendarDays, WifiOff, RefreshCw } from 'lucide-react';

const SYNCED_VERSION_KEY = 'diu_synced_routine_version';

function purgeOldVersionCaches(activeVersion: string) {
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      // Invalidate and remove routine caches from old versions or legacy unversioned caches
      if (k.startsWith('diu_cached_routine_')) {
        if (!k.startsWith(`diu_cached_routine_${activeVersion}_`)) {
          keysToRemove.push(k);
        }
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
    localStorage.setItem(SYNCED_VERSION_KEY, activeVersion);
  } catch {
    // Ignore storage quota errors
  }
}

export default function Home() {
  // 1. Initialize Active Target State (Section or Faculty) - null when unselected
  const [activeTarget, setActiveTarget] = useState<ActiveRoutineTarget | null>(null);
  const [eventOverrides, setEventOverrides] = useState<ClassEventOverride[]>([]);

  const [hasSavedPreference, setHasSavedPreference] = useState(false);

  // Derived student helpers
  const selectedSection: SectionMeta | null =
    activeTarget && activeTarget.type === 'section' ? activeTarget.section : null;

  const selectedSubSection: '1' | '2' | 'all' =
    activeTarget && activeTarget.type === 'section' ? activeTarget.subSection : 'all';

  // 2. View Mode (Defaults: agenda in mobile, matrix/week in desktop, unless changed by user or URL)
  const [viewMode, setViewMode] = useState<'matrix' | 'agenda'>('matrix');
  const [hasExplicitViewMode, setHasExplicitViewMode] = useState(false);

  const [activeDay, setActiveDay] = useState<DayOfWeek>(() => {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Dhaka',
        weekday: 'long',
      }).formatToParts(new Date());
      const weekday = parts.find((p) => p.type === 'weekday')?.value?.toUpperCase() || '';
      const dayMap: Record<string, DayOfWeek> = {
        SATURDAY: 'SATURDAY',
        SUNDAY: 'SUNDAY',
        MONDAY: 'MONDAY',
        TUESDAY: 'TUESDAY',
        WEDNESDAY: 'WEDNESDAY',
        THURSDAY: 'THURSDAY',
      };
      return dayMap[weekday] || 'SATURDAY';
    } catch {
      return 'SATURDAY';
    }
  });

  // 3. Modal Dialog Controls
  const [isSectionPickerOpen, setIsSectionPickerOpen] = useState(false);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [isComparePickerOpen, setIsComparePickerOpen] = useState(false);
  const [isRoomFinderOpen, setIsRoomFinderOpen] = useState(false);
  const [roomFinderInitialRoom, setRoomFinderInitialRoom] = useState<string | null>(null);
  const [isFacultyInfoOpen, setIsFacultyInfoOpen] = useState(false);
  const [facultyInfoCode, setFacultyInfoCode] = useState<string | null>(null);
  const [facultyInfoReturnSection, setFacultyInfoReturnSection] = useState<string | null>(null);
  const [facultyInfoInitial, setFacultyInfoInitial] = useState<FacultyMeta | null>(null);
  const [facultyInfoOrigin, setFacultyInfoOrigin] = useState<{ x: number; y: number } | null>(null);
  const [isSectionInfoOpen, setIsSectionInfoOpen] = useState(false);
  const [sectionInfoTargetId, setSectionInfoTargetId] = useState<string | null>(null);

  const handleOpenRoomFinder = (room?: string) => {
    setRoomFinderInitialRoom(room || null);
    setIsRoomFinderOpen(true);
  };

  const handleOpenFacultyInfo = (
    code: string,
    originOrReturnSection?: { x: number; y: number } | string | null,
    initial?: FacultyMeta | null,
    explicitOrigin?: { x: number; y: number } | null
  ) => {
    let returnSec: string | null = null;
    let origin: { x: number; y: number } | null = null;

    if (typeof originOrReturnSection === 'string') {
      returnSec = originOrReturnSection;
      origin = explicitOrigin || null;
    } else if (originOrReturnSection && typeof originOrReturnSection === 'object' && 'x' in originOrReturnSection) {
      origin = originOrReturnSection;
    }

    setFacultyInfoCode(code);
    setFacultyInfoReturnSection(returnSec);
    setFacultyInfoInitial(initial || getFacultyByCode(code) || null);
    setFacultyInfoOrigin(origin);
    setIsFacultyInfoOpen(true);
    setIsSectionInfoOpen(false);
  };

  const handleOpenSectionInfo = (sectionId: string) => {
    setSectionInfoTargetId(sectionId);
    setIsSectionInfoOpen(true);
  };

  // 4. Routine Data State
  const [isInitialized, setIsInitialized] = useState(false);
  const [isScheduleLoading, setIsScheduleLoading] = useState(false);
  const [liveSchedule, setLiveSchedule] = useState<RoutineClass[] | null>(null);
  const [routineVersion, setRoutineVersion] = useState<string>('v4.1');
  const [isOfflineCached, setIsOfflineCached] = useState(false);
  const [fetchError, setFetchError] = useState(false);
  const [reloadTrigger, setReloadTrigger] = useState(0);

  // 5. Routine Compare State
  const [compareSettings, setCompareSettings] = useState<{
    active: boolean;
    secondaryTarget: ActiveRoutineTarget | null;
    priority: 'primary' | 'secondary';
    secondaryVisibility: 'block' | 'hidden';
    showFreeTimeHighlight: boolean;
  }>({
    active: false,
    secondaryTarget: null,
    priority: 'primary',
    secondaryVisibility: 'block',
    showFreeTimeHighlight: true,
  });

  const [secondaryLiveSchedule, setSecondaryLiveSchedule] = useState<RoutineClass[] | null>(null);

  // Derive full CompareState with guaranteed alignment to activeTarget
  const compareState: CompareState = useMemo(
    () => ({
      ...compareSettings,
      primaryTarget: activeTarget,
    }),
    [compareSettings, activeTarget]
  );

  // Read saved target and optional compare target from localStorage or URL on mount
  useEffect(() => {
    try {
      let teacherToUse: string | null = null;
      let secToUse: string | null = null;
      let subToUse: string | null = null;
      let compareParamToUse: string | null = null;

      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        teacherToUse = params.get('teacher') || params.get('t');
        secToUse = params.get('section') || params.get('s');
        subToUse = params.get('sub');
        compareParamToUse = params.get('compare') || params.get('c');
        const rawV = (params.get('view') || params.get('v'))?.toLowerCase();
        if (rawV === 'agenda' || rawV === 'day' || rawV === 'matrix') {
          setViewMode(rawV === 'matrix' ? 'matrix' : 'agenda');
          setHasExplicitViewMode(true);
        } else {
          // Default to day on mobile screens (< 768px), matrix (week view) on desktop
          const isMobile = window.innerWidth < 768;
          setViewMode(isMobile ? 'agenda' : 'matrix');
        }
      }

      let resolvedTarget: ActiveRoutineTarget | null = null;

      // 1. If explicit teacher in URL, prioritize
      if (teacherToUse) {
        const found = getFacultyByCode(teacherToUse);
        if (found) {
          resolvedTarget = { type: 'faculty', faculty: found };
        }
      }

      // 2. If explicit section in URL, prioritize
      if (!resolvedTarget) {
        const localSavedSub = localStorage.getItem('diu_routine_selected_subsection');
        const parsedUrlSec = secToUse ? splitSectionAndSubSection(secToUse) : null;
        const rawSub = subToUse || parsedUrlSec?.subSection || localSavedSub;
        const validSub: '1' | '2' | 'all' =
          rawSub === '1' || rawSub === '2' || rawSub === 'all' ? rawSub : 'all';

        if (secToUse) {
          const found = getSectionById(parsedUrlSec?.sectionId || secToUse);
          if (found) {
            resolvedTarget = { type: 'section', section: found, subSection: validSub };
          }
        }

        // 3. Fallback to localStorage preferences
        if (!resolvedTarget) {
          const savedType = localStorage.getItem('diu_routine_selected_type');
          if (savedType === 'faculty') {
            const savedFaculty = localStorage.getItem('diu_routine_selected_faculty');
            if (savedFaculty) {
              const found = getFacultyByCode(savedFaculty);
              if (found) {
                resolvedTarget = { type: 'faculty', faculty: found };
              }
            }
          }
        }

        if (!resolvedTarget) {
          const localSec = localStorage.getItem('diu_routine_selected_section');
          if (localSec) {
            const parsedLocalSec = splitSectionAndSubSection(localSec);
            const found = getSectionById(parsedLocalSec.sectionId || localSec);
            const fallbackSub: '1' | '2' | 'all' =
              subToUse === '1' || subToUse === '2' || subToUse === 'all'
                ? subToUse
                : parsedLocalSec.subSection ||
                  (localSavedSub === '1' || localSavedSub === '2' || localSavedSub === 'all'
                    ? localSavedSub
                    : 'all');
            if (found) {
              resolvedTarget = { type: 'section', section: found, subSection: fallbackSub };
            }
          }
        }
      }

      // Load saved version from storage
      const savedVersion = localStorage.getItem(SYNCED_VERSION_KEY);
      if (savedVersion && savedVersion.trim()) {
        setRoutineVersion(savedVersion.trim());
      }

      if (resolvedTarget) {
        setActiveTarget(resolvedTarget);
        setHasSavedPreference(true);
      } else {
        setHasSavedPreference(false);
        // Automatically open the standard Select Routine modal directly for new visitors
        setIsSectionPickerOpen(true);
      }

      // Check if compare target was passed in URL
      if (compareParamToUse) {
        const parsedCompare = parseTargetParam(compareParamToUse);
        if (parsedCompare && resolvedTarget && !isSameEntity(resolvedTarget, parsedCompare)) {
          setCompareSettings((prev) => ({
            ...prev,
            active: true,
            secondaryTarget: parsedCompare,
            priority: 'primary',
            secondaryVisibility: 'block',
            showFreeTimeHighlight: true,
          }));
          setViewMode('matrix');
          setHasExplicitViewMode(true);
        }
      }
    } catch {
      // Ignore storage errors
    } finally {
      setIsInitialized(true);
    }
  }, []);

  // Responsively adapt viewMode on width resize if user hasn't explicitly toggled it and not in compare mode
  useEffect(() => {
    if (hasExplicitViewMode || compareSettings.active) return;

    let prevWidth = typeof window !== 'undefined' ? window.innerWidth : 1024;

    const handleResize = () => {
      const currentWidth = window.innerWidth;
      // On mobile browsers, scrolling down/up triggers 'resize' when the top address bar hides/shows.
      // We only care about horizontal width changes (device rotation or desktop window resizing).
      if (Math.abs(currentWidth - prevWidth) < 20) return;

      const wasMobile = prevWidth < 768;
      const isMobile = currentWidth < 768;
      prevWidth = currentWidth;

      if (wasMobile !== isMobile) {
        setViewMode(isMobile ? 'agenda' : 'matrix');
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [hasExplicitViewMode, compareSettings.active]);

  // Wrapper for user-initiated view mode changes
  const handleUserViewModeChange = (mode: 'matrix' | 'agenda') => {
    setHasExplicitViewMode(true);
    setViewMode(mode);
  };

  // Save selected section to state, localStorage & URL
  const handleSelectSection = (newSec: SectionMeta, subSection?: '1' | '2' | 'all') => {
    const finalSub = subSection || 'all';
    const newTarget: ActiveRoutineTarget = { type: 'section', section: newSec, subSection: finalSub };
    const prevScheduleKey = activeTarget
      ? activeTarget.type === 'faculty'
        ? `faculty:${activeTarget.faculty.code.toUpperCase()}`
        : `section:${activeTarget.section.id.toUpperCase()}:${activeTarget.subSection}`
      : null;
    const nextScheduleKey = `section:${newSec.id.toUpperCase()}:${finalSub}`;
    setActiveTarget(newTarget);
    if (nextScheduleKey !== prevScheduleKey) {
      setLiveSchedule(null);
    }
    setHasSavedPreference(true);

    // If previously in compare mode and user selected a routine from normal search, exit compare mode
    if (compareSettings.active) {
      setCompareSettings({
        active: false,
        secondaryTarget: null,
        priority: 'primary',
        secondaryVisibility: 'block',
        showFreeTimeHighlight: true,
      });
      setSecondaryLiveSchedule(null);
    }

    try {
      localStorage.setItem('diu_routine_selected_type', 'section');
      localStorage.setItem('diu_routine_selected_section', newSec.id);
      localStorage.setItem('diu_routine_selected_subsection', finalSub);
      if (typeof window !== 'undefined') {
        const newUrl = new URL(window.location.href);
        newUrl.searchParams.delete('teacher');
        newUrl.searchParams.delete('t');
        if (finalSub !== 'all') {
          newUrl.searchParams.set('sub', finalSub);
        } else {
          newUrl.searchParams.delete('sub');
        }
        newUrl.searchParams.set('section', newSec.id);
        newUrl.searchParams.delete('compare');
        newUrl.searchParams.delete('c');
        window.history.replaceState({}, '', newUrl.toString());
      }
    } catch (e) {
      console.warn('LocalStorage / URL write error:', e);
    }
  };

  // Save selected subsection to state, localStorage & URL
  const handleSelectSubSection = (newSub: '1' | '2' | 'all') => {
    setActiveTarget((prev) => {
      if (prev && prev.type === 'section') {
        return { type: 'section', section: prev.section, subSection: newSub };
      }
      return prev;
    });
    setHasSavedPreference(true);
    try {
      localStorage.setItem('diu_routine_selected_subsection', newSub);
      if (typeof window !== 'undefined') {
        const newUrl = new URL(window.location.href);
        if (newSub !== 'all') {
          newUrl.searchParams.set('sub', newSub);
        } else {
          newUrl.searchParams.delete('sub');
        }
        if (compareState.active && compareState.secondaryTarget) {
          newUrl.searchParams.set('compare', targetToParamString(compareState.secondaryTarget));
        }
        window.history.replaceState({}, '', newUrl.toString());
      }
    } catch (e) {
      console.warn('LocalStorage write error:', e);
    }
  };

  // Save selected faculty to state, localStorage & URL
  const handleSelectFaculty = (newFaculty: FacultyMeta) => {
    const newTarget: ActiveRoutineTarget = { type: 'faculty', faculty: newFaculty };
    const prevScheduleKey = activeTarget
      ? activeTarget.type === 'faculty'
        ? `faculty:${activeTarget.faculty.code.toUpperCase()}`
        : `section:${activeTarget.section.id.toUpperCase()}:${activeTarget.subSection}`
      : null;
    const nextScheduleKey = `faculty:${newFaculty.code.toUpperCase()}`;
    setActiveTarget(newTarget);
    if (nextScheduleKey !== prevScheduleKey) {
      setLiveSchedule(null);
    }
    setHasSavedPreference(true);

    // If previously in compare mode and user selected a routine from normal search, exit compare mode
    if (compareSettings.active) {
      setCompareSettings({
        active: false,
        secondaryTarget: null,
        priority: 'primary',
        secondaryVisibility: 'block',
        showFreeTimeHighlight: true,
      });
      setSecondaryLiveSchedule(null);
    }

    try {
      localStorage.setItem('diu_routine_selected_type', 'faculty');
      localStorage.setItem('diu_routine_selected_faculty', newFaculty.code);
      if (typeof window !== 'undefined') {
        const newUrl = new URL(window.location.href);
        newUrl.searchParams.delete('section');
        newUrl.searchParams.delete('s');
        newUrl.searchParams.delete('sub');
        newUrl.searchParams.set('teacher', newFaculty.code);
        newUrl.searchParams.delete('compare');
        newUrl.searchParams.delete('c');
        window.history.replaceState({}, '', newUrl.toString());
      }
    } catch (e) {
      console.warn('LocalStorage / URL write error:', e);
    }
  };

  // System-wide Routine Version Update handler
  const handleSystemWideVersionUpdate = useCallback((newVer: string) => {
    const formatted = newVer.startsWith('v') ? newVer : `v${newVer}`;
    console.info(`[System Update] Triggering system-wide routine version update to ${formatted}`);
    purgeOldVersionCaches(formatted);
    setRoutineVersion(formatted);
    setReloadTrigger((prev) => prev + 1);
  }, []);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }

      if (e.key === '/') {
        e.preventDefault();
        setIsComparePickerOpen(false);
        setIsSectionPickerOpen(true);
      } else if (e.key === '+' || e.key === '=') {
        if (!isSectionPickerOpen) {
          e.preventDefault();
          setIsComparePickerOpen(true);
          setIsSectionPickerOpen(true);
        }
      } else if (e.key === 's' || e.key === 'S') {
        if (!isSectionPickerOpen) {
          e.preventDefault();
          setIsSyncModalOpen((prev) => !prev);
        }
      } else if (e.key === 'r' || e.key === 'R') {
        if (!isSectionPickerOpen) {
          e.preventDefault();
          setRoomFinderInitialRoom(null);
          setIsRoomFinderOpen((prev) => !prev);
        }
      } else if (e.key === 'm' || e.key === 'M') {
        setViewMode((prev) => (prev === 'agenda' ? 'matrix' : 'agenda'));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSectionPickerOpen]);

  // 1. Lightweight Version Check + Full Compact Offline Database Sync on mount
  useEffect(() => {
    let isCancelled = false;

    const ensureCompactBundleSynced = (expectedVer?: string) => {
      const existing = loadCompactBundleFromStorage();
      if (existing && (!expectedVer || existing.v === expectedVer)) {
        return;
      }
      fetch('/api/offline-bundle')
        .then((res) => (res.ok ? res.json() : null))
        .then((bundle: CompactRoutineBundle | null) => {
          if (!isCancelled && bundle && bundle.v && bundle.s) {
            saveCompactBundleToStorage(bundle);
          }
        })
        .catch(() => {});
    };

    ensureCompactBundleSynced();

    fetchRoutineVersionClient()
      .then((data) => {
        if (isCancelled || !data || !data.success || !data.version) return;

        const serverVersion = String(data.version).trim();
        const storedVersion =
          typeof window !== 'undefined'
            ? localStorage.getItem(SYNCED_VERSION_KEY)
            : null;

        ensureCompactBundleSynced(serverVersion);

        // If version info matches with currently synced version, do nothing: show cached data!
        if (storedVersion && serverVersion === storedVersion) {
          return;
        }

        // If version changes (or first sync), whole site's version changes!
        console.info(
          `[Routine Version] Upstream routine version updated to ${serverVersion}. Purging previous cache.`
        );
        purgeOldVersionCaches(serverVersion);
        setRoutineVersion(serverVersion);
        setReloadTrigger((prev) => prev + 1);
      });

    return () => {
      isCancelled = true;
    };
  }, []);

  // Cache helpers for offline and instant retrieval namespaced by routine version
  const getCacheKey = useCallback(
    (target: ActiveRoutineTarget, ver?: string) => {
      const v = ver || routineVersion;
      if (target.type === 'faculty') {
        return `diu_cached_routine_${v}_t_${target.faculty.code.toUpperCase()}`;
      }
      return `diu_cached_routine_${v}_s2_${target.section.id}_sub_${target.subSection}`;
    },
    [routineVersion]
  );

  // Stable string primitive representing what routine needs to be fetched
  const activeScheduleKey = useMemo(() => {
    if (!activeTarget) return null;
    return activeTarget.type === 'faculty'
      ? `faculty:${activeTarget.faculty.code.toUpperCase()}`
      : `section:${activeTarget.section.id.toUpperCase()}:${activeTarget.subSection}`;
  }, [activeTarget]);

  // Keep target and reload triggers tracked across renders
  const activeTargetRef = useRef(activeTarget);
  useEffect(() => {
    activeTargetRef.current = activeTarget;
  }, [activeTarget]);

  const activeEventSectionId = useMemo(() => {
    if (!isInitialized || !activeTarget) return null;
    return activeTarget.type === 'section'
      ? normalizeParentSectionId(activeTarget.section.id)
      : 'ALL';
  }, [isInitialized, activeTarget]);

  const lastEventSectionIdRef = useRef<string | null>(null);

  // Dedicated effect to fetch active event overrides for the selected parent section or department
  useEffect(() => {
    if (!activeEventSectionId) return;

    let isCancelled = false;
    const isSectionChanged = lastEventSectionIdRef.current !== activeEventSectionId;
    lastEventSectionIdRef.current = activeEventSectionId;
    const eventsCacheKey = `diu_cached_events_v2_${activeEventSectionId}`;

    if (isSectionChanged) {
      let hydratedFromCache = false;
      try {
        if (typeof window !== 'undefined') {
          const cachedRaw = localStorage.getItem(eventsCacheKey);
          if (cachedRaw) {
            const parsed = JSON.parse(cachedRaw);
            if (Array.isArray(parsed)) {
              setEventOverrides(parsed);
              hydratedFromCache = true;
            }
          }
        }
      } catch {
        // Ignore parse errors
      }
      if (!hydratedFromCache) {
        setEventOverrides([]);
      }
    }

    fetch(
      `/api/events?section=${encodeURIComponent(activeEventSectionId)}`,
      reloadTrigger > 0 ? { cache: 'no-store' } : undefined
    )
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((evData) => {
        if (!isCancelled && evData.success && Array.isArray(evData.events)) {
          setEventOverrides(evData.events);
          try {
            if (typeof window !== 'undefined') {
              localStorage.setItem(eventsCacheKey, JSON.stringify(evData.events));
            }
          } catch {
            // Ignore storage quota errors
          }
        }
      })
      .catch((err) => {
        console.warn('Failed to load event overrides:', err);
      });

    return () => {
      isCancelled = true;
    };
  }, [activeEventSectionId, reloadTrigger]);

  const lastReloadTriggerRef = useRef(reloadTrigger);

  // Fetch live schedule whenever activeScheduleKey, routineVersion, or manual reloadTrigger changes
  useEffect(() => {
    if (!isInitialized || !hasSavedPreference || !activeScheduleKey || !activeTargetRef.current) {
      return;
    }

    let isCancelled = false;
    const currentTarget = activeTargetRef.current;
    const currentVersion = routineVersion;
    const cacheKey = getCacheKey(currentTarget, currentVersion);
    const isManualReload = lastReloadTriggerRef.current !== reloadTrigger;
    lastReloadTriggerRef.current = reloadTrigger;

    // 1. Try reading cached schedule from localStorage
    let cachedData: { classes: RoutineClass[]; version?: string } | null = null;
    try {
      if (typeof window !== 'undefined') {
        const raw = localStorage.getItem(cacheKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed.classes) && parsed.classes.length > 0) {
            // Invalidate legacy cached faculty routine if it had the 'Common' section bug
            const hasLegacyCommonSection =
              currentTarget.type === 'faculty' &&
              parsed.classes.some((c: RoutineClass) => c.sectionId === 'Common');

            // Invalidate legacy cached student routine if lab subsections were missing or unfiltered
            const hasInvalidStudentSubSection =
              currentTarget.type === 'section' &&
              currentTarget.subSection !== 'all' &&
              parsed.classes.some(
                (c: RoutineClass) =>
                  c.subSection && c.subSection !== currentTarget.subSection
              );

            // Invalidate any stale v5.1 cache where all classes collapsed onto Saturday
            const hasSingleDayCollapseAnomaly =
              parsed.classes.length >= 4 &&
              new Set(parsed.classes.map((c: RoutineClass) => c.dayOfWeek)).size === 1;

            if (!hasLegacyCommonSection && !hasInvalidStudentSubSection && !hasSingleDayCollapseAnomaly) {
              cachedData = {
                classes: parsed.classes,
                version: parsed.version || currentVersion,
              };
            }
          }
        }
      }
    } catch {
      // Ignore localStorage parse errors
    }

    // Fallback to full compact offline database if per-section cache is empty and browser is offline
    if (!cachedData && typeof navigator !== 'undefined' && !navigator.onLine) {
      const bundleHit = getOfflineScheduleFromBundle(currentTarget);
      if (bundleHit) {
        setLiveSchedule(bundleHit.classes);
        setIsOfflineCached(true);
        setFetchError(false);
        setIsScheduleLoading(false);
        return;
      }
    }

    // If version info matches and cached data exists, show cached data!
    if (cachedData && !isManualReload) {
      setLiveSchedule(cachedData.classes);
      setIsOfflineCached(false);
      setFetchError(false);
      setIsScheduleLoading(false);
      return;
    }

    if (cachedData && isManualReload) {
      // Show existing cached data while updating in background
      setLiveSchedule(cachedData.classes);
      setIsScheduleLoading(true);
    } else {
      setLiveSchedule(null);
      setIsScheduleLoading(true);
      setFetchError(false);
      setIsOfflineCached(false);
    }

    const versionParam = `&v=${encodeURIComponent(currentVersion)}`;
    const cacheBuster = isManualReload ? `&t=${Date.now()}` : '';
    const endpoint =
      currentTarget.type === 'faculty'
        ? `/api/schedule?teacher=${encodeURIComponent(currentTarget.faculty.code)}${versionParam}${cacheBuster}`
        : `/api/schedule?section=${currentTarget.section.id}&sub=${currentTarget.subSection}${versionParam}${cacheBuster}`;

    fetch(endpoint, isManualReload ? { cache: 'no-store' } : undefined)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!isCancelled && data.success) {
          if (Array.isArray(data.classes)) {
            setLiveSchedule(data.classes);
            setIsOfflineCached(false);
            setFetchError(false);
            // Cache everything user loads in browser
            try {
              if (typeof window !== 'undefined') {
                localStorage.setItem(
                  cacheKey,
                  JSON.stringify({
                    classes: data.classes,
                    version: data.version || currentVersion,
                    cachedAt: Date.now(),
                  })
                );
                localStorage.setItem(SYNCED_VERSION_KEY, currentVersion);
              }
            } catch {
              // Ignore storage quota errors
            }
          }
          if (data.version && data.version !== routineVersion) {
            setRoutineVersion(data.version);
            if (typeof window !== 'undefined') {
              localStorage.setItem(SYNCED_VERSION_KEY, data.version);
            }
          }
          // Only update faculty metadata if properties actually changed to avoid infinite render loops
          if (data.faculty && currentTarget.type === 'faculty') {
            setActiveTarget((prev) => {
              if (!prev || prev.type !== 'faculty') return prev;
              const f = prev.faculty;
              const nf = data.faculty;
              if (
                f.phone === nf.phone &&
                f.room === nf.room &&
                f.name === nf.name &&
                f.designation === nf.designation &&
                f.department === nf.department &&
                f.email === nf.email
              ) {
                return prev;
              }
              return { ...prev, faculty: { ...f, ...nf } };
            });
          }
        } else if (!isCancelled && !data.success) {
          throw new Error(data.error || 'Failed to fetch schedule');
        }
      })
      .catch((err) => {
        console.warn('Live routine fetch failed:', err);
        if (!isCancelled) {
          if (cachedData) {
            // We have real cached data, mark as viewing offline cached version
            setIsOfflineCached(true);
            setFetchError(false);
          } else {
            const bundleHit = getOfflineScheduleFromBundle(currentTarget);
            if (bundleHit) {
              setLiveSchedule(bundleHit.classes);
              setIsOfflineCached(true);
              setFetchError(false);
            } else {
              // No cache available and network failed
              setFetchError(true);
            }
          }
        }
      })
      .finally(() => {
        if (!isCancelled) {
          setIsScheduleLoading(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [activeScheduleKey, isInitialized, hasSavedPreference, reloadTrigger, routineVersion, getCacheKey]);

  // Fetch secondary live schedule whenever compare target changes
  const secondaryTargetKey =
    compareState.active && compareState.secondaryTarget
      ? targetToParamString(compareState.secondaryTarget)
      : null;

  const secondaryTargetRef = useRef(compareState.secondaryTarget);
  useEffect(() => {
    secondaryTargetRef.current = compareState.secondaryTarget;
  }, [compareState.secondaryTarget]);

  useEffect(() => {
    if (!secondaryTargetKey || !secondaryTargetRef.current) {
      return;
    }

    let isCancelled = false;
    const target = secondaryTargetRef.current;
    const secondaryCacheKey = getCacheKey(target, routineVersion);

    // Check cached secondary schedule
    let cachedSecondary: { classes: RoutineClass[]; version?: string } | null = null;
    try {
      if (typeof window !== 'undefined') {
        const raw = localStorage.getItem(secondaryCacheKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed.classes) && parsed.classes.length > 0) {
            const hasLegacyCommonSection =
              target.type === 'faculty' &&
              parsed.classes.some((c: RoutineClass) => c.sectionId === 'Common');

            if (!hasLegacyCommonSection) {
              cachedSecondary = {
                classes: parsed.classes,
                version: parsed.version || routineVersion,
              };
            }
          }
        }
      }
    } catch {
      // Ignore
    }

    if (target.type === 'section') {
      const parentSecId = normalizeParentSectionId(target.section.id);
      const secEventsCacheKey = `diu_cached_events_v2_${parentSecId}`;
      let hasCachedSecEvents = false;
      try {
        if (typeof window !== 'undefined') {
          hasCachedSecEvents = Boolean(localStorage.getItem(secEventsCacheKey));
        }
      } catch {
        // Ignore
      }
      if (!hasCachedSecEvents) {
        fetch(`/api/events?section=${encodeURIComponent(parentSecId)}`)
          .then((res) => (res.ok ? res.json() : null))
          .then((evData) => {
            if (!isCancelled && evData?.success && Array.isArray(evData.events)) {
              try {
                if (typeof window !== 'undefined') {
                  localStorage.setItem(secEventsCacheKey, JSON.stringify(evData.events));
                }
              } catch {
                // Ignore storage quota errors
              }
            }
          })
          .catch(() => {});
      }
    }

    if (cachedSecondary) {
      setSecondaryLiveSchedule(cachedSecondary.classes);
      return () => {
        isCancelled = true;
      };
    }

    const versionParam = `&v=${encodeURIComponent(routineVersion)}`;
    const endpoint =
      target.type === 'faculty'
        ? `/api/schedule?teacher=${encodeURIComponent(target.faculty.code)}${versionParam}`
        : `/api/schedule?section=${target.section.id}&sub=${target.subSection}${versionParam}`;

    fetch(endpoint)
      .then((res) => res.json())
      .then((data) => {
        if (!isCancelled && data.success && Array.isArray(data.classes)) {
          setSecondaryLiveSchedule(data.classes);
          // Cache everything user loads in browser
          try {
            if (typeof window !== 'undefined') {
              localStorage.setItem(
                secondaryCacheKey,
                JSON.stringify({
                  classes: data.classes,
                  version: data.version || routineVersion,
                  cachedAt: Date.now(),
                })
              );
            }
          } catch {
            // Ignore
          }
        }
      })
      .catch((err) => {
        console.warn('Secondary routine fetch fallback:', err);
        if (!isCancelled) {
          const bundleHit = getOfflineScheduleFromBundle(target);
          if (bundleHit) {
            setSecondaryLiveSchedule(bundleHit.classes);
          }
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [secondaryTargetKey, getCacheKey, routineVersion]);

  // Current real schedule (never synthetic mock data)
  const currentSchedule = useMemo(() => {
    if (!hasSavedPreference || !activeTarget) {
      return [];
    }
    return liveSchedule || [];
  }, [hasSavedPreference, activeTarget, liveSchedule]);

  // Ensure Final Exams always render even during Compare Swap, loading, offline mode, or transient /api/events errors
  const effectiveEventOverrides = useMemo(() => {
    if (!activeEventSectionId || activeEventSectionId === 'ALL') {
      return eventOverrides;
    }
    const localFinalExams = buildFinalExamsForSection(activeEventSectionId, currentSchedule);
    if (localFinalExams.length === 0) {
      return eventOverrides;
    }
    const serverFinalDates = new Set(
      eventOverrides
        .filter((ev) => ev.type === 'exam' && ev.id.startsWith('final-'))
        .map((ev) => ev.date)
    );
    const missingFinals = localFinalExams.filter((ev) => !serverFinalDates.has(ev.date));
    return missingFinals.length > 0 ? [...eventOverrides, ...missingFinals] : eventOverrides;
  }, [activeEventSectionId, eventOverrides, currentSchedule]);

  // Secondary real schedule (never synthetic mock data)
  const secondarySchedule = useMemo(() => {
    if (!compareState.active || !compareState.secondaryTarget) return [];
    return secondaryLiveSchedule || [];
  }, [compareState.active, compareState.secondaryTarget, secondaryLiveSchedule]);

  // Compute shared free slots between primary and secondary schedules
  const sharedFreeSlotsMap = useMemo(() => {
    if (!compareState.active || !compareState.secondaryTarget) {
      const empty: Record<DayOfWeek, FreeTimeSlot[]> = {
        SATURDAY: [],
        SUNDAY: [],
        MONDAY: [],
        TUESDAY: [],
        WEDNESDAY: [],
        THURSDAY: [],
      };
      return empty;
    }
    return calculateSharedFreeTime(currentSchedule, secondarySchedule, 30);
  }, [compareState.active, compareState.secondaryTarget, currentSchedule, secondarySchedule]);

  // Add target to compare
  const handleSelectCompareTarget = (target: ActiveRoutineTarget) => {
    if (activeTarget && isSameEntity(activeTarget, target)) {
      console.warn('[Compare] Cannot compare entity with itself');
      return;
    }

    setCompareSettings({
      active: true,
      secondaryTarget: target,
      priority: 'primary',
      secondaryVisibility: 'block',
      showFreeTimeHighlight: true,
    });
    setHasExplicitViewMode(true);
    setViewMode('matrix'); // Compare mode is only for week view
    setSecondaryLiveSchedule(null);
    setIsComparePickerOpen(false);
    setIsSectionPickerOpen(false);
    try {
      if (typeof window !== 'undefined') {
        const newUrl = new URL(window.location.href);
        newUrl.searchParams.set('compare', targetToParamString(target));
        window.history.replaceState({}, '', newUrl.toString());
      }
    } catch (e) {
      console.warn('URL write error:', e);
    }
  };

  // Remove comparison routine
  const handleRemoveCompare = () => {
    setCompareSettings((prev) => ({
      ...prev,
      active: false,
      secondaryTarget: null,
    }));
    setSecondaryLiveSchedule(null);
    try {
      if (typeof window !== 'undefined') {
        const newUrl = new URL(window.location.href);
        newUrl.searchParams.delete('compare');
        newUrl.searchParams.delete('c');
        window.history.replaceState({}, '', newUrl.toString());
      }
    } catch (e) {
      console.warn('URL remove error:', e);
    }
  };

  // Swap primary and secondary routines with instant state & cache exchange
  const handleSwapPriority = () => {
    if (!compareSettings.active || !compareSettings.secondaryTarget || !activeTarget) {
      return;
    }

    const oldPrimary = activeTarget;
    const oldSecondary = compareSettings.secondaryTarget;

    // Cache current schedules so swap has zero loading lag
    if (liveSchedule) {
      try {
        localStorage.setItem(
          getCacheKey(oldPrimary, routineVersion),
          JSON.stringify({ classes: liveSchedule, version: routineVersion, cachedAt: Date.now() })
        );
      } catch {}
    }
    if (secondaryLiveSchedule) {
      try {
        localStorage.setItem(
          getCacheKey(oldSecondary, routineVersion),
          JSON.stringify({ classes: secondaryLiveSchedule, version: routineVersion, cachedAt: Date.now() })
        );
      } catch {}
    }

    // 1. Swap activeTarget and secondaryTarget
    setActiveTarget(oldSecondary);
    setCompareSettings((prev) => ({
      ...prev,
      secondaryTarget: oldPrimary,
      priority: 'primary',
    }));

    // 2. Swap cached live schedules in memory
    setLiveSchedule(secondaryLiveSchedule);
    setSecondaryLiveSchedule(liveSchedule);

    // 3. Update localStorage and URL for new primary & secondary
    try {
      if (oldSecondary.type === 'section') {
        localStorage.setItem('diu_routine_selected_type', 'section');
        localStorage.setItem('diu_routine_selected_section', oldSecondary.section.id);
        localStorage.setItem('diu_routine_selected_subsection', oldSecondary.subSection);
      } else {
        localStorage.setItem('diu_routine_selected_type', 'faculty');
        localStorage.setItem('diu_routine_selected_faculty', oldSecondary.faculty.code);
      }

      if (typeof window !== 'undefined') {
        const newUrl = new URL(window.location.href);
        if (oldSecondary.type === 'section') {
          newUrl.searchParams.delete('teacher');
          newUrl.searchParams.delete('t');
          newUrl.searchParams.set('section', oldSecondary.section.id);
          if (oldSecondary.subSection !== 'all') {
            newUrl.searchParams.set('sub', oldSecondary.subSection);
          } else {
            newUrl.searchParams.delete('sub');
          }
        } else {
          newUrl.searchParams.delete('section');
          newUrl.searchParams.delete('s');
          newUrl.searchParams.delete('sub');
          newUrl.searchParams.set('teacher', oldSecondary.faculty.code);
        }

        // Secondary target is now oldPrimary
        newUrl.searchParams.set('compare', targetToParamString(oldPrimary));
        window.history.replaceState({}, '', newUrl.toString());
      }
    } catch (e) {
      console.warn('LocalStorage / URL swap error:', e);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-[#080d1a] dark:text-slate-100 antialiased pb-20 sm:pb-0 print:pb-0 relative transition-colors duration-150">
      {/* Background Ambience */}
      <div
        className="fixed inset-0 pointer-events-none -z-10 bg-[radial-gradient(ellipse_80%_50%_at_50%_-10%,rgba(16,185,129,0.06),rgba(14,165,233,0.03),transparent_60%)] dark:bg-[radial-gradient(ellipse_80%_60%_at_50%_-15%,rgba(16,185,129,0.08),rgba(14,165,233,0.04),transparent_70%)] print:hidden"
        aria-hidden="true"
      />

      {/* Top HUD Navbar */}
      <Navbar
        selectedSection={selectedSection}
        selectedSubSection={selectedSubSection}
        activeTarget={activeTarget}
        compareState={compareState}
        hasSavedPreference={hasSavedPreference}
        isOffline={isOfflineCached}
        onRetryOffline={() => setReloadTrigger((prev) => prev + 1)}
        onOpenSectionPicker={() => {
          setIsComparePickerOpen(false);
          setIsSectionPickerOpen(true);
        }}
        onOpenComparePicker={() => {
          setIsComparePickerOpen(true);
          setIsSectionPickerOpen(true);
        }}
        onSwapPriority={handleSwapPriority}
        onRemoveCompare={handleRemoveCompare}
        onOpenSyncModal={() => setIsSyncModalOpen(true)}
        onOpenRoomFinder={() => handleOpenRoomFinder()}
      />

      {/* Official Academic Print Header */}
      <div className="hidden print:block mx-auto max-w-7xl 2xl:max-w-[1600px] px-4 pt-4 mb-3 border-b-2 border-slate-900 pb-2">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Daffodil International University
            </h1>
            <p className="text-xs font-semibold text-slate-700">
              Department of Computer Science &amp; Engineering • Class Schedule
            </p>
          </div>
          <div className="text-right font-mono text-xs text-slate-700">
            {activeTarget?.type === 'faculty' ? (
              <>
                <div><strong className="text-slate-900 font-bold">{activeTarget.faculty.name}</strong></div>
                <div>Department: {activeTarget.faculty.department}</div>
                <div>Semester: Fall 2026 • Timezone: Asia/Dhaka (UTC+6)</div>
              </>
            ) : selectedSection ? (
              <>
                <div>Section: <strong className="text-slate-900 font-bold">{selectedSection.id}</strong> ({selectedSection.batch})</div>
                <div>Subgroup: {selectedSubSection === 'all' ? 'All Classes' : `Sub ${selectedSection.sectionLetter}${selectedSubSection}`}</div>
                <div>Semester: Fall 2026 • Timezone: Asia/Dhaka (UTC+6)</div>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <main id="main-content" className="flex-1 w-full mx-auto max-w-7xl 2xl:max-w-[1600px] px-2 sm:px-6 pt-2 sm:pt-4 space-y-3 sm:space-y-4 print:py-0 print:px-2">
        {/* Semantic H1 matching exact title and brand query */}
        <h1 className="sr-only">DIU Routine Calendar Sync | Daffodil International University</h1>

        {/* Fetch failure when no cached routine is available */}
        {fetchError && currentSchedule.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 sm:p-10 text-center rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/50 dark:bg-slate-900/50 backdrop-blur-xs my-6">
            <div className="w-11 h-11 rounded-2xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/60 flex items-center justify-center text-amber-600 dark:text-amber-400 mb-3">
              <WifiOff className="w-5 h-5" />
            </div>
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-200 mb-1">
              Couldn&apos;t Load Routine
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mb-4">
              Check your connection and retry.
            </p>
            <button
              onClick={() => {
                setFetchError(false);
                setIsScheduleLoading(true);
                setReloadTrigger((prev) => prev + 1);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm shadow-emerald-600/20 transition-all cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          </div>
        ) : !isInitialized || !hasSavedPreference || (isScheduleLoading && currentSchedule.length === 0) ? (
          <TimetableSkeleton
            viewMode={viewMode}
            isLoading={Boolean(hasSavedPreference && isScheduleLoading)}
          />
        ) : (
          <TimetableGrid
            section={selectedSection}
            subSection={selectedSubSection}
            activeTarget={activeTarget}
            classes={currentSchedule}
            eventOverrides={effectiveEventOverrides}
            compareState={compareState}
            secondaryClasses={secondarySchedule}
            sharedFreeSlotsMap={sharedFreeSlotsMap}
            viewMode={viewMode}
            onViewModeChange={handleUserViewModeChange}
            activeDay={activeDay}
            onActiveDayChange={setActiveDay}
            routineVersion={routineVersion}
            onVersionChange={handleSystemWideVersionUpdate}
            onOpenFacultyInfo={handleOpenFacultyInfo}
            onOpenSectionInfo={handleOpenSectionInfo}
          />
        )}
      </main>

      {/* Persistent Mobile Bottom Bar */}
      <StickySyncBar
        section={selectedSection}
        subSection={selectedSubSection}
        activeTarget={activeTarget}
        compareState={compareState}
        hasSavedPreference={hasSavedPreference}
        onOpenSectionPicker={() => {
          setIsComparePickerOpen(false);
          setIsSectionPickerOpen(true);
        }}
        onOpenComparePicker={() => {
          setIsComparePickerOpen(true);
          setIsSectionPickerOpen(true);
        }}
        onSwapPriority={handleSwapPriority}
        onRemoveCompare={handleRemoveCompare}
        onOpenSyncModal={() => setIsSyncModalOpen(true)}
        onOpenRoomFinder={() => handleOpenRoomFinder()}
      />

      {/* Unified Search Modal for Sections and Teachers */}
      <SectionSelector
        sections={ALL_SECTIONS}
        selectedSection={selectedSection}
        selectedSubSection={selectedSubSection}
        activeTarget={activeTarget}
        onSelectSection={handleSelectSection}
        onSelectSubSection={handleSelectSubSection}
        onSelectFaculty={handleSelectFaculty}
        isCompareMode={isComparePickerOpen}
        onToggleCompareMode={(enabled) => setIsComparePickerOpen(enabled)}
        onSelectCompareTarget={handleSelectCompareTarget}
        onOpenRoomFinder={handleOpenRoomFinder}
        isOpen={isSectionPickerOpen || isComparePickerOpen}
        onClose={() => {
          setIsSectionPickerOpen(false);
          setIsComparePickerOpen(false);
        }}
      />

      {/* Room Finder Modal */}
      <RoomFinderModal
        isOpen={isRoomFinderOpen}
        initialRoom={roomFinderInitialRoom}
        onClose={() => {
          setIsRoomFinderOpen(false);
          setRoomFinderInitialRoom(null);
        }}
        onNavigateToSection={(sectionId) => {
          const sec = getSectionById(sectionId);
          if (sec) {
            handleSelectSection(sec);
          }
        }}
        onNavigateToFaculty={(facultyCode) => {
          const fac = getFacultyByCode(facultyCode);
          if (fac) {
            handleSelectFaculty(fac);
          } else {
            handleSelectFaculty({
              code: facultyCode,
              name: facultyCode,
              department: 'CSE',
            });
          }
        }}
      />

      {/* Calendar Subscription Sheet */}
      <SubscriptionActions
        section={selectedSection}
        subSection={selectedSubSection}
        activeTarget={activeTarget}
        isOpen={isSyncModalOpen}
        onClose={() => setIsSyncModalOpen(false)}
      />

      {/* Faculty Profile Modal */}
      <FacultyInfoModal
        isOpen={isFacultyInfoOpen}
        facultyCode={facultyInfoCode}
        originPoint={facultyInfoOrigin}
        initialFaculty={
          facultyInfoInitial ||
          (activeTarget?.type === 'faculty' && activeTarget.faculty.code === facultyInfoCode
            ? activeTarget.faculty
            : null)
        }
        activeTarget={activeTarget}
        compareState={compareState}
        onClose={() => {
          setIsFacultyInfoOpen(false);
          setFacultyInfoCode(null);
          setFacultyInfoReturnSection(null);
          setFacultyInfoInitial(null);
          setFacultyInfoOrigin(null);
        }}
        returnSectionId={facultyInfoReturnSection}
        onBackToSection={(secId) => {
          setIsFacultyInfoOpen(false);
          setFacultyInfoReturnSection(null);
          setFacultyInfoOrigin(null);
          handleOpenSectionInfo(secId);
        }}
        onCompareWithFaculty={(fac) => {
          setIsFacultyInfoOpen(false);
          setFacultyInfoOrigin(null);
          handleSelectCompareTarget({ type: 'faculty', faculty: fac });
        }}
        onOpenComparePicker={() => {
          setIsFacultyInfoOpen(false);
          setFacultyInfoOrigin(null);
          setIsComparePickerOpen(true);
          setIsSectionPickerOpen(true);
        }}
        onNavigateToFaculty={(fac) => {
          setIsFacultyInfoOpen(false);
          setFacultyInfoOrigin(null);
          handleSelectFaculty(fac);
        }}
      />

      {/* Section Info Modal */}
      <SectionInfoModal
        isOpen={isSectionInfoOpen}
        sectionId={sectionInfoTargetId}
        initialClasses={
          activeTarget?.type === 'section' && activeTarget.section.id === sectionInfoTargetId
            ? currentSchedule
            : null
        }
        activeTarget={activeTarget}
        compareState={compareState}
        onClose={() => {
          setIsSectionInfoOpen(false);
          setSectionInfoTargetId(null);
        }}
        onCompareWithSection={(sec) => {
          handleSelectCompareTarget({ type: 'section', section: sec, subSection: 'all' });
        }}
        onOpenComparePicker={() => {
          setIsSectionInfoOpen(false);
          setIsComparePickerOpen(true);
          setIsSectionPickerOpen(true);
        }}
        onNavigateToSection={(sec) => {
          handleSelectSection(sec);
        }}
        onOpenFacultyInfo={(code, initial, origin) => {
          handleOpenFacultyInfo(code, sectionInfoTargetId || undefined, initial, origin);
        }}
      />

      {/* App Footer */}
      <footer className="mt-auto w-full border-t border-slate-200/80 bg-slate-100/50 py-5 text-center text-xs text-slate-500 dark:border-slate-800/80 dark:bg-slate-950/50 dark:text-slate-400 print:hidden">
        <div className="mx-auto max-w-2xl px-4 space-y-2.5">
          <div className="flex items-center justify-center gap-4 text-[11px]">
            <Link href="/docs" className="hover:text-emerald-600 dark:hover:text-emerald-400 underline transition-colors">
              Setup Guide
            </Link>
            <button
              type="button"
              onClick={() => {
                setIsComparePickerOpen(false);
                setIsSectionPickerOpen(true);
              }}
              className="hover:text-emerald-600 dark:hover:text-emerald-400 underline transition-colors cursor-pointer"
            >
              Change Routine
            </button>
          </div>

          {/* Developer Attribution Tag */}
          <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-800/80 flex flex-wrap items-center justify-center gap-3 text-xs">
            <a
              href="https://github.com/6ayzid"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-800 hover:text-emerald-600 dark:text-slate-200 dark:hover:text-emerald-400 transition-colors"
            >
              <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
              </svg>
              <span>@6ayzid</span>
            </a>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">•</span>
            <a
              href="https://linkedin.com/in/6ayzid"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400 transition-colors"
            >
              <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.46 10.9v7.6h2.8v-7.6h-2.8M7.86 6.5a1.63 1.63 0 1 0 0 3.26 1.63 1.63 0 0 0 0-3.26z" />
              </svg>
              <span>LinkedIn</span>
            </a>
            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">•</span>
            <a
              href="https://t.me/bayzidx"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-sky-500 dark:text-slate-400 dark:hover:text-sky-400 transition-colors"
            >
              <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 0 0-.05-.18c-.06-.05-.14-.03-.21-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.75-.55 2.92-1.27 4.86-2.11 5.83-2.51 2.78-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .38z" />
              </svg>
              <span>Telegram</span>
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
