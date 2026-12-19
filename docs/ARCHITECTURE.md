# 系统架构说明

> 本文以仓库当前实现为准，帮助后续维护者理解数据流、连接恢复、直播状态切换和 HTTP 接口。入口是根目录的 `proxy-fix.js`，页面由 Express 提供。

## 1. 运行组件

| 组件 | 位置 | 职责 |
|---|---|---|
| Node.js 服务 | `proxy-fix.js` | Express API、B 站 WebSocket、场控、AI 回复、状态管理 |
| 监控面板 | `/dashboard`（内嵌） | 功能开关、房间切换、状态和日志 |
| 手机弹幕镜像 | `/mobile`（内嵌） | 弹幕查看、用户操作；SSE 失败时轮询兜底 |
| 桌面弹幕流 | `/danmu`（内嵌） | 实时弹幕、禁言操作 |
| 词库页 | `words.html` | 广告词、护主词、老板名单、白名单管理 |
| 存档页 | `archive.html` | 按日期查看弹幕存档 |
| 复盘页 | `reports.html` | 查看场次统计报告 |
| 运行配置 | `config.json` | 房间、开关、阶梯、词库等可持久化设置 |
| 密钥配置 | `secrets.json` / 环境变量 | API Key、B 站登录凭据等敏感配置，不进入代码仓库 |

服务默认 HTTP 端口为 9960，HTTPS 手机访问默认端口为 9443。端口可由 `PORT`、`HTTPS_PORT` 覆盖。

## 2. 弹幕数据流

~~~mermaid
flowchart TD
    A[哔哩哔哩直播 WebSocket] --> B[二进制包 parsePackets]
    B --> C{命令分发}
    C -->|DANMU_MSG| D[onDanmu]
    C -->|SUPER_CHAT_MESSAGE| E[onSuperChat]
    C -->|SEND_GIFT / GUARD_BUY| F[onGift]
    C -->|PREPARING / LIVE| G[直播状态机]
    C -->|ROOM_BLOCK_MSG| H[房间禁言事件日志]
    D --> I[pushFeed]
    E --> I
    F --> I
    I --> J[内存弹幕环形缓冲区]
    I --> K[SSE: /events/danmu]
    I --> L[可选 JSONL 存档]
    I --> M[场次统计]
    D --> N[场控 / 护主 / AI 回复判断]
    N --> O[禁言、警告、回复队列]
~~~

### 2.1 WebSocket 包处理

1. `startDanmuWatch()` 先解析自身 UID、直播间真实 ID，再调用 `connectDanmuWs()`。
2. `connectDanmuWs()` 获取弹幕服务器地址和 token，从候选服务器中选择一个建立 WSS 连接。
3. 当 `LISTEN_AS=admin`、自身 UID 可用且当前登录模式为 `login` 时，使用房管身份认证；否则以游客身份连接。
4. 连接建立后发送认证包（op 7），并每 30 秒发送一次心跳包（op 2）。
5. `parsePackets()` 解析协议包：支持 Brotli（ver 3）和 zlib（ver 2）压缩包递归解压；op 8 处理认证结果，op 5 分发业务命令。
6. 弹幕、SC、礼物和上舰事件分别进入 `onDanmu()`、`onSuperChat()`、`onGift()`，之后写入统一弹幕流。

### 2.2 普通弹幕处理顺序

`onDanmu()` 的关键顺序如下：

1. 解析文本、UID、昵称、房管标记、粉丝牌、大航海等级和 @ 回复信息。
2. 先调用 `pushFeed()`，因此弹幕流会保留主播、房管、机器人和普通用户的展示记录。
3. 自己、机器人、主播本人、其他房管等不进入普通用户处罚/回复流程。
4. 识别老板禁言指令；符合条件时交给 `handleBossBan()`。
5. 处理护主词命中；需要时先进行 AI 复核，再调用 `registerAttack()`。
6. 处理广告/违规词命中；可选 AI 复核，通过后进入 `handleViolation()` 和阶梯处罚。
7. 处理 @ 房管、禁言问题、关键词触发，最后根据粉丝牌和大航海等级判断是否自动回复。

SC 事件会将用户加入本场豁免集合；收到新一场开播或下播事件时清空该集合。

### 2.3 弹幕流、存档和统计

| 数据 | 实现 | 说明 |
|---|---|---|
| 最近弹幕 | `danmuFeed` / `pushFeed()` | 内存最多保留 600 条，供 SSE 和首屏读取 |
| 弹幕 SSE | `feedClients` | 每条新弹幕实时广播给已连接客户端 |
| JSONL 存档 | `appendDanmuLog()` | 开启 `enableDanmuLog` 后写入 `logs/danmu-YYYY-MM-DD.jsonl` |
| 场次统计 | `sessionTick()` | 汇总弹幕、用户、时段、SC、礼物、上舰和违规数据 |
| 场次报告 | `finalizeSessionStats()` | 下播或切换房间时结束当前场次并生成报告 |

