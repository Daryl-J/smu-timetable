# -*- coding: utf-8 -*-
import json, re, datetime, sys

src_path = sys.argv[1] if len(sys.argv) > 1 else 'schedule.json'
out_path = sys.argv[2] if len(sys.argv) > 2 else 'courses.json'
recs = json.load(open(src_path, encoding='utf-8'))

# 学期第一周的周一：2026-08-31（由课表第1周 08-31 推得）
BASE = datetime.date(2026, 8, 31)

def abs_date(mmdd, week_no):
    m, d = int(mmdd[:2]), int(mmdd[3:])
    monday = BASE + datetime.timedelta(days=(week_no - 1) * 7)
    # 找离该周最近的那个月日
    for y in (2026, 2027):
        try:
            dt = datetime.date(y, m, d)
        except ValueError:
            continue
        if abs((dt - monday).days) <= 7:
            return dt.isoformat()
    return '%d-%s' % (2026, mmdd)

# 合并同一天同一时段同一门课的重复条目（英语课的“详见小课表”占位行）
groups = {}
for r in recs:
    key = (r['week'], r['date'], r['periodStart'], r['periodEnd'], r['course'])
    g = groups.get(key)
    if not g:
        groups[key] = dict(r)
    else:
        for f in ('teacher', 'room', 'content'):
            if not g[f] and r[f]:
                g[f] = r[f]
        if g['content'] == '详见小课表' and r['content'] and r['content'] != '详见小课表':
            g['content'] = r['content']

merged = list(groups.values())
for r in merged:
    r['iso'] = abs_date(r['date'], r['week'])

merged.sort(key=lambda r: (r['iso'], r['periodStart']))

# 精简字段
out = []
for r in merged:
    out.append({
        'd': r['iso'],
        'k': r['week'],
        'p1': r['periodStart'],
        'p2': r['periodEnd'],
        'c': r['course'],
        't': r['type'],
        'h': r['teacher'],
        'r': r['room'],
        'n': r['content'],
    })

print('records:', len(out))
print('first:', out[0])
print('last:', out[-1])
days = sorted(set(x['d'] for x in out))
print('teaching days:', len(days), days[0], days[-1])
print('empty fields h:', sum(1 for x in out if not x['h']), 'r:', sum(1 for x in out if not x['r']))

json.dump(out, open(out_path, 'w', encoding='utf-8'),
          ensure_ascii=False, separators=(',', ':'))
print('ok')
