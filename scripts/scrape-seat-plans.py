#!/usr/bin/env python3
"""
Scrapes official DIU Department of CSE Daily Seat Details / Semester Seat Plan PDFs into
src/data/midterm-seat-plans.json or src/data/final-seat-plans.json.

Usage:
  python3 scripts/scrape-seat-plans.py [--exam {midterm,final}] [--output PATH] [--replace] [optional_pdf_paths...]

If no PDF arguments are provided, it searches standard Downloads paths.
"""

import argparse
import glob
import json
import os
import re
import sys
import zlib
from collections import defaultdict

try:
    import pdfplumber
except ImportError:
    pdfplumber = None

DATA_DIR = os.path.join(os.path.dirname(__file__), "..", "src", "data")
DEFAULT_OUTPUT_FILES = {
    "midterm": os.path.join(DATA_DIR, "midterm-seat-plans.json"),
    "final": os.path.join(DATA_DIR, "final-seat-plans.json"),
}

DEFAULT_SEARCH_PATHS = [
    r"C:\Users\bayzid\Downloads\Telegram Desktop\*Daily Seat Details*.pdf",
    r"C:\Users\bayzid\Downloads\*Daily Seat Details*.pdf",
]

# Known DIU seat plan table column x-coordinates (points)
KNOWN_COLUMNS = [
    (31.4, "dept"),
    (74.3, "code"),
    (159.3, "title"),
    (287.4, "teacher"),
    (344.4, "section"),
    (401.4, "room"),
    (458.4, "seats"),
    (514.4, "total"),
]


def clean_text(val):
    if val is None:
        return ""
    return str(val).strip()


def unescape_pdf_str(s):
    out = []
    i = 0
    while i < len(s):
        if s[i] == "\\" and i + 1 < len(s):
            nxt = s[i + 1]
            if nxt in "()\\":
                out.append(nxt)
                i += 2
            elif nxt == "n":
                out.append("\n")
                i += 2
            elif nxt == "r":
                out.append("\r")
                i += 2
            elif nxt == "t":
                out.append("\t")
                i += 2
            elif nxt == "\n":
                i += 2
            elif nxt == "\r":
                i += 3 if (i + 2 < len(s) and s[i + 2] == "\n") else 2
            elif nxt.isdigit():
                oct_digits = s[i + 1 : i + 4]
                m_oct = re.match(r"[0-7]{1,3}", oct_digits)
                if m_oct:
                    out.append(chr(int(m_oct.group(0), 8)))
                    i += 1 + len(m_oct.group(0))
                else:
                    out.append(nxt)
                    i += 2
            else:
                out.append(nxt)
                i += 2
        else:
            out.append(s[i])
            i += 1
    return "".join(out)


def match_column(x, col_positions, tolerance=5.0):
    best_col = None
    best_dist = tolerance + 1e-9
    for cx, cname in col_positions:
        dist = abs(x - cx)
        if dist <= tolerance and dist < best_dist:
            best_dist = dist
            best_col = cname
    return best_col


def normalize_date(raw_d):
    parts = raw_d.strip().split("-")
    if len(parts) == 3:
        if len(parts[0]) == 4:
            return f"{parts[0]}-{parts[1].zfill(2)}-{parts[2].zfill(2)}"
        return f"{parts[2]}-{parts[1].zfill(2)}-{parts[0].zfill(2)}"
    return raw_d.strip()


