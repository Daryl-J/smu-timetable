using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("SMU Timetable")]
[assembly: AssemblyDescription("Offline-first timetable desktop launcher")]
[assembly: AssemblyProduct("SMU Timetable")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace SmutimetableLauncher
{
    internal static class Program
    {
        private const int DefaultPort = 43831;
        private static string _rootDir;
        private static string _onlineUrl;
        private static TcpListener _listener;
        private static volatile bool _running = true;
        private static string _appUrl;

        private static readonly Dictionary<string, string> MimeMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { ".html", "text/html; charset=utf-8" },
            { ".htm", "text/html; charset=utf-8" },
            { ".js", "application/javascript; charset=utf-8" },
            { ".css", "text/css; charset=utf-8" },
            { ".json", "application/json; charset=utf-8" },
            { ".svg", "image/svg+xml" },
            { ".png", "image/png" },
            { ".jpg", "image/jpeg" },
            { ".jpeg", "image/jpeg" },
            { ".webp", "image/webp" },
            { ".ico", "image/x-icon" },
            { ".txt", "text/plain; charset=utf-8" }
        };

        [STAThread]
        private static void Main()
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string appSub = Path.Combine(baseDir, "app");
            _rootDir = Directory.Exists(appSub) && File.Exists(Path.Combine(appSub, "index.html"))
                ? Path.GetFullPath(appSub)
                : Path.GetFullPath(baseDir);

            string onlineFile = Path.Combine(baseDir, "online.txt");
            if (File.Exists(onlineFile))
            {
                string raw = File.ReadAllText(onlineFile, Encoding.UTF8).Trim();
                if (raw.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                    raw.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
                {
                    _onlineUrl = raw;
                }
            }

            _appUrl = "http://127.0.0.1:" + DefaultPort + "/";

            bool createdNew;
            using (Mutex mutex = new Mutex(true, "Local\\SMUTimetableLauncherMutex", out createdNew))
            {
                if (!createdNew)
                {
                    OpenBrowserWindow(_appUrl);
                    return;
                }

                if (!StartServer(DefaultPort))
                {
                    MessageBox.Show(
                        "本地端口 " + DefaultPort + " 已被其他程序占用，请关闭占用程序后重试。\n也可以直接用浏览器打开 app\\index.html。",
                        "南医大课表",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Warning);
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                OpenBrowserWindow(_appUrl);

                using (NotifyIcon tray = new NotifyIcon())
                {
                    try
                    {
                        tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                    }
                    catch
                    {
                        tray.Icon = SystemIcons.Application;
                    }
                    tray.Text = "南医大课表（本地离线服务运行中）";
                    tray.Visible = true;

                    ContextMenuStrip menu = new ContextMenuStrip();
                    ToolStripMenuItem openItem = new ToolStripMenuItem("打开南医大课表");
                    openItem.Font = new Font(openItem.Font, FontStyle.Bold);
                    openItem.Click += delegate { OpenBrowserWindow(_appUrl); };
                    menu.Items.Add(openItem);

                    if (!string.IsNullOrEmpty(_onlineUrl))
                    {
                        ToolStripMenuItem onlineItem = new ToolStripMenuItem("打开在线版");
                        onlineItem.Click += delegate { OpenDefaultBrowser(_onlineUrl); };
                        menu.Items.Add(onlineItem);
                    }

                    ToolStripMenuItem folderItem = new ToolStripMenuItem("打开安装目录");
                    folderItem.Click += delegate
                    {
                        try { Process.Start("explorer.exe", baseDir); } catch { }
                    };
                    menu.Items.Add(folderItem);

                    menu.Items.Add(new ToolStripSeparator());

                    ToolStripMenuItem exitItem = new ToolStripMenuItem("退出");
                    exitItem.Click += delegate
                    {
                        _running = false;
                        try { if (_listener != null) _listener.Stop(); } catch { }
                        tray.Visible = false;
                        Application.Exit();
                    };
                    menu.Items.Add(exitItem);

                    tray.ContextMenuStrip = menu;
                    tray.DoubleClick += delegate { OpenBrowserWindow(_appUrl); };

                    Application.Run();
                }

                _running = false;
                try { if (_listener != null) _listener.Stop(); } catch { }
            }
        }

        private static bool StartServer(int port)
        {
            try
            {
                _listener = new TcpListener(IPAddress.Loopback, port);
                _listener.Start();
            }
            catch
            {
                return false;
            }

            Thread t = new Thread(AcceptLoop);
            t.IsBackground = true;
            t.Start();
            return true;
        }

        private static void AcceptLoop()
        {
            while (_running)
            {
                TcpClient client;
                try
                {
                    client = _listener.AcceptTcpClient();
                }
                catch
                {
                    if (!_running) break;
                    continue;
                }
                ThreadPool.QueueUserWorkItem(delegate(object state)
                {
                    HandleClient((TcpClient)state);
                }, client);
            }
        }

        private static void HandleClient(TcpClient client)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 5000;
                    client.SendTimeout = 5000;
                    using (NetworkStream ns = client.GetStream())
                    {
                        string requestLine = ReadLineAscii(ns);
                        if (string.IsNullOrEmpty(requestLine)) return;

                        // Drain remaining headers
                        string line;
                        while (!string.IsNullOrEmpty(line = ReadLineAscii(ns))) { }

                        string[] parts = requestLine.Split(' ');
                        if (parts.Length < 2)
                        {
                            WriteResponse(ns, 400, "Bad Request", "text/plain; charset=utf-8", new byte[0], true);
                            return;
                        }

                        string method = parts[0].ToUpperInvariant();
                        bool isHead = method == "HEAD";
                        if (method != "GET" && !isHead)
                        {
                            WriteResponse(ns, 405, "Method Not Allowed", "text/plain; charset=utf-8", new byte[0], isHead);
                            return;
                        }

                        string rawTarget = parts[1];
                        int qIdx = rawTarget.IndexOf('?');
                        if (qIdx >= 0) rawTarget = rawTarget.Substring(0, qIdx);
                        int hIdx = rawTarget.IndexOf('#');
                        if (hIdx >= 0) rawTarget = rawTarget.Substring(0, hIdx);

                        string relPath;
                        try { relPath = Uri.UnescapeDataString(rawTarget); }
                        catch { relPath = rawTarget; }

                        if (relPath == "/" || string.IsNullOrEmpty(relPath)) relPath = "/index.html";
                        relPath = relPath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);

                        string rootFull = _rootDir.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                        string candidate = Path.GetFullPath(Path.Combine(_rootDir, relPath));
                        if (!candidate.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase))
                        {
                            WriteResponse(ns, 403, "Forbidden", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Forbidden"), isHead);
                            return;
                        }

                        if (!File.Exists(candidate))
                        {
                            WriteResponse(ns, 404, "Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not Found"), isHead);
                            return;
                        }

                        string ext = Path.GetExtension(candidate);
                        string mime;
                        if (!MimeMap.TryGetValue(ext, out mime))
                        {
                            mime = "application/octet-stream";
                        }

                        byte[] body = File.ReadAllBytes(candidate);
                        WriteResponse(ns, 200, "OK", mime, body, isHead);
                    }
                }
                catch
                {
                    // Ignore aborted browser connections
                }
            }
        }

        private static string ReadLineAscii(NetworkStream ns)
        {
            MemoryStream ms = new MemoryStream();
            int prev = -1;
            int b;
            while (ms.Length < 8192 && (b = ns.ReadByte()) != -1)
            {
                if (b == '\n')
                {
                    byte[] arr = ms.ToArray();
                    int len = arr.Length;
                    if (len > 0 && arr[len - 1] == '\r') len--;
                    return Encoding.ASCII.GetString(arr, 0, len);
                }
                prev = b;
                ms.WriteByte((byte)b);
            }
            return ms.Length == 0 ? null : Encoding.ASCII.GetString(ms.ToArray());
        }

        private static void WriteResponse(NetworkStream ns, int code, string reason, string contentType, byte[] body, bool isHead)
        {
            string headers =
                "HTTP/1.1 " + code + " " + reason + "\r\n" +
                "Content-Type: " + contentType + "\r\n" +
                "Content-Length: " + body.Length + "\r\n" +
                "Cache-Control: no-cache\r\n" +
                "X-Content-Type-Options: nosniff\r\n" +
                "Connection: close\r\n\r\n";
            byte[] headerBytes = Encoding.ASCII.GetBytes(headers);
            ns.Write(headerBytes, 0, headerBytes.Length);
            if (!isHead && body.Length > 0)
            {
                ns.Write(body, 0, body.Length);
            }
            ns.Flush();
        }

        private static string FindChromiumAppBrowser()
        {
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candidates = new string[]
            {
                Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(local, @"Google\Chrome\Application\chrome.exe")
            };
            foreach (string c in candidates)
            {
                if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
            }
            return null;
        }

        private static void OpenBrowserWindow(string url)
        {
            string browser = FindChromiumAppBrowser();
            if (browser != null)
            {
                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = browser;
                    psi.Arguments = "--app=\"" + url + "\" --window-size=430,860";
                    psi.UseShellExecute = false;
                    Process.Start(psi);
                    return;
                }
                catch { }
            }
            OpenDefaultBrowser(url);
        }

        private static void OpenDefaultBrowser(string url)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = url;
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch { }
        }
    }
}
