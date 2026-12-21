# 南医大课表 · Android APK（WebView 外壳）

给「南医大课表」这个纯静态 PWA 套的一层极薄的安卓外壳：整站被塞进 APK 的 `assets/`
里，用 `file:///android_asset/index.html` 加载。**没有任何网络请求**，装好就能用，
打开即全屏课表，冷启动毫秒级。

- 产物：项目根目录 `南医大课表.apk`（413 KB，SHA-256 `67dc2bc1f4607522b54cd2254334524472b19b1564d8d0cce576affdbbd1abc4`）
- 包名：`com.smu.timetable`　应用名：`南医大课表`
- minSdk **21**（Android 5.0）/ targetSdk **34**（Android 14）
- 权限：**没有 `INTERNET`**；只有 `WRITE_EXTERNAL_STORAGE`（且限定 `maxSdkVersion=28`，
  仅用于安卓 9 及以下把「导出的 .ics / 备份 json」写进公共「下载」目录）

## 怎么重新打包（应用更新后只需要这一条命令）

```bash
python android/build_apk.py
```

它会依次做：

1. 把项目根的 `index.html` 和 `vendor/`（SheetJS）拷进 `assets/`
2. 用项目根的 `icon-512.png` 生成 5 个密度的 `ic_launcher.png`
3. `aapt2 compile` + `aapt2 link`（资源 + manifest + assets）
4. `javac`（`--release 8`，classpath 用 `platforms/android-34/android.jar`）
5. 删掉 class 文件里的 `MethodParameters` 属性（**必需**，见下面「坑」）
6. `d8` → `classes.dex`
7. 组装 APK（保证 `resources.arsc` 不压缩） → `zipalign -p 4` → `apksigner`（v1+v2+v3）
8. 输出到项目根 `南医大课表.apk` 并打印体积与 SHA-256

重复执行是幂等的：输入不变时两次产物的 SHA-256 完全一致（已实测）。
不用 Gradle，不用 Android Studio，不依赖网络。

> 注意：`android/` 下的东西只读项目根的文件，**不会修改** `index.html` /
> `index.template.html` / `build.py` / `sw.js` / `install.html`。
> 正常流程是先 `python build.py` 生成最新的 `index.html`，再跑 `build_apk.py`。

## 目录结构

```
android/
├─ build_apk.py                    一键重建脚本
├─ AndroidManifest.xml             包名 / 版本号 / 权限 / 主题都在这里
├─ src/com/smu/timetable/
│   └─ MainActivity.java           WebView 外壳 + JS 桥 + 文件选择器
├─ res/
│   ├─ values/strings.xml          应用名「南医大课表」
│   ├─ values/{colors,styles}.xml  启动底色与主题
│   └─ mipmap-*/ic_launcher.png    由 icon-512.png 生成（每次构建自动重生成）
├─ tools/strip_method_parameters.py  规避 d8 NPE 的 class 文件预处理
├─ keystore.jks                    分发用签名（**必须长期保留**）
├─ sdk/                            本地工具链（可删除后按下面重新下载）
└─ build/                          中间产物（每次构建会清空）
```

## 工具链（本机已装好，位于 `android/sdk/`）

| 组件 | 版本 | 位置 | 来源 |
| --- | --- | --- | --- |
| JDK | OpenJDK **21.0.2**（java/javac/keytool） | `android/sdk/jdk` | `https://mirrors.huaweicloud.com/openjdk/21.0.2/openjdk-21.0.2_windows-x64_bin.zip`（192 MB） |
| build-tools | **34.0.0**（`android-14`：aapt2 2.19、d8 8.2.2、zipalign、apksigner 0.9） | `android/sdk/build-tools/android-14` | `https://mirrors.cloud.tencent.com/AndroidSDK/build-tools_r34-windows.zip`（55.6 MB） |
| platform | **android-34**（`android.jar`） | `android/sdk/platforms/android-34` | `https://mirrors.cloud.tencent.com/AndroidSDK/platform-34-ext7_r03.zip`（注意：`platform-34_r03.zip` 是 404，要用 `ext7` 这个名字） |