弹幕存档与 `proxy-run.log` 是两套不同的日志：前者是可选的按天 JSONL 数据；后者是启动器重定向的进程 stdout/stderr。

## 3. WebSocket 重连与身份降级

~~~mermaid
flowchart TD
    A[连接 / 认证] --> B{收到有效消息并确认连接?}
    B -->|是| C[connected=true，重置退避和登录失败计数]
    B -->|否 / 断开| D[记录断线，停止心跳]
    D --> E{本次是否为登录认证失败?}
    E -->|是| F[累计登录失败次数]
    E -->|否| G[保留当前身份模式]
    F --> H{连续失败达到 3 次?}
    H -->|是| I[临时降级为游客]
    H -->|否| J[指数退避重连]
    I --> K[5 分钟后重新尝试房管身份]
    K --> J
    G --> J
    J --> L[重新获取连接信息并连接]
~~~

- 重连延迟从 2 秒开始，失败后指数增加，最大 30 秒。
- 最近 10 分钟的掉线次数会被统计；达到 5 次时记录网络不稳定提示。
- 只有“认证尚未成功就断开”的情况才增加登录失败计数，普通网络抖动不会直接触发身份降级。
- 房管身份连续 3 次认证失败后，临时切换游客模式；5 分钟后自动重新尝试房管身份。
- 游客模式仍能接收和展示弹幕，但开启隐私保护的用户可能只有 `uid=0`，因此无法对这类用户执行真实禁言。
- 重新连接成功后，退避时间和登录失败计数会重置。

## 4. 下播暂停与开播恢复快照

~~~mermaid
stateDiagram-v2
    [*] --> Listening
    Listening --> Paused: PREPARING
    Paused --> Listening: LIVE
    Listening --> Listening: 普通弹幕 / 心跳 / 重连
~~~

### 下播（`PREPARING`）

1. 更新 `wsState.liveStatus=0`。
2. 结束当前场次统计、清空本场语境更新时间和 SC 豁免集合。
3. `pauseAllFeatures()` 通过 `featureStateNow()` 保存功能开关快照。
4. 将 `FEATURE_KEYS` 中的功能开关统一关闭，并把 `liveFlagsSnapshot`、`featuresPaused` 写入配置。
5. **WebSocket 监听不会停止**：`enableDanmuWatch` 不属于自动暂停快照，用于持续检测下一次开播。

### 开播（`LIVE`）

1. 更新 `wsState.liveStatus=1`，清空上一场 SC 豁免集合。
2. `resumeFeatures()` 将快照交给 `applyFeatureState()`，恢复下播前的开关。
3. 清除持久化快照并记录恢复日志。

### 暂停期间手动修改开关

用户在下播期间手动调整功能开关时，`POST /api/settings` 会同步更新 `liveFlagsSnapshot`。因此下一次开播恢复的是用户最新选择，而不是下播瞬间的旧值。

## 5. 手机页 SSE 与轮询兜底

~~~mermaid
sequenceDiagram
    participant P as 手机页 /mobile
    participant API as Express API
    participant SSE as /events/danmu
    participant M as danmuFeed

    P->>API: GET /api/danmu-recent?limit=200
    API->>M: 读取最近弹幕
    M-->>P: 首屏 items
    P->>SSE: 建立 EventSource
    SSE->>M: 先发送当前缓冲区
    M-->>P: 历史弹幕事件
    M-->>SSE: 新弹幕 pushFeed
    SSE-->>P: 实时事件
    Note over P,SSE: SSE 出错时切换轮询
    P->>API: GET /api/danmu-recent?limit=60（约 1.2 秒一次）
    API-->>P: 最近弹幕快照
    Note over P,SSE: 同时约 4 秒后尝试重新建立 SSE
~~~

手机页实现要点：

- 首屏先取 `/api/danmu-recent?limit=200`，避免刚打开时空白。
- 随后连接 `/events/danmu`，服务端先推送内存缓冲区，再持续广播新弹幕。
- SSE 连接失败时关闭旧 EventSource，启动约 1.2 秒一次的轮询；约 4 秒后重试 SSE。
- SSE 恢复后停止轮询。
- 客户端用时间、UID 和文本片段组成去重键，并限制页面最多保留 400 行。
- 手机页只消费服务端已有的弹幕数据，**不会创建第二条 B 站 WebSocket 连接**。

