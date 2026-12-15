import { DayOfWeek, RoutineClass } from '@/types/schedule';
import { ClassEventOverride } from '@/types/events';
import rawFinalSeatPlans from '@/data/final-seat-plans.json';
import { normalizeParentSectionId } from '@/data/sections';

export interface FinalSeatPlan {
  date: string;
  slot: 'A' | 'B' | 'C';
  courseCode: string;
  courseTitle: string;
  teacher?: string;
  section: string;
  rooms: [string, string][];
  roomString: string;
  total: number;
}

export const FINAL_SEAT_PLANS: FinalSeatPlan[] = rawFinalSeatPlans as FinalSeatPlan[];

// Fast indexed lookup by SECTION_DATE and SECTION_COURSE
const FINAL_SEAT_PLAN_INDEX = new Map<string, FinalSeatPlan>();
for (const plan of FINAL_SEAT_PLANS) {
  const sec = plan.section.toUpperCase().replace(/-/g, '_');
  FINAL_SEAT_PLAN_INDEX.set(`${sec}_${plan.date}`, plan);
  FINAL_SEAT_PLAN_INDEX.set(`${sec}_${plan.courseCode.toUpperCase()}`, plan);
}

export function getFinalSeatPlanForSection(
  sectionId: string,
  dateOrCourse: string
): FinalSeatPlan | undefined {
  const sec = normalizeParentSectionId(sectionId);
  return (
    FINAL_SEAT_PLAN_INDEX.get(`${sec}_${dateOrCourse}`) ||
    FINAL_SEAT_PLAN_INDEX.get(`${sec}_${dateOrCourse.toUpperCase()}`)
  );
}

/**
 * Final Examination Schedule — Fall 2026
 * Dept. of Computer Science and Engineering, Daffodil International University (DIU).
 *
 * Effective Exam Period: Thursday 17 December 2026 to Thursday 24 December 2026.
 * Note: Regular academic classes conclude on Tuesday 15 December 2026.
 */
export const FINAL_EXAM_PERIOD = {
  startDate: '2026-12-17',
  endDate: '2026-12-24',
  name: 'Final Examination, Fall 2026',
  description:
    'Final Examination for Dept. of CSE, Daffodil International University. Exams run from Thursday 17 December to Thursday 24 December 2026.',
};

export const FINAL_EXAM_DATES = [
  '2026-12-17', // Day 1 (Thursday)
  // 2026-12-18 is Friday (Weekend, no exams)
  '2026-12-19', // Day 2 (Saturday)
  '2026-12-20', // Day 3 (Sunday)
  '2026-12-21', // Day 4 (Monday)
  '2026-12-22', // Day 5 (Tuesday)
  '2026-12-23', // Day 6 (Wednesday)
  '2026-12-24', // Day 7 (Thursday)
] as const;

export function isFinalExamPeriod(isoDate?: string | null): boolean {
  if (!isoDate) return false;
  const d = isoDate.trim();
  return d >= FINAL_EXAM_PERIOD.startDate && d <= FINAL_EXAM_PERIOD.endDate;
}

export function isFinalExamDate(isoDate?: string | null): boolean {
  if (!isoDate) return false;
  return (FINAL_EXAM_DATES as readonly string[]).includes(isoDate.trim());
}

export interface RawFinalExamSlot {
  day: number;
  dayLabel: string;
  date: string;
  dayOfWeek: DayOfWeek;
  slot: 'A' | 'B' | 'C';
  startTime: string; // HH:mm
  endTime: string;   // HH:mm
  batch: number;
  courses: {
    code: string;
    title: string;
  }[];
}

/**
 * Master Raw Final Exam Schedule extracted from official FSIT Fall 2026 Routine
 */
