import { ClassEventOverride } from '@/types/events';
import staticOverrides from '@/data/event-overrides.json';
import { getRoutineGatewayUrl } from './gateway-config';
import { robustFetch } from './robust-fetch';
import { getMidtermExamsForSection, getAllBatchMidtermOverrides } from '@/data/midterm-exams';
import { getFinalExamsForSection, getAllBatchFinalOverrides, FINAL_EXAM_PERIOD } from '@/data/final-exams';
import { normalizeParentSectionId } from '@/data/sections';

/**
 * Retrieves all active event overrides (Midterm/Final exams, quizzes, assignments, cancellations, makeup classes)
 * for a specific section.
 *
 * Checks live upstream gateway first (if available), then falls back to local data,
 * and seamlessly merges the official Midterm and Final Examination schedules.
 */
export async function getEventOverridesForSection(
  sectionId: string
): Promise<ClassEventOverride[]> {
  const normalizedSection = normalizeParentSectionId(sectionId);
  const batchNumber = normalizedSection.split('_')[0];
  const midtermExams = getMidtermExamsForSection(normalizedSection);
  const finalExams = getFinalExamsForSection(normalizedSection);

  // 1. Base stored local overrides (CR updates, quizzes, makeups, university holidays)
  const localList = (staticOverrides as ClassEventOverride[]).filter((ev) => {
    const s = ev.sectionId.toUpperCase().replace('-', '_');
    return (
      s === normalizedSection ||
      s === 'ALL' ||
      s === 'DEPARTMENT' ||
      s === `BATCH_${batchNumber}` ||
      s === batchNumber
    );
  });

  const map = new Map<string, ClassEventOverride>();
  for (const ev of localList) {
    map.set(ev.id, ev);
  }

  // 2. Overlay live routine gateway if configured
  try {
    const gateway = getRoutineGatewayUrl();
    if (gateway && normalizedSection !== 'ALL') {
      const res = await robustFetch<{ success: boolean; events?: ClassEventOverride[] }>(
        `${gateway}/api/events?section=${encodeURIComponent(normalizedSection)}`,
        { timeout: 3500 }
      );
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.events)) {
          for (const ev of data.events) {
            map.set(ev.id, ev);
          }
        }
      }
    }
  } catch (err) {
    // Graceful fallback to static overrides
    console.warn(`Upstream events fetch failed for section ${normalizedSection}:`, err);
  }

  // 3. Seamlessly merge official Midterm and Final Examination schedules
  for (const ev of midtermExams) {
    map.set(ev.id, ev);
  }
  for (const ev of finalExams) {
    map.set(ev.id, ev);
  }

  // Filter out non-exam events after semester end (December 15, 2026), while allowing Final Exams through Dec 24
  return Array.from(map.values()).filter((ev) => {
    if (!ev.date) return true;
    const d = ev.date.trim();
    return ev.type === 'exam' ? d <= FINAL_EXAM_PERIOD.endDate : d <= '2026-12-15';
  });
}

/**
 * Returns all stored event overrides across all sections including midterm and final exam routines.
 */
export async function getAllEventOverrides(): Promise<ClassEventOverride[]> {
  const allMidterm = getAllBatchMidtermOverrides();
  const allFinal = getAllBatchFinalOverrides();
  const map = new Map<string, ClassEventOverride>();
  for (const ev of staticOverrides as ClassEventOverride[]) {
    map.set(ev.id, ev);
  }
  for (const ev of allMidterm) {
    map.set(ev.id, ev);
  }
  for (const ev of allFinal) {
    map.set(ev.id, ev);
  }
  return Array.from(map.values()).filter((ev) => {
    if (!ev.date) return true;
    const d = ev.date.trim();
    return ev.type === 'exam' ? d <= FINAL_EXAM_PERIOD.endDate : d <= '2026-12-15';
  });
}