def parse_pdf_pure_python(file_path):
    """Zero-dependency vector PDF stream parser for DIU CSE seat plan PDFs."""
    with open(file_path, "rb") as f:
        data = f.read()

    raw_streams = re.findall(rb"stream\r?\n(.*?)\r?\nendstream", data, re.S)
    page_texts = []
    for st in raw_streams:
        try:
            dec = zlib.decompress(st).decode("latin1")
        except Exception:
            continue
        if "BT" in dec and "ET" in dec and "Tj" in dec:
            page_texts.append(dec)

    if not page_texts:
        return None

    records = []
    slot_headers = {}  # (date, slot) -> {"header_total": int|None, "footer_total": int|None}
    current_date = None
    current_slot = None
    current_course_code = None
    current_course_title = None
    current_teacher = None
    current_section = None
    current_rooms = []
    current_total = None

    def flush_current():
        nonlocal current_rooms, current_total
        if current_section and current_rooms:
            seat_sum = sum(int(s) for _, s in current_rooms if str(s).isdigit())
            tot = int(current_total) if current_total is not None and str(current_total).isdigit() else seat_sum
            if (
                records
                and records[-1]["date"] == current_date
                and records[-1]["slot"] == current_slot
                and records[-1]["section"] == current_section
                and records[-1]["courseCode"] == current_course_code
            ):
                prev = records[-1]
                if prev["total"] != tot:
                    raise AssertionError(
                        f"Total mismatch across page break for {current_section} ({current_date} {current_slot}): {prev['total']} vs {tot}"
                    )
                if prev.get("teacher") and current_teacher and prev["teacher"] != current_teacher:
                    raise AssertionError(
                        f"Teacher mismatch across page break for {current_section} ({current_date} {current_slot}): {prev['teacher']} vs {current_teacher}"
                    )
                prev["rooms"].extend(current_rooms)
                prev["roomString"] = ", ".join(f"{r}({s})" for r, s in prev["rooms"])
                if not prev.get("teacher") and current_teacher:
                    prev["teacher"] = current_teacher
            else:
                records.append(
                    {
                        "date": current_date,
                        "slot": current_slot,
                        "courseCode": current_course_code,
                        "courseTitle": current_course_title,
                        "teacher": current_teacher,
                        "section": current_section,
                        "rooms": list(current_rooms),
                        "roomString": ", ".join(f"{r}({s})" for r, s in current_rooms),
                        "total": tot,
                    }
                )
        current_rooms = []

    for page_idx, dec in enumerate(page_texts, start=1):
        blocks = []
        for b in re.findall(r"BT(.*?)ET", dec, re.S):
            td = re.search(r"([\d.-]+)\s+([\d.-]+)\s+Td", b)
            texts = [unescape_pdf_str(t) for t in re.findall(r"\(([^()]*(?:\\.[^()]*)*)\)\s*Tj", b)]
            if td and texts:
                x = round(float(td.group(1)), 2)
                y = round(float(td.group(2)), 2)
                text = " ".join(" ".join(t.strip() for t in texts if t.strip()).split())
                if text:
                    blocks.append((x, y, text))

        header_joined = " | ".join(t for _, y, t in blocks if y > 740)
        new_date = current_date
        d_m = re.search(r"Date:\s*([\d-]+)", header_joined)
        if d_m:
            new_date = normalize_date(d_m.group(1))

        new_slot = current_slot
        s_m = re.search(r"Slot:\s*([A-Za-z0-9]+)", header_joined)
        if s_m:
            new_slot = s_m.group(1).strip().upper()

        if new_date != current_date or new_slot != current_slot:
            flush_current()
            current_date = new_date
            current_slot = new_slot
            current_course_code = None
            current_course_title = None
            current_teacher = None
            current_section = None
            current_total = None

        hdr_total = None
        tot_m = re.search(r"Total Seat\(s\):\s*(\d+)", header_joined)
        if tot_m:
            hdr_total = int(tot_m.group(1))

        if current_date and current_slot:
            slot_key = (current_date, current_slot)
            if slot_key not in slot_headers:
                slot_headers[slot_key] = {"header_total": hdr_total, "footer_total": None}
            elif hdr_total is not None and slot_headers[slot_key]["header_total"] is not None:
                if slot_headers[slot_key]["header_total"] != hdr_total:
                    raise AssertionError(
                        f"Header total mismatch on page {page_idx} for {slot_key}: {slot_headers[slot_key]['header_total']} vs {hdr_total}"
                    )

        # Group table cells (between footer page number y~20 and column header y~704)
        rows_by_y = defaultdict(dict)
        for x, y, text in blocks:
            if 50 < y < 700:
                col = match_column(x, KNOWN_COLUMNS, tolerance=5.0)
                if col is None:
                    raise AssertionError(f"Page {page_idx}: unexpected column x={x} y={y} text={text!r}")
                if col in rows_by_y[y]:
                    rows_by_y[y][col] = f"{rows_by_y[y][col]} {text}".strip()
                else:
                    rows_by_y[y][col] = text

        for y in sorted(rows_by_y.keys(), reverse=True):
            row = rows_by_y[y]
            if row.get("dept") == "Total" and "section" not in row:
                flush_current()
                current_section = None
                current_total = None
                if current_date and current_slot and row.get("total", "").isdigit():
                    slot_headers[(current_date, current_slot)]["footer_total"] = int(row["total"])
                continue

            c_code = row.get("code", "")
            c_title = row.get("title", "")
            c_tech = row.get("teacher", "")
            c_sec = row.get("section", "")
            c_room = row.get("room", "")
            c_seats = row.get("seats", "")
            c_tot = row.get("total", "")

            if c_sec:
                if c_sec == current_section and current_rooms:
                    if c_room and c_seats:
                        current_rooms.append((c_room, c_seats))
                    if c_tot and c_tot.isdigit():
                        current_total = int(c_tot)
                    continue

                flush_current()
                if c_code and (
                    re.match(r"^[A-Z]{2,4}\d{3}", c_code)
                    or any(k in c_code for k in ["CSE", "ENG", "MAT", "PHY", "BNS", "ACT", "AOL"])
                ):
                    current_course_code = c_code
                if c_title:
                    current_course_title = c_title
                current_section = c_sec
                if c_tech:
                    current_teacher = c_tech
                current_total = int(c_tot) if c_tot and c_tot.isdigit() else None
                if c_room and c_seats:
                    current_rooms.append((c_room, c_seats))
            else:
                if c_code and (
                    re.match(r"^[A-Z]{2,4}\d{3}", c_code)
                    or any(k in c_code for k in ["CSE", "ENG", "MAT", "PHY", "BNS", "ACT", "AOL"])
                ):
                    current_course_code = c_code
                if c_title:
                    current_course_title = c_title
                if c_room and c_seats:
                    current_rooms.append((c_room, c_seats))

    flush_current()
    return records, slot_headers