export const RAW_FINAL_EXAMS: RawFinalExamSlot[] = [
  // ==========================================
  // Day 1: Thursday, 17 December 2026
  // ==========================================
  {
    day: 1,
    dayLabel: 'Day 1',
    date: '2026-12-17',
    dayOfWeek: 'THURSDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 73,
    courses: [{ code: 'CSE112', title: 'Computer Fundamentals' }],
  },
  {
    day: 1,
    dayLabel: 'Day 1',
    date: '2026-12-17',
    dayOfWeek: 'THURSDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 70,
    courses: [{ code: 'CSE213', title: 'Algorithms' }],
  },
  {
    day: 1,
    dayLabel: 'Day 1',
    date: '2026-12-17',
    dayOfWeek: 'THURSDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 72,
    courses: [{ code: 'CSE113', title: 'Programming and Problem Solving' }],
  },
  {
    day: 1,
    dayLabel: 'Day 1',
    date: '2026-12-17',
    dayOfWeek: 'THURSDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 67,
    courses: [{ code: 'CSE321', title: 'Computer Networks' }],
  },
  {
    day: 1,
    dayLabel: 'Day 1',
    date: '2026-12-17',
    dayOfWeek: 'THURSDAY',
    slot: 'C',
    startTime: '14:30',
    endTime: '16:30',
    batch: 68,
    courses: [{ code: 'CSE225', title: 'Data Communication' }],
  },
  {
    day: 1,
    dayLabel: 'Day 1',
    date: '2026-12-17',
    dayOfWeek: 'THURSDAY',
    slot: 'C',
    startTime: '14:30',
    endTime: '16:30',
    batch: 66,
    courses: [{ code: 'CSE326', title: 'Social and Professional Issues in Computing' }],
  },

  // ==========================================
  // Day 2: Saturday, 19 December 2026
  // ==========================================
  {
    day: 2,
    dayLabel: 'Day 2',
    date: '2026-12-19',
    dayOfWeek: 'SATURDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 71,
    courses: [{ code: 'CSE123', title: 'Data Structure' }],
  },
  {
    day: 2,
    dayLabel: 'Day 2',
    date: '2026-12-19',
    dayOfWeek: 'SATURDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 64,
    courses: [
      { code: 'CSE437', title: 'Computer Vision' },
      { code: 'CSE443', title: 'Web Computing' },
      { code: 'CSE451', title: 'Cloud Computing and Services' },
      { code: 'CSE473', title: 'Robotics' },
    ],
  },
  {
    day: 2,
    dayLabel: 'Day 2',
    date: '2026-12-19',
    dayOfWeek: 'SATURDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 65,
    courses: [{ code: 'CSE413', title: 'Computer Architecture and Organization' }],
  },
  {
    day: 2,
    dayLabel: 'Day 2',
    date: '2026-12-19',
    dayOfWeek: 'SATURDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 69,
    courses: [{ code: 'CSE221', title: 'Object Oriented Programming' }],
  },

  // ==========================================
  // Day 3: Sunday, 20 December 2026
  // ==========================================
  {
    day: 3,
    dayLabel: 'Day 3',
    date: '2026-12-20',
    dayOfWeek: 'SUNDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 73,
    courses: [{ code: 'MAT101', title: 'Mathematics - I' }],
  },
  {
    day: 3,
    dayLabel: 'Day 3',
    date: '2026-12-20',
    dayOfWeek: 'SUNDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 70,
    courses: [{ code: 'CSE212', title: 'Discrete Mathematics' }],
  },
  {
    day: 3,
    dayLabel: 'Day 3',
    date: '2026-12-20',
    dayOfWeek: 'SUNDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 72,
    courses: [{ code: 'MAT102', title: 'Mathematics-II: Calculus, Complex Variables and Linear Algebra' }],
  },
  {
    day: 3,
    dayLabel: 'Day 3',
    date: '2026-12-20',
    dayOfWeek: 'SUNDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 68,
    courses: [{ code: 'CSE223', title: 'Digital Logic Design' }],
  },
  {
    day: 3,
    dayLabel: 'Day 3',
    date: '2026-12-20',
    dayOfWeek: 'SUNDAY',
    slot: 'C',
    startTime: '14:30',
    endTime: '16:30',
    batch: 67,
    courses: [{ code: 'CSE315', title: 'Software Engineering' }],
  },
  {
    day: 3,
    dayLabel: 'Day 3',
    date: '2026-12-20',
    dayOfWeek: 'SUNDAY',
    slot: 'C',
    startTime: '14:30',
    endTime: '16:30',
    batch: 66,
    courses: [{ code: 'CSE316', title: 'Artificial Intelligence' }],
  },

  // ==========================================
  // Day 4: Monday, 21 December 2026
  // ==========================================
  {
    day: 4,
    dayLabel: 'Day 4',
    date: '2026-12-21',
    dayOfWeek: 'MONDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 65,
    courses: [
      { code: 'CSE431', title: 'Machine Learning' },
      { code: 'CSE441', title: 'UI and UX Design' },
      { code: 'CSE453', title: 'Wireless Sensor Network' },
      { code: 'CSE471', title: 'Introduction to Embedded Systems' },
    ],
  },
  {
    day: 4,
    dayLabel: 'Day 4',
    date: '2026-12-21',
    dayOfWeek: 'MONDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 64,
    courses: [
      { code: 'CSE438', title: 'Business Intelligence' },
      { code: 'CSE444', title: 'Software Architecture and Design Patterns' },
      { code: 'CSE452', title: 'Optical Fiber Communication' },
      { code: 'CSE474', title: 'VLSI Design' },
    ],
  },
  {
    day: 4,
    dayLabel: 'Day 4',
    date: '2026-12-21',
    dayOfWeek: 'MONDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 69,
    courses: [{ code: 'CSE215', title: 'Electronic Devices and Circuits' }],
  },
  {
    day: 4,
    dayLabel: 'Day 4',
    date: '2026-12-21',
    dayOfWeek: 'MONDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 71,
    courses: [{ code: 'PHY102', title: 'Physics - II' }],
  },

  // ==========================================
  // Day 5: Tuesday, 22 December 2026
  // ==========================================
  {
    day: 5,
    dayLabel: 'Day 5',
    date: '2026-12-22',
    dayOfWeek: 'TUESDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 73,
    courses: [{ code: 'ENG101', title: 'Basic Functional English and English Spoken' }],
  },
  {
    day: 5,
    dayLabel: 'Day 5',
    date: '2026-12-22',
    dayOfWeek: 'TUESDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 70,
    courses: [{ code: 'MAT211', title: 'Engineering Mathematics' }],
  },
  {
    day: 5,
    dayLabel: 'Day 5',
    date: '2026-12-22',
    dayOfWeek: 'TUESDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 72,
    courses: [{ code: 'ENG102', title: 'Writing and Comprehension' }],
  },
  {
    day: 5,
    dayLabel: 'Day 5',
    date: '2026-12-22',
    dayOfWeek: 'TUESDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 68,
    courses: [{ code: 'CSE228', title: 'Theory of Computation' }],
  },
  {
    day: 5,
    dayLabel: 'Day 5',
    date: '2026-12-22',
    dayOfWeek: 'TUESDAY',
    slot: 'C',
    startTime: '14:30',
    endTime: '16:30',
    batch: 67,
    courses: [{ code: 'CSE317', title: 'Microprocessor and Microcontrollers' }],
  },
  {
    day: 5,
    dayLabel: 'Day 5',
    date: '2026-12-22',
    dayOfWeek: 'TUESDAY',
    slot: 'C',
    startTime: '14:30',
    endTime: '16:30',
    batch: 66,
    courses: [{ code: 'CSE323', title: 'Operating Systems' }],
  },

  // ==========================================
  // Day 6: Wednesday, 23 December 2026
  // ==========================================
  {
    day: 6,
    dayLabel: 'Day 6',
    date: '2026-12-23',
    dayOfWeek: 'WEDNESDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 65,
    courses: [
      { code: 'CSE432', title: 'Natural Language Processing' },
      { code: 'CSE442', title: 'Software Quality Assurance' },
      { code: 'CSE454', title: 'Cyber Security and Forensics' },
      { code: 'CSE472', title: 'Internet of Things (IoT)' },
    ],
  },
  {
    day: 6,
    dayLabel: 'Day 6',
    date: '2026-12-23',
    dayOfWeek: 'WEDNESDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 71,
    courses: [{ code: 'CSE121', title: 'Electrical Circuits' }],
  },
  {
    day: 6,
    dayLabel: 'Day 6',
    date: '2026-12-23',
    dayOfWeek: 'WEDNESDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 69,
    courses: [{ code: 'AOL101', title: 'Art of Living' }],
  },

  // ==========================================
  // Day 7: Thursday, 24 December 2026
  // ==========================================
  {
    day: 7,
    dayLabel: 'Day 7',
    date: '2026-12-24',
    dayOfWeek: 'THURSDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 73,
    courses: [{ code: 'CSE115', title: 'Introduction to Biology and Chemistry for Computation' }],
  },
  {
    day: 7,
    dayLabel: 'Day 7',
    date: '2026-12-24',
    dayOfWeek: 'THURSDAY',
    slot: 'A',
    startTime: '09:00',
    endTime: '11:00',
    batch: 70,
    courses: [{ code: 'BNS101', title: 'Bangladesh Studies (History of Independence and Contemporary Issues)' }],
  },
  {
    day: 7,
    dayLabel: 'Day 7',
    date: '2026-12-24',
    dayOfWeek: 'THURSDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 72,
    courses: [{ code: 'PHY101', title: 'Physics-I' }],
  },
  {
    day: 7,
    dayLabel: 'Day 7',
    date: '2026-12-24',
    dayOfWeek: 'THURSDAY',
    slot: 'B',
    startTime: '11:45',
    endTime: '13:45',
    batch: 68,
    courses: [{ code: 'CSE227', title: 'Systems Analysis and Design' }],
  },
  {
    day: 7,
    dayLabel: 'Day 7',
    date: '2026-12-24',
    dayOfWeek: 'THURSDAY',
    slot: 'C',
    startTime: '14:30',
    endTime: '16:30',
    batch: 67,
    courses: [{ code: 'ACT327', title: 'Financial and Managerial Accounting' }],
  },
  {
    day: 7,
    dayLabel: 'Day 7',
    date: '2026-12-24',
    dayOfWeek: 'THURSDAY',
    slot: 'C',
    startTime: '14:30',
    endTime: '16:30',
    batch: 66,
    courses: [{ code: 'CSE328', title: 'Introduction to Data Science' }],
  },
];

