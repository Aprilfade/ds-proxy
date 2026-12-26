using System.Diagnostics;
using System.Net.NetworkInformation;
using System.Net.Http;
using System.Net.Sockets;

namespace FishDesk;

internal sealed class LocalServer(int port, bool smoke)
{
    public Uri Origin { get; } = new($"http://127.0.0.1:{port}/");
    private Process? child;
    public bool OwnsProcess => child != null;
    public event Action? UnexpectedExit;
    private volatile bool stopping;

    private async Task<bool> IsReady()
    {
        if (!IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Any(ep => ep.Port == port))
            return false;
        using var http = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromSeconds(5), MaxResponseContentBufferSize = 256 * 1024
        };
        try
        {
            var html = await http.GetStringAsync(new Uri(Origin, "login"));
            if (!html.Contains("<title>登录 - 鱼鱼猫面板</title>"))
                throw new InvalidOperationException("端口被其他应用占用。请检查 PORT 设置。");
            return true;
        }
        catch (HttpRequestException e) when (e.InnerException is SocketException { SocketErrorCode: SocketError.ConnectionRefused })
        {
            return false;
        }
    }

    public async Task<bool> Start(bool autoStart, bool attachOnly = false)
    {
        if (await IsReady())
        {
            if (smoke) throw new InvalidOperationException("测试端口已占用");
            return true;
        }
        if (attachOnly) return false;
        if (!smoke && !autoStart && MessageBox.Show(
            $"端口 {port} 没有正在运行的场控服务。启动本目录的服务吗？\n它将按现有配置连接直播平台并执行已启用的场控操作。",
            "鱼鱼猫场控台", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
            return false;

        var root = new DirectoryInfo(AppContext.BaseDirectory);
        while (root != null && !File.Exists(Path.Combine(root.FullName, "proxy-fix.js"))) root = root.Parent;
        if (root == null || !File.Exists(Path.Combine(root.FullName, "desktop", "host.cjs")))
            throw new InvalidOperationException("找不到项目文件，请先完整解压，或将桌面程序放到 ds-proxy 目录中。");
        if (!File.Exists(Path.Combine(root.FullName, "node_modules", "express", "package.json")))
            throw new InvalidOperationException("缺少服务依赖。请在 ds-proxy 目录运行 npm ci。");

        var info = new ProcessStartInfo("node.exe", "desktop/host.cjs")
        {
            WorkingDirectory = root.FullName, CreateNoWindow = true, UseShellExecute = false,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        info.Environment["PORT"] = port.ToString();
        if (smoke)
        {
            info.Environment["HTTPS_PORT"] = "0";
            info.Environment["UI_SMOKE_TEST"] = "1";
            info.Environment["PROXY_DRY_RUN"] = "1";
        }
        child = Process.Start(info) ?? throw new InvalidOperationException("无法启动 Node.js 服务。");
        child.BeginOutputReadLine();
        child.BeginErrorReadLine();
        for (int i = 0; i < 80; i++)
        {
            await Task.Delay(150);
            if (child.HasExited) break;
            if (!await IsReady()) continue;
            child.Exited += (_, _) => { if (!stopping) UnexpectedExit?.Invoke(); };
            child.EnableRaisingEvents = true;
            return true;
        }
        throw new InvalidOperationException("本地服务启动失败，请检查 Node.js、端口及项目配置。");
    }

    public async Task<int> Stop()
    {
        stopping = true;
        if (child == null) return 0;
        using var owned = child;
        child = null;
        if (!owned.HasExited)
        {
            try { owned.StandardInput.Close(); }
            catch (IOException) { /* 子进程已关闭管道 */ }
            await owned.WaitForExitAsync();
        }
        if (smoke && await IsReady()) return 1;
        return owned.ExitCode;
    }
}
