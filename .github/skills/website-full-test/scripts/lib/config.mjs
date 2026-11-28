/**
 * 配置加载、校验与规范化。
 * 只依赖 Node 18+ 内置模块；不引入任何框架。
 */
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SKILL_VERSION = '1.2.0';

export const DEFAULT_VIEWPORTS = [
  { name: 'desktop-1920', width: 1920, height: 1080 },
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'laptop-1366', width: 1366, height: 768 },
  { name: 'tablet-768', width: 768, height: 1024, isMobile: true, hasTouch: true },
  { name: 'mobile-390', width: 390, height: 844, isMobile: true, hasTouch: true },
];

export const DEFAULTS = {
  site: { name: 'site-under-test', baseUrl: '', apiBaseUrl: '' },
  // 不写 env 时按生产处理：强度自动锁 readonly（SKILL.md §0 的约定）
  env: 'production',
  intensity: 'standard',
  // 生产环境做非只读测试需要显式打开；否则自动降级为 readonly
  allowProductionWrite: false,
  accounts: {},
  auth: {
    loginPath: '/login',
    emailSelector: 'input[type="email"], input[name="email"]',
    passwordSelector: 'input[type="password"]',
    submitSelector: 'form',
    successPathPrefix: '/',
    loginApi: '',
    logoutPath: '/logout',
    logoutMethod: 'GET',
    protectedPath: '',
    mePath: '',
    // 接口登录字段名与令牌位置（Bearer/JWT 站点必填）
    emailField: 'email',
    usernameField: 'username',
    passwordField: 'password',
    tokenPath: ['data.access_token', 'access_token', 'data.token', 'token', 'data.accessToken', 'accessToken'],
    tokenHeader: 'authorization',
    tokenPrefix: 'Bearer ',
  },
  checks: { pages: [], forms: [], dialogs: [], uploads: [], api: [], links: { limit: 40 } },
  viewports: DEFAULT_VIEWPORTS,
  engines: ['chromium', 'msedge', 'chrome', 'firefox'],
  perf: { rounds: 10, concurrency: [10, 50, 100], timeoutMs: 20000, warmup: 2 },
  tracking: { patterns: [], events: [] },
  security: { payloads: 'standard', targets: [], rateLimit: null },
  design: { grid: 0, tokens: {} },
  page: { waitUntil: 'load', settleMs: 400, idleTimeoutMs: 3000 },
  outDir: '.',
  report: { defaultLang: 'zh' },
};

/** 读取 qa.config.mjs（缺失时报错；自检时才允许 QA_ALLOW_DEFAULT=1）。 */
export async function loadConfig(dir = process.cwd()) {
  const file = path.join(dir, 'qa.config.mjs');
  let user = {};
  if (existsSync(file)) {
    const mod = await import(pathToFileURL(file).href + `?v=${Date.now()}`);
    user = mod.default ?? {};
  } else if (process.env.QA_ALLOW_DEFAULT !== '1') {
    throw new Error(
      `缺少 ${file}。复制 scripts/qa.config.example.mjs 为 qa.config.mjs 并填写被测地址与账号（可先跑 node doctor.mjs 检查）。`,
    );
  }
  return normalize(user, dir);
}

