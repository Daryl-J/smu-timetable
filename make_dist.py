# 收集纯站点文件到 dist/ 与 .cloudflare/output/v0/，供 Cloudflare / Vercel / Netlify 部署
# 用法：python make_dist.py  →  然后 cf deploy --prebuilt
import os, shutil, json

FILES = [
    'index.html', 'version.json', 'sw.js', 'manifest.json',
    'install.html', 'packages.html', 'fx.html', 'stats.html',
    'favicon.ico', 'icon-180.png',
    'icon-192.png', 'icon-512.png', 'icon-192-maskable.png', 'icon-512-maskable.png',
    'kb.mobileconfig', '南医大课表.apk',
    'qr-android.png', 'qr-ios.png',
    'vendor/xlsx.full.min.js',
]

DIST = 'dist'
if os.path.isdir(DIST):
    shutil.rmtree(DIST)
os.makedirs(DIST)

missing = []
total = 0
for f in FILES:
    if os.path.exists(f):
        dst = os.path.join(DIST, f)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(f, dst)
        total += os.path.getsize(f)
    else:
        missing.append(f)

# Vercel 缓存策略：sw.js 与 version.json 绝不能缓存（版本检测依赖），index.html 不缓存保证发版即生效
vercel = {
    "headers": [
        {"source": "/sw.js", "headers": [{"key": "Cache-Control", "value": "no-cache, no-store, must-revalidate"}]},
        {"source": "/version.json", "headers": [{"key": "Cache-Control", "value": "no-store"}]},
        {"source": "/index.html", "headers": [{"key": "Cache-Control", "value": "no-cache"}]},
        {"source": "/manifest.json", "headers": [{"key": "Cache-Control", "value": "no-cache"}]},
        {"source": "/(.*)\\.mobileconfig", "headers": [{"key": "Content-Type", "value": "application/x-apple-aspen-config"}, {"key": "Cache-Control", "value": "no-cache"}]},
        {"source": "/(.*)\\.apk", "headers": [{"key": "Content-Type", "value": "application/vnd.android.package-archive"}]},
        {"source": "/(.*)", "headers": [{"key": "X-Content-Type-Options", "value": "nosniff"}]},
    ]
}
open(os.path.join(DIST, 'vercel.json'), 'w', encoding='utf-8').write(json.dumps(vercel, ensure_ascii=False, indent=2))

# Netlify 用 _headers 文件（同样的策略）
netlify_headers = """# 与 vercel.json 保持一致：版本相关文件禁缓存；mobileconfig/apk 返回正确 MIME 以便系统直接识别安装
/sw.js
  Cache-Control: no-cache, no-store, must-revalidate
/version.json
  Cache-Control: no-store
/
  Cache-Control: no-cache
/index.html
  Cache-Control: no-cache
/manifest.json
  Cache-Control: no-cache
/stats.html
  Cache-Control: no-cache
  X-Robots-Tag: noindex
/stats
  Cache-Control: no-cache
  X-Robots-Tag: noindex
/*.mobileconfig
  Content-Type: application/x-apple-aspen-config
  Cache-Control: no-cache
/*.apk
  Content-Type: application/vnd.android.package-archive
/*
  X-Content-Type-Options: nosniff
"""
open(os.path.join(DIST, '_headers'), 'w', encoding='utf-8').write(netlify_headers)

# 生成 Cloudflare cf CLI Build Output Specification (.cloudflare/output/v0/)
cf_out = os.path.join('.cloudflare', 'output', 'v0')
if os.path.isdir(cf_out):
    shutil.rmtree(cf_out)
cf_worker_dir = os.path.join(cf_out, 'workers', 'default')
cf_assets_dir = os.path.join(cf_worker_dir, 'assets')
cf_bundle_dir = os.path.join(cf_worker_dir, 'bundle')
shutil.copytree(DIST, cf_assets_dir)
has_worker = os.path.exists(os.path.join('src', 'worker.js'))
if has_worker:
    os.makedirs(cf_bundle_dir, exist_ok=True)
    shutil.copy2(os.path.join('src', 'worker.js'), os.path.join(cf_bundle_dir, 'worker.js'))
cf_root_cfg = {
    "buildContext": {"isPreview": False},
    "accountId": os.environ.get("CF_ACCOUNT_ID", "YOUR_CLOUDFLARE_ACCOUNT_ID"),
}
cf_worker_cfg = {
    "name": os.environ.get("CF_WORKER_NAME", "smu-kb"),
    "compatibilityDate": "2026-12-11",
    "compatibilityFlags": ["nodejs_compat"],
    "domains": [os.environ.get("CF_DOMAIN", "kb.example.com")],
    "observability": {"enabled": True, "traces": {"enabled": True}},
    "assets": {
        "htmlHandling": "auto-trailing-slash",
        "notFoundHandling": "none",
        **({"runWorkerFirst": ["/api/*"]} if has_worker else {}),
    },
    **({
        "env": {
            "DB": {
                "type": "d1",
                "name": os.environ.get("CF_D1_NAME", "smu-kb-stats"),
                "id": os.environ.get("CF_D1_ID", "YOUR_D1_DATABASE_ID"),
            },
            "ASSETS": {"type": "assets"},
        },
        "manifest": {
            "type": "complete",
            "mainModule": "worker.js",
            "modules": {"worker.js": {"type": "esm"}},
        },
    } if has_worker else {}),
}
open(os.path.join(cf_out, 'config.json'), 'w', encoding='utf-8').write(
    json.dumps(cf_root_cfg, ensure_ascii=False, indent=2)
)
open(os.path.join(cf_worker_dir, 'worker.config.json'), 'w', encoding='utf-8').write(
    json.dumps(cf_worker_cfg, ensure_ascii=False, indent=2)
)

print('dist 就绪：%d 个文件，%.1f MB' % (len(FILES) - len(missing), total / 1048576))
if missing:
    print('缺文件（已跳过）：', ', '.join(missing))
print('部署命令：cf deploy --prebuilt   /   vercel dist --prod   /   netlify deploy --prod --dir dist')