def parse_pdf_pdfplumber(file_path):
    if pdfplumber is None:
        raise RuntimeError("pdfplumber is required for PDFs without pure vector text streams")

    records = []
    slot_headers = {}

    with pdfplumber.open(file_path) as pdf:
        current_date = None
        current_slot = None
        current_course_code = None
        current_course_title = None
        current_teacher = None
        current_section = None
        current_rooms = []
        current_total = None

        def flush_current():
            nonlocal current_rooms, current_total
            if current_section and current_rooms:
                seat_sum = sum(int(s) for _, s in current_rooms if str(s).isdigit())
                tot = int(current_total) if current_total is not None and str(current_total).isdigit() else seat_sum
                if (
                    records
                    and records[-1]["date"] == current_date
                    and records[-1]["slot"] == current_slot
                    and records[-1]["section"] == current_section
                    and records[-1]["courseCode"] == current_course_code
                ):
                    prev = records[-1]
                    prev["rooms"].extend(current_rooms)
                    prev["roomString"] = ", ".join(f"{r}({s})" for r, s in prev["rooms"])
                    prev["total"] = int(tot or prev["total"])
                    if not prev.get("teacher") and current_teacher:
                        prev["teacher"] = current_teacher
                else:
                    records.append(
                        {
                            "date": current_date,
                            "slot": current_slot,
                            "courseCode": current_course_code,
                            "courseTitle": current_course_title,
                            "teacher": current_teacher,
                            "section": current_section,
                            "rooms": list(current_rooms),
                            "roomString": ", ".join(f"{r}({s})" for r, s in current_rooms),
                            "total": tot,
                        }
                    )
            current_rooms = []

        for page in pdf.pages:
            text = page.extract_text() or ""
            new_date = current_date
            d_m = re.search(r"Date:\s*([\d-]+)", text)
            if d_m:
                new_date = normalize_date(d_m.group(1))

            new_slot = current_slot
            s_m = re.search(r"Slot:\s*([A-Za-z0-9]+)", text)
            if s_m:
                new_slot = s_m.group(1).strip().upper()

            if new_date != current_date or new_slot != current_slot:
                flush_current()
                current_date = new_date
                current_slot = new_slot
                current_course_code = None
                current_course_title = None
                current_teacher = None
                current_section = None
                current_total = None

            tot_m = re.search(r"Total Seat\(s\):\s*(\d+)", text)
            if current_date and current_slot:
                slot_key = (current_date, current_slot)
                hdr_total = int(tot_m.group(1)) if tot_m else None
                slot_headers.setdefault(slot_key, {"header_total": hdr_total, "footer_total": None})

            tables = page.extract_tables()
            if not tables:
                continue

            for row in tables[0]:
                if not row or not any(row):
                    continue

                row_str = " ".join(clean_text(c) for c in row)
                if "Course Code" in row_str or "Course Title" in row_str or "Room No" in row_str:
                    continue
                if row_str.startswith("Total") and (len(row) <= 4 or not row[4]):
                    flush_current()
                    current_section = None
                    current_total = None
                    c_tot = clean_text(row[7]) if len(row) > 7 else ""
                    if current_date and current_slot and c_tot.isdigit():
                        slot_headers[(current_date, current_slot)]["footer_total"] = int(c_tot)
                    continue

                c_code = " ".join(clean_text(row[1] if len(row) > 1 else "").split())
                c_title = " ".join(clean_text(row[2] if len(row) > 2 else "").split())
                c_tech = " ".join(clean_text(row[3] if len(row) > 3 else "").split())
                c_sec = " ".join(clean_text(row[4] if len(row) > 4 else "").split())
                c_room = " ".join(clean_text(row[5] if len(row) > 5 else "").split())
                c_seats = " ".join(clean_text(row[6] if len(row) > 6 else "").split())
                c_tot = " ".join(clean_text(row[7] if len(row) > 7 else "").split())

                if c_sec:
                    if c_sec == current_section and current_rooms:
                        if c_room and c_seats:
                            current_rooms.append((c_room, c_seats))
                        if c_tot and c_tot.isdigit():
                            current_total = int(c_tot)
                        continue

                    flush_current()
                    if c_code and (
                        re.match(r"^[A-Z]{2,4}\d{3}", c_code)
                        or any(k in c_code for k in ["CSE", "ENG", "MAT", "PHY", "BNS", "ACT", "AOL"])
                    ):
                        current_course_code = c_code
                    if c_title:
                        current_course_title = c_title
                    current_section = c_sec
                    if c_tech:
                        current_teacher = c_tech
                    current_total = int(c_tot) if c_tot and c_tot.isdigit() else None
                    if c_room and c_seats:
                        current_rooms.append((c_room, c_seats))
                else:
                    if c_code and (
                        re.match(r"^[A-Z]{2,4}\d{3}", c_code)
                        or any(k in c_code for k in ["CSE", "ENG", "MAT", "PHY", "BNS", "ACT", "AOL"])
                    ):
                        current_course_code = c_code
                    if c_title:
                        current_course_title = c_title
                    if c_room and c_seats:
                        current_rooms.append((c_room, c_seats))

        flush_current()

    return records, slot_headers


