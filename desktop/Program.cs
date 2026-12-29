using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;

namespace FishDesk;

internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        bool smoke = args.Contains("--smoke-test");
        bool auto = !smoke && args.Contains("--tray");
        int port = int.TryParse(Environment.GetEnvironmentVariable("PORT"), out int value) && value is > 0 and <= 65535 ? value : 9960;
        if (smoke)
        {
            using var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            port = ((IPEndPoint)listener.LocalEndpoint).Port;
        }
        ApplicationConfiguration.Initialize();
        using var show = new EventWaitHandle(false, EventResetMode.AutoReset, $"Local\\FishDesk-{port}", out bool first);
        if (!first) { show.Set(); return 0; }
        using var window = new Desk(new LocalServer(port, smoke), smoke, auto);
        var wake = ThreadPool.RegisterWaitForSingleObject(show, (_, _) => window.RestoreWindow(), null, -1, false);
        Application.Run(window);
        wake.Unregister(null);
        return Environment.ExitCode;
    }
}

internal sealed class Desk : Form
{
    private readonly LocalServer server;
    private readonly bool smoke, auto;
    private readonly WebView2 browser = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(10, 16, 27) };
    private readonly NotifyIcon tray = new() { Text = "鱼鱼猫场控台" };
    private readonly ContextMenuStrip menu = new();
    private bool exiting, finished, ready;

    public Desk(LocalServer server, bool smoke, bool auto)
    {
        this.server = server;
        this.smoke = smoke;
        this.auto = auto;
        Text = "鱼鱼猫场控台 · 正在连接";
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(900, 600);
        var area = Screen.PrimaryScreen?.WorkingArea.Size ?? new Size(1280, 720);
        Size = new Size(Math.Min(area.Width, 1440), Math.Min(area.Height, 900));
        BackColor = browser.DefaultBackgroundColor;
        Controls.Add(browser);
        if (smoke || auto) { Opacity = 0; ShowInTaskbar = false; }
        tray.Icon = Icon;
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += (_, _) => RestoreWindow();
        menu.Items.Add("打开监控面板", null, (_, _) => Navigate("dashboard"));
        menu.Items.Add("打开弹幕流", null, (_, _) => Navigate("danmu"));
        menu.Items.Add(new ToolStripSeparator());
        if (!smoke) menu.Items.Add("登录时启动设置…", null, (_, _) => StartupSettings());
        menu.Items.Add("退出桌面端", null, async (_, _) => await ExitDesk());
        Shown += async (_, _) => await InitializeDesk();
        Resize += (_, _) => { if (ready && WindowState == FormWindowState.Minimized) Hide(); };
        FormClosing += (_, e) =>
        {
            if (finished || e.CloseReason == CloseReason.WindowsShutDown) return;
            e.Cancel = true;
            if (ready && !exiting) Hide();
        };
        server.UnexpectedExit += () => BeginInvoke(async () =>
        {
            if (!exiting) await ExitDesk();
        });
    }

    private void StartupSettings()
    {
        const string help = "在打开的启动文件夹里新建快捷方式，目标填写下方命令。删除该快捷方式即可取消。\n\n登录后会自动启动场控台并收至托盘。服务未运行时，将按原配置启动并连接直播平台。\n\n";
        string command = $"\"{Application.ExecutablePath}\" --tray";
        if (MessageBox.Show(help + command + "\n\n复制命令并打开启动文件夹？", "登录时启动", MessageBoxButtons.OKCancel) != DialogResult.OK) return;
        try
        {
            Clipboard.SetText(command);
            Process.Start(new ProcessStartInfo(Environment.GetFolderPath(Environment.SpecialFolder.Startup)) { UseShellExecute = true });
        }
        catch (Exception e) { MessageBox.Show(e.Message, "打开启动设置失败"); }
    }

    public void RestoreWindow()
    {
        if (IsDisposed || !IsHandleCreated || exiting) return;
        if (InvokeRequired) { BeginInvoke(RestoreWindow); return; }
        if (!smoke) { Opacity = 1; ShowInTaskbar = true; }
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    private bool IsLocal(string address) =>
        Uri.TryCreate(address, UriKind.Absolute, out var uri) && uri.Scheme == "http" &&
        uri.Host == server.Origin.Host && uri.Port == server.Origin.Port;

    private void Navigate(string path)
    {
        if (!ready || exiting) return;
        RestoreWindow();
        browser.Source = new Uri(server.Origin, path);
    }

    private async Task InitializeDesk()
    {
        try
        {
            var folder = smoke ? Path.Combine(Path.GetTempPath(), "FishDeskTest-" + Guid.NewGuid())
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FishDesk", server.Origin.Port.ToString());
            var env = await CoreWebView2Environment.CreateAsync(null, folder);
            await browser.EnsureCoreWebView2Async(env);
            var web = browser.CoreWebView2;
            web.Settings.AreHostObjectsAllowed = false;
            web.Settings.IsWebMessageEnabled = false;
            web.NavigationStarting += (_, e) => e.Cancel = !IsLocal(e.Uri);
            web.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (IsLocal(e.Uri)) Navigate(e.Uri);
            };
            if (!await server.Start(auto)) { await ExitDesk(); return; }
            ready = true;
            Text = "鱼鱼猫场控台";
            menu.Items[^1].Text = server.OwnsProcess ? "退出并排空本次启动的服务" : "退出桌面端（保留已有服务）";
            tray.Visible = !smoke;
            if (smoke) { await Verify(); await ExitDesk(); return; }
            browser.Source = new Uri(server.Origin, "dashboard");
            if (auto) Hide();
        }
        catch (Exception e)
        {
            Environment.ExitCode = 1;
            if (smoke) Console.Error.WriteLine(e);
            else MessageBox.Show(e.Message, "鱼鱼猫场控台启动失败");
            await ExitDesk();
        }
    }

    private async Task Verify()
    {
        var attached = new LocalServer(server.Origin.Port, false);
        if (!await attached.Start(false, attachOnly: true) || attached.OwnsProcess || await attached.Stop() != 0)
            throw new InvalidOperationException("已有服务接入检查失败");
        foreach (var page in new[] { "dashboard", "danmu" })
        {
            var loaded = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Done(object? _, CoreWebView2NavigationCompletedEventArgs e) => loaded.TrySetResult(e.IsSuccess);
            browser.NavigationCompleted += Done;
            Navigate(page);
            if (!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(20)) ||
                await browser.ExecuteScriptAsync("location.pathname") != "\"/" + page + "\"")
                throw new InvalidOperationException(page + " 加载失败");
            browser.NavigationCompleted -= Done;
            if (page == "dashboard")
            {
                const string check = "(() => { const el=id=>document.getElementById(id); el('scAsk').value='B？'; el('scSuggest').click(); return !!el('scResult').textContent; })()";
                if (await browser.ExecuteScriptAsync(check) != "true")
                    throw new InvalidOperationException("SC 草稿未生成");
            }
            var selector = page == "dashboard" ? ".controls .switch-label" : "#kind";
            if (await browser.ExecuteScriptAsync($"!!document.querySelector('{selector}')") != "true")
                throw new InvalidOperationException(page + " 缺少页面控件");
        }
        WindowState = FormWindowState.Minimized;
        await Task.Delay(200);
        if (Visible) throw new InvalidOperationException("窗口未隐藏");
        RestoreWindow();
        if (!Visible || !server.OwnsProcess || IsLocal("https://example.invalid/") || tray.Icon == null)
            throw new InvalidOperationException("恢复或窗口隔离检查失败");
        Console.WriteLine("PASS: attach/detach, dashboard, danmu, minimize, restore, local navigation");
    }

    private async Task ExitDesk()
    {
        if (exiting) return;
        exiting = true;
        tray.Text = Text = "鱼鱼猫 · 正在等待服务安全退出";
        menu.Enabled = false;
        browser.Dispose();
        Hide();
        var code = 1;
        try
        {
            var draining = server.Stop();
            if (!smoke && await Task.WhenAny(draining, Task.Delay(8000)) != draining)
            {
                tray.Text = "鱼鱼猫 · 后台正在保存";
                tray.ShowBalloonTip(5000, "窗口已关闭", "后台服务仍在排空，请勿重复启动。", ToolTipIcon.Info);
            }
            code = await draining.WaitAsync(TimeSpan.FromSeconds(22));
        }
        catch (TimeoutException)
        {
            Environment.ExitCode = 1;
            if (!smoke) tray.ShowBalloonTip(2500, "退出未确认", "保存超时，未强制停止服务。", ToolTipIcon.Warning);
            code = 0;
        }
        catch (Exception ex) when (ex is IOException or InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            code = 1;
        }
        if (code != 0)
        {
            Environment.ExitCode = 1;
            if (!smoke) MessageBox.Show($"服务退出码为 {code}，请检查场控任务和存档状态。", "未正常退出");
        }
        tray.Dispose();
        menu.Dispose();
        finished = true;
        Close();
    }
}
