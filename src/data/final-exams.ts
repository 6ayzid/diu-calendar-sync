import { RoutineClass } from '@/types/schedule';
import { ClassEventOverride } from '@/types/events';
import officialRoutine from '@/data/official-routine.json';
import { normalizeParentSectionId } from '@/data/sections';
import { buildFinalExamsForSection } from './final-exams-data';

export * from './final-exams-data';

/**
 * Returns final exam overrides for a specific section.
 * Resolves elective courses (Batches 64 & 65) dynamically based on the section's enrolled courses.
 */
export function getFinalExamsForSection(sectionId: string): ClassEventOverride[] {
  if (!sectionId || sectionId === 'ALL') return [];

  const normalizedSection = normalizeParentSectionId(sectionId);
  if (!normalizedSection || normalizedSection === 'ALL') return [];

  const sectionClasses =
    (officialRoutine.sections as Record<string, RoutineClass[]>)[normalizedSection] || [];

  return buildFinalExamsForSection(normalizedSection, sectionClasses);
}
