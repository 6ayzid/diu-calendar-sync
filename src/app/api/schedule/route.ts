import { NextRequest, NextResponse } from 'next/server';
import { getScheduleWithMeta, getSection, getScheduleForFacultyWithMeta } from '@/lib/schedule';
import { splitSectionAndSubSection } from '@/data/sections';

function formatShortVersion(v?: string): string {
  if (!v) return 'v4.1';
  const match = v.match(/\bv?([0-9]+(?:\.[0-9]+)?)\b/i);
  return match ? `v${match[1]}` : (v.toLowerCase().startsWith('v') ? v : `v${v}`);
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);

  // Check if teacher schedule requested
  const teacher = url.searchParams.get('teacher') || url.searchParams.get('t');
  if (teacher) {
    const { classes, version, faculty } = await getScheduleForFacultyWithMeta(teacher);
    const formattedVersion = formatShortVersion(version);

    return NextResponse.json(
      {
        success: true,
        mode: 'faculty',
        faculty,
        classes,
        version: formattedVersion,
      },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
        },
      }
    );
  }

  const rawSectionParam = url.searchParams.get('section') || '68_D';
  const { sectionId, subSection: embeddedSub } = splitSectionAndSubSection(rawSectionParam);
  const subSection = (url.searchParams.get('sub') || embeddedSub || 'all') as '1' | '2' | 'all';

  const sectionMeta = getSection(sectionId);
  if (!sectionMeta) {
    return NextResponse.json(
      { success: false, error: `Section ${rawSectionParam.toUpperCase()} not found` },
      { status: 404 }
    );
  }

  const { classes, version } = await getScheduleWithMeta(sectionId, subSection);
  const formattedVersion = formatShortVersion(version);

  return NextResponse.json(
    {
      success: true,
      mode: 'student',
      section: sectionMeta,
      classes,
      version: formattedVersion,
    },
    {
      headers: {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
      },
    }
  );
}