export const STUDENT_EXAM_INSTRUCTIONS = [
  'Instructions for Students:',
  '1. No student will be allowed to sit for examination without clearing their payment to the university or showing proper document.',
  '2. Collect Admit Card or Payment Document from Accounts Section and bring it to the examination hall.',
  '3. Attend the examination strictly according to the sitting arrangement.',
  '4. Write your teachers’ initials (for respective courses & sections) correctly.',
  '5. Student ID card is mandatory to enter into the exam hall.',
  '6. Hang your student ID card with DIU Ribbon with clear visibility.',
].join('\n');

/**
 * Builds final exam overrides for a specific section given its enrolled classes,
 * enriched with official per-section Fall 2026 Final seat plan allocations.
 */
export function buildFinalExamsForSection(
  sectionId: string,
  sectionClasses: RoutineClass[] = []
): ClassEventOverride[] {
  if (!sectionId || sectionId === 'ALL') return [];

  const normalizedSection = normalizeParentSectionId(sectionId);
  if (!normalizedSection || normalizedSection === 'ALL') return [];
  const batchMatch = normalizedSection.match(/^(?:BATCH_)?([0-9]{2})/);
  if (!batchMatch) return [];
  const batchNum = parseInt(batchMatch[1], 10);

  // Batch 63 (Final Term / Thesis) has no written final examinations
  if (batchNum === 63) {
    return [];
  }

  const batchSlots = RAW_FINAL_EXAMS.filter((slot) => slot.batch === batchNum);
  if (batchSlots.length === 0) return [];

  const enrolledCourseCodes = new Set(
    sectionClasses.map((c) => c.courseCode.split('(')[0].trim().toUpperCase())
  );

  return batchSlots.map((slot) => {
    const dateSeatPlan = getFinalSeatPlanForSection(normalizedSection, slot.date);

    let resolvedCode = '';
    let resolvedTitle = '';

    if (slot.courses.length === 1) {
      resolvedCode = slot.courses[0].code;
      resolvedTitle = slot.courses[0].title;
    } else {
      const matched = slot.courses.find((c) => enrolledCourseCodes.has(c.code));
      if (matched) {
        resolvedCode = matched.code;
        resolvedTitle = matched.title;
      } else if (dateSeatPlan) {
        const seatMatched = slot.courses.find(
          (c) => c.code.toUpperCase() === dateSeatPlan.courseCode.toUpperCase()
        );
        if (seatMatched) {
          resolvedCode = seatMatched.code;
          resolvedTitle = seatMatched.title;
        } else {
          resolvedCode = dateSeatPlan.courseCode;
          resolvedTitle = dateSeatPlan.courseTitle;
        }
      } else {
        resolvedCode = slot.courses.map((c) => c.code).join('/');
        resolvedTitle = slot.courses.map((c) => c.title).join(' / ');
      }
    }

    const seatPlan =
      dateSeatPlan ||
      getFinalSeatPlanForSection(normalizedSection, resolvedCode);

    const room = seatPlan ? seatPlan.roomString : 'Exam Hall (See Sitting Plan)';

    const electiveDetail =
      slot.courses.length > 1
        ? `Elective Courses for Batch ${slot.batch}: ${slot.courses.map((c) => `${c.code} (${c.title})`).join(' | ')}`
        : '';

    const descriptionParts = [
      `Final Examination — Fall 2026 (${slot.dayLabel}, Slot ${slot.slot})`,
      `Course: ${resolvedTitle} (${resolvedCode})`,
      `Batch: Batch ${slot.batch} (Section ${normalizedSection})`,
      `Time: ${slot.startTime} – ${slot.endTime} (${slot.dayOfWeek})`,
      `Room / Seating Plan: ${room}`,
      seatPlan?.teacher ? `Invigilator / Course Teacher: ${seatPlan.teacher}` : '',
      seatPlan?.total ? `Total Allocated Seats: ${seatPlan.total}` : '',
      electiveDetail,
      '',
      STUDENT_EXAM_INSTRUCTIONS,
    ].filter(Boolean);

    return {
      id: `final-${normalizedSection}-${resolvedCode.replace(/[^A-Za-z0-9]/g, '_')}-${slot.date}`,
      sectionId: normalizedSection,
      date: slot.date,
      dayOfWeek: slot.dayOfWeek,
      startTime: slot.startTime,
      endTime: slot.endTime,
      courseCode: resolvedCode,
      type: 'exam',
      title: `${resolvedCode === 'CSE326' ? 'SPIC' : resolvedTitle} (Final Exam)`,
      description: descriptionParts.join('\n'),
      room,
      teacher: seatPlan?.teacher,
      status: 'CONFIRMED',
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-15T00:00:00Z',
    };
  });
}