def audit_records(records, slot_headers):
    seen_sec_date = set()
    seen_sec_course = set()

    for r in records:
        if not isinstance(r["total"], int):
            raise AssertionError(f"Non-integer total on {r['section']} {r['date']}: {r['total']!r}")
        seat_sum = sum(int(s) for _, s in r["rooms"])
        if seat_sum != r["total"]:
            raise AssertionError(
                f"Section seat-sum mismatch for {r['section']} {r['date']} ({r['courseCode']}): sum={seat_sum} vs total={r['total']}"
            )
        sd_key = (r["section"], r["date"])
        if sd_key in seen_sec_date:
            raise AssertionError(f"Duplicate (section, date) record: {sd_key}")
        seen_sec_date.add(sd_key)

        sc_key = (r["section"], r["courseCode"])
        if sc_key in seen_sec_course:
            raise AssertionError(f"Duplicate (section, courseCode) record: {sc_key}")
        seen_sec_course.add(sc_key)

    grand_total = 0
    for (date, slot), hdr in sorted(slot_headers.items()):
        slot_sum = sum(r["total"] for r in records if r["date"] == date and r["slot"] == slot)
        grand_total += slot_sum
        if hdr["header_total"] is not None and slot_sum != hdr["header_total"]:
            raise AssertionError(
                f"Header seat total mismatch for {date} Slot {slot}: sum={slot_sum} vs header={hdr['header_total']}"
            )
        if hdr["footer_total"] is not None and slot_sum != hdr["footer_total"]:
            raise AssertionError(
                f"Footer seat total mismatch for {date} Slot {slot}: sum={slot_sum} vs footer={hdr['footer_total']}"
            )

    return grand_total


