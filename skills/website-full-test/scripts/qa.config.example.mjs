/**
 * 站点配置模板：复制为 qa.config.mjs，按侦察结果填写。
 * 只填被测站点需要的最小集；其余走 lib/config.mjs 的默认值。
 */
export default {
  site: {
    name: '被测站',
    baseUrl: 'http://localhost:3001',   // 必填，不带结尾斜杠
    apiBaseUrl: '',                      // 前后端分离时填；同源留空
  },

  env: 'production',     // production | staging | local。默认按生产处理：强度自动锁 readonly，除非显式 allowProductionWrite: true
  intensity: 'standard', // readonly | standard | maximum

  // 至少 2 个角色；没账号就留空（只测游客态，报告标注覆盖缺口）
  accounts: {
    user:  { role: 'user',  email: 'demo@example.com',  password: '请填写' },
    admin: { role: 'admin', email: 'admin@example.com', password: '请填写' },
  },

  auth: {
    loginPath: '/login',
    emailSelector: 'input[type="email"], input[name="email"]',
    passwordSelector: 'input[type="password"]',
    submitSelector: 'form',
    successPathPrefix: '/',
    loginApi: '/api/auth/login',   // 接口层登录；没有就留空
    logoutPath: '/logout',
    protectedPath: '/dashboard',   // 未登录访问应跳登录
    mePath: '/api/me',             // 可选：用于验证会话有效性
  },

  // 侦察后回填。pages 用于功能/性能/兼容；forms 用于表单；api 用于接口与权限矩阵
  checks: {
    pages: [
      { path: '/', expectText: '' },
    ],
    forms: [
      // { path: '/contact', selector: 'form#contact', required: ['email', 'message'] },
    ],
        // 原生弹窗：必须给 clickText（避免误点删除/提交类按钮），action 默认 dismiss
    dialogs: [
      // { path: '/items', clickText: '删除', action: 'dismiss', severity: 'P2' },
      // { path: '/items', clickText: '确认', action: 'accept' },
    ],
    // 文件上传：会落盘，需要 L2+ 且（非生产 或 allowProductionWrite: true）
    uploads: [
      // { path: '/profile', selector: 'input[type="file"]', submitText: '上传' },
    ],
    api: [
      // { method: 'GET', path: '/api/health', expect: 200 },
      // { method: 'GET', path: '/api/admin/users', role: 'user', expect: 403 },
    ],
    links: { limit: 40 },
  },

  security: {
    // 注入目标：search 类参数、排序字段、分页参数
    targets: [
      // { method: 'GET', path: '/api/search', field: 'q' },
      // { method: 'GET', path: '/api/items', field: 'sort' },
    ],
    // 限流观察（L2+ 才会执行）
    rateLimit: {
      // method: 'POST', path: '/api/auth/login',
      // body: { email: 'nobody@example.com', password: 'bad' }, times: 15,
    },
  },

  viewports: [
    { name: 'desktop-1920', width: 1920, height: 1080 },
    { name: 'desktop-1440', width: 1440, height: 900 },
    { name: 'laptop-1366', width: 1366, height: 768 },
    { name: 'tablet-768', width: 768, height: 1024, isMobile: true, hasTouch: true },
    { name: 'mobile-390', width: 390, height: 844, isMobile: true, hasTouch: true },
  ],

  engines: ['chromium', 'msedge', 'chrome', 'firefox'],

  perf: { rounds: 5, concurrency: [10, 50, 100], timeoutMs: 15000, warmup: 2 },

  tracking: {
    patterns: ['/collect', '/api/events', '/gtag', 'google-analytics'],
    events: ['page_view'],
  },

  design: {
    // 有设计令牌就填，40-ui 会做精确比对；没有则只做 WCAG 与站内一致性
    // grid：设计稿的间距基数，填了才按网格判违规，不填只记录分布
    grid: 0,
    tokens: {
      // primary: '#1677ff',
      // fontFamily: 'PingFang SC',
      // baseFontSize: '14px',
    },
  },

  outDir: '.',
};