/**
 * Returns generic batch-level final exam overrides for all batches (64 through 73)
 */
export function getAllBatchFinalOverrides(): ClassEventOverride[] {
  const result: ClassEventOverride[] = [];

  for (const slot of RAW_FINAL_EXAMS) {
    const primaryCode = slot.courses.map((c) => c.code).join('/');
    const primaryTitle = slot.courses.map((c) => c.title).join(' / ');

    result.push({
      id: `final-batch-${slot.batch}-${slot.courses[0].code}-${slot.date}`,
      sectionId: `BATCH_${slot.batch}`,
      date: slot.date,
      dayOfWeek: slot.dayOfWeek,
      startTime: slot.startTime,
      endTime: slot.endTime,
      courseCode: primaryCode,
      type: 'exam',
      title: `${primaryCode.includes('CSE326') ? 'SPIC' : primaryTitle} (Final Exam)`,
      description: [
        `Final Examination — Fall 2026 (${slot.dayLabel}, Slot ${slot.slot})`,
        `Course: ${primaryTitle} (${primaryCode})`,
        `Batch: Batch ${slot.batch}`,
        `Time: ${slot.startTime} – ${slot.endTime}`,
        `Room: Exam Hall (See Sitting Plan)`,
        '',
        STUDENT_EXAM_INSTRUCTIONS,
      ].join('\n'),
      room: 'Exam Hall (See Sitting Plan)',
      status: 'CONFIRMED',
      createdAt: '2026-12-07T00:00:00Z',
    });
  }

  return result;
}
