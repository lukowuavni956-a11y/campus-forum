// ecosystem.config.js
// 生产环境 PM2 进程守护配置文件
module.exports = {
  apps: [
    {
      name: 'xcampus',
      // 直接执行 Next.js 二进制，绕开 npm CLI 包装层，节约 30MB 内存并精准监控真实 Node 进程
      script: './node_modules/next/dist/bin/next',
      args: 'start -H 127.0.0.1 -p 3000',
      cwd: '/opt/campus-forum',

      // 单实例 fork 模式，禁止多 worker 避免内存翻倍与 SQLite 锁竞争
      instances: 1,
      exec_mode: 'fork',

      // Node.js 运行时参数：挂载 polyfill 并严格限制老生代堆上限为 256MB
      node_args: '-r ./polyfill.js --max-old-space-size=256',

      // 生产环境变量（严禁在此文件写入任何真实密钥或密码；敏感密钥统一由 0600 权限的 .env.local / .env.production 注入）
      // 线上 .env.local 全部必需与可选环境变量键名清单：
      //   - JWT_SECRET                 [必需] 会话 JWT HMAC-SHA256 密钥（生产环境 >= 32 字符随机强密钥）
      //   - E2EE_AUTO_VAULT_KEY        [必需] 免 PIN 私钥自动托管加密主密钥（与 JWT_SECRET 独立，生产环境 >= 32 字符）
      //   - E2EE_AUTO_VAULT_LEGACY_KEY [迁移期可选] 存量 3 段密文解密旧密钥（支持逗号分隔，全量迁至 v2. 后即刻移除）
      //   - DEVICE_HMAC_SECRET         [必需] 设备令牌 xc_dtoken 独立签名密钥（生产环境 >= 32 字符）
      //   - SPUG_SMS_URL               [必需] 短信验证码上游 Webhook 地址（严禁硬编码于配置）
      //   - PHONE_HASH_KEY             [必需] 手机号单向 HMAC/哈希密钥（64 位 hex，用于去重与防撞库）
      //   - PHONE_ENC_KEY              [必需] 手机号对称加密密钥（64 位 hex，AES-256-GCM 加密存储）
      //   - UPSTREAM_AI_API_KEY        [必需] Gemini 系列上游 AI 服务密钥（严禁与 INTERNAL_GATEWAY_KEYS 混用）
      //   - DEEPSEEK_AI_API_KEY        [必需] DeepSeek 系列上游 AI 服务密钥（严禁与网关密钥混用）
      //   - INTERNAL_GATEWAY_KEYS      [必需] /api/study/* 内部网关鉴权密钥列表（逗号分隔，仅限受信任内网服务使用）
      //   - TRUSTED_PROXY_IPS          [按需] 额外受信任反向代理 IP/CIDR（逗号分隔；默认仅信任 127.0.0.1 与 ::1）
      //   - TRUST_CF_CONNECTING_IP     [按需] 仅当上游代理保证覆写/剥离客户端自带头时设为 'true'
      //   - INITIAL_ADMIN_PASSWORD     [初始化可选] 仅空库首次创建超管账号时读取（>= 8 位且非弱口令），绝不覆盖已有密码
      //   - FORCE_SECURE_COOKIE        [按需] 设为 'true' 时强制开启 Cookie Secure 属性（生产环境默认已开启）
      //   - ALLOW_INSECURE_COOKIE      [仅限本地 HTTP 测试] 设为 'true' 时关闭 Cookie Secure 属性
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        DATABASE_PATH: '/opt/campus-forum/data/campus.db',
        SQLITE_CACHE_SIZE_KB: '8000'
      },

      // 核心硬性指标：常驻内存超过 320MB 时自动平滑重启，杜绝触碰 350MB 上限
      max_memory_restart: '320M',

      // 重启抗抖动与自愈策略
      restart_delay: 3000,
      max_restarts: 10,
      min_uptime: '10s',
      listen_timeout: 10000,
      kill_timeout: 4000,

      // 日志管理
      output: './logs/pm2-out.log',
      error: './logs/pm2-error.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      merge_logs: true,
      autorestart: true
    }
  ]
};
