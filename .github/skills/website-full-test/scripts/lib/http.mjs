/**
 * 极简 HTTP 客户端：Cookie 罐 + 计时 + JSON/文本双读。
 * 只用 Node 18+ 全局 fetch；对 set-cookie 做了 getSetCookie 缺失时的兼容解析。
 */
function splitSetCookie(raw = '') {
  // Expires 里含逗号，只在"逗号后跟 name="处切分
  return String(raw)
    .split(/,(?=\s*[^;,=\s]+=)/g)
    .map((s) => s.trim())
    .filter(Boolean);
}

export class Jar {
  constructor(init) {
    this.cookies = new Map(init ?? []);
    this.token = null; // Bearer/JWT 等令牌会话
    this.tokenHeader = 'authorization';
    this.tokenPrefix = 'Bearer ';
  }

  setToken(token, { header = 'authorization', prefix = 'Bearer ' } = {}) {
    this.token = token || null;
    this.tokenHeader = header;
    this.tokenPrefix = prefix;
    return this;
  }

  /** 供 req() 自动附加鉴权头；令牌优先于 Cookie（两种会话可并存）。 */
  authHeader() {
    if (!this.token) return {};
    return { [this.tokenHeader]: this.token.startsWith(this.tokenPrefix) ? this.token : `${this.tokenPrefix}${this.token}` };
  }

