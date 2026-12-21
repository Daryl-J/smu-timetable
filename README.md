# 南医大课表 · smu-timetable

> **English Summary:** A lightweight, offline-first **PWA timetable app** (with an optional **Cloudflare Workers + D1** sync backend and a zero-Gradle **Android WebView APK** wrapper). Built as a single-file web app with pure-browser Excel (`.xls`/`.xlsx`) parsing, smooth day-to-day pager gestures, week view with live current-time line, full-semester course/exam search, custom photo wallpaper mode with frosted-glass readability, and optional multi-device account sync. Ships with **demo schedule data** (`"demo": true`).

一个轻快、离线优先、可自托管的**课程表 PWA + 可选云同步后端 + 零 Gradle 安卓壳**。打开就是今天的课：时间、地点、老师、教学内容，一目了然。

- **在线演示**：https://kb.060628.top（内置演示课表，可自行导入教务 Excel）
- **三端下载**：[GitHub Releases v1.0.0](https://github.com/Daryl-J/smu-timetable/releases/tag/v1.0.0)（同步提供 iOS / Android / Windows / Web 离线包）
- **数据安全**：默认纯前端运行，导入的课表与自定义壁纸保存在本机浏览器（`localStorage` / `IndexedDB`）；云端同步为完全可选功能。

---

## 三端下载与安装（v1.0.0）

| 平台 | 安装包 / 方式 | 体积 | 安装说明 |
| --- | --- | --- | --- |
| **Android** | [`smu-timetable-android-v1.0.0.apk`](https://github.com/Daryl-J/smu-timetable/releases/download/v1.0.0/smu-timetable-android-v1.0.0.apk) | ~505 KB | 离线 WebView 外壳（Android 5.0+），下载直接安装；v1/v2/v3 签名已校验 |
| **iOS** | [`smu-timetable-ios-v1.0.0.mobileconfig`](https://github.com/Daryl-J/smu-timetable/releases/download/v1.0.0/smu-timetable-ios-v1.0.0.mobileconfig) 或 Safari PWA | ~34 KB | 用 Safari 下载描述文件后到「设置 → 已下载描述文件」安装即可生成全屏主屏图标；也可在 Safari 打开在线演示点「分享 → 添加到主屏幕」（无需 Apple 开发者签名或重签） |
| **Windows** | [`smu-timetable-windows-v1.0.0-portable.zip`](https://github.com/Daryl-J/smu-timetable/releases/download/v1.0.0/smu-timetable-windows-v1.0.0-portable.zip) | ~749 KB | 免安装便携版：解压后双击 `SMU-Timetable.exe`，自动启动本机固定端口 `127.0.0.1:43831` 离线服务并以独立应用窗口打开（零 Python/Node 依赖，托盘可重开/退出） |
| **Web / 自托管** | [`smu-timetable-web-v1.0.0.zip`](https://github.com/Daryl-J/smu-timetable/releases/download/v1.0.0/smu-timetable-web-v1.0.0.zip) | ~736 KB | 纯静态 PWA 离线包，可直接托管到 Cloudflare / Netlify / Vercel / GitHub Pages |

> **校验**：Release 内附 `SHA256SUMS.txt` 可核对文件完整性。Windows 首次运行若弹出 SmartScreen 提示，点「更多信息 → 仍要运行」即可。

---

## 核心特性

- **零构建依赖的单文件前端**：所有 UI、样式与逻辑集中在 [`index.template.html`](index.template.html)，通过 `python build.py` 输出可直接静态托管的 `index.html` 与 `version.json`。
- **原生级交互体验**：
  - `[昨天 | 今天 | 明天]` 三页 1:1 跟手滑轨 + 顶部日期胶囊实时联动；
  - 周视图左右划切周、选中高亮、当前时间红线指示与「回到今天」悬浮按钮；
  - 全学期课程 / 考试搜索抽屉（按课程、教室、老师、教学内容检索）。
- **自定义壁纸 + 多套外观风格**：支持上传本地照片作背景（IndexedDB 持久化），自动在周视图卡片、表头与日视图卡片上启用毛玻璃衬底，保证文字清晰可读。
- **纯浏览器解析教务课表**：内置 `vendor/xlsx.full.min.js`（SheetJS），直接在手机/电脑浏览器本地解析 `.xls`/`.xlsx` 课表文件，支持多课表库管理、手动增删改与 `.ics` 日历导出。
- **可自定义作息时间**：上午 / 下午 / 晚上三段折叠概览，即改即存。
- **离线可用（Service Worker）**：`sw.js` 离线缓存 + 版本检测超时/重试机制。
- **可选云端同步与匿名统计**：基于 **Cloudflare Workers + D1**（`src/worker.js`），提供注册/登录（`PBKDF2-SHA256` 10 万次哈希 + `HMAC-SHA256` Token + D1 限流）、课表同步（`baseRev` 409 冲突保护）、当前壁纸同步（JPEG/PNG/WebP 魔数校验 + SHA-256 ETag 去重）以及匿名活跃度看板（`stats.html`）。
- **零 Gradle 安卓 WebView 外壳**：`android/build_apk.py` 直接调用 `aapt2` / `javac` / `d8` / `zipalign` / `apksigner` 打包离线 APK，无需 Android Studio。

---

## 目录结构

```text
smu-timetable/
├── index.template.html        # 前端主模板（UI + 交互 + Excel 解析 + 同步客户端）
├── index.html                 # build.py 构建产物（可直接静态打开或托管）
├── courses.json               # 演示课表数据（不含真实个人课表）
├── build_config.json          # { "demo": true } 构建开关
├── build.py                   # 构建脚本：生成 index.html 与 version.json
├── make_dist.py               # 生成 dist/ 与 .cloudflare/output/v0/ 部署包
├── manifest.json              # PWA 清单
├── sw.js                      # Service Worker 离线缓存与更新策略
├── stats.html                 # 匿名使用统计看板（需 STATS_SECRET）
├── install.html / packages.html / fx.html
├── vendor/xlsx.full.min.js    # SheetJS 本地离线库
├── src/worker.js              # Cloudflare Worker API（认证 / 同步 / 统计）
├── cloudflare.config.ts       # Cloudflare 部署配置（读取环境变量）
├── schema.sql                 # D1 数据库建表脚本
├── parse_schedule.py          # 可选：离线解析教务 .xls 脚本
├── build_data.py              # 可选：生成 courses.json 脚本
├── build_walls.py             # 可选：批量压缩壁纸脚本
├── _verify.cjs                # 20 项无头 Chrome CDP 回归测试
├── windows/                   # 零依赖 Windows 便携版启动器源码与打包脚本
└── android/                   # 零 Gradle 安卓 APK 外壳源码与打包脚本
```

---

## 快速开始（纯静态 / 本地预览）

```bash
# 1. 构建单文件页面
python build.py

# 2. 本地启动静态服务
python -m http.server 8000
```

浏览器打开 `http://127.0.0.1:8000` 即可体验。

运行 20 项自动化回归测试（需要本机安装 Node.js 与 Chrome）：

```bash
node _verify.cjs
# 若 Chrome 不在默认路径，可先设置环境变量 CHROME_PATH
```

### 用自己的课表替换演示数据

- **推荐方式**：直接在页面「设置」中上传教务导出的 `.xls` / `.xlsx` 文件，数据只保存在本地。
- **内置构建方式**：使用 `parse_schedule.py` 与 `build_data.py`（支持命令行传参）：
  ```bash
  python parse_schedule.py your_timetable.xls schedule.json
  python build_data.py schedule.json courses.json
  # 将 build_config.json 改为 { "demo": false }
  python build.py
  ```

---

## 自托管部署（Cloudflare Workers + D1）

1. 在 Cloudflare 创建 D1 数据库，并执行 [`schema.sql`](schema.sql) 建表。
2. 设置环境变量（不要把真实 ID 或密钥提交到仓库）：
   ```powershell
   $env:CF_ACCOUNT_ID="your-cloudflare-account-id"
   $env:CF_WORKER_NAME="smu-kb"
   $env:CF_DOMAIN="kb.example.com"
   $env:CF_D1_NAME="smu-kb-stats"
   $env:CF_D1_ID="your-d1-database-id"
   ```
3. 准备 Secrets 文件（如 `smu-kb.env`，放在仓库外）：
   ```env
   AUTH_SECRET=replace-with-random-long-secret
   STATS_SECRET=replace-with-random-stats-secret
   ```
4. 构建并部署：
   ```bash
   python build.py
   python make_dist.py
   cf deploy --prebuilt --secrets-file /path/to/smu-kb.env
   ```

> **提示**：前端在 `https://` 下默认使用同源 `/api/*` 请求后端；如只需纯静态站点（不启用云同步和统计），直接将 `dist/` 或 `index.html` 部署到 Cloudflare Pages、Vercel、Netlify 或 GitHub Pages 即可。

---

## 打包 Android APK（可选）

详见 [`android/README.md`](android/README.md)。签名前请通过环境变量提供 keystore 路径与口令，**切勿将签名文件或口令提交到 Git 仓库**：

```powershell
$env:SMU_ANDROID_SDK="C:\path\to\smu-android-sdk"
$env:SMU_KEYSTORE="C:\path\to\keystore.jks"
$env:SMU_KEYSTORE_PASS="your-password"
python android/build_apk.py
```

若使用云同步功能，打包前请将 `android/src/com/smu/timetable/MainActivity.java` 与 `index.template.html` 中的 `https://kb.example.com` 替换为你自己的域名。

---

## 打包 Windows 便携版（可选）

使用 Windows 自带的 `.NET Framework 4.x` `csc.exe` 编译，零第三方依赖（无需 Visual Studio / Electron / Tauri）：

```powershell
python build.py
python windows/build_win.py --online-url https://kb.example.com/
```

生成的 `smu-timetable-windows-portable.zip` 内含 24 KB 原生无黑框启动器 `SMU-Timetable.exe` 与离线前端资源。

---

## 开源协议与说明

- 本项目基于 [MIT License](LICENSE) 开源。
- 仓库内 `courses.json` 均为**虚构演示数据**，不包含任何真实个人课表或学籍信息。
- 本项目为非官方学习工具，与任何高校教务系统无隶属关系。
