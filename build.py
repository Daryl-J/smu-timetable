import json, re, os, json as _json, datetime, hashlib
tpl = open('index.template.html', encoding='utf-8').read()
data = json.load(open('courses.json', encoding='utf-8'))
js = json.dumps(data, ensure_ascii=False, separators=(',', ':'))
# 内置壁纸已下线（用户只用自己的图片作背景），__WALLS__ 占位符与 bg/w*.jpg 一并移除
import base64
man = open('manifest.json', 'rb').read()
man = 'data:application/manifest+json;base64,' + base64.b64encode(man).decode()
cfg = _json.load(open('build_config.json', encoding='utf-8')) if os.path.exists('build_config.json') else {}
ver = datetime.datetime.now().strftime('%Y%m%d%H%M%S')
out = (tpl.replace('__DATA__', js)
          .replace('__MANIFEST__', man)
          .replace('__VER__', ver)
          .replace('__DEMO__', 'true' if cfg.get('demo') else 'false'))
_json.dump({'v': ver, 'demo': bool(cfg.get('demo'))}, open('version.json', 'w', encoding='utf-8'), ensure_ascii=False)
open('index.html', 'w', encoding='utf-8').write(out)
m = re.search(r'<script>(.*?)</script>', out, re.S)
open('check.js', 'w', encoding='utf-8').write(m.group(1))
print('built', round(len(out.encode())/1024,1), 'KB')