export function normalize(user = {}, dir = process.cwd()) {
  const cfg = {
    ...DEFAULTS,
    ...user,
    site: { ...DEFAULTS.site, ...(user.site ?? {}) },
    auth: { ...DEFAULTS.auth, ...(user.auth ?? {}) },
    checks: { ...DEFAULTS.checks, ...(user.checks ?? {}) },
    perf: { ...DEFAULTS.perf, ...(user.perf ?? {}) },
    tracking: { ...DEFAULTS.tracking, ...(user.tracking ?? {}) },
    security: { ...DEFAULTS.security, ...(user.security ?? {}) },
    design: { ...DEFAULTS.design, ...(user.design ?? {}) },
    page: { ...DEFAULTS.page, ...(user.page ?? {}) },
  };
  if (!cfg.site.baseUrl) throw new Error('site.baseUrl 不能为空');

  cfg.site.baseUrl = String(cfg.site.baseUrl).replace(/\/+$/, '');
  cfg.site.apiBaseUrl = (cfg.site.apiBaseUrl || '').replace(/\/+$/, '');
  cfg.viewports = (user.viewports?.length ? user.viewports : DEFAULT_VIEWPORTS).map((v, i) => ({
    name: v.name ?? `vp-${i}`,
    width: Number(v.width),
    height: Number(v.height),
    isMobile: Boolean(v.isMobile),
    hasTouch: Boolean(v.hasTouch),
    deviceScaleFactor: v.deviceScaleFactor ?? 1,
  }));

  // 强度闸门：生产环境默认只读，必须显式 allowProductionWrite 才放开
  const requested = ['readonly', 'standard', 'maximum'].includes(cfg.intensity) ? cfg.intensity : 'standard';
  const production = cfg.env === 'production';
  const downgraded = production && requested !== 'readonly' && !cfg.allowProductionWrite;
  cfg.requestedIntensity = requested;
  cfg.intensity = downgraded ? 'readonly' : requested;
  cfg.intensityDowngraded = downgraded;

  const root = path.resolve(dir, cfg.outDir || '.');
  cfg.paths = { root, cases: path.join(root, 'cases'), shots: path.join(root, 'shots') };
  mkdirSync(cfg.paths.cases, { recursive: true });
  mkdirSync(cfg.paths.shots, { recursive: true });

  cfg.url = (p = '/') => joinUrl(cfg.site.baseUrl, p);
  cfg.api = (p = '/') => joinUrl(cfg.site.apiBaseUrl || cfg.site.baseUrl, p);
  cfg.isProduction = production;
  cfg.skillVersion = SKILL_VERSION;

  validate(cfg);
  return cfg;
}

function validate(cfg) {
  const errs = [];
  for (const key of ['baseUrl', 'apiBaseUrl']) {
    const v = cfg.site[key];
    if (!v) continue;
    try {
      const u = new URL(v);
      if (!/^https?:$/.test(u.protocol)) errs.push(`site.${key} 必须是 http/https：${v}`);
    } catch {
      errs.push(`site.${key} 不是合法 URL：${v}`);
    }
  }
  for (const [k, v] of Object.entries(cfg.accounts ?? {})) {
    if (!v || typeof v !== 'object') errs.push(`accounts.${k} 必须是对象`);
    else if (!v.email && !v.username) errs.push(`accounts.${k} 缺少 email/username`);
    else if (!v.password) errs.push(`accounts.${k} 缺少 password`);
  }
  for (const p of cfg.checks.pages ?? []) {
    if (typeof p?.path !== 'string' || !p.path.startsWith('/')) errs.push(`checks.pages 的 path 必须以 / 开头：${JSON.stringify(p)}`);
  }
  for (const a of cfg.checks.api ?? []) {
    if (typeof a?.path !== 'string') errs.push(`checks.api 缺少 path：${JSON.stringify(a)}`);
  }
  if (!cfg.engines?.length) errs.push('engines 不能为空');
  if (!cfg.viewports.length) errs.push('viewports 不能为空');
  if (errs.length) throw new Error(`配置校验失败：\n- ${errs.join('\n- ')}`);
}

export function joinUrl(base, p) {
  if (!p) return base;
  if (/^https?:\/\//i.test(p)) return p;
  return `${base.replace(/\/+$/, '')}${p.startsWith('/') ? p : `/${p}`}`;
}

/** 账号列表：[{ key, role, email, password }] */
export function accountList(cfg) {
  return Object.entries(cfg.accounts ?? {})
    .map(([key, v]) => ({ key, role: v.role ?? key, email: v.email ?? v.username, password: v.password }))
    .filter((a) => a.email && a.password);
}

export function accountByRole(cfg, role) {
  return accountList(cfg).find((a) => a.role === role) ?? null;
}

/** 是否允许发送攻击载荷（L2+）。 */
export function allowsProbes(cfg) {
  return cfg.intensity === 'standard' || cfg.intensity === 'maximum';
}

/** 是否允许写数据（提交/上传/重复提交）：L2+ 且非生产，或显式允许生产写入。 */
export function allowsWrite(cfg) {
  if (!allowsProbes(cfg)) return false;
  return !cfg.isProduction || Boolean(cfg.allowProductionWrite);
}