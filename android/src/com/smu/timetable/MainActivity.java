package com.smu.timetable;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.DownloadListener;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.Charset;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 「南医大课表」安卓 WebView 外壳。
 *
 * <p>设计目标：极小、打开即用。整个 PWA（index.html + vendor/xlsx）被打进 APK 的
 * assets 里，用 {@code file:///android_asset/index.html} 加载；页面内的课表功能
 * 完全离线，天气页需要联网查数据（Manifest 已声明 INTERNET 权限）。
 *
 * <p>补齐了 WebView 默认做不到的几件事：
 * <ol>
 *   <li>{@code <input type="file">} 走 {@link #onShowFileChooser}（导入 Excel / 相册背景图 / 备份 JSON）</li>
 *   <li>导出 .ics / 备份 JSON 走 JS 桥 {@code AndroidBridge.saveFile(name, text)} 写进公共「下载」目录</li>
 *   <li>{@code alert()/confirm()} 由原生对话框实现（WebView 默认会静默丢弃）</li>
 *   <li>天气页的 HTML5 定位走 {@code onGeolocationPermissionsShowPrompt}（弹系统权限框）</li>
 *   <li>http/https 外链一律交给系统浏览器，WebView 里只自加载 assets 内页</li>
 * </ol>
 */
public class MainActivity extends Activity {

    private static final String TAG = "SMUTimetable";

    /** 内嵌在 APK 里的入口页面，纯离线。 */
    private static final String HOME_URL = "file:///android_asset/index.html";

    /** 系统文件选择器的 requestCode。 */
    private static final int REQ_FILE_CHOOSER = 0x1001;

    /** 旧系统（API < 29）写公共下载目录所需存储权限的 requestCode。 */
    private static final int REQ_STORAGE_PERMISSION = 0x1002;

    /** 天气页 HTML5 定位所需的位置权限 requestCode。 */
    private static final int REQ_GEO_PERMISSION = 0x1003;

    /** 亮色/暗色启动底色，与网页里的 theme-color 对齐，避免白屏闪烁。 */
    private static final int BG_LIGHT = 0xFFF4F4F6;
    private static final int BG_DARK = 0xFF0B0B0D;

    private WebView webView;

    /** {@code <input type="file">} 的回调，必须保存到选择器返回为止。 */
    private ValueCallback<Uri[]> fileChooserCallback;

    /** 等存储权限的待写内容（权限弹窗是异步的）。 */
    private String pendingFileName;
    private byte[] pendingFileBytes;

    /** 等定位权限的待回调（天气页 geolocation，权限弹窗是异步的）。 */
    private GeolocationPermissions.Callback pendingGeoCallback;
    private String pendingGeoOrigin;

    /** 出错提示只弹一次，避免重复导航时连环弹窗。 */
    private boolean loadErrorShown;

    /** 正在下载的 DownloadManager 任务 id；-1 表示当前没有下载。 */
    private long pendingDownloadId = -1L;
    /** 等「安装未知应用」授权或存储权限后要继续下载的版本号。 */
    private String pendingUpdateVersion;
    /** 监听系统下载完成（收到后拉起安装器）。 */
    private BroadcastReceiver downloadReceiver;
    /** 版本比对只跑一次（每次启动一次）。 */
    private boolean updateChecked;
    /** 是否刚把用户送去「安装未知应用」设置页（回来后据此续下载，避免和存储权限混淆）。 */
    private boolean awaitingInstallPermission;

    // ---------------------------------------------------------------- lifecycle

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        int bg = isNightMode() ? BG_DARK : BG_LIGHT;
        applyWindowChrome(bg);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(bg);
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        webView.setBackgroundColor(bg);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(webView);
        setContentView(root);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            // 允许用户在电脑上用 chrome://inspect 连上来看 console（本 APK 没有网络权限，
            // 调试走 USB 端口转发即可）。个人工具应用，常开更便于排查问题。
            WebView.setWebContentsDebuggingEnabled(true);
        }

        configureWebView(webView);
        webView.loadUrl(HOME_URL);

        registerDownloadReceiver();
        checkUpdateAsync();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
        }
        // 用户去系统设置里打开了「允许安装未知应用」再回来 → 接着下载
        if (awaitingInstallPermission) {
            awaitingInstallPermission = false;
            String v = pendingUpdateVersion;
            pendingUpdateVersion = null;
            if (v != null && canInstallPackages()) {
                startApkDownload(v);
            }
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
            webView.pauseTimers();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (downloadReceiver != null) {
            try {
                unregisterReceiver(downloadReceiver);
            } catch (Exception e) {
                Log.w(TAG, "unregisterReceiver failed", e);
            }
            downloadReceiver = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface(BRIDGE_NAME);
            webView.setWebChromeClient(null);
            webView.setWebViewClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    // ---------------------------------------------------------------- webview

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView(WebView view) {
        WebSettings s = view.getSettings();
        // 应用本身是单文件内联应用，几乎不依赖任何 Web API 之外的东西。
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);          // localStorage：课表的手动修改存在这里
        s.setDatabaseEnabled(true);            // 老 WebView 的 WebSQL/IDB 开关
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        // 天气页用 HTML5 geolocation 拿坐标查天气；运行时权限在
        // onGeolocationPermissionsShowPrompt 里按需弹窗。
        s.setGeolocationEnabled(true);
        // 网页自带 viewport meta（width=device-width, user-scalable=no），
        // 这里保留系统的双击/双指缩放能力但不显示缩放按钮：既不会放大后回不来，
        // 也让误触的双击有反馈（页面本身用 user-scalable=no 禁掉了缩放语义）。
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        // 系统的「字体大小」设置会整体缩放网页文字导致课表错行，这里固定回 100%。
        s.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        view.addJavascriptInterface(new Bridge(), BRIDGE_NAME);

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                return handleUri(request == null ? null : request.getUrl());
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                return handleUri(url == null ? null : Uri.parse(url));
            }

            /** API 23+ 只在主框架失败时回调（子资源失败不会触发），正好用来显示友好错误页。 */
            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView v, int errorCode, String description, String failingUrl) {
                Log.e(TAG, "onReceivedError code=" + errorCode + " desc=" + description
                        + " url=" + failingUrl);
                // API 21/22 上子资源（图标之类）失败也会走这里，只有主文档挂了才需要报错页。
                if (!isHomeUrl(failingUrl)) {
                    return;
                }
                if (loadErrorShown) {
                    return;
                }
                loadErrorShown = true;
                showFatalError(description, failingUrl);
            }
        });

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileChooserCallback != null) {
                    // 理论上不会发生；保险起见先把上一个回调喂个 null 释放掉。
                    fileChooserCallback.onReceiveValue(null);
                    fileChooserCallback = null;
                }
                fileChooserCallback = callback;
                Intent intent = buildFileChooserIntent(params);
                try {
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                    return true;
                } catch (ActivityNotFoundException e) {
                    Log.e(TAG, "no file picker", e);
                    fileChooserCallback = null;
                    toast("这台手机没有可用的文件选择器");
                    callback.onReceiveValue(null);
                    return false;
                }
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                if (cm != null) {
                    Log.i(TAG + "/console", cm.message() + " @" + cm.sourceId() + ":" + cm.lineNumber());
                }
                return true;
            }

            /**
             * 天气页的 HTML5 定位。已授权就直接放行；没授权就弹系统权限框，
             * 结果在 {@link #onRequestPermissionsResult} 里回给 WebView。
             */
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin,
                                                           GeolocationPermissions.Callback callback) {
                if (callback == null) {
                    return;
                }
                if (hasLocationPermission()) {
                    callback.invoke(origin, true, false);
                    return;
                }
                pendingGeoCallback = callback;
                pendingGeoOrigin = origin;
                try {
                    requestPermissions(new String[]{
                            android.Manifest.permission.ACCESS_COARSE_LOCATION,
                            android.Manifest.permission.ACCESS_FINE_LOCATION}, REQ_GEO_PERMISSION);
                } catch (Exception e) {
                    Log.e(TAG, "request location permission failed", e);
                    pendingGeoCallback = null;
                    pendingGeoOrigin = null;
                    callback.invoke(origin, false, false);
                }
            }

            @Override
            public boolean onJsAlert(WebView v, String url, String message, final JsResult result) {
                if (isFinishing()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("提示")
                        .setMessage(message)
                        .setPositiveButton("好", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.confirm();
                            }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override
                            public void onCancel(DialogInterface dialog) {
                                result.cancel();
                            }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView v, String url, String message, final JsResult result) {
                if (isFinishing()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("确认")
                        .setMessage(message)
                        .setPositiveButton("确定", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.confirm();
                            }
                        })
                        .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.cancel();
                            }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override
                            public void onCancel(DialogInterface dialog) {
                                result.cancel();
                            }
                        })
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView v, String url, String message, String defaultValue,
                                      final JsPromptResult result) {
                if (isFinishing()) {
                    result.cancel();
                    return true;
                }
                final EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue == null ? "" : defaultValue);
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle(message == null ? "输入" : message)
                        .setView(input)
                        .setPositiveButton("确定", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.confirm(input.getText().toString());
                            }
                        })
                        .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                result.cancel();
                            }
                        })
                        .setOnCancelListener(new DialogInterface.OnCancelListener() {
                            @Override
                            public void onCancel(DialogInterface dialog) {
                                result.cancel();
                            }
                        })
                        .show();
                return true;
            }
        });

        // 兜底：网页里 Blob/<a download> 不会触发下载，能走到这里的基本只有外链或 data: URL。
        view.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimeType, long contentLength) {
                Log.i(TAG, "onDownloadStart url=" + url + " mime=" + mimeType);
                if (url == null) {
                    return;
                }
                if (url.startsWith("data:")) {
                    saveDataUrl(url, mimeType);
                    return;
                }
                if (url.startsWith("blob:")) {
                    toast("这个文件请在网页里用「导出」按钮保存");
                    return;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (ActivityNotFoundException e) {
                    toast("没有能打开这个链接的应用");
                }
            }
        });
    }

    /**
     * 决定是否把 URL 交给系统处理。
     *
     * @return true 表示「已接管，WebView 不要加载」
     */
    private boolean handleUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
        // 网页里那个「想装成桌面 App？点这里」指向 install.html。
        // 在 APK 里这句已经没有意义（用户已经装好了），点开只会看到一份浏览器安装教程，
        // 所以这里拦下来给个提示，而不是把用户带到一张对不上的说明页。
        if ("file".equals(scheme) && isInstallPage(uri.toString())) {
            toast("你现在用的就是 APK 版，不用再装了");
            return true;
        }
        // 应用内部要用的协议，留在 WebView 里。
        if (scheme.isEmpty() || "file".equals(scheme) || "about".equals(scheme)
                || "data".equals(scheme) || "blob".equals(scheme)
                || "javascript".equals(scheme) || "content".equals(scheme)) {
            return false;
        }
        // 其余（http/https/tel/mailto/intent…）一律交给系统浏览器/对应应用。
        // WebView 里只自加载 assets 内页，外链出去用户不容易迷路，也少一层
        // 「在 WebView 里打不开第三方页面」的坑。
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            Log.w(TAG, "cannot open " + uri, e);
            toast("没有能打开这个链接的应用");
        }
        return true;
    }

    /** 去掉查询串后，是不是内嵌的主页。 */
    private boolean isHomeUrl(String url) {
        return stripQuery(url).equals(HOME_URL);
    }

    /** 是不是网页里那个 install.html 链接。 */
    private boolean isInstallPage(String url) {
        return stripQuery(url).endsWith("/install.html");
    }

    private String stripQuery(String url) {
        if (url == null) {
            return "";
        }
        int cut = url.indexOf('?');
        return cut >= 0 ? url.substring(0, cut) : url;
    }

    /** 主页加载失败时给一个能看懂、能自查的页面，而不是纯白屏。 */
    private void showFatalError(String description, String failingUrl) {
        if (webView == null) {
            return;
        }
        String html = "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
                + "<body style=\"font:16px/1.7 -apple-system,system-ui,sans-serif;padding:24px;"
                + "background:#f4f4f6;color:#111\">"
                + "<h2 style='font-size:19px;margin:0 0 12px'>内置页面没能加载</h2>"
                + "<p style='color:#555;margin:0 0 16px'>这通常是安装包损坏或系统 WebView 版本太旧。"
                + "可以试试：重新安装一次 APK；在应用商店里更新「Android System WebView」。</p>"
                + "<div style='font-size:13px;color:#888;word-break:break-all'>"
                + "error: " + escapeHtml(description) + "<br>"
                + "url: " + escapeHtml(failingUrl) + "</div></body>";
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    // ---------------------------------------------------------------- bridge

    /** JS 桥对象名，必须与网页里的 {@code window.AndroidBridge} 一致。 */
    private static final String BRIDGE_NAME = "AndroidBridge";

    /**
     * 暴露给网页的原生方法。
     *
     * <p>注意：JS 桥方法运行在 WebView 的 JavaBridge 线程，不是 UI 线程，所以这里只做
     * 「切回 UI 线程」和参数校验，真正的写盘在 {@link #startSaveText} / {@link #startSaveBytes} 里。
     */
    private class Bridge {

        /** 网页调用：{@code AndroidBridge.saveFile(fileName, textContent)} —— 纯文本，UTF-8 落盘。 */
        @JavascriptInterface
        public void saveFile(final String fileName, final String content) {
            final String name = sanitizeFileName(fileName, "导出.txt");
            final String text = content == null ? "" : content;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startSaveText(name, text);
                }
            });
        }

        /** 备用：二进制内容（例如把 Blob 转成 base64）也能存。 */
        @JavascriptInterface
        public void saveFileBase64(final String fileName, final String base64Content) {
            final String name = sanitizeFileName(fileName, "导出.bin");
            byte[] bytes;
            try {
                bytes = Base64.decode(base64Content == null ? "" : base64Content, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                Log.e(TAG, "saveFileBase64: bad base64", e);
                toast("保存失败：内容编码不对");
                return;
            }
            final byte[] data = bytes;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startSaveBytes(name, data);
                }
            });
        }

        /** 让网页能问一句「我是在 APK 里跑吗」。 */
        @JavascriptInterface
        public String platform() {
            return "android-webview";
        }
    }

    // ---------------------------------------------------------------- saving

    private void startSaveText(String fileName, String text) {
        startSaveBytes(fileName, text.getBytes(Charset.forName("UTF-8")));
    }

    /**
     * 把字节写进公共「下载」目录。API 29+ 走 MediaStore（无需权限），
     * 更低版本走 {@code Environment.DIRECTORY_DOWNLOADS}，需要 WRITE_EXTERNAL_STORAGE。
     */
    private void startSaveBytes(String fileName, byte[] bytes) {
        if (needsLegacyStoragePermission() && !hasLegacyStoragePermission()) {
            pendingFileName = fileName;
            pendingFileBytes = bytes;
            requestLegacyStoragePermission();
            return;
        }
        try {
            String where = writeToDownloads(fileName, bytes);
            String msg = "已保存到「下载」：" + where;
            Log.i(TAG, msg);
            toast(msg);
        } catch (Exception e) {
            Log.e(TAG, "save failed: " + fileName, e);
            toast("保存失败：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    /** @return 可读的位置描述，用于 Toast */
    private String writeToDownloads(String fileName, byte[] bytes) throws IOException {
        String mime = guessMimeType(fileName);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new IOException("系统不允许写入下载目录");
            }
            OutputStream os = null;
            try {
                os = getContentResolver().openOutputStream(uri);
                if (os == null) {
                    throw new IOException("无法打开下载目录里的文件");
                }
                os.write(bytes);
                os.flush();
            } finally {
                closeQuietly(os);
            }
            return fileName;
        }
        File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) {
            throw new IOException("找不到下载目录");
        }
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("下载目录不可写");
        }
        File target = uniqueFile(dir, fileName);
        FileOutputStream fos = null;
        try {
            fos = new FileOutputStream(target);
            fos.write(bytes);
            fos.flush();
        } finally {
            closeQuietly(fos);
        }
        // 让「文件管理 / 下载」立刻能看到新文件。
        try {
            sendBroadcast(new Intent(Intent.ACTION_MEDIA_SCANNER_SCAN_FILE, Uri.fromFile(target)));
        } catch (Exception e) {
            Log.w(TAG, "media scan skipped", e);
        }
        return target.getAbsolutePath();
    }

    /** 同名文件不覆盖，自动加 (1)(2)…，避免用户以为「没保存成功」。 */
    private File uniqueFile(File dir, String fileName) {
        File candidate = new File(dir, fileName);
        if (!candidate.exists()) {
            return candidate;
        }
        String base = fileName;
        String ext = "";
        int dot = fileName.lastIndexOf('.');
        if (dot > 0) {
            base = fileName.substring(0, dot);
            ext = fileName.substring(dot);
        }
        for (int i = 1; i < 1000; i++) {
            candidate = new File(dir, base + " (" + i + ")" + ext);
            if (!candidate.exists()) {
                return candidate;
            }
        }
        return new File(dir, base + "-" + System.currentTimeMillis() + ext);
    }

    /** 兜底：下载监听里遇到的 data: URL（例如某些老代码直接塞 base64 文本）。 */
    private void saveDataUrl(String url, String mimeHint) {
        try {
            int comma = url.indexOf(',');
            if (comma < 0) {
                return;
            }
            String meta = url.substring(5, comma);   // 去掉 "data:"
            String payload = url.substring(comma + 1);
            byte[] bytes;
            if (meta.toLowerCase(Locale.US).contains("base64")) {
                bytes = Base64.decode(payload, Base64.DEFAULT);
            } else {
                bytes = Uri.decode(payload).getBytes("UTF-8");
            }
            String mime = mimeHint;
            if (mime == null || mime.isEmpty()) {
                int semi = meta.indexOf(';');
                mime = semi > 0 ? meta.substring(0, semi) : meta;
            }
            String ext = extensionForMime(mime);
            String name = "课表导出-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + ext;
            startSaveBytes(name, bytes);
        } catch (Exception e) {
            Log.e(TAG, "saveDataUrl failed", e);
            toast("保存失败：无法解析下载内容");
        }
    }

    // ---------------------------------------------------------------- 自更新

    /** 线上版本清单。 */
    private static final String VERSION_URL =
            "https://kb.example.com/version.json";
    /** 线上安装包：中文名做了百分号编码，避免个别 ROM 的 URL 解析差异。 */
    private static final String APK_URL =
            "https://kb.example.com/"
                    + "%E5%8D%97%E5%8C%BB%E5%A4%A7%E8%AF%BE%E8%A1%A8.apk";
    /** 「以后再说」的冷却：同一版本一天内不再打扰。 */
    private static final long SKIP_COOLDOWN_MS = 24L * 60 * 60 * 1000;
    private static final String PREFS_UPDATE = "kb.update";
    private static final String KEY_SKIP_VER = "skipVersion";
    private static final String KEY_SKIP_AT = "skipAt";

    /** 版本号形如 20261106151539 / APP_VER = '2026…'。 */
    private static final Pattern VER_IN_JSON = Pattern.compile("\"v\"\\s*:\\s*\"([0-9]{8,20})\"");
    private static final Pattern VER_IN_HTML = Pattern.compile("APP_VER\\s*=\\s*['\"]([0-9]{8,20})['\"]");

    private void checkUpdateAsync() {
        if (updateChecked) {
            return;
        }
        updateChecked = true;
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final String remote = fetchRemoteVersion();
                    final String local = readLocalVersion();
                    if (remote == null || local == null) {
                        return;                       // 离线 / 解析失败：静默，不打扰用户
                    }
                    if (!isNewerVersion(remote, local)) {
                        Log.i(TAG, "已是最新版本 " + local);
                        return;
                    }
                    if (isSkipCooling(remote)) {
                        Log.i(TAG, "用户选了以后再说，暂不提示 " + remote);
                        return;
                    }
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            showUpdateDialog(local, remote);
                        }
                    });
                } catch (Exception e) {
                    Log.w(TAG, "checkUpdate failed", e);
                }
            }
        }, "update-check").start();
    }

    /** 读线上 version.json 里的 v；超时/离线/非 200 一律返回 null。 */
    private String fetchRemoteVersion() {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(VERSION_URL).openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setRequestProperty("Cache-Control", "no-cache");
            if (conn.getResponseCode() != 200) {
                return null;
            }
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            InputStream in = conn.getInputStream();
            byte[] chunk = new byte[1024];
            int n;
            while ((n = in.read(chunk)) > 0 && buf.size() < 4096) {
                buf.write(chunk, 0, n);
            }
            in.close();
            Matcher m = VER_IN_JSON.matcher(buf.toString("UTF-8"));
            return m.find() ? m.group(1) : null;
        } catch (Exception e) {
            Log.i(TAG, "fetchRemoteVersion: " + e);
            return null;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    /** 从内嵌的 index.html 里抠出 APP_VER（构建时注入的版本号）。 */
    private String readLocalVersion() {
        InputStream in = null;
        try {
            in = getAssets().open("index.html");
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int n;
            while ((n = in.read(chunk)) > 0) {
                buf.write(chunk, 0, n);
            }
            Matcher m = VER_IN_HTML.matcher(buf.toString("UTF-8"));
            return m.find() ? m.group(1) : null;
        } catch (Exception e) {
            Log.w(TAG, "readLocalVersion failed", e);
            return null;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private boolean isNewerVersion(String remote, String local) {
        try {
            return Long.parseLong(remote) > Long.parseLong(local);
        } catch (NumberFormatException e) {
            return remote.compareTo(local) > 0;
        }
    }

    private SharedPreferences updatePrefs() {
        return getSharedPreferences(PREFS_UPDATE, MODE_PRIVATE);
    }

    private boolean isSkipCooling(String version) {
        try {
            SharedPreferences p = updatePrefs();
            if (!version.equals(p.getString(KEY_SKIP_VER, null))) {
                return false;
            }
            return System.currentTimeMillis() - p.getLong(KEY_SKIP_AT, 0L) < SKIP_COOLDOWN_MS;
        } catch (Exception e) {
            return false;
        }
    }

    private void markSkipped(String version) {
        try {
            updatePrefs().edit()
                    .putString(KEY_SKIP_VER, version)
                    .putLong(KEY_SKIP_AT, System.currentTimeMillis())
                    .apply();
        } catch (Exception e) {
            Log.w(TAG, "markSkipped failed", e);
        }
    }

    private void showUpdateDialog(String local, final String remote) {
        if (isFinishing()) {
            return;
        }
        try {
            new AlertDialog.Builder(this)
                    .setTitle("发现新版本 v" + remote)
                    .setMessage("现在是 v" + local + "。\n\n更新只替换安装包，课表、作息、外观和手动改过的课都会保留。")
                    .setPositiveButton("立即更新", new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            startUpdate(remote);
                        }
                    })
                    .setNegativeButton("以后再说", new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            markSkipped(remote);
                        }
                    })
                    .show();
        } catch (Exception e) {
            Log.w(TAG, "showUpdateDialog failed", e);
        }
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return true;                                   // API 25 及以下安装即允许
        }
        try {
            return getPackageManager().canRequestPackageInstalls();
        } catch (Exception e) {
            return false;                                  // 拿不到就按「没授权」处理
        }
    }

    /** 先过「安装未知应用」授权，再下载。 */
    private void startUpdate(String version) {
        if (!canInstallPackages()) {
            pendingUpdateVersion = version;                // 回来后在 onResume 里续上
            awaitingInstallPermission = true;
            toast("请在系统设置里允许本应用「安装未知应用」");
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())));
            } catch (Exception e) {
                Log.w(TAG, "open unknown-sources settings failed", e);
                toast("没找到安装设置页，请手动到「设置 » 应用 » 特殊权限」里允许");
            }
            return;
        }
        startApkDownload(version);
    }

    private void startApkDownload(final String version) {
        if (needsLegacyStoragePermission() && !hasLegacyStoragePermission()) {
            pendingUpdateVersion = version;
            requestLegacyStoragePermission();
            return;
        }
        try {
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (dm == null) {
                toast("系统下载服务不可用");
                return;
            }
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(APK_URL));
            req.setTitle("南医大课表 v" + version);
            req.setDescription("正在下载更新，完成后会自动弹出安装");
            req.setMimeType("application/vnd.android.package-archive");
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            // 文件名带版本号：不会被旧包覆盖，也方便用户事后自己找
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,
                    "南医大课表-" + version + ".apk");
            pendingDownloadId = dm.enqueue(req);
            toast("开始下载 v" + version + "…");
        } catch (Exception e) {
            Log.e(TAG, "enqueue update download failed", e);
            pendingUpdateVersion = null;
            toast("下载失败：" + e.getMessage());
        }
    }

    private void registerDownloadReceiver() {
        downloadReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null || !DownloadManager.ACTION_DOWNLOAD_COMPLETE.equals(intent.getAction())) {
                    return;
                }
                long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                if (pendingDownloadId <= 0 || id != pendingDownloadId) {
                    return;                                // 不是我们发起的下载
                }
                pendingDownloadId = -1L;
                try {
                    DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    Uri uri = dm == null ? null : dm.getUriForDownloadedFile(id);
                    if (uri == null) {
                        toast("下载失败，请稍后再试");
                        return;
                    }
                    installApk(uri);
                } catch (Exception e) {
                    Log.e(TAG, "handle download complete failed", e);
                    toast("安装包处理失败");
                }
            }
        };
        IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(downloadReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                registerReceiver(downloadReceiver, filter);
            }
        } catch (Exception e) {
            Log.w(TAG, "registerDownloadReceiver failed", e);
        }
    }

    private void installApk(Uri uri) {
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(i);
            toast("点「安装」完成更新");
        } catch (ActivityNotFoundException e) {
            toast("没找到系统安装程序");
        } catch (Exception e) {
            Log.e(TAG, "installApk failed", e);
            toast("拉起安装失败，请到「下载」目录手动安装");
        }
    }

    // ---------------------------------------------------------------- permission

    private boolean needsLegacyStoragePermission() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q;
    }

    /** 天气页定位用：粗略或精确定位任一已授权即可。 */
    private boolean hasLocationPermission() {
        try {
            return checkCallingOrSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED
                    || checkCallingOrSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) {
            return false;
        }
    }

    private boolean hasLegacyStoragePermission() {
        try {
            return checkCallingOrSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) {
            return false;
        }
    }

    private void requestLegacyStoragePermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            // API 21/22：安装即授权，直接写。
            flushPendingSave();
            return;
        }
        toast("需要存储权限才能把文件存到「下载」，请在弹窗里点允许");
        try {
            requestPermissions(new String[]{android.Manifest.permission.WRITE_EXTERNAL_STORAGE},
                    REQ_STORAGE_PERMISSION);
        } catch (Exception e) {
            Log.e(TAG, "requestPermissions failed", e);
            dropPendingSave();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_GEO_PERMISSION) {
            boolean granted = false;
            if (grantResults != null) {
                // 粗略/精确定位只要有一个给了就算过（天气只到城市精度足够用）
                for (int r : grantResults) {
                    if (r == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                        granted = true;
                        break;
                    }
                }
            }
            GeolocationPermissions.Callback cb = pendingGeoCallback;
            String origin = pendingGeoOrigin;
            pendingGeoCallback = null;
            pendingGeoOrigin = null;
            if (cb != null) {
                cb.invoke(origin, granted, false);
            }
            if (!granted) {
                toast("没有定位权限，天气页会用默认城市");
            }
            return;
        }
        if (requestCode != REQ_STORAGE_PERMISSION) {
            return;
        }
        boolean granted = grantResults != null && grantResults.length > 0
                && grantResults[0] == android.content.pm.PackageManager.PERMISSION_GRANTED;
        if (granted) {
            if (pendingUpdateVersion != null && pendingFileBytes == null) {
                String v = pendingUpdateVersion;
                pendingUpdateVersion = null;
                startApkDownload(v);                   // 权限到手，继续下更新包
            } else {
                flushPendingSave();
            }
        } else {
            if (pendingUpdateVersion != null) {
                pendingUpdateVersion = null;
                toast("没有存储权限，更新没能下载");
            } else {
                toast("没有存储权限，文件没能保存");
                dropPendingSave();
            }
        }
    }

    private void flushPendingSave() {
        String name = pendingFileName;
        byte[] bytes = pendingFileBytes;
        pendingFileName = null;
        pendingFileBytes = null;
        if (name == null || bytes == null) {
            return;
        }
        try {
            String where = writeToDownloads(name, bytes);
            toast("已保存到「下载」：" + where);
        } catch (Exception e) {
            Log.e(TAG, "pending save failed", e);
            toast("保存失败：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    private void dropPendingSave() {
        pendingFileName = null;
        pendingFileBytes = null;
    }

    // ---------------------------------------------------------------- file chooser

    /**
     * 构造系统选择器 Intent。
     *
     * <p>{@code accept=".xls,.xlsx,.csv"} 这类按扩展名过滤的写法在 Android 的文件选择器里
     * 不可靠（同一个 xlsx 在不同手机上可能被报成 {@code application/octet-stream}、
     * {@code application/zip} 甚至 {@code text/plain}），一旦用 MIME 过滤就会把文件藏起来、
     * 用户以为「导入坏了」。所以这里只在纯图片场景下用 {@code image/*}，
     * 其余一律放开成 {@code *}{@code /*} 让用户能选到，扩展名校验交给网页自己做。
     */
    private Intent buildFileChooserIntent(WebChromeClient.FileChooserParams params) {
        boolean multiple = false;
        boolean imageOnly = false;
        if (params != null) {
            multiple = params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
            String[] accept = params.getAcceptTypes();
            if (accept != null && accept.length > 0) {
                imageOnly = true;
                for (String raw : accept) {
                    if (raw == null) {
                        continue;
                    }
                    String type = raw.trim().toLowerCase(Locale.US);
                    if (type.isEmpty()) {
                        continue;
                    }
                    if (!type.startsWith("image/")) {
                        imageOnly = false;
                        break;
                    }
                }
            }
        }
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        if (imageOnly) {
            intent.setType("image/*");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*"});
        } else {
            intent.setType("*/*");
        }
        if (multiple) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        return intent;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQ_FILE_CHOOSER) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        if (fileChooserCallback == null) {
            return;
        }
        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                results = new Uri[clip.getItemCount()];
                for (int i = 0; i < clip.getItemCount(); i++) {
                    results[i] = clip.getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
        }
        // 取消时必须回 null，否则 <input type=file> 的 value 不会被重置，
        // 同一个文件选第二次不会触发 change 事件。
        fileChooserCallback.onReceiveValue(results);
        fileChooserCallback = null;
    }

    // ---------------------------------------------------------------- helpers

    private boolean isNightMode() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    @SuppressLint("InlinedApi")
    private void applyWindowChrome(int bg) {
        Window window = getWindow();
        window.setBackgroundDrawable(new ColorDrawable(bg));
        // 没有这个 flag，setStatusBarColor / setNavigationBarColor 在 API 21+ 上会被忽略。
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(bg);
        window.setNavigationBarColor(bg);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            window.getDecorView().setSystemUiVisibility(flags);
        }
    }

    private String guessMimeType(String fileName) {
        String lower = fileName.toLowerCase(Locale.US);
        if (lower.endsWith(".ics")) {
            return "text/calendar";
        }
        if (lower.endsWith(".json")) {
            return "application/json";
        }
        if (lower.endsWith(".csv")) {
            return "text/csv";
        }
        if (lower.endsWith(".xls")) {
            return "application/vnd.ms-excel";
        }
        if (lower.endsWith(".xlsx")) {
            return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        }
        if (lower.endsWith(".txt")) {
            return "text/plain";
        }
        if (lower.endsWith(".png")) {
            return "image/png";
        }
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
            return "image/jpeg";
        }
        return "application/octet-stream";
    }

    private String extensionForMime(String mime) {
        if (mime == null) {
            return ".txt";
        }
        String m = mime.toLowerCase(Locale.US);
        if (m.contains("calendar")) {
            return ".ics";
        }
        if (m.contains("json")) {
            return ".json";
        }
        if (m.contains("csv")) {
            return ".csv";
        }
        if (m.contains("sheet") || m.contains("excel")) {
            return ".xlsx";
        }
        if (m.startsWith("image/png")) {
            return ".png";
        }
        if (m.startsWith("image/")) {
            return ".jpg";
        }
        return ".txt";
    }

    /** 去掉路径分隔符和非法字符，保证写盘时不会跑到别的目录去。 */
    private String sanitizeFileName(String raw, String fallback) {
        if (raw == null) {
            return fallback;
        }
        String name = raw.trim();
        if (name.isEmpty()) {
            return fallback;
        }
        // 有些系统从 content-disposition 里带出来的是整个路径，只留最后一段。
        int slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
        if (slash >= 0 && slash < name.length() - 1) {
            name = name.substring(slash + 1);
        }
        StringBuilder sb = new StringBuilder(name.length());
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            if (c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>'
                    || c == '|' || c == '\n' || c == '\r' || c == '\t' || c == 0) {
                sb.append('_');
            } else {
                sb.append(c);
            }
        }
        String cleaned = sb.toString().trim();
        if (cleaned.isEmpty() || ".".equals(cleaned) || "..".equals(cleaned)) {
            return fallback;
        }
        if (cleaned.length() > 120) {
            cleaned = cleaned.substring(0, 120);
        }
        return cleaned;
    }

    private String escapeHtml(String raw) {
        if (raw == null) {
            return "";
        }
        return raw.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
    }

    private void closeQuietly(OutputStream os) {
        if (os != null) {
            try {
                os.close();
            } catch (IOException e) {
                Log.w(TAG, "close failed", e);
            }
        }
    }

    private void toast(String message) {
        try {
            Toast.makeText(getApplicationContext(), message, Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Log.w(TAG, "toast failed", e);
        }
    }
}
