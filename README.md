# Campus Forum (开源校园社区全栈平台)

一套面向校园场景的全栈社交与工具平台，基于 **Next.js (TypeScript) + Tailwind CSS + SQLite (WAL)** 构建，包含动态信息流、匿名墙、社团系统、**端到端加密（E2EE）私信**、多维反刷号与抗 CC 安全防线、AI 助手集成，以及三个可选独立微服务模块。

> 本开源仓库已做完整脱敏处理：不含任何真实数据库、用户上传媒体、私钥/签名证书、线上 IP、真实域名或真实人员信息，开箱通过环境变量配置运行。

## 核心特性

- **校园社交与内容流**：发帖、图文/视频上传与流式压缩、评论嵌套回复、点赞/转发/收藏、热门趋势、全站搜索、匿名表白墙与分级审核队列。
- **端到端加密（E2EE）私信与群聊**：基于 WebCrypto ECDH P-256 + AES-GCM 的端到端加密消息，支持免 PIN 自动密钥托管（AES-256-GCM 独立主密钥加密）、密钥防伪指纹校验、弱网自动超时与事务级幂等重试、群聊密钥轮换与正在输入状态。
- **社团广场与管理后台**：独立社团主页、招新审批、公告管理、问答互动与分权子管理员审计日志。
- **多层安全与防滥用体系**：
  - 服务端签发 HMAC + IP 绑定 + SHA-256 工作量证明（PoW）+ 最短停留时长 + 单次消费防重放注册门禁（内置 Cloudflare Turnstile 可选叠加）。
  - 持久化 IP/设备封禁、HttpOnly HMAC 设备令牌、单 IP 多窗口注册限额与全站全局注册熔断（fail-closed）。
  - 异步 `crypto.scrypt` 密码哈希与异步 `ffmpeg` 并发信号量池，避免阻塞单进程 Node 事件循环。
  - 跨登录接口共享纯 IP 撞库喷洒防护、单用户 24 小时上传配额、手机号防探测限流与 AI 额度分级防盗刷。
- **可选微服务（`services/`）**：
  - `services/jw-webvpn`：带配额计量的 Wisp / Scramjet Web 代理网关与 SSRF 防护。
  - `services/jw-vpn-quota`：客户端流量账本、节流与节点配置签发服务（内置 `nodes-template.example.yaml` 模板）。
  - `services/douyin-streak`：基于 FastAPI + Playwright 的定时任务与加密状态隔离微服务。

## 目录结构

```text
.
├── src/                      # Next.js 校园论坛主应用（Pages Router + API + E2EE + 安全中间件）
├── public/                   # 静态资源、字体与通用占位品牌素材
├── services/
│   ├── jw-webvpn/            # 可选：计量 Web 代理网关服务
│   ├── jw-vpn-quota/         # 可选：流量配额与配置签发服务
│   └── douyin-streak/        # 可选：Python/FastAPI 定时助手服务
├── ecosystem.config.js       # PM2 单实例生产部署示例配置
├── .env.example              # 环境变量配置模板
└── LICENSE                   # MIT License
```

## 快速开始

### 1. 环境要求
- Node.js `>= 18`（推荐 Node 20 LTS）
- `ffmpeg`（可选，用于上传图片/视频服务端压缩）
- Python `>= 3.10`（仅在运行 `services/douyin-streak` 时需要）

### 2. 安装与配置
```bash
npm install
cp .env.example .env.local
```

编辑 `.env.local`，至少填入强随机密钥：
- `JWT_SECRET`
- `E2EE_AUTO_VAULT_KEY`
- `DEVICE_HMAC_SECRET`
- `PHONE_HASH_KEY`（64 位十六进制）
- `PHONE_ENC_KEY`（64 位十六进制）
- `INITIAL_ADMIN_PASSWORD`（仅空库首次初始化超级管理员使用）

### 3. 启动开发或生产构建
```bash
# 本地开发
npm run dev

# 生产构建与启动
npm run build
npm start
```

> 生产环境建议配合 Nginx 反向代理启用 HTTPS、`worker_rlimit_nofile 65535`、`limit_req`/`limit_conn` 与 `fail2ban`，并在前端接入 Cloudflare Turnstile 或 CDN/WAF。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源（前端初始骨架衍生自 `ccrsxx/twitter-clone`）。
