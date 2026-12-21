# -*- coding: utf-8 -*-
"""扫描壁纸文件夹 -> 生成 bg/w*.jpg + bg/t*.jpg，并输出数量供页面使用"""
import os, re, json, shutil, sys
from PIL import Image

SRC = sys.argv[1] if len(sys.argv) > 1 else 'wallpapers'
OUT = 'bg'

def num_of(fn):
    m = re.search(r'\((\d+)\)', fn)
    return int(m.group(1)) if m else 1

files = [f for f in os.listdir(SRC) if f.lower().endswith(('.jpg', '.jpeg', '.png', '.webp'))]
files.sort(key=lambda f: (num_of(f), f))

os.makedirs(OUT, exist_ok=True)
for f in os.listdir(OUT):
    if re.match(r'^[wt]\d+\.jpg$', f):
        os.remove(os.path.join(OUT, f))

total_full = total_thumb = 0
for i, fn in enumerate(files, 1):
    im = Image.open(os.path.join(SRC, fn)).convert('RGB')
    full = im.copy(); full.thumbnail((1600, 1600), Image.LANCZOS)
    fp = os.path.join(OUT, f'w{i}.jpg')
    full.save(fp, 'JPEG', quality=80, optimize=True, progressive=True)
    th = im.copy(); th.thumbnail((260, 460), Image.LANCZOS)
    tp = os.path.join(OUT, f't{i}.jpg')
    th.save(tp, 'JPEG', quality=72, optimize=True)
    a, b = os.path.getsize(fp), os.path.getsize(tp)
    total_full += a; total_thumb += b
    print(f'{i:>2}. {fn:<20} {im.size} -> {full.size}  {a//1024}KB / 缩略 {b//1024}KB')

open('wall_count.txt', 'w').write(str(len(files)))
print(f'\n共 {len(files)} 张，主图 {total_full//1024}KB，缩略图 {total_thumb//1024}KB')