  absorb(res) {
    const h = res.headers;
    const list = typeof h.getSetCookie === 'function' ? h.getSetCookie() : splitSetCookie(h.get('set-cookie') ?? '');
    for (const raw of list) {
      const [pair] = raw.split(';');
      const idx = pair.indexOf('=');
      if (idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (!name) continue;
      if (value === '' || /max-age=0/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return this;
  }

  header() {
    if (!this.cookies.size) return undefined;
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  get(name) {
    return this.cookies.get(name);
  }

  clear() {
    this.cookies.clear();
    this.token = null;
  }

  clone() {
    const j = new Jar(this.cookies);
    j.token = this.token;
    j.tokenHeader = this.tokenHeader;
    j.tokenPrefix = this.tokenPrefix;
    return j;
  }
}

export async function req(url, opts = {}) {
  const { method = 'GET', body, jar, headers = {}, redirect = 'manual', timeout = 20000, signal } = opts;

  const h = { 'user-agent': 'site-qa/1.0 (+full-test skill)', ...headers };
  let payload = body;
  const isRaw = typeof body === 'string' || body instanceof FormData || Buffer.isBuffer(body) || body instanceof Uint8Array || body === undefined;
  if (!isRaw) {
    payload = JSON.stringify(body);
    if (!h['content-type']) h['content-type'] = 'application/json';
  }
  const cookie = jar?.header();
  if (cookie) h.cookie = cookie;
  const auth = jar?.authHeader?.() ?? {};
  for (const [k, v] of Object.entries(auth)) {
    if (!Object.keys(h).some((key) => key.toLowerCase() === k.toLowerCase())) h[k] = v;
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error('timeout')), timeout);
  if (signal) signal.addEventListener('abort', () => ac.abort(signal.reason), { once: true });

  const started = performance.now();
  let res;
  let text = '';
  let error = null;
  try {
    res = await fetch(url, { method, headers: h, body: payload, redirect, signal: ac.signal });
    text = await res.text();
    jar?.absorb(res);
  } catch (e) {
    error = e;
  } finally {
    clearTimeout(timer);
  }
  const ms = performance.now() - started;
  if (error || !res) {
    return { url, status: 0, ok: false, ms, error: String(error?.message ?? 'request failed'), headers: new Headers(), text: '', json: null, location: null, setCookie: [] };
  }
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return {
    url,
    status: res.status,
    ok: res.ok,
    ms,
    headers: res.headers,
    location: res.headers.get('location'),
    text,
    json,
    setCookie: typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : splitSetCookie(res.headers.get('set-cookie') ?? ''),
  };
}

/** 登录是否真的成功：不能只看 HTTP 200（很多站点用业务码，例如 {code:1001}）。 */
export function loginLooksOk(res) {
  if (!(res.status > 0 && res.status < 400)) return false;
  const cookies = res.setCookie?.length ?? 0;
  const j = res.json;
  if (j && typeof j === 'object') {
    const code = j.code ?? j.errcode ?? j.status;
    if (code !== undefined && ![0, 200, '0', '200'].includes(code)) return false;
    if (j.success === false || j.ok === false) return false;
    return true;
  }
  return cookies > 0;
}

/**
 * 登录（接口层）：先按 email/password，失败再退化为 username / account 字段名。
 * 每次尝试用独立 Cookie 罐，避免失败尝试污染会话。
 */
const TOKEN_PATHS = [
  'data.access_token',
  'access_token',
  'data.token',
  'token',
  'data.accessToken',
  'accessToken',
  'data.jwt',
  'jwt',
  'data.tokens.access_token',
];

/** 按 "a.b.c" 路径取令牌；缺失返回 undefined。 */
export function pickToken(json, paths = TOKEN_PATHS) {
  for (const p of paths) {
    let cur = json;
    for (const key of String(p).split('.')) {
      if (cur == null) break;
      cur = cur[key];
    }
    if (typeof cur === 'string' && cur.length >= 8) return cur;
  }
  return undefined;
}

/**
 * 登录（接口层）。
 * auth 可传 cfg.auth（含 emailField/usernameField/passwordField/tokenPath/tokenHeader/tokenPrefix）。
 * 先按配置字段名提交，失败再退化尝试 username 字段；成功后若响应含令牌则写入 jar，
 * 之后所有 req(jar) 自动带 Authorization 头（Bearer 站点无需手工拼头）。
 */
export async function loginHttp(baseUrl, account, auth = {}) {
  const {
    path: pathOpt,
    loginApi,
    loginPath,
    emailField = 'email',
    usernameField = 'username',
    passwordField = 'password',
    tokenPath = TOKEN_PATHS,
    tokenHeader = 'authorization',
    tokenPrefix = 'Bearer ',
    extra = {},
  } = auth;
  // 显式 path 优先；否则用接口登录地址（loginApi），再退化为页面登录路径
  const path = pathOpt ?? loginApi ?? loginPath ?? '/api/auth/login';
  const accountId = account.email ?? account.username;

  const attempt = async (fields) => {
    const jar = new Jar();
    const body = { ...fields, [passwordField]: account.password, ...extra };
    const r = await req(join(baseUrl, path), { method: 'POST', body, jar, timeout: 15000 });
    const token = pickToken(r.json, Array.isArray(tokenPath) ? tokenPath : [tokenPath]);
    if (token) jar.setToken(token, { header: tokenHeader, prefix: tokenPrefix });
    return { jar, res: r, ok: r.ok, status: r.status, token };
  };

  const first = await attempt({ [emailField]: accountId });
  const firstOk = first.status < 400 && (loginLooksOk(first.res) || Boolean(first.token));
  if (firstOk && (first.token || first.res.setCookie?.length)) return first;

  const second = await attempt({ [usernameField]: accountId });
  const secondOk = second.status < 400 && (loginLooksOk(second.res) || Boolean(second.token));
  if (secondOk && (second.token || second.res.setCookie?.length)) return second;
  if (second.status < 400 && !firstOk) return second;
  return first;
}

export function join(base, p = '/') {
  if (!p) return base;
  if (/^https?:\/\//i.test(p)) return p;
  return `${base.replace(/\/+$/, '')}${p.startsWith('/') ? p : `/${p}`}`;
}

/** 响应头快照（小写键）。 */
export function headerMap(res) {
  const out = {};
  for (const [k, v] of res.headers.entries()) out[k.toLowerCase()] = v;
  return out;
}

/** 从 HTML 抽标题与可见文本长度，不引入解析库。 */
export function htmlMeta(html = '') {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '';
  const body = String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  return { title, textLen: body.length, text: body.slice(0, 400) };
}

/** 从 HTML 抽同源链接。 */
export function extractLinks(html = '', baseUrl = '') {
  const out = new Set();
  const re = /<a\b[^>]*href\s*=\s*["']([^"'#][^"']*)["']/gi;
  let m;
  while ((m = re.exec(String(html)))) {
    const raw = m[1].trim();
    if (!raw || /^(mailto|tel|javascript):/i.test(raw)) continue;
    try {
      const u = new URL(raw, baseUrl);
      if (u.origin !== new URL(baseUrl).origin) continue;
      out.add(u.pathname + u.search);
    } catch {}
  }
  return [...out];
}