def parse_pdf(file_path):
    print(f"Parsing: {os.path.basename(file_path)}")
    pure_res = parse_pdf_pure_python(file_path)
    if pure_res is not None:
        records, slot_headers = pure_res
    elif pdfplumber is not None:
        records, slot_headers = parse_pdf_pdfplumber(file_path)
    else:
        print("Error: PDF could not be parsed with pure-Python parser and pdfplumber is not installed.")
        sys.exit(1)

    grand_total = audit_records(records, slot_headers)
    print(
        f"  Audit passed: {len(records)} records, {len(slot_headers)} date/slot blocks, {grand_total} total seats, 0 mismatches"
    )
    return records


def main():
    parser = argparse.ArgumentParser(description="Scrape DIU CSE Exam Seat Plan PDFs into JSON.")
    parser.add_argument(
        "--exam",
        choices=["midterm", "final"],
        default="midterm",
        help="Target exam type (selects default output JSON file).",
    )
    parser.add_argument(
        "--output",
        default=None,
        help="Explicit output JSON path (overrides --exam default).",
    )
    parser.add_argument(
        "--replace",
        action="store_true",
        help="Replace the output JSON instead of merging with existing records.",
    )
    parser.add_argument("pdfs", nargs="*", help="Seat plan PDF paths or glob patterns.")
    args = parser.parse_args()

    output_file = args.output or DEFAULT_OUTPUT_FILES[args.exam]

    pdf_files = []
    if args.pdfs:
        for arg in args.pdfs:
            matches = glob.glob(arg)
            if matches:
                pdf_files.extend(matches)
            elif os.path.exists(arg):
                pdf_files.append(arg)
    else:
        for p in DEFAULT_SEARCH_PATHS:
            pdf_files.extend(glob.glob(p))

    pdf_files = sorted(list(set(pdf_files)))
    if not pdf_files:
        print("No Seat Plan PDF files found.")
        sys.exit(0)

    print(f"Found {len(pdf_files)} PDF file(s):")
    for p in pdf_files:
        print(f"  - {p}")

    existing_map = {}
    if not args.replace and os.path.exists(output_file):
        try:
            with open(output_file, "r", encoding="utf-8") as f:
                existing = json.load(f)
                for r in existing:
                    existing_map[(r["section"], r["date"])] = r
        except Exception:
            pass

    new_count = 0
    updated_count = 0
    for p in pdf_files:
        records = parse_pdf(p)
        for r in records:
            k = (r["section"], r["date"])
            if k in existing_map:
                updated_count += 1
            else:
                new_count += 1
            existing_map[k] = r

    merged_records = list(existing_map.values())
    # Sort deterministically by date, slot, section
    merged_records.sort(key=lambda x: (x.get("date", ""), x.get("slot", ""), x.get("section", "")))

    os.makedirs(os.path.dirname(output_file), exist_ok=True)
    with open(output_file, "w", encoding="utf-8") as f:
        json.dump(merged_records, f, indent=2)

    total_seats = sum(int(r.get("total", 0)) for r in merged_records)
    print("=" * 60)
    print(f"Successfully saved {len(merged_records)} seat records ({total_seats} total seats) to {output_file}")
    print(f"New: {new_count}, Updated/Overwritten: {updated_count}")


if __name__ == "__main__":
    main()