**工具链放哪儿都行**：`build_apk.py` 按 `环境变量 SMU_ANDROID_SDK` → `android/sdk` →
`~/smu-android-sdk` 的顺序找。默认放在项目里（`android/sdk`，约 580 MB）方便直接跑；
**如果要发布这个项目目录（静态站点/网盘上传），记得把 `android/sdk` 排除掉**，
否则会白传 580 MB —— 把整个 `android/sdk` 移到比如 `C://Users//<你>//smu-android-sdk`，
脚本照样能找到（或设 `SMU_ANDROID_SDK` 指过去）。

`github.com` / `dl.google.com` 在本机 SSL 不通，所以全部走国内镜像；上面的地址都已实测可用。
换机器重新准备时，把三个压缩包分别解压到对应目录即可（zip 里顶层分别叫
`jdk-21.0.2/`、`android-14/`、`android-34/`，脚本期望的就是这三个名字）。
脚本找不到 JDK 时也会退回系统 `JAVA_HOME`。

## 签名（分发用，务必长期保留同一个 key）

| 项 | 值 |
| --- | --- |
| keystore | **请置于仓库外**（如 `~/smu-android-sdk/keystore.jks`，PKCS12） |
| alias | `smu`（可用环境变量 `SMU_KEY_ALIAS` 覆盖） |
| storePassword / keyPassword | 通过环境变量 `SMU_KEYSTORE_PASS` / `SMU_KEY_PASS` 传入（**不要写进代码或文档**） |
| 算法 | RSA 2048，有效期 10000 天 |
| 证书 DN | `CN=SMU Timetable, OU=Student, O=SMU, L=Guangzhou, ST=Guangdong, C=CN` |

> ⚠️ **不要重新生成 keystore，也不要换 alias/口令。** 安卓只允许「同一个签名」覆盖安装；
> 换了 key，老用户必须先卸载（本地课表数据会一起没掉）才能装新版。
>
> ⚠️ **keystore 绝不能放进项目目录**：这个项目整包发布到静态站，任何拿到分享链接的人
> 都能下载 `android/**`。密钥一旦公开，别人可以签出「同签名」的假包覆盖安装。
> 查找顺序：`SMU_KEYSTORE` 环境变量 → `~/smu-android-sdk/keystore.jks` → 项目内（仅兼容旧布局，小于 1KB 视为占位跳过）。
> 口令可用 `SMU_KEYSTORE_PASS` 覆盖。项目里的 `android/keystore.jks` 只是占位文件。

## 改包名 / 版本号 / 应用名

| 要改的东西 | 位置 |
| --- | --- |
| 包名 | `android/AndroidManifest.xml` 的 `package=`，以及 `android/src/com/smu/timetable/` 的目录名与 `MainActivity.java` 的 `package` 语句（三处要一起改） |
| 版本号 | `android/AndroidManifest.xml` 的 `android:versionCode` / `android:versionName`（**每次发布必须把 versionCode +1**，否则系统可能不认这是新版本） |
| 应用名 | `android/res/values/strings.xml` 的 `app_name` |
| 图标 | 项目根 `icon-512.png`（重新构建时会自动切 5 个尺寸） |
| 启动底色 | `android/res/values/colors.xml`，以及 `MainActivity.BG_LIGHT/BG_DARK` |

## 外壳实现了什么

- `WebSettings`：JS、DOM Storage（localStorage）、database、`setAllowFileAccess(true)`、
  `setAllowFileAccessFromFileURLs(true)`、`setAllowUniversalAccessFromFileURLs(true)`、
  宽视口 + overview mode；字体固定 `textZoom=100`，避免系统字号把课表挤错行。
- `WebChromeClient.onShowFileChooser`：`<input type="file">` 在 WebView 里默认没反应，
  这里接 `ACTION_GET_CONTENT`，多选、相册（`image/*`）与 Excel/CSV/JSON 都能选。
  **纯按扩展名过滤的场景一律用 `*/*`**：同一个 xlsx 在不同手机上可能被系统报成
  `application/octet-stream` / `application/zip`，用 MIME 过滤会把文件藏起来、用户以为坏了。
