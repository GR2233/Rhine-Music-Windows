// Rhine Music — WebView2 桌面外壳
// 自有窗口 + 托盘 + 媒体键 + 内嵌 Edge 内核加载本地页面。
// C# 5 兼容（Windows 自带编译器）。

using System;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyProduct("Rhine Music")]
[assembly: System.Reflection.AssemblyVersion("0.8.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("0.8.0.0")]
[assembly: System.Reflection.AssemblyInformationalVersion("0.8.0")]

static class Program
{
    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int max);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int command);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);
    // 固定 AppUserModelID：任务栏按它归组/取图标，快捷方式和直接双击才会表现一致。
    [System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    /// 第二次启动时把已有窗口叫到前面，避免"点了没反应"。
    static void ActivateExisting()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows((hWnd, lParam) =>
        {
            var text = new System.Text.StringBuilder(256);
            GetWindowText(hWnd, text, 256);
            if (text.ToString() != "Rhine Music") return true;
            found = hWnd;
            return false;
        }, IntPtr.Zero);
        if (found == IntPtr.Zero) return;
        ShowWindow(found, 9); // SW_RESTORE
        SetForegroundWindow(found);
    }

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try { SetCurrentProcessExplicitAppUserModelID("Rhine.Music.Player"); } catch { }
        // 任何未处理异常都写进日志，避免「报错」但查不到现场
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (sender, args) => MainForm.Log("UI exception: " + args.Exception);
        AppDomain.CurrentDomain.UnhandledException += (sender, args) => MainForm.Log("fatal: " + args.ExceptionObject);
        bool created;
        using (var mutex = new Mutex(true, "RhineMusicWebView", out created))
        {
            if (!created)
            {
                ActivateExisting();
                return;
            }
            Application.Run(new MainForm());
        }
    }
}

sealed class MainForm : Form
{
    const string Url = "http://127.0.0.1:5175/";
    const int HotkeyPlayPause = 1;
    const int HotkeyNext = 2;
    const int HotkeyPrevious = 3;

    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    WebView2 webView = new WebView2();
    NotifyIcon tray;
    string home;
    string dataRoot;
    System.Diagnostics.Process serverProcess;
    System.Windows.Forms.Timer serverWatch;
    bool shuttingDown;
    MiniPlayer mini;
    System.Windows.Forms.Timer syncTimer;

    const int WM_SETICON = 0x80;

    void ApplyWindowIcon()
    {
        try
        {
            string icon = Path.Combine(Application.StartupPath, "rhine.ico");
            System.Drawing.Icon loaded = File.Exists(icon) ? new System.Drawing.Icon(icon) : System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            if (loaded == null) return;
            this.Icon = loaded;
            if (IsHandleCreated)
            {
                SendMessage(Handle, WM_SETICON, IntPtr.Zero, loaded.Handle);
                SendMessage(Handle, WM_SETICON, (IntPtr)1, loaded.Handle);
            }
        }
        catch { }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyWindowIcon();
    }

    public MainForm()
    {
        home = ResolveHome();
        dataRoot = ResolveDataRoot();
        Text = "Rhine Music";
        FormBorderStyle = FormBorderStyle.None;
        MinimumSize = new Size(1024, 660);
        Size = new Size(1680, 960);
        StartPosition = FormStartPosition.Manual;
        Location = new Point(40, 40);
        try
        {
            string saved = Path.Combine(Application.StartupPath, "theme.txt");
            if (File.Exists(saved)) titleDark = File.ReadAllText(saved).Trim() == "night";
        }
        catch { }
        BackColor = titleBarColor();
        ApplyWindowIcon();

        webView.Dock = DockStyle.Fill;
        webView.DefaultBackgroundColor = titleBarColor();
        Controls.Add(webView);
        BuildTitleBar();
        titleBar.Visible = false;
        Load += (s3, e3) => { ApplyFramelessDecorations(); ApplySystemTitleBar(); NotifyMaximized(); };


        CreateTray();
        Load += OnLoad;
        Activated += (s, e) => { HideMini(); NotifyOccluded(false); };
        // 失焦只影响小窗，不停止渲染；只有最小化和被全屏窗口遮挡才暂停。
        Deactivate += (s, e) => { ShowMini(); };
        Resize += (s, e) =>
        {
            if (WindowState == FormWindowState.Minimized)
            {
                ShowMini();
                // 任务栏 / Win+D 等入口不走 MinimizeNow，这里补上同样的停渲染。
                NotifySuspended(true);
            }
            else if (hostMinimized)
            {
                NotifySuspended(false);
            }
        };
    }

    /// 运行目录解析顺序：
    /// 1) 便携版：程序目录下的 runtime\（自带 node、页面、脚本、数据）
    /// 2) 同目录的 rhine-home.txt（相对路径按程序目录解析）
    /// 3) 旧布局：上一级目录里的 RhineMusic-0.6.1-win-x64
    /// 用户数据目录：程序目录里的 runtime 只是可替换的代码，
    /// 索引、封面、歌单和浏览器偏好放在程序旁边的「Rhine Music Data」，
    /// 更新程序时整目录覆盖也不会丢数据。
    static bool WritableDirectory(string path)
    {
        try
        {
            Directory.CreateDirectory(path);
            string probe = Path.Combine(path, ".rhine-write-test");
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
            return true;
        }
        catch (Exception error) { Log("probe failed " + path + ": " + error.Message); return false; }
    }

