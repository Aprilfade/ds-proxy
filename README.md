# 鱼鱼猫代理（ds-proxy）

B 站直播间场控 + AI 弹幕回复机器人，单文件 Node.js 应用（`proxy-fix.js`）。

## 功能一览

- **弹幕监听**：WS 全量监听直播间（房管身份可拿隐私用户 uid）
- **场控**：广告/违规词库自动警告/禁言（阶梯处罚），AI 复核防误判
- **护主模式**：攻击主播词库（独立于广告词库，独立增删）
- **AI 回复**：DeepSeek，私聊上下文、防复读、冷场救场、按粉丝牌分档（普通 25+ / 老粉 30+ / 老板 35+ 或大航海或老板名单）
- **联网查证**：不确定的事实先搜索再回答
- **老板指令**：老板弹幕发「禁言 昵称 / @某人 封了 / 关小黑屋 昵称」直接禁言
- **禁言播报**：手动/老板禁言后在直播间播报解禁时间；支持永久禁言
- **下播自动停 / 开播恢复**：下播时暂停所有功能（保留弹幕监听），开播按快照恢复原开关
- **面板**：`/dashboard` 监控面板、`/danmu` 弹幕流、`/mobile` 手机镜像页、`/archive` 弹幕存档、`/reports` 复盘报告、`/words` 词库
- **手机适配**：HTTPS（9443）+ 屏幕常亮 + 全屏 + 底部导航
- **实时学习**：定时用 AI 总结本场语境、从弹幕里学习违规词建议

## 目录结构

```
proxy-fix.js        主程序（Express + B站 WS + 面板）
archive.html        弹幕存档页
reports.html        复盘报告页
words.html          词库/老板名单页
config.example.json 配置模板（复制为 config.json）
secrets.json        密钥文件（本地生成，不入库）
cert.pfx            HTTPS 自签名证书（本地生成，不入库）
package.json        express ^5
```

## 本地运行

```bash
npm install
cp config.example.json config.json     # 然后按需修改
# 创建 secrets.json：
# { "deepseekApiKey": "sk-...", "sessdata": "...", "biliJct": "..." }
node proxy-fix.js
```

- 面板：<http://localhost:9960/dashboard>
- 手机/HTTPS：<https://<本机IP>:9443/mobile>（需 `cert.pfx`，默认口令 `yuyumao`，可用 `CERT_PASS` 覆盖）
- Windows 下可用 `启动代理.bat` / `后台启动.vbs`（见本目录脚本）

### 环境变量

| 变量 | 说明 |
|---|---|
| `PORT` | HTTP 端口，默认 9960 |
| `HTTPS_PORT` | HTTPS 端口，默认 9443 |
| `DEEPSEEK_API_KEY` | 不设则读 `secrets.json` 的 `deepseekApiKey` |
| `PROXY_API_KEY` | OpenAI 兼容接口（`/v1/chat/completions`、`/chat/completions`）必需的独立 Bearer 密钥；未配置时接口返回 503 |
| `BILI_SESSDATA` / `BILI_JCT` | 不设则读 `secrets.json` 的 `sessdata` / `biliJct` |
| `DANMU_LOG_DIR` | 可选：弹幕存档目录，默认项目目录下的 `logs`；建议指向有足够空间且可写的持久化目录 |
| `PROXY_DRY_RUN=1` | 演练模式（不发弹幕/不禁言） |
| `DEBUG_DANMU=1` | 仅在同时设置 `PROXY_DRY_RUN=1` 时注册 `/debug/*` 测试接口；实战模式下即使误设也不会开放 |
| `CERT_PASS` | cert.pfx 口令，默认 `yuyumao` |

面板状态变更 API 会校验 Fetch Metadata 与 Origin/Referer；缺少浏览器来源头时仅接受 JSON 请求，以兼容本地/程序化客户端并阻止简单表单跨站提交。

## 在 GitHub 上开发（Codespaces / Copilot）

- 代码是纯 Node，无构建步骤；Codespaces 里 `npm install` 后可直接 `npm start`
- 敏感信息（`secrets.json`、`config.json`、`cert.pfx`、日志、运行时 json）已在 `.gitignore` 中排除
- 云端适合改代码、跑语法检查；**机器人本体仍建议在本地/家里常开机器运行**（需要稳定的 B 站连接、房管 cookie 和局域网手机访问）
- 本地更新：`git pull` 后重启代理即可

## 免责声明

仅供学习交流使用；请遵守 B 站相关规则，合理使用场控功能。


## 日志脱敏

日志、SSE 事件及代理错误响应会对运行时凭据进行脱敏；请勿将真实密钥、Cookie 或面板令牌粘贴到 issue、PR 或测试样例中。

## Windows 桌面端（可选）

桌面窗口用 WinForms 和 WebView2 直接显示现有页面。原来的批处理、后台脚本与浏览器入口保留，Node.js 服务不依赖 .NET。桌面端需要 Windows x64、.NET 10 桌面运行时、Edge WebView2 运行时。启动本地服务还需要 Node.js 22 或更高版本及项目依赖。

- 解压桌面包后双击 `FishDesk.exe`。已运行服务时会连接本机 `PORT` 指定的端口，默认 9960。只启动一个同端口窗口，再次打开会恢复窗口。面板密码仍由原登录页校验。
- 服务未运行时，确认后才启动该目录的 Node.js 服务。新解压的目录不包含原有配置、账号或待解禁记录。已有配置请先用原目录启动更新后的服务，再打开桌面端。不要同时运行两份场控。
- 最小化或点关闭会收至托盘，双击图标恢复。右键可打开监控或弹幕流。托盘退出会等待本次启动的服务排空，外部已运行的服务继续保留。收到非零退出提示时请检查服务状态。
- 默认不随系统启动。若需启用，在托盘菜单选择“登录时启动设置…”，确认复制命令后，在打开的 Windows 启动文件夹中新建快捷方式，目标粘贴该命令。登录时会自动启动并收至托盘，服务未运行时会按本目录配置启动。删除该快捷方式即可关闭。仅在确认配置和服务目录无误后使用。
- 从源码构建需要 .NET 10 SDK。首次在仓库根目录执行 `npm ci`，然后执行以下 PowerShell 命令。WebView2 SDK 单独由 NuGet 恢复。

```powershell
dotnet restore desktop/FishDesk.csproj --configfile desktop/NuGet.Config
dotnet build desktop/FishDesk.csproj --no-restore -c Release
dotnet run --project desktop/FishDesk.csproj --no-build -c Release -- --smoke-test
```

隔离验收在干净的开发副本中执行，使用临时端口、演练服务和独立浏览器数据目录。验收通过后可从 `desktop/bin/Release/net10.0-windows/FishDesk.exe` 启动。

## 本机切片雷达

在项目旁已有的 `clipboard/clip-watch.js` 和 `clipboard/clipboard.config.json` 继续独立维护，不随本仓库发布。场控服务启动时检测本机雷达（默认 9961），在线时复用，只有端口拒绝连接才请求启动。场控退出不停止雷达和录制。演练、界面测试和无雷达脚本的安装跳过检测。

从本机 127.0.0.1 或 localhost 打开监控面板，在连接状态行点击“切片雷达”，可查看活跃场次和候选数量、打开完整工作区，关闭工作区后返回场控。原雷达的网络监听范围和访问控制保持原样，场控只提供本机摘要和启动入口，不转发录制文件。