- JS 桥（网页里叫 `window.AndroidBridge`）：
  - `saveFile(fileName, textContent)` —— 「导出 .ics」「导出备份 json」用，UTF-8 写进公共「下载」目录
  - `saveFileBase64(fileName, base64)` —— 备用，二进制内容
  - `platform()` —— 返回 `"android-webview"`，网页可以用它判断「我是不是在 APK 里」
  - 写入策略：API ≥ 29 走 `MediaStore.Downloads`（无需权限）；API < 29 走
    `Environment.DIRECTORY_DOWNLOADS` + `WRITE_EXTERNAL_STORAGE`（首次保存时才申请权限）
  - 同名文件不覆盖，自动 `(1)(2)…`；成功后 `Toast` 提示落盘位置
- `alert()/confirm()/prompt()`：WebView 默认会静默丢掉，这里用原生对话框实现。
- 返回键：`canGoBack()` 就回退，否则交还系统。
- 下载兜底：`setDownloadListener`（`data:` 直接解码落盘；`blob:` 提示用页面里的导出按钮；
  http(s) 交给外部浏览器 —— 本 APK 没有 INTERNET 权限，自己加载也必然失败）。
- 出错兜底：主页加载失败时显示一张能看懂的说明页（含错误码与自查建议），不是纯白屏；
  子资源失败（图标等，API 21/22 也会回调）不会误触发。
- 网页设置里那个「想装成桌面 App？点这里 →」（指向 `install.html`）在 APK 里没意义，
  点击会被拦下并提示「你现在用的就是 APK 版」，不会跳到一张对不上的浏览器教程。
- 调试：`WebView.setWebContentsDebuggingEnabled(true)` 常开，可用 `chrome://inspect` 连上看 console。

## 静态验证（每次构建后可以复跑）

```bash
export JAVA_HOME="$PWD/android/sdk/jdk"; export PATH="$JAVA_HOME/bin:$PATH"
BT="$PWD/android/sdk/build-tools/android-14"

"$BT/apksigner.bat" verify --verbose --print-certs "南医大课表.apk"   # 验签 + 证书指纹
"$BT/aapt2.exe" dump badging "南医大课表.apk"                         # 包名/标签/sdk/权限
"$BT/aapt2.exe" dump permissions "南医大课表.apk"                     # 不应出现 INTERNET
unzip -l "南医大课表.apk"                                             # 资产清单
```

当前产物（上次构建）实际输出：

- `apksigner verify`：`Verifies`，v1 `true` / v2 `true` / v3 `true`
- `package: name='com.smu.timetable' versionCode='1' versionName='1.0.0'`
- `sdkVersion:'21'` / `targetSdkVersion:'34'` / `application-label:'南医大课表'`
- 权限只有 `WRITE_EXTERNAL_STORAGE`（`maxSdkVersion=28`）+ 系统隐式补的
  `READ_EXTERNAL_STORAGE`（`maxSdkVersion=28`），**没有 INTERNET**
- APK 内容：`assets/index.html`、`assets/vendor/xlsx.full.min.js`、`assets/icon-180.png`、
  `assets/favicon.ico`、`classes.dex`、`resources.arsc`（未压缩存放）、5 个密度图标、
  `META-INF/{MANIFEST.MF,SMU.SF,SMU.RSA}`
- 体积 413 KB / 422,955 字节（其中 xlsx 861 KB 压缩后占 316 KB，属正常）
- `assets/index.html` 与构建时的项目根 `index.html` **逐字节一致**（可用 Python 比对）

## 已知风险与未验证项（重要）

1. **本机没有安卓模拟器/真机（没有 KVM，也没下 system-image），所以「安装 + 运行」
   完全没有做过运行时验证。** 上面所有结论都是静态验证。
   第一次装到真机上时，请重点看这四件事：① 能启动、课表能显示；② 设置里换背景图；
   ③ 导入 Excel 课表；④ 「导出 .ics」后能在「下载」里看到文件。
