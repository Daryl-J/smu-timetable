# -*- coding: utf-8 -*-
import xlrd, re, json, sys

xls_path = sys.argv[1] if len(sys.argv) > 1 else 'download.xls'
out_path = sys.argv[2] if len(sys.argv) > 2 else 'schedule.json'
wb = xlrd.open_workbook(xls_path)
sh = wb.sheet_by_index(0)

records = []
seen = set()

PERIOD_LABELS = {1: '第一大节', 2: '第二大节', 3: '第三大节', 4: '第四大节',
                 5: '第五大节', 6: '第六大节', 7: '第七大节'}

def parse_periods(s):
    """'1-0102' -> (1, [1,2]); '3-0102030405' -> (3,[1,2,3,4,5])"""
    s = s.strip()
    m = re.match(r'^(\d+)-(\d+)$', s)
    if not m:
        return None, []
    wk = int(m.group(1))
    digits = m.group(2)
    if len(digits) % 2 != 0:
        return wk, []
    ps = [int(digits[i:i+2]) for i in range(0, len(digits), 2)]
    return wk, ps

for b in range(7):
    base = b * 11
    for w in range(3):
        week_label = str(sh.cell_value(base + 1, 1 + 7 * w)).strip()
        for d in range(7):
            col = 1 + 7 * w + d
            date_str = str(sh.cell_value(base + 2, col)).strip()
            weekday_cn = str(sh.cell_value(base + 3, col)).strip()
            for p in range(7):
                row = base + 4 + p
                raw = str(sh.cell_value(row, col)).strip()
                if not raw:
                    continue
                lines = [x.strip() for x in raw.splitlines()]
                while lines and not lines[0]:
                    lines.pop(0)
                while lines and not lines[-1]:
                    lines.pop()
                # split into 5-field chunks (course, teacher, week-period, room, content)
                chunks = [lines[i:i+5] for i in range(0, len(lines), 5)]
                for ch in chunks:
                    while len(ch) < 5:
                        ch.append('')
                    cname, teacher, wp, room, content = ch[:5]
                    wk_num, periods = parse_periods(wp)
                    if not periods:
                        periods = [p * 2 + 1, p * 2 + 2]
                    m = re.match(r'^(.*?)\[(.*?)\]$', cname)
                    if m:
                        base_name, ctype = m.group(1), m.group(2)
                    else:
                        base_name, ctype = cname, ''
                    key = (week_label, date_str, base_name, teacher, tuple(periods), content)
                    if key in seen:
                        continue
                    seen.add(key)
                    records.append({
                        'week': wk_num if wk_num else None,
                        'weekLabel': week_label,
                        'date': date_str,
                        'weekday': weekday_cn,
                        'periodStart': min(periods),
                        'periodEnd': max(periods),
                        'periodRaw': wp,
                        'course': base_name,
                        'type': ctype,
                        'teacher': teacher,
                        'room': room,
                        'content': content,
                        'block': PERIOD_LABELS[p + 1],
                    })

records.sort(key=lambda r: (r['weekLabel'], r['date'], r['periodStart']))

# stats / sanity
print('total records:', len(records))
weeks = {}
for r in records:
    weeks.setdefault(r['weekLabel'], set()).add(r['date'])
print('weeks covered:', len(weeks))
courses = {}
for r in records:
    courses[r['course']] = courses.get(r['course'], 0) + 1
print('distinct courses:', len(courses))
for k, v in sorted(courses.items(), key=lambda x: -x[1]):
    print('  ', k, v)
print('period numbers used:', sorted(set((r['periodStart'], r['periodEnd']) for r in records)))
print('types:', sorted(set(r['type'] for r in records)))
print('rooms sample:', sorted(set(r['room'] for r in records))[:30])

json.dump(records, open(out_path, 'w', encoding='utf-8'),
          ensure_ascii=False, indent=1)
print('written')
