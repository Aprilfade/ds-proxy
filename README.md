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