2. **`file://` 下的 IndexedDB**：Chromium 对 `file://` 的 IndexedDB 有限制，照片背景
   （网页里存 IndexedDB 的那部分）在 APK 里可能拿不到库、走到网页自带的降级分支。
   localStorage（课表正文与手动修改）在 WebView 的 `file://` 下是正常的。
   如果真机上发现换背景图不保存，可以改成「用一个本地虚拟域名 + `shouldInterceptRequest`
   直接喂 assets」的方式（等价于 AndroidX 的 `WebViewAssetLoader`，仍是纯离线），
   代价是要重新回归一遍网页逻辑 —— 这一步没做，因为网页里已有 `location.protocol === 'file:'`
   的专门分支，说明它本来就是按 `file://` 设计的。
3. **`onShowFileChooser` 的兼容性**：各家系统/文件管理器对 `ACTION_GET_CONTENT` 的实现有差异。
   已用「尽可能宽的 `*/*`」降低风险，但个别机型仍可能选完文件不回传（表现为点了没反应）。
   遇到时先换一个文件管理器再试；排查手段见下。
4. **API < 29 的存储权限**：第一次点「导出」会弹权限框，拒绝后不会写盘（会 Toast 提示）。
   API ≥ 29 完全不需要权限。
5. 网页里的「检查更新 / 离线缓存(Service Worker)」在 `file://` 下会自动跳过
   （网页自身判断 `location.protocol === 'file:'`），APK 永远是当前内嵌版本，
   更新 APK 才能更新应用内容。

### 万一装不上 / 白屏 / 功能没反应，怎么排查

1. **装不上**：`解析软件包时出现问题` = 文件传坏了（重新拷一次，对比 SHA-256）；
   `应用未安装`/`签名冲突` = 手机上装过不同签名的同名包，先卸载旧版。
2. **白屏**：外壳在主页加载失败时会显示说明页；如果是纯白，用 USB 连电脑，
   Chrome 打开 `chrome://inspect/#devices`，能看到 `com.smu.timetable` 的 WebView，
   点 `inspect` 看 Console 报错（`setWebContentsDebuggingEnabled(true)` 已开）。
   `file:///android_asset/index.html` 加载不出来最常见的原因是 APK 被改坏了。
3. **点了「导入课表」没反应**：说明文件选择器没回传结果 —— 换一个文件管理器再试；
   或在 `chrome://inspect` 的 Console 里执行
   `document.getElementById('xlsInput').click()` 观察是否弹出选择器。
4. **导出后找不到文件**：看 Toast 里给的路径；一般在「文件管理 → 下载」
   （`/storage/emulated/0/Download/`）。

## 坑：d8 会在「匿名内部类」的 class 文件上崩溃

本机这套组合（**JDK 21 的 javac** + **build-tools 34 的 d8/R8 8.2.2**）有个必踩的坑：

JDK 21 的 javac 给「内部类的合成构造器」写出的 `MethodParameters` 属性里，外层实例那个
参数是**没有名字**的（`name_index = 0`）。d8 解析这种属性时会抛
`NullPointerException: Cannot invoke "String.length()" because "<parameter1>" is null`，
于是**任何带匿名内部类 / 非静态内部类的代码都无法 dex 化**（`class E { class I {} }`
这种最小用例也能复现，与 d8 的 `--release/--min-api/--debug` 参数无关；
build-tools 33.0.2 的 R8 3.3.20 同样复现）。

绕开办法就是把属性删掉 —— `android/tools/strip_method_parameters.py` 会解析 class 文件
结构、移除 `MethodParameters`（这个属性只服务于反射拿参数名，安卓上完全用不到，删除是安全的）。
`build_apk.py` 在 javac 之后自动调用它，日志里会打印
`移除 N 个 MethodParameters 属性`。删除后 `javap -v` 能正常读回文件、d8 正常出 dex、
运行时注解（`@JavascriptInterface`）也都还在（已用 `dexdump -a` 确认）。

如果以后升级到更新的 build-tools，d8 修了这个 bug，这一步可以去掉。