另有通用操作日志 SSE：`GET /events` 会先推送最近的操作日志，再持续发送 `pushLog()` 产生的新日志。

## 6. 主要 HTTP 接口

以下是当前代码中的主要接口分组；页面路由与业务 API 分开列出。

### 状态、配置和连接

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/health` | 返回 Cookie 健康状态、面板密码是否启用和进程运行时间 |
| POST | `/api/health/check` | 主动检查 Cookie 状态 |
| GET | `/api/danmu-watch` | 返回 WS 连接、直播状态、重连次数、最近弹幕和 AI 回复状态 |
| GET | `/api/settings` | 读取功能开关、房间、阶梯配置等 |
| POST | `/api/settings` | 更新开关、房间和阶梯配置 |
| POST | `/api/test/live` | 测试用模拟下播/开播，分别触发暂停/恢复 |
| POST | `/api/panel/password` | 设置或清除面板访问密码 |

### 弹幕、禁言和词库

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/danmu-recent` | 读取最近弹幕快照，供手机页首屏和轮询使用 |
| GET | `/events/danmu` | 弹幕 SSE 推送 |
| GET | `/events` | 操作日志 SSE 推送 |
| GET / POST | `/api/words` | 读取或修改广告/违规词库 |
| POST | `/api/words/test` | 测试文本命中情况 |
| GET / POST | `/api/attack-words` | 读取或修改护主词库 |
| GET / POST | `/api/boss-list` | 读取或修改老板 UID 名单 |
| GET / POST / DELETE | `/api/whitelist` | 读取、添加或删除白名单内容 |
| POST | `/api/ban` | 手动禁言指定 UID |
| POST | `/api/unban` | 解禁指定 UID |
| GET | `/api/bans` | 读取禁言记录/待解禁状态 |

### 存档、复盘、学习和 AI

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/archive/list` | 列出按天保存的弹幕存档 |
| GET | `/api/archive/:date` | 读取某一天的弹幕存档 |
| GET | `/api/reports` | 列出场次复盘报告 |
| GET | `/api/reports/:id` | 读取单份复盘报告 |
| POST | `/api/report/finalize` | 手动结束当前场次统计 |
| POST | `/api/reports/generate` | 生成复盘报告 |
| GET | `/api/learn` | 读取实时学习状态和本场语境 |
| POST | `/api/learn/run` | 手动触发实时学习 |
| POST | `/api/learn/ctx` | 刷新本场语境 |
| POST | `/api/learn/adopt` | 将学习建议加入词库 |
| POST | `/api/mine/scan`、`/api/mine/scan-texts`、`/api/mine/scan-dir` | 从存档或文本中扫描可疑广告 |
| POST | `/api/mine/apply` | 将扫描建议词加入词库 |
| GET | `/api/usage` | 读取 AI 用量统计 |
| POST | `/api/test-ai` | 只生成 AI 测试回复，不发送到直播间 |
| POST | `/v1/chat/completions`、`/chat/completions` | 兼容客户端调用的聊天代理入口 |

### 页面路由

| 路径 | 页面 |
|---|---|
| `/dashboard` | 监控面板 |
| `/danmu` | 桌面弹幕流 |
| `/mobile` | 手机弹幕镜像 |
| `/words` | 词库管理 |
| `/archive` | 弹幕存档 |
| `/reports` | 场次复盘 |

## 7. 本地开发与验证

### 语法和回归检查

~~~bash
npm ci
npm test
~~~

当前 `npm test` 包含：

- `node --check proxy-fix.js`
- 内嵌页面、共享手机注入脚本和 `words.html` 脚本语法检查
- 阶梯配置默认值、旧配置兼容和输入校验
- 日志轮转阈值与原位截断测试

### 无真实 B 站连接的演练

~~~bash
PROXY_DRY_RUN=1 DEBUG_DANMU=1 PORT=9980 node proxy-fix.js
~~~

可通过 `POST /debug/danmu` 注入测试弹幕，观察场控和弹幕流日志。演练模式用于本地流程检查，不等于真实房管身份、真实禁言或真实手机 HTTPS 验收。

## 8. 维护边界

- 不要把 `secrets.json`、`config.json`、`cert.pfx`、日志或运行时 JSON 提交到仓库。
- 修改内嵌页面脚本时必须运行 `npm test`；独立页面脚本也应纳入检查。
- 新增功能开关时，同步更新 `FEATURE_KEYS`、`featureStateNow()`、`applyFeatureState()` 和设置 API，避免下播暂停/开播恢复遗漏。
- `enableDanmuWatch` 是检测开播所依赖的监听开关，不应被下播自动暂停。
- 不要在手机页创建独立 B 站连接；复用服务端 WS 和 SSE/轮询接口。
