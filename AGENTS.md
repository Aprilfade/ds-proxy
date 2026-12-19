# AGENTS.md — 给 Codex / AI 开发者的说明

## 项目概览

- 单文件 Node.js (CommonJS) 应用：`proxy-fix.js`。B 站直播间场控 + AI 弹幕回复 + 内嵌网页面板。
- 入口：`node proxy-fix.js`；HTTP 端口默认 9960（`PORT` 可覆盖），HTTPS 默认 9443。
- 依赖只有 `express`（见 package.json）。
- 页面：`/dashboard` 面板、`/danmu` 弹幕流、`/mobile` 手机镜像页、`/archive` 弹幕存档、`/reports` 复盘、`/words` 词库。
- `archive.html` / `reports.html` / `words.html` 是独立文件；其余页面内嵌在 `proxy-fix.js` 的模板字符串里。

## 安全：绝对不能写进代码或提交

- `secrets.json`（`deepseekApiKey`、`sessdata`、`biliJct`）、`config.json`、`cert.pfx`、`logs/`、`reports/`
- 运行时的 `usage.json`、`violations.json`、`bans.json`、`words.json`、`mine-*.json`
- 不要把 API key、B 站 cookie、面板密码硬编码进源码、测试或示例。敏感值只从 `secrets.json` 或环境变量读。
- `.gitignore` 已排除以上文件，**不要修改 .gitignore 把它们放开**。

## 代码约定（重要）

- 内嵌 HTML 用模板字符串 `res.send(\`...\`)` 包裹：内层的反引号、`${}`、反斜杠（尤其 `\n`）必须正确转义；改页面脚本后必须校验其语法。
- 功能开关是模块级 `let` 变量（`enableAutoBan`、`enableWarning`、`enableAiReplyAll`、`enableKeywordReply`、`enableAiReview`、`enableLadder`、`enableIdleChat`、`enableReplyVeteran`、`enableReplyBoss`、`enableAttackGuard`、`enableLiveLearn`、`enableUnbanNotice`、`enableBanAnnounce`）：
  - 新增开关要同步更新 `FEATURE_KEYS`、`featureStateNow()`、`applyFeatureState()`，以及 `/api/settings` 的 GET/POST，否则下播暂停/开播恢复会漏掉它。
  - `enableDanmuWatch`（弹幕监听）不参与自动暂停，它是检测开播的依据。
- 中文注释、中文界面文案；2 空格缩进；不要引入构建步骤或新依赖（除非确有必要并说明理由）。
- 不要把 `config.json` 的运行时数据（如 `liveFlagsSnapshot`）写死；它们由程序管理。

## 必须通过的检查

```bash
node --check proxy-fix.js
```

- 所有页面脚本（`<script>` 内）也要能被解析——修改内嵌页面后建议写个小脚本把 `<script>` 抽出来用 `node:vm` 编译校验。
- CI（`.github/workflows/ci.yml`）会跑 `npm ci` + `node --check proxy-fix.js`。

## 本地/无 cookie 的测试方法（云端也能跑）

```bash
PROXY_DRY_RUN=1 DEBUG_DANMU=1 PORT=9980 node proxy-fix.js
```

- `PROXY_DRY_RUN=1`：演练模式，不真的发弹幕/禁言（禁言/播报走日志）
- `DEBUG_DANMU=1`：开放 `POST /debug/danmu` 注入弹幕，body 例：`{ "uid":"1","uname":"测试","text":"你好","medal":30,"guard":0,"replyTo":"小明" }`
- 面板接口需先 `POST /api/login { "password": "..." }` 拿 cookie（演练环境可先 `POST /api/panel/password { "password": "" }` 清空密码）
- 端口用 `PORT` 指定，避免和本机 9960 冲突
- **云端无法验证的部分**：真实 B 站弹幕连接、房管身份、真实禁言、HTTPS 手机访问。不要尝试在云端连 B 站或伪造 cookie。

## 常见改动指引

- 词库：广告词 `words.json`（`/api/words`）；护主词 `attackWords` 在 config.json（`/api/attack-words`）；老板名单 `bossUids`（`/api/boss-list`）。
- 禁言：`banUser1Hour(uid, uname, msg, durationMs, announce)`；`durationMs<=0` 表示永久（不排自动解禁）；播报带解禁时间。
- 回复档位：普通 25-29、老粉 30-34、老板 ≥35 或大航海或老板名单；`fanTier(level, guard, uid)`。
- 老板命令：弹幕含「禁言/封了/小黑屋」且非问句 → `handleBossBan`。
- 下播/开播：WS 收到 `PREPARING` → `pauseAllFeatures()`；`LIVE` → `resumeFeatures()`。
- 手机页 `/mobile`：SSE `/events/danmu` + 兜底轮询 `/api/danmu-recent`；不要给它加新的 B 站连接。

## 持续迭代流程（重要）

- 待办清单在仓库根目录 `TODO.md`。每个新任务开始前先读它。
- 一次任务只做**最上面一个未完成条目**（或用户指定的条目）；做完把该条 `[ ]` 改成 `[x]`，PR 说明里引用条目编号、改了什么、怎么验证。
- 不要一个 PR 塞多个条目；不要顺手改无关代码。
- 如果用户只说了「继续优化」，就按 `TODO.md` 顺序拿第一条未完成的来做，并先简短说明你选了哪条。
- 发现新的优化点，可以追加到 `TODO.md` 末尾（不要打乱已有编号）。
- 做完后本地验证不了的部分（真实 B 站连接、房管禁言、手机 HTTPS），在 PR 里明确写「未在真实环境验证」。