    string ResolveDataRoot()
    {
        var candidates = new System.Collections.Generic.List<string>();
        string custom = Environment.GetEnvironmentVariable("RHINE_DATA_DIR");
        if (!string.IsNullOrEmpty(custom)) candidates.Add(custom);
        // 数据放在程序目录内：开发版、分享版、换目录拷贝都走同一套路径，
        // 也不会因为程序旁边不可写而出现“两份数据”。
        candidates.Add(Path.Combine(Application.StartupPath, "data"));
        candidates.Add(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Rhine Music", "Data"));
        foreach (string candidate in candidates)
        {
            try
            {
                if (!WritableDirectory(candidate))
                {
                    Log("data dir not writable: " + candidate);
                    continue;
                }
                return candidate;
            }
            catch (Exception error)
            {
                Log("data dir failed (" + candidate + "): " + error.Message);
            }
        }
        Log("data dir: no writable location, falling back to program folder");
        return Path.Combine(Application.StartupPath, "data");
    }

    static void CopyDirectory(string source, string target)
    {
        Directory.CreateDirectory(target);
        foreach (string dir in Directory.GetDirectories(source, "*", SearchOption.AllDirectories))
            Directory.CreateDirectory(dir.Replace(source, target));
        foreach (string file in Directory.GetFiles(source, "*", SearchOption.AllDirectories))
        {
            string dest = file.Replace(source, target);
            Directory.CreateDirectory(Path.GetDirectoryName(dest));
            File.Copy(file, dest, true);
        }
    }

    /// 老版本把数据放在 runtime\data、程序目录 data 或 webview-data 里，
    /// 启动时搬到新位置（只搬一次，新位置已有内容就跳过）。
    void MigrateFolder(string legacy, string target)
    {
        if (string.Equals(Path.GetFullPath(legacy), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase)) return;
        if (!Directory.Exists(legacy)) return;
        if (Directory.Exists(target) && Directory.GetFileSystemEntries(target).Length > 0) return;
        try
        {
            Directory.Move(legacy, target);
            Log("migrated " + legacy + " -> " + target);
        }
        catch (Exception error)
        {
            try
            {
                CopyDirectory(legacy, target);
                Log("copied " + legacy + " -> " + target + " (" + error.Message + ")");
            }
            catch (Exception copyError) { Log("migrate failed " + legacy + ": " + copyError.Message); }
        }
    }

    void MigrateLegacyData()
    {
        try
        {
            string targetLibrary = Path.Combine(dataRoot, "library");
            string targetWeb = Path.Combine(dataRoot, "webview");
            string appData = Path.Combine(Application.StartupPath, "data");
            string parent = Path.GetDirectoryName(Application.StartupPath.TrimEnd(Path.DirectorySeparatorChar));
            string appName = Path.GetFileName(Application.StartupPath.TrimEnd(Path.DirectorySeparatorChar));
            // 旧版本把数据放在程序旁边的「Rhine Music Data」；现在统一搬回程序目录内。
            foreach (string siblingName in new[] { "Rhine Music Data", appName + " Data" })
            {
                if (string.IsNullOrEmpty(parent)) continue;
                string sibling = Path.Combine(parent, siblingName);
                MigrateFolder(Path.Combine(sibling, "library"), targetLibrary);
                MigrateFolder(Path.Combine(sibling, "webview"), targetWeb);
            }
            MigrateFolder(Path.Combine(home, "data", "library"), targetLibrary);
            MigrateFolder(Path.Combine(appData, "library"), targetLibrary);
            MigrateFolder(Path.Combine(Application.StartupPath, "webview-data"), targetWeb);
            MigrateFolder(Path.Combine(appData, "webview"), targetWeb);
            Directory.CreateDirectory(targetLibrary);
            Directory.CreateDirectory(targetWeb);
        }
        catch (Exception error) { Log("migrate failed: " + error.Message); }
    }

    static bool LooksLikeRuntime(string folder)
    {
        return !string.IsNullOrEmpty(folder) && Directory.Exists(folder) &&
               File.Exists(Path.Combine(folder, "resources", "rhine", "scripts", "music-server.mjs"));
    }

    string ResolveHome()
    {
        string bundled = Path.Combine(Application.StartupPath, "runtime");
        if (LooksLikeRuntime(bundled)) return bundled;

        string config = Path.Combine(Application.StartupPath, "rhine-home.txt");
        if (File.Exists(config))
        {
            string value = File.ReadAllText(config).Trim();
            if (value.Length > 0)
            {
                string full = Path.IsPathRooted(value)
                    ? value
                    : Path.GetFullPath(Path.Combine(Application.StartupPath, value));
                if (Directory.Exists(full)) return full;
            }
        }

        string sibling = Path.GetFullPath(Path.Combine(Application.StartupPath, "..", "RhineMusic-0.6.1-win-x64"));
        if (LooksLikeRuntime(sibling)) return sibling;
        return Application.StartupPath;
    }

    void OnLoad(object sender, EventArgs e)
    {
        Log("form loaded");
        RegisterHotKey(Handle, HotkeyPlayPause, 0, 0xB3);
        RegisterHotKey(Handle, HotkeyNext, 0, 0xB0);
        RegisterHotKey(Handle, HotkeyPrevious, 0, 0xB1);
        Log("home = " + home);
        Log("data = " + dataRoot);
        MigrateLegacyData();
        EnsureServer();
        StartServerWatch();
        StartMiniSync();
        StartOcclusionWatch();
        InitWebView(Task.Run(() =>
        {
            bool ready = false;
            for (int attempt = 0; attempt < 60; attempt++)
            {
                if (ServerReady()) { ready = true; break; }
                Thread.Sleep(300);
            }
            Log("server ready: " + ready);
            if (ready) ResetDesktopState();
        }));
    }

    async void InitWebView(Task serverReady = null)
    {
        try
        {
            // 不再关闭 Chromium 的遮挡检测与后台限速：窗口被游戏盖住或最小化时
            // 渲染进程应当降到接近零，否则音乐播放器会在后台白烧一个核。
            var options = new CoreWebView2EnvironmentOptions(
                "--remote-debugging-port=9224 " +
                "--autoplay-policy=no-user-gesture-required");
            string userData = PickUserDataFolder();
            Log("userData = " + userData);
            Log("creating webview2 environment");
            var environment = await CoreWebView2Environment.CreateAsync(null, userData, options);
            Log("environment ready, ensuring controller");
            await webView.EnsureCoreWebView2Async(environment);
            lowMemoryTarget = null;
            Log("controller ready");
            try { BeginInvoke(new Action(LayoutChrome)); } catch { }

            webView.CoreWebView2.Settings.AreDevToolsEnabled = false;
            webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
            webView.CoreWebView2.NavigationStarting += (sender, args) =>
            {
                pushedState = null;
                SetPlaybackActivity("idle");
                Log("navigating " + args.Uri);
            };
            webView.CoreWebView2.NavigationCompleted += (sender, args) =>
            {
                Log("nav completed success=" + args.IsSuccess + " status=" + args.WebErrorStatus);
                if (!args.IsSuccess) ShowLoadError("页面加载失败：" + args.WebErrorStatus);
                else {
                    ProbePage(); NotifyMaximized();
                    if (WindowState == FormWindowState.Minimized) {
                        hostMinimized = false;
                        NotifySuspended(true);
                    }
                }
            };
            webView.CoreWebView2.WebMessageReceived += (sender, args) =>
            {
                string message = args.TryGetWebMessageAsString();
                if (message == null) return;
                if (message == "mini:on" || message == "mini:off")
                {
                    SetMiniEnabled(message == "mini:on");
                    return;
                }
                if (message.StartsWith("playback:"))
                {
                    SetPlaybackActivity(message.Substring(9));
                    return;
                }
                if (message == "audio:starved" || message == "audio:late" || message == "audio:rerouted")
                {
                    Log(message + " minimized=" + hostMinimized + " online=" + (playbackActivity == "online"));
                    return;
                }
                if (message.StartsWith("state:"))
                {
                    pushedState = message.Substring(6);
                    if (pageReady) SyncMini();
                    return;
                }
                if (message.StartsWith("window:")) { HandleWindowMessage(message.Substring(7)); return; }
                if (message.StartsWith("theme:")) { ApplyTheme(message.Substring(6)); return; }
                if (message.StartsWith("stage:"))
                {
                    stageDark = message.Substring(6) == "open";
                    ApplySystemTitleBar();
                    return;
                }
                if (miniEnabled && message.StartsWith("cover:"))
                {
                    try
                    {
                        string data = message.Substring(6);
                        if (data.Length == 0) { ReplaceCover(null); return; }
                        int comma = data.IndexOf(',');
                        byte[] bytes = Convert.FromBase64String(comma >= 0 ? data.Substring(comma + 1) : data);
                        using (var stream = new MemoryStream(bytes))
                        using (var image = Image.FromStream(stream))
                        {
                            // 迷你播放器可能还没创建，先存着
                            ReplaceCover(new Bitmap(image));
                        }
                    }
                    catch (Exception error) { Log("cover decode failed: " + error.Message); }
                }
            };
            webView.CoreWebView2.ProcessFailed += (sender, args) =>
            {
                Log("webview process failed " + args.ProcessFailedKind);
                try
                {
                    // ExitCode 不是所有 SDK 版本都有，用反射取，取不到就算了
                    var exit = args.GetType().GetProperty("ExitCode");
                    if (exit != null) Log("  exit code: " + exit.GetValue(args, null));
                    var kind = args.GetType().GetProperty("FailureKind");
                    if (kind != null) Log("  failure kind: " + kind.GetValue(args, null));
                }
                catch { }
                // 渲染进程被杀掉时 WebView2 只会留一片白，这里自动重建页面。
                ScheduleRecovery(args.ProcessFailedKind.ToString());
            };
            if (serverReady != null) await serverReady;
            if (IsDisposed || Disposing) return;
            Log("navigate " + Url);
            webView.CoreWebView2.Navigate(Url);
        }
        catch (Exception error)
        {
            Log("init failed: " + error);
            ShowError("WebView2 初始化失败：" + error.Message);
        }
    }

    int recoveryCount;
    DateTime lastRecovery = DateTime.MinValue;
    bool recovering;

    /// 白屏兜底：渲染进程退出 / 无响应 / 浏览器进程退出时重新加载页面。
    void ScheduleRecovery(string reason)
    {
        if (recovering) return;
        if ((DateTime.UtcNow - lastRecovery).TotalSeconds > 90) recoveryCount = 0;
        if (recoveryCount >= 3)
        {
            Log("recovery gave up after 3 attempts");
            ShowLoadError("页面反复崩溃（" + reason + "）。请关闭播放器后重新打开。");
            return;
        }
        recoveryCount++;
        lastRecovery = DateTime.UtcNow;
        recovering = true;
        Log("recovering page: " + reason + " (attempt " + recoveryCount + ")");
        try
        {
            BeginInvoke(new Action(() =>
            {
                try
                {
                    if (webView.CoreWebView2 != null)
                    {
                        webView.CoreWebView2.Reload();
                        recovering = false;
                        return;
                    }
                }
                catch (Exception error)
                {
                    Log("reload failed: " + error.Message);
                }
                recovering = false;
                RecreateWebView();
            }));
        }
        catch (Exception error)
        {
            Log("recovery dispatch failed: " + error.Message);
            recovering = false;
        }
    }

    /// 控制器也坏了时：丢掉旧控件，重新建一个。
    void RecreateWebView()
    {
        Log("recreating web view");
        try
        {
            Controls.Remove(webView);
            webView.Dispose();
        }
        catch { }
        var fresh = new WebView2();
        fresh.Dock = DockStyle.Fill;
        fresh.DefaultBackgroundColor = Color.FromArgb(18, 28, 42);
        Controls.Add(fresh);
        webView = fresh;
        InitWebView();
    }

    void ProbePage()
    {
        try
        {
            webView.CoreWebView2.ExecuteScriptAsync(
                "document.title + '|' + (document.body ? document.body.innerText.length : -1) + '|' + location.href")
                .ContinueWith(task =>
                {
                    Log("probe: " + (task.IsFaulted ? task.Exception.Message : task.Result));
                });
        }
        catch (Exception error)
        {
            Log("probe failed: " + error.Message);
        }
    }

    void ShowLoadError(string message)
    {
        Log(message);
        try
        {
            BeginInvoke(new Action(() =>
            {
                var label = new Label();
                label.Dock = DockStyle.Fill;
                label.TextAlign = ContentAlignment.MiddleCenter;
                label.Font = new Font("Microsoft YaHei", 12f);
                label.ForeColor = Color.FromArgb(120, 60, 40);
                label.Text = message + "\n\n本地服务：" + Url + "\n（详情见 RhineWeb.exe 同目录的 rhine-webview.log）";
                Controls.Clear();
                Controls.Add(label);
            }));
        }
        catch { }
    }

    internal static void Log(string message)
    {
        try
        {
            File.AppendAllText(
                Path.Combine(Application.StartupPath, "rhine-webview.log"),
                DateTime.Now.ToString("HH:mm:ss ") + message + Environment.NewLine);
        }
        catch { }
    }

    /// 便携版把浏览器配置放在程序目录里：主题、音量、上次播放的专辑都跟着文件夹走，
    /// 换电脑或整体搬目录时不会丢。写不进去再退回 LocalAppData。
    string PickUserDataFolder()
    {
        string portable = Path.Combine(ResolveDataRoot(), "webview");
        try
        {
            Directory.CreateDirectory(portable);
            return portable;
        }
        catch (Exception error)
        {
            Log("程序目录不可写: " + error.Message);
        }
        string fallback = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RhineMusic", "webview");
        Directory.CreateDirectory(fallback);
        return fallback;
    }

    void ShowError(string message)
    {
        try
        {
            BeginInvoke(new Action(() =>
            {
                MessageBox.Show(this, message, "Rhine Music", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }));
        }
        catch { }
    }

    bool ServerReady()
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(Url + "api/health");
            request.Timeout = 1500;
            request.ReadWriteTimeout = 1500;
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new System.IO.StreamReader(response.GetResponseStream(), Encoding.UTF8))
            {
                reader.ReadToEnd();
                return true;
            }
        }
        catch { return false; }
    }

    void ResetDesktopState()
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(Url + "api/desktop/reset");
            request.Method = "POST";
            request.ContentLength = 0;
            request.Timeout = 3000;
            using (var response = (HttpWebResponse)request.GetResponse()) { }
            Log("desktop state reset");
        }
        catch (Exception error)
        {
            Log("reset failed: " + error.Message);
        }
    }

    /// 找到可用的 HTTP 代理：优先 RHINE_PROXY，其次 Windows 系统代理，最后 Clash 默认端口。
    /// 维基百科在国内直连不通，走代理后「查询百科介绍」才能用。
    static string DetectProxy()
    {
        string explicitProxy = Environment.GetEnvironmentVariable("RHINE_PROXY");
        if (!string.IsNullOrEmpty(explicitProxy)) return explicitProxy;
        try
        {
            using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Internet Settings"))
            {
                if (key != null && Convert.ToInt32(key.GetValue("ProxyEnable", 0)) == 1)
                {
                    string server = key.GetValue("ProxyServer") as string;
                    if (!string.IsNullOrEmpty(server))
                    {
                        if (server.IndexOf('=') >= 0)
                        {
                            foreach (string part in server.Split(';'))
                            {
                                if (part.StartsWith("https=", StringComparison.OrdinalIgnoreCase))
                                    return "http://" + part.Substring(6);
                            }
                            foreach (string part in server.Split(';'))
                            {
                                if (part.StartsWith("http=", StringComparison.OrdinalIgnoreCase))
                                    return "http://" + part.Substring(5);
                            }
                        }
                        else return "http://" + server;
                    }
                }
            }
        }
        catch { }
        try
        {
            using (var client = new System.Net.Sockets.TcpClient())
            {
                var task = client.ConnectAsync("127.0.0.1", 7890);
                if (task.Wait(400) && client.Connected) return "http://127.0.0.1:7890";
            }
        }
        catch { }
        return "";
    }

    void StartServerWatch()
    {
        serverWatch = new System.Windows.Forms.Timer();
        serverWatch.Interval = 2000;
        serverWatch.Tick += (s, e) =>
        {
            if (shuttingDown) return;
            if (serverProcess != null && !serverProcess.HasExited) return;
            if (ServerReady()) return;
            Log("local server offline, restarting");
            EnsureServer();
        };
        serverWatch.Start();
    }

    void EnsureServer()
    {
        if (ServerReady()) return;
        string node = Path.Combine(home, "node", "node.exe");
        string script = Path.Combine(home, "resources", "rhine", "scripts", "music-server.mjs");
        if (!File.Exists(node) || !File.Exists(script))
        {
            Log("runtime incomplete: " + home);
            ShowLoadError("找不到播放器运行文件（node 或本地服务脚本）。\n程序目录：" + home +
                          "\n\n如果这是拷贝来的文件夹，请确认 runtime\\ 子目录完整。");
            return;
        }
        string dataDir = Path.Combine(dataRoot, "library");
        string ffmpeg = "";
        string[] candidates = new string[]
        {
            @"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
        };
        foreach (var candidate in candidates) if (File.Exists(candidate)) { ffmpeg = candidate; break; }

        var info = new System.Diagnostics.ProcessStartInfo();
        info.FileName = node;
        string proxy = DetectProxy();
        // --use-env-proxy 让 Node 的 fetch 走 HTTP_PROXY/HTTPS_PROXY
        info.Arguments = string.Format("--use-env-proxy \"{0}\" --port 5175", script);
        if (!string.IsNullOrEmpty(proxy))
        {
            info.EnvironmentVariables["HTTP_PROXY"] = proxy;
            info.EnvironmentVariables["HTTPS_PROXY"] = proxy;
            info.EnvironmentVariables["NO_PROXY"] = "127.0.0.1,localhost,::1,c.y.qq.com,u.y.qq.com,y.qq.com,music.163.com,interface.music.163.com,api.amll.dev,lrclib.net";
            Log("proxy: " + proxy);
        }
        else Log("proxy: none");
        info.WorkingDirectory = home;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.EnvironmentVariables["MUSIC_DATA_DIR"] = dataDir;
        info.EnvironmentVariables["FFMPEG_PATH"] = ffmpeg;
        try {
            serverProcess = System.Diagnostics.Process.Start(info);
            serverProtected = false;
            UpdateBackgroundPolicy();
        }
        catch { }
    }

    void StartMiniSync()
    {
        syncTimer = new System.Windows.Forms.Timer();
        // 迷你窗只需要 1 秒一次的进度；不要再 250ms 起一个 HTTP 请求。
        syncTimer.Interval = 1000;
        syncTimer.Tick += (s, e) => SyncMini();
    }

    string FetchState()
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(Url + "api/desktop/state");
            request.Timeout = 3000;
            request.KeepAlive = true;
            using (var response = request.GetResponse())
            using (var reader = new System.IO.StreamReader(response.GetResponseStream(), Encoding.UTF8))
                return reader.ReadToEnd();
        }
        catch { return null; }
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct WindowRectData { public int Left, Top, Right, Bottom; }
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct MonitorInfoData { public int Size; public WindowRectData Monitor; public WindowRectData Work; public uint Flags; }
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hWnd, out WindowRectData rect);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfoData info);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern int GetWindowTextLength(IntPtr hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int max);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr GetShellWindow();
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder text, int max);

    /// 只有"前台窗口属于本进程"才算在首层；这一点 ActiveForm 判断不了：
    /// 应用失焦后 ActiveForm 仍然会返回窗体，导致小窗永远不显示。
    bool MainWindowActive()
    {
        if (!Visible || WindowState == FormWindowState.Minimized) return false;
        IntPtr foreground = GetForegroundWindow();
        if (foreground == IntPtr.Zero) return false;
        // WebView2 的内容跑在独立进程里，前台窗口可能是它的子窗口；
        // 因此先看根窗口是不是我们自己。
        IntPtr root = GetAncestor(foreground, 2); // GA_ROOT
        if (mini != null && !mini.IsDisposed && root == mini.Handle) return false;
        if (root == Handle) return true;
        uint pid;
        GetWindowThreadProcessId(foreground, out pid);
        return pid == (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
    }

    Bitmap pendingCover;
    bool miniHasTrack;

    bool pageReady;

    /// 启动遮罩：盖住 WebView 首帧的浅色，等页面就绪再撤。
    

    

    /// 页面开场动画结束后才允许弹小窗，避免启动时点不动。
    void CheckPageReady()
    {
        if (pageReady || webView.CoreWebView2 == null) return;
        try
        {
            webView.CoreWebView2.ExecuteScriptAsync(
                "String(!!document.querySelector('#stage') && document.querySelector('#stage').dataset.musicBoot === 'done')")
                .ContinueWith(task =>
                {
                    if (task.IsFaulted) return;
                    // ExecuteScriptAsync 返回的是 JSON 编码的字符串，带引号
                    string result = (task.Result ?? "").Replace("\"", "");
                    if (result == "true")
                    {
                        pageReady = true;
                        Log("page ready");

                    }
                });
        }
        catch { }
    }

    System.Windows.Forms.Timer occlusionTimer;
    bool renderHidden;

    System.Drawing.Rectangle WindowRectOf(IntPtr handle)
    {
        WindowRectData rect;
        if (!GetWindowRect(handle, out rect)) return System.Drawing.Rectangle.Empty;
        return System.Drawing.Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
    }

    bool IsDesktopWindow(IntPtr handle)
    {
        if (handle == GetShellWindow()) return true;
        try
        {
            var cls = new System.Text.StringBuilder(64);
            GetClassName(handle, cls, 64);
            string name = cls.ToString();
            return name == "Progman" || name == "WorkerW" || name == "Shell_TrayWnd" || name == "Shell_SecondaryTrayWnd";
        }
        catch { return false; }
    }

    /// 前台窗口必须真正铺满它所在的显示器，才算是全屏遮挡。
    /// 普通最大化窗口只盖住工作区，不能因此停掉播放器渲染。
    bool ForegroundCoversMonitor(IntPtr foreground, IntPtr expectedMonitor)
    {
        IntPtr monitor = MonitorFromWindow(foreground, 2); // MONITOR_DEFAULTTONEAREST
        if (monitor == IntPtr.Zero || monitor != expectedMonitor) return false;
        var info = new MonitorInfoData();
        info.Size = System.Runtime.InteropServices.Marshal.SizeOf(typeof(MonitorInfoData));
        if (!GetMonitorInfo(monitor, ref info)) return false;
        var fg = WindowRectOf(foreground);
        if (fg.IsEmpty) return false;
        const int tolerance = 2;
        return fg.Left <= info.Monitor.Left + tolerance
            && fg.Top <= info.Monitor.Top + tolerance
            && fg.Right >= info.Monitor.Right - tolerance
            && fg.Bottom >= info.Monitor.Bottom - tolerance;
    }

    void SetRenderHidden(bool hidden)
    {
        if (renderHidden == hidden) return;
        renderHidden = hidden;
        // 全屏遮挡只冻结，不释放渲染目标；最小化才走 NotifySuspended。
        NotifyOccluded(hidden);
    }

    /// 前台窗口把播放器整个盖住时（全屏游戏），停掉 WebView 渲染。
    void CheckOcclusion()
    {
        if (Environment.GetEnvironmentVariable("RHINE_DEBUG_NO_SUSPEND") == "1") { SetRenderHidden(false); return; }
        if (WindowState == FormWindowState.Minimized) return;
        if (!Visible) return;
        if (MainWindowActive()) { SetRenderHidden(false); return; }
        IntPtr foreground = GetForegroundWindow();
        if (foreground == IntPtr.Zero) { SetRenderHidden(false); return; }
        if (GetWindowTextLength(foreground) == 0) { SetRenderHidden(false); return; }
        if (IsDesktopWindow(foreground)) { SetRenderHidden(false); return; }
        uint foregroundPid;
        GetWindowThreadProcessId(foreground, out foregroundPid);
        try
        {
            if (System.Diagnostics.Process.GetProcessById((int)foregroundPid).ProcessName.Equals("explorer", StringComparison.OrdinalIgnoreCase))
            { SetRenderHidden(false); return; }
        }
        catch { }
        if (!ForegroundCoversMonitor(foreground, MonitorFromWindow(Handle, 2))) { SetRenderHidden(false); return; }
        var fg = WindowRectOf(foreground);
        var mine = WindowRectOf(Handle);
        if (fg.IsEmpty || mine.IsEmpty) { SetRenderHidden(false); return; }
        var overlap = System.Drawing.Rectangle.Intersect(fg, mine);
        if (overlap.IsEmpty) { SetRenderHidden(false); return; }
        double covered = (double)overlap.Width * overlap.Height / ((double)mine.Width * mine.Height);
        SetRenderHidden(covered > 0.97);
    }

    void StartOcclusionWatch()
    {
        occlusionTimer = new System.Windows.Forms.Timer();
        occlusionTimer.Interval = 1000;
        occlusionTimer.Tick += (s, e) => CheckOcclusion();
        occlusionTimer.Start();
    }

    bool miniExpanded = false;
    bool miniEnabled, miniPreferenceReceived, revealMini;
    ToolStripItem miniMenu;

    void ReplaceCover(Bitmap image)
    {
        if (pendingCover != null) pendingCover.Dispose();
        pendingCover = image;
        if (mini != null && !mini.IsDisposed) mini.SetCover(image);
    }

    void SetMiniEnabled(bool enabled)
    {
        revealMini = miniPreferenceReceived && enabled && !miniEnabled;
        miniPreferenceReceived = true;
        miniEnabled = enabled;
        if (miniMenu != null)
        {
            miniMenu.Enabled = enabled;
            miniMenu.Text = enabled ? "迷你播放器" : "迷你播放器（已在设置中关闭）";
        }
        if (enabled)
        {
            if (syncTimer != null) syncTimer.Start();
            SyncMini();
            return;
        }
        if (syncTimer != null) syncTimer.Stop();
        if (mini != null) mini.Dispose();
        mini = null;
        miniExpanded = miniHasTrack = false;
        lastMiniJson = null;
        ReplaceCover(null);
    }

    void CreateMiniPlayer()
    {
        mini = new MiniPlayer();
        mini.CommandRequested += (action, value) =>
        {
            if (action == "focus") Restore();
            else SendCommand(action, value);
        };
        mini.CollapseChanged += (collapsed) => miniExpanded = !collapsed;
        mini.ApplyTheme(titleDark);
        if (pendingCover != null) mini.SetCover(pendingCover);
    }

    void ShowMini()
    {
        if (!miniEnabled || mini == null || mini.IsDisposed || mini.Dismissed || !pageReady) return;
        // 收起成竖条时不需要有曲目（启动后就能看到）；
        // 展开成卡片才要求有歌，否则是一张空白卡片。
        if (miniExpanded && !miniHasTrack) return;
        // 已经在显示：保持用户当前选择的展开/收起状态，不要强行改。
        // Visible 在淡出后可能仍为 true（只是透明度到 0），所以还要看透明度
        if (mini.Visible && mini.Opacity > 0.05) return;
        if (miniExpanded) mini.FadeIn();
        else mini.ShowCollapsed();
    }

    void HideMini()
    {
        if (mini == null || mini.IsDisposed) return;
        // 收起成竖条时保持常驻，不跟随主窗口焦点
        if (!miniExpanded) return;
        // 用户正在点小窗时不要收回
        if (mini.ContainsFocus) return;
        mini.FadeOut();
    }

    string lastMiniJson;
    string pushedState;

    void SyncMini()
    {
        if (!miniEnabled) return;
        if (!pageReady) { CheckPageReady(); return; }
        bool miniVisible = mini != null && !mini.IsDisposed && mini.Visible && mini.Opacity > 0.05;
        // 主窗在前台、迷你窗又不在屏幕上时，没有任何人需要这份状态。
        // 关闭后只从托盘或设置主动恢复，定时同步不会重新弹出。
        if (mini != null && !mini.IsDisposed && mini.Dismissed) return;
        if (!revealMini && !miniVisible && MainWindowActive()) return;
        string json = pushedState ?? FetchState();
        if (json == null) return;
        revealMini = false;
        if (mini == null || mini.IsDisposed)
        {
            CreateMiniPlayer();
            mini.ShowCollapsed();
        }
        if (json != lastMiniJson)
        {
            lastMiniJson = json;
            mini.Apply(json);
        }
        miniHasTrack = MiniPlayer.Field(json, "title").Length > 0;
        // 启动后主窗口一直不在前台时也要把小窗摆出来
        // 收起成竖条时常驻显示；展开成卡片才只在主窗口失焦时出现
        bool shouldShow = miniExpanded ? !MainWindowActive() : true;
        // 收起的竖条只要还没显示出来就再摆一次（淡出后 Visible 可能仍为 true，所以看透明度）
        bool hidden = !mini.Visible || mini.Opacity <= 0.05;
        if (shouldShow && hidden && !mini.Dismissed) ShowMini();
    }

    void ToggleMini()
    {
        if (!miniEnabled) return;
        if (mini == null || mini.IsDisposed)
        {
            CreateMiniPlayer();
        }
        if (mini.Visible && !mini.Dismissed && !mini.IsCollapsed)
        {
            mini.Dismissed = true;
            mini.FadeOut();
        }
        else
        {
            mini.Dismissed = false;
            mini.ResetExpanded();
            miniExpanded = true;
            if (pushedState != null) mini.Apply(pushedState);
            mini.FadeIn();
        }
    }

    void SendCommand(string action, double value = double.NaN)
    {
        try
        {
            var argument = double.IsNaN(value) || double.IsInfinity(value) ? ""
                : ",\"value\":" + value.ToString("R", System.Globalization.CultureInfo.InvariantCulture);
            var body = Encoding.UTF8.GetBytes("{\"action\":\"" + action + "\"" + argument + "}");
            var request = (HttpWebRequest)WebRequest.Create(Url + "api/desktop/command");
            request.Method = "POST";
            request.ContentType = "application/json";
            request.ContentLength = body.Length;
            request.Timeout = 3000;
            using (var stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
            using (var response = (HttpWebResponse)request.GetResponse()) { }
        }
        catch { }
    }

    // ---------------------------------------------------------------- 自绘标题栏
    Panel titleBar;
    Label titleLabel;
    Button minimizeButton;
    Button maximizeButton;
    Button closeButton;
    bool titleDark;
    static bool stageDark;

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool ReleaseCapture();
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    const int WM_NCLBUTTONDOWN = 0xA1;
    const int WMSZ_LEFT = 1, WMSZ_RIGHT = 2, WMSZ_TOP = 3, WMSZ_TOPLEFT = 4,
        WMSZ_TOPRIGHT = 5, WMSZ_BOTTOM = 6, WMSZ_BOTTOMLEFT = 7, WMSZ_BOTTOMRIGHT = 8;

    void BuildTitleBar()
    {
        BackColor = titleBarColor();
        titleBar = new Panel();
        titleBar.Dock = DockStyle.Top;
        titleBar.Height = 36;
        titleBar.BackColor = Color.FromArgb(239, 237, 231);

        closeButton = MakeBarButton(Glyph(0xE8BB), "close");
        maximizeButton = MakeBarButton(Glyph(0xE922), "max");
        minimizeButton = MakeBarButton(Glyph(0xE921), "min");

        titleLabel = new Label();
        titleLabel.Dock = DockStyle.Fill;
        titleLabel.Text = "Rhine Music";
        titleLabel.TextAlign = ContentAlignment.MiddleLeft;
        titleLabel.Padding = new Padding(16, 0, 0, 0);
        titleLabel.Font = new Font("Microsoft YaHei", 9f);
        titleLabel.ForeColor = Color.FromArgb(60, 58, 52);
        titleLabel.MouseDown += (s, e) =>
        {
            if (e.Button != MouseButtons.Left) return;
            ReleaseCapture();
            SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)2, IntPtr.Zero); // HTCAPTION
        };
        titleLabel.DoubleClick += (s, e) => ToggleMaximize();

        titleBar.Controls.Add(titleLabel);
        // Dock=Right 时先加的在最右，所以按 × → □ → – 的顺序加，视觉上是 – □ ×
        titleBar.Controls.Add(minimizeButton);
        titleBar.Controls.Add(maximizeButton);
        titleBar.Controls.Add(closeButton);
        Controls.Add(titleBar);
    }

    static string Glyph(int code)
    {
        return ((char)code).ToString();
    }

    Button MakeBarButton(string glyph, string role)
    {
        var button = new Button();
        button.Text = glyph;
        button.Dock = DockStyle.Right;
        button.Width = 46;
        button.FlatStyle = FlatStyle.Flat;
        button.FlatAppearance.BorderSize = 0;
        button.TabStop = false;
        button.Font = new Font("Segoe MDL2 Assets", 10f);
        button.Cursor = Cursors.Hand;
        button.BackColor = titleBarColor();
        button.ForeColor = titleColor();
        button.Click += (s, e) =>
        {
            if (role == "close") Close();
            else if (role == "min") WindowState = FormWindowState.Minimized;
            else ToggleMaximize();
        };
        return button;
    }

    /// WebView2 会自己填满父客户区，所以这里手动让出顶部标题条的高度。
    /// 无边框窗口默认没有 WS_THICKFRAME，边缘拖拽不会触发系统缩放；
    /// 补上这个样式，配合 WM_NCHITTEST 才有了八向缩放与 Aero Snap。
    void LayoutChrome()
    {
        if (webView == null) return;
        // 无边框：网页占满整个客户区，窗口按钮由界面自己画
        if (titleBar != null) titleBar.Visible = false;
        webView.Bounds = new Rectangle(0, 0, Math.Max(1, ClientSize.Width), Math.Max(1, ClientSize.Height));
    }

    bool fullscreen, beforeFullscreenMaximized, beforeFullscreenSystemMaximized;
    Rectangle beforeFullscreenBounds;
    void SetFullscreen(bool enabled)
    {
        if (enabled == fullscreen || WindowState == FormWindowState.Minimized) return;
        if (enabled)
        {
            var screen = Screen.FromHandle(Handle);
            beforeFullscreenSystemMaximized = WindowState == FormWindowState.Maximized;
            beforeFullscreenMaximized = customMaximized;
            if (beforeFullscreenSystemMaximized) WindowState = FormWindowState.Normal;
            beforeFullscreenBounds = Bounds;
            fullscreen = true;
            ApplyBounds(screen.Bounds);
        }
        else
        {
            fullscreen = false;
            ApplyBounds(beforeFullscreenBounds);
            customMaximized = beforeFullscreenMaximized;
            if (beforeFullscreenSystemMaximized) WindowState = FormWindowState.Maximized;
        }
        normalBounds = Bounds;
        NotifyMaximized();
    }

    void ToggleMaximize()
    {
        if (fullscreen) { SetFullscreen(false); return; }
        if (animating) return; // 动画过程中记录的位置会被污染
        if (WindowState == FormWindowState.Maximized)
        {
            // 被系统最大化的（拖到屏幕顶端吸附等），先退回普通状态再走我们的流程
            WindowState = FormWindowState.Normal;
            customMaximized = true;
        }
        Rectangle target;
        if (customMaximized)
        {
            customMaximized = false;
            target = restoreBounds.IsEmpty ? new Rectangle(40, 40, 1680, 960) : restoreBounds;
        }
        else
        {
            restoreBounds = Bounds;
            customMaximized = true;
            target = Screen.FromHandle(Handle).WorkingArea;
        }
        ApplyBounds(target);
        NotifyMaximized();
    }

    /// 直接摆到目标矩形（不做动画：无边框窗口的逐帧缩放会让网页来不及重绘）
    void ApplyBounds(Rectangle target)
    {
        if (animating) return;
        SetWindowPos(Handle, IntPtr.Zero, target.X, target.Y, target.Width, target.Height, SWP_NOZORDER | SWP_NOACTIVATE);
        if (webView != null && !webView.IsDisposed)
        {
            webView.Bounds = new Rectangle(0, 0, Math.Max(1, ClientSize.Width), Math.Max(1, ClientSize.Height));
        }
    }

    bool hostMinimized;
    string playbackActivity = "idle";
    bool serverProtected;
    bool? lowMemoryTarget;
    [StructLayout(LayoutKind.Sequential)]
    struct PowerThrottlingState { public uint Version, ControlMask, StateMask; }
    [DllImport("kernel32.dll")]
    static extern bool SetProcessInformation(IntPtr process, int type, ref PowerThrottlingState state, int size);

    void SetPlaybackActivity(string activity)
    {
        if (activity == playbackActivity || (activity != "online" && activity != "local" && activity != "idle")) return;
        playbackActivity = activity;
        UpdateBackgroundPolicy();
    }

    void UpdateBackgroundPolicy()
    {
        // WebView2 Low may page out a live player. Keep the normal memory
        // policy until playback pauses. Graphics are parked independently.
        bool low = hostMinimized && playbackActivity == "idle";
        if (lowMemoryTarget != low && webView != null && webView.CoreWebView2 != null)
        {
            try {
                webView.CoreWebView2.MemoryUsageTargetLevel = low ? CoreWebView2MemoryUsageTargetLevel.Low
                    : CoreWebView2MemoryUsageTargetLevel.Normal;
                lowMemoryTarget = low;
            } catch { /* Older WebView2 runtimes do not expose this setting. */ }
        }

        // The Node child supplies the encoded bytes but owns no audio session.
        // Only protect our own broker while streaming in a minimized window.
        bool protect = hostMinimized && playbackActivity == "online";
        if (serverProtected == protect || serverProcess == null) return;
        try {
            const int ProcessPowerThrottling = 4;
            const uint ExecutionSpeed = 1;
            var policy = new PowerThrottlingState { Version = 1, ControlMask = protect ? ExecutionSpeed : 0u };
            if (!serverProcess.HasExited && SetProcessInformation(serverProcess.Handle, ProcessPowerThrottling,
                ref policy, Marshal.SizeOf(policy))) serverProtected = protect;
        } catch (EntryPointNotFoundException) { }
          catch (InvalidOperationException) { }
          catch (System.ComponentModel.Win32Exception) { }
    }

    void NotifySuspended(bool suspended)
    {
        if (webView == null || webView.CoreWebView2 == null || hostMinimized == suspended) return;
        hostMinimized = suspended;
        var core = webView.CoreWebView2;
        UpdateBackgroundPolicy();
        try
        {
            string value = suspended ? "true" : "false";
            core.ExecuteScriptAsync("window.__rhineWindowHidden && window.__rhineWindowHidden(" + value + ")");
        }
        catch { }
    }

    void NotifyOccluded(bool hidden)
    {
        if (webView == null || webView.CoreWebView2 == null) return;
        try
        {
            string value = hidden ? "true" : "false";
            webView.CoreWebView2.ExecuteScriptAsync("window.__rhineWindowOccluded && window.__rhineWindowOccluded(" + value + ")");
        }
        catch { }
    }

    void MinimizeNow()
    {
        if (minimizing || animating) return;
        minimizing = true;
        normalBounds = Bounds;
        WindowState = FormWindowState.Minimized;
        FixRestorePlacement(normalBounds);
        minimizing = false;
        NotifySuspended(true);
    }

    void RestoreNow()
    {
        NotifySuspended(false);
        WindowState = FormWindowState.Normal;
        if (!normalBounds.IsEmpty) ApplyBounds(normalBounds);
        Activate();
    }

    void NotifyMaximized()
    {
        if (webView == null || webView.CoreWebView2 == null) return;
        try
        {
            string value = fullscreen || customMaximized || WindowState == FormWindowState.Maximized ? "true" : "false";
            webView.CoreWebView2.ExecuteScriptAsync("window.__rhineWindowState && window.__rhineWindowState(" + value +
                ");document.documentElement.dataset.rhineFullscreen=" + (fullscreen ? "'true'" : "'false'"));
        }
        catch { }
    }

    /// 用 60fps 的窗口位置插值模拟系统的最大化过渡（无标题栏窗口没有系统动画）。
    [System.Runtime.InteropServices.DllImport("winmm.dll")]
    static extern uint timeBeginPeriod(uint ms);
    [System.Runtime.InteropServices.DllImport("winmm.dll")]
    static extern uint timeEndPeriod(uint ms);

    bool animating;

    /// 后台截一张当前画面（不阻塞 UI）。截好就存着，动画要用时直接取。
    

    

    
    bool minimizing;

    /// 最小化：先往任务栏方向收缩，再真正最小化；还原位置单独记住。
    /// 从任务栏还原：先摆到任务栏位置，再展开到原尺寸。
    

    

    /// 目标矩形：任务栏中央上方的一小块，模拟系统“缩进任务栏”的方向。
    

    /// 最小化后，Windows 记住的还原位置会被动画后的尺寸污染，这里强行写回。
    void FixRestorePlacement(Rectangle normal)
    {
        try
        {
            WINDOWPLACEMENT placement = new WINDOWPLACEMENT();
            placement.Length = System.Runtime.InteropServices.Marshal.SizeOf(typeof(WINDOWPLACEMENT));
            if (!GetWindowPlacement(Handle, ref placement)) return;
            // 不要改 ShowCmd：改成 SW_SHOWMINIMIZED 会把刚还原的窗口又最小化
            placement.NormalPosition.Left = normal.Left;
            placement.NormalPosition.Top = normal.Top;
            placement.NormalPosition.Right = normal.Right;
            placement.NormalPosition.Bottom = normal.Bottom;
            SetWindowPlacement(Handle, ref placement);
        }
        catch { }
    }

    /// 通用动画：把窗口从当前矩形过渡到目标矩形。
    
    Rectangle normalBounds = Rectangle.Empty;
    Size savedMinSize = Size.Empty;
    bool wasMinimized;

    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    static extern IntPtr FindWindow(string className, string windowName);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT placement);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT placement);

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct POINT
    {
        public int X;
        public int Y;
    }

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct WINDOWPLACEMENT
    {
        public int Length;
        public int Flags;
        public int ShowCmd;
        public POINT MinPosition;
        public POINT MaxPosition;
        public RECT NormalPosition;
    }

    

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int width, int height, uint flags);

    const uint SWP_NOZORDER = 0x0004;
    const uint SWP_NOACTIVATE = 0x0010;
    const int WM_EXITSIZEMOVE = 0x0232;
    const int WM_SIZE = 0x0005;

    // ---------------------------------------------------------------- 系统标题栏配色（Win11 22H2+）
    [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct DWM_MARGINS
    {
        public int Left;
        public int Right;
        public int Top;
        public int Bottom;
    }

    [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
    static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref DWM_MARGINS margins);

    const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    const int DWMWCP_ROUND = 2;

    /// 无边框窗口默认没有阴影和圆角，这里补回来。
    void ApplyFramelessDecorations()
    {
        if (Handle == IntPtr.Zero) return;
        try
        {
            int round = DWMWCP_ROUND;
            int corner = DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref round, sizeof(int));
            DWM_MARGINS margins = new DWM_MARGINS();
            margins.Top = 1;
            int frame = DwmExtendFrameIntoClientArea(Handle, ref margins);
            Log("dwm corner=" + corner + " frame=" + frame);
        }
        catch (Exception error) { Log("dwm failed: " + error.Message); }
    }

    const int DWMWA_BORDER_COLOR = 34;
    const int DWMWA_CAPTION_COLOR = 35;
    const int DWMWA_TEXT_COLOR = 36;

    static int ColorRef(Color color)
    {
        return color.R | (color.G << 8) | (color.B << 16);
    }

    /// 只调色，不接管绘制：标题栏仍是系统原生（拖拽/缩放/动画都不变）。
    void ApplySystemTitleBar()
    {
        if (Handle == IntPtr.Zero) return;
        int caption = ColorRef(titleBarColor());
        int text = ColorRef(titleColor());
        int border = stageDark ? ColorRef(Color.FromArgb(4, 6, 10)) : caption;
        try
        {
            DwmSetWindowAttribute(Handle, DWMWA_CAPTION_COLOR, ref caption, sizeof(int));
            DwmSetWindowAttribute(Handle, DWMWA_TEXT_COLOR, ref text, sizeof(int));
            DwmSetWindowAttribute(Handle, DWMWA_BORDER_COLOR, ref border, sizeof(int));
        }
        catch { /* 旧系统不支持就保持默认配色 */ }
    }

    Color titleBarColor()
    {
        return titleDark ? Color.FromArgb(18, 28, 42) : Color.FromArgb(239, 237, 231);
    }

    Color titleColor()
    {
        return titleDark ? Color.FromArgb(216, 226, 238) : Color.FromArgb(60, 58, 52);
    }

    string ThemeFilePath()
    {
        return Path.Combine(Application.StartupPath, "theme.txt");
    }

    void ApplyTheme(string value)
    {
        titleDark = value == "night";
        try { File.WriteAllText(ThemeFilePath(), titleDark ? "night" : "day"); } catch { }
        BackColor = titleBarColor();
        ApplySystemTitleBar();
        // 重绘前的瞬时底色跟着主题走
        if (webView != null && !webView.IsDisposed)
        {
            try { webView.DefaultBackgroundColor = titleBarColor(); } catch { }
        }
        if (mini != null && !mini.IsDisposed) mini.ApplyTheme(titleDark);
        if (titleBar == null) return;
        titleBar.BackColor = titleBarColor();
        titleLabel.ForeColor = titleColor();
        foreach (Control control in new Control[] { minimizeButton, maximizeButton, closeButton })
        {
            if (control == null) continue;
            control.BackColor = titleBarColor();
            control.ForeColor = titleColor();
        }
        Log("title bar theme: " + value);
    }

    void CreateTray()
    {
        Log("tray");
        var menu = new ContextMenuStrip();
        menu.Items.Add("显示播放器", null, (s, e) => Restore());
        miniMenu = menu.Items.Add("迷你播放器", null, (s, e) => ToggleMini());
        miniMenu.Enabled = miniEnabled;
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("播放 / 暂停", null, (s, e) => SendCommand("toggle"));
        menu.Items.Add("上一首", null, (s, e) => SendCommand("previous"));
        menu.Items.Add("下一首", null, (s, e) => SendCommand("next"));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出", null, (s, e) => { Cleanup(); Application.Exit(); });

        tray = new NotifyIcon();
        try
        {
            string icon = Path.Combine(Application.StartupPath, "rhine.ico");
            tray.Icon = File.Exists(icon) ? new Icon(icon) : SystemIcons.Application;
        }
        catch { tray.Icon = SystemIcons.Application; }
        tray.Text = "Rhine Music";
        tray.ContextMenuStrip = menu;
        tray.Visible = true;
        tray.DoubleClick += (s, e) => Restore();
    }

    void Restore()
    {
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
    }

    void Cleanup()
    {
        shuttingDown = true;
        if (serverWatch != null) serverWatch.Stop();
        if (syncTimer != null) syncTimer.Stop();
        if (mini != null && !mini.IsDisposed) mini.Dispose();
        if (pendingCover != null) { pendingCover.Dispose(); pendingCover = null; }
        UnregisterHotKey(Handle, HotkeyPlayPause);
        UnregisterHotKey(Handle, HotkeyNext);
        UnregisterHotKey(Handle, HotkeyPrevious);
        if (tray != null) tray.Visible = false;
        if (serverProcess != null)
        {
            try { serverProcess.Kill(); } catch { }
        }
    }

    /// 关掉就回到「无系统边框」的方角版本。
    const bool UseDwmFrame = false;
    const int WS_CAPTION = 0x00C00000;
    const int WS_THICKFRAME = 0x00040000;
    const int WS_MINIMIZEBOX = 0x00020000;
    const int WS_MAXIMIZEBOX = 0x00010000;
    const int WS_SYSMENU = 0x00080000;

    protected override CreateParams CreateParams
    {
        get
        {
            CreateParams cp = base.CreateParams;
            // 无边框窗口要自己补回这些样式，才有八向缩放、Aero Snap 和最大化动画；
            // 带上 WS_CAPTION 是为了让 DWM 继续画圆角与投影（客户区由 WM_NCCALCSIZE 吞掉）。
            cp.Style |= WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU;
            if (UseDwmFrame) cp.Style |= WS_CAPTION;
            return cp;
        }
    }

    const int WM_NCCALCSIZE = 0x83;
    const int WM_SYSCOMMAND = 0x112;
    const int SC_MAXIMIZE = 0xF030;
    const int SC_MINIMIZE = 0xF020;
    const int SC_RESTORE = 0xF120;
    const int WM_NCHITTEST = 0x84;
    const int HTCLIENT = 1;
    const int HTCAPTION = 2;
    const int HTLEFT = 10, HTRIGHT = 11, HTTOP = 12, HTTOPLEFT = 13,
        HTTOPRIGHT = 14, HTBOTTOM = 15, HTBOTTOMLEFT = 16, HTBOTTOMRIGHT = 17;

    /// 网页上报的头部高度与可点击区域（按钮、输入框等），用于区分"拖窗口"和"点按钮"。
    int pageHeaderHeight;
    /// 自己维护的最大化状态：系统的 WindowState 在无标题栏窗口上会有 7px 漂移
    bool customMaximized;
    Rectangle restoreBounds = Rectangle.Empty;
    System.Windows.Forms.Timer animateTimer;
    int animateTick;
    int animateSteps;
    System.Diagnostics.Stopwatch animateWatch;
    int animateDurationMs;
    Rectangle animateFrom;
    Rectangle animateTo;
    bool dragRestored;
    System.Collections.Generic.List<Rectangle> pageHitRects = new System.Collections.Generic.List<Rectangle>();

    /// 无边框窗口自己处理拖拽与八向缩放。
    void HandleHitTest(ref Message m)
    {
        long value = m.LParam.ToInt64();
        int screenX = (short)(value & 0xFFFF);
        int screenY = (short)((value >> 16) & 0xFFFF);
        Point point = PointToClient(new Point(screenX, screenY));
        int edge = 6;
        if (WindowState != FormWindowState.Maximized)
        {
            bool left = point.X <= edge, right = point.X >= ClientSize.Width - edge;
            bool top = point.Y <= edge, bottom = point.Y >= ClientSize.Height - edge;
            if (top && left) { m.Result = (IntPtr)HTTOPLEFT; return; }
            if (top && right) { m.Result = (IntPtr)HTTOPRIGHT; return; }
            if (bottom && left) { m.Result = (IntPtr)HTBOTTOMLEFT; return; }
            if (bottom && right) { m.Result = (IntPtr)HTBOTTOMRIGHT; return; }
            if (left) { m.Result = (IntPtr)HTLEFT; return; }
            if (right) { m.Result = (IntPtr)HTRIGHT; return; }
            if (top) { m.Result = (IntPtr)HTTOP; return; }
            if (bottom) { m.Result = (IntPtr)HTBOTTOM; return; }
        }
        if (pageHeaderHeight > 0 && point.Y < pageHeaderHeight)
        {
            // 头部里的按钮/输入框让网页自己处理，其余空白处当标题栏拖拽
            for (int i = 0; i < pageHitRects.Count; i++)
            {
                if (pageHitRects[i].Contains(point)) { m.Result = (IntPtr)HTCLIENT; return; }
            }
            m.Result = (IntPtr)HTCAPTION;
            return;
        }
        m.Result = (IntPtr)HTCLIENT;
    }

    const int WM_GETMINMAXINFO = 0x0024;

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct MINMAXPOINT { public int X; public int Y; }

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct MINMAXINFO
    {
        public MINMAXPOINT Reserved;
        public MINMAXPOINT MaxSize;
        public MINMAXPOINT MaxPosition;
        public MINMAXPOINT MinTrackSize;
        public MINMAXPOINT MaxTrackSize;
    }

    /// 无边框窗口最大化会盖住任务栏，这里把最大化范围限制在工作区。
    void HandleMinMaxInfo(ref Message m)
    {
        MINMAXINFO info = (MINMAXINFO)System.Runtime.InteropServices.Marshal.PtrToStructure(m.LParam, typeof(MINMAXINFO));
        Screen screen = Screen.FromPoint(Cursor.Position);
        Rectangle work = screen.WorkingArea;
        Rectangle bounds = screen.Bounds;
        info.MaxPosition.X = work.Left - bounds.Left;
        info.MaxPosition.Y = work.Top - bounds.Top;
        info.MaxSize.X = work.Width;
        info.MaxSize.Y = work.Height;
        info.MinTrackSize.X = MinimumSize.Width;
        info.MinTrackSize.Y = MinimumSize.Height;
        System.Runtime.InteropServices.Marshal.StructureToPtr(info, m.LParam, true);
        m.Result = IntPtr.Zero;
    }

    /// 解析网页上报的头部度量：window:rects:<高度>|x,y,w,h;x,y,w,h
    void HandleWindowMessage(string body)
    {
        if (body == "fullscreen") { SetFullscreen(!fullscreen); return; }
        if (body == "exit-fullscreen") { SetFullscreen(false); return; }
        if (body == "min") { MinimizeNow(); return; }
        if (body == "drag") { StartDrag(HTCAPTION); return; }
        if (body.StartsWith("resize:"))
        {
            string edge = body.Substring(7);
            if (edge == "left") StartDrag(HTLEFT);
            else if (edge == "right") StartDrag(HTRIGHT);
            else if (edge == "top") StartDrag(HTTOP);
            else if (edge == "bottom") StartDrag(HTBOTTOM);
            else if (edge == "topleft") StartDrag(HTTOPLEFT);
            else if (edge == "topright") StartDrag(HTTOPRIGHT);
            else if (edge == "bottomleft") StartDrag(HTBOTTOMLEFT);
            else if (edge == "bottomright") StartDrag(HTBOTTOMRIGHT);
            return;
        }
        if (body == "max") { ToggleMaximize(); return; }
        if (body == "close") { Close(); return; }
        if (!body.StartsWith("rects:")) return;
        string payload = body.Substring(6);
        int bar = payload.IndexOf('|');
        if (bar < 0) return;
        int height;
        if (!int.TryParse(payload.Substring(0, bar), out height)) return;
        pageHeaderHeight = height;
        pageHitRects.Clear();
        string list = payload.Substring(bar + 1);
        string[] parts = list.Split(';');
        for (int i = 0; i < parts.Length; i++)
        {
            if (parts[i].Length == 0) continue;
            string[] numbers = parts[i].Split(',');
            if (numbers.Length != 4) continue;
            int x, y, w, h;
            if (!int.TryParse(numbers[0], out x)) continue;
            if (!int.TryParse(numbers[1], out y)) continue;
            if (!int.TryParse(numbers[2], out w)) continue;
            if (!int.TryParse(numbers[3], out h)) continue;
            pageHitRects.Add(new Rectangle(x, y, w, h));
        }
    }

    /// WebView2 子窗口铺满客户区，系统的命中测试到不了 Frame，
    /// 所以由网页在按下时通知这里，再交给系统做拖动/缩放循环。
    void StartDrag(int hit)
    {
        if (fullscreen) return;
        if (hit == HTCAPTION && customMaximized)
        {
            // 和系统行为一致：从最大化状态拖标题栏，先还原成原来的大小
            customMaximized = false;
            WindowState = FormWindowState.Normal;
            if (!restoreBounds.IsEmpty) Bounds = restoreBounds;
            NotifyMaximized();
        }
        ReleaseCapture();
        SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)hit, IntPtr.Zero);
    }


    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero)
        {
            // 非客户区设为 0：客户区铺满整窗。
            // 不加这句时 WS_THICKFRAME 会留 7px 的非客户区，于是顶部出现一条细线、
            // 最大化时四周露出一圈底色。
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == WM_GETMINMAXINFO)
        {
            HandleMinMaxInfo(ref m);
            return;
        }
        if (m.Msg == WM_SYSCOMMAND)
        {
            int command = m.WParam.ToInt32() & 0xFFF0;
            if (command == SC_MINIMIZE && !minimizing && WindowState != FormWindowState.Minimized)
            {
                MinimizeNow();
                return;
            }
            if (command == SC_RESTORE && wasMinimized)
            {
                wasMinimized = false;
                RestoreNow();
                return;
            }
        }
        if (m.Msg == WM_EXITSIZEMOVE && !fullscreen && !customMaximized && WindowState == FormWindowState.Normal)
        {
            restoreBounds = Bounds;
        }
        if (m.Msg == WM_SIZE)
        {
            if (WindowState == FormWindowState.Maximized) customMaximized = true;
            if (WindowState == FormWindowState.Minimized) wasMinimized = true;
            else if (wasMinimized)
            {
                wasMinimized = false;
                // 还原：等系统的还原动作走完，再用 SetWindowPos 精确摆回原位
                Rectangle target = normalBounds;
                if (!target.IsEmpty && !customMaximized)
                {
                    BeginInvoke((MethodInvoker)delegate
                    {
                        if (WindowState != FormWindowState.Normal) return;
                        SetWindowPos(Handle, IntPtr.Zero, target.X, target.Y, target.Width, target.Height, SWP_NOZORDER | SWP_NOACTIVATE);
                    });
                }
            }
        }
        if (m.Msg == WM_NCHITTEST)
        {
            base.WndProc(ref m);
            if (fullscreen) m.Result = (IntPtr)HTCLIENT;
            else if ((int)m.Result == HTCLIENT) HandleHitTest(ref m);
            return;
        }
        if (m.Msg == 0x0312) // WM_HOTKEY
        {
            int id = m.WParam.ToInt32();
            if (id == HotkeyPlayPause) SendCommand("toggle");
            else if (id == HotkeyNext) SendCommand("next");
            else if (id == HotkeyPrevious) SendCommand("previous");
            return;
        }
        base.WndProc(ref m);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        Cleanup();
        base.OnFormClosed(e);
    }
}
