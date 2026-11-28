/**
 * 20 接口：返回码、权限矩阵、参数校验、注入、敏感信息、限流。
 * 纯 HTTP，不依赖浏览器。
 */
import { main } from '../lib/suite.mjs';
import { accountList } from '../lib/config.mjs';
import { req, headerMap, loginHttp, join } from '../lib/http.mjs';
import { envelopeShape, envelopeConsistency } from '../lib/site.mjs';

const SQL_ERRORS = /(SQL syntax|syntax error at or near|You have an error in your SQL|PrismaClient|SequelizeDatabaseError|SQLSTATE|ORA-\d{5}|unclosed quotation)/i;
const STACK_HINTS = /(at\s+[\w$]+\s+\(.*:\d+:\d+\)|\/node_modules\/|\.ts:\d+:\d+|Traceback \(most recent call last\)|java\.lang\.)/i;
const XSS_MARK = 'qa-xss-probe-7f3a';

await main('20-api', '接口与权限', async ({ cfg, rep }) => {
  const accounts = accountList(cfg);
  const jars = new Map();
  for (const acc of accounts) {
    if (!cfg.auth.loginApi) break;
    const { jar, status } = await loginHttp(cfg.site.apiBaseUrl || cfg.site.baseUrl, acc, cfg.auth);
    if (status >= 400) rep.fail(`接口登录 ${acc.role}`, `HTTP ${status}`, { severity: 'P1' });
    else jars.set(acc.role, jar);
  }

  // ---------- 响应头 ----------
  const home = await req(cfg.url('/'), { redirect: 'follow' });
  const h = headerMap(home);
  const checks = [
    ['nosniff', /nosniff/i.test(h['x-content-type-options'] ?? ''), h['x-content-type-options']],
    ['frame 保护', /deny|sameorigin/i.test(h['x-frame-options'] ?? '') || /frame-ancestors/i.test(h['content-security-policy'] ?? ''), h['x-frame-options'] ?? h['content-security-policy']],
    ['referrer 策略', Boolean(h['referrer-policy']), h['referrer-policy']],
    ['无 X-Powered-By', !h['x-powered-by'], h['x-powered-by'] ?? '(无)'],
    ['CORS 非通配', !(h['access-control-allow-origin'] === '*'), h['access-control-allow-origin'] ?? '(无)'],
  ];
  for (const [name, okValue, actual] of checks) {
    rep.check(`响应头：${name}`, okValue, actual ?? '(缺失)', { severity: 'P2', tag: 'security' });
  }

  // ---------- CORS：是否反射任意 Origin 并允许凭证 ----------
  const corsOrigin = `http://qa-cors-${Math.random().toString(36).slice(2, 8)}.example`;
  const corsTarget = cfg.auth.loginApi || (cfg.checks.api?.[0]?.path) || '/api/me';
  const pre = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, corsTarget), {
    method: 'OPTIONS',
    headers: {
      origin: corsOrigin,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type,authorization',
    },
    redirect: 'manual',
  });
  const ph = headerMap(pre);
  const acao = ph['access-control-allow-origin'] ?? '';
  const acac = ph['access-control-allow-credentials'] ?? '';
  const reflected = acao.toLowerCase() === corsOrigin.toLowerCase() || acao === '*';
  rep.check('CORS 不反射任意 Origin', !(reflected && acac === 'true'), `Origin=${corsOrigin} → ACAO=${acao || '(无)'} ACAC=${acac || '(无)'}`, {
    severity: 'P2',
    tag: 'security',
    evidence: reflected && acac === 'true'
      ? '任意站点可带凭证读取响应；当前若为 Bearer 鉴权暂不可直接利用，一旦改为 Cookie 会话即为账户接管级'
      : '',
  });

  // ---------- Cookie 属性 ----------
  if (cfg.auth.loginApi && accounts.length) {
    const { res } = await loginHttp(cfg.site.apiBaseUrl || cfg.site.baseUrl, accounts[0], cfg.auth);
    const setCookies = res.setCookie ?? [];
    if (!setCookies.length) {
      rep.ok('会话载体', '登录未下发 Set-Cookie（Bearer/Token 模式，浏览器端多存 localStorage）');
    } else {
      const flags = setCookies.map((c) => ({
        name: c.split(';')[0].split('=')[0],
        httpOnly: /HttpOnly/i.test(c),
        secure: /Secure/i.test(c),
        sameSite: /SameSite=(\w+)/i.exec(c)?.[1] ?? '未设置',
      }));
      rep.ok('Cookie 属性', JSON.stringify(flags));
      const weak = flags.filter((f) => !f.httpOnly || f.sameSite === '未设置');
      rep.check('Cookie 安全属性完整', weak.length === 0, weak.map((w) => `${w.name}: httpOnly=${w.httpOnly} sameSite=${w.sameSite}`).join('; '), { severity: 'P2', tag: 'security' });
    }
  }

  // ---------- 接口用例矩阵 ----------
  const cases = (cfg.checks.api ?? []).slice(0, 80);
  for (const c of cases) {
    const url = join(cfg.site.apiBaseUrl || cfg.site.baseUrl, c.path);
    const jar = c.role ? jars.get(c.role) : undefined;
    const r = await req(url, { method: c.method ?? 'GET', body: c.body, jar, redirect: 'manual', timeout: cfg.perf.timeoutMs ?? 15000 });
    const expect = c.expectOneOf ?? [c.expect ?? 200];
    const okStatus = expect.includes(r.status);
    rep.check(`${c.method ?? 'GET'} ${c.path} [${c.role ?? 'anon'}]`, okStatus, `HTTP ${r.status}（期望 ${expect.join('/')}）`, {
      severity: c.severity ?? 'P1',
      evidence: `${Math.round(r.ms)}ms ${r.text.slice(0, 160)}`,
    });

    if (r.status >= 500) {
      const leak = STACK_HINTS.test(r.text) || SQL_ERRORS.test(r.text);
      rep.check(`500 不泄露内部信息 ${c.path}`, !leak, leak ? r.text.slice(0, 300) : '无堆栈特征', { severity: 'P1', tag: 'security' });
    }
  }

  // ---------- 未登录访问受保护接口 ----------
  const unauthStatuses = [];
  for (const c of cases.filter((x) => x.role)) {
    const r = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, c.path), { method: c.method ?? 'GET', body: c.body, redirect: 'manual' });
    const guarded = [401, 403, 302, 307].includes(r.status);
    unauthStatuses.push(r.status);
    rep.check(`未登录拦截 ${c.method ?? 'GET'} ${c.path}`, guarded, `HTTP ${r.status}`, { severity: 'P1', tag: 'authz' });
  }
  if (unauthStatuses.length) {
    const only403 = unauthStatuses.every((s) => s === 403);
    rep.ok('未登录响应语义', only403
      ? '全部 403（标准应为 401）：前端若据此提示"无权限"而非"请登录"，未登录用户会被误导'
      : `状态码 ${[...new Set(unauthStatuses)].join('/')}`, { tag: 'authz' });
  }

  // ---------- 垂直越权：低权角色访问高权用例 ----------
  if (jars.size >= 2) {
    const adminRe = /admin|super|owner|manager/i;
    // 优先挑"管理类路径 + 高权角色"的用例；/auth/me 这类人人可访问的接口不能当越权对照
    const privileged = cases.find((c) => c.role && adminRe.test(c.role) && adminRe.test(c.path))
      ?? cases.find((c) => c.role && adminRe.test(c.role));
    const low = accounts.find((a) => !adminRe.test(a.role));
    if (privileged && low && jars.get(low.role)) {
      const r = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, privileged.path), { method: privileged.method ?? 'GET', jar: jars.get(low.role), redirect: 'manual' });
      const blocked = [401, 403].includes(r.status);
      rep.check(`垂直越权拦截 ${privileged.path}`, blocked, `${low.role} 访问（需 ${privileged.role}）返回 HTTP ${r.status}${r.status === 404 ? '（404 说明接口不存在或隐藏，不能据此认定拦截生效）' : ''}`, { severity: 'P0', tag: 'authz' });
    } else {
      rep.skip('垂直越权用例', '配置里没有声明 admin 类角色的接口用例');
    }
  }

  // ---------- 注入（L2+；L1 只读强度跳过） ----------
  const targets = (cfg.security.targets ?? []).slice(0, 6);
  const payloads = cfg.security.payloads === 'extended'
    ? [`' OR '1'='1`, `' OR 1=1--`, `1' AND SLEEP(3)--`, `<script>alert(1)</script>`, `"> <img src=x onerror=alert(1)>`, `../../etc/passwd`, `{{7*7}}`, `${XSS_MARK}<script>alert(1)</script>`]
    : [`' OR '1'='1`, `1' OR '1'='1'--`, `<script>alert(1)</script>`, `${XSS_MARK}<svg onload=alert(1)>`];
  const probeJar = jars.get(accounts[0]?.role) ?? [...jars.values()][0];

  if (cfg.intensity === 'readonly') {
    rep.skip('SQLi/XSS 注入载荷', 'L1 只读强度不发送攻击载荷（生产环境默认如此）');
  } else if (!targets.length) {
    rep.skip('SQLi/XSS 注入载荷', '未配置 security.targets');
  } else {
    for (const t of targets) {
      for (const payload of payloads) {
        const url = new URL(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, t.path));
        if (t.method === 'POST' || t.body) {
          const body = { ...(t.body ?? {}), [t.field]: payload };
          const r = await req(url.toString(), { method: 'POST', body, jar: probeJar, timeout: 20000 });
          judge(r, payload);
        } else {
          url.searchParams.set(t.field, payload);
          const r = await req(url.toString(), { jar: probeJar, timeout: 20000 });
          judge(r, payload);
        }
      }
    }
  }

  function judge(r, payload) {
    const reflected = payload.length > 8 && r.text.includes(payload);
    const sqlErr = SQL_ERRORS.test(r.text);
    const leak = STACK_HINTS.test(r.text);
    rep.check(`注入响应安全 ${r.url.split('?')[0]}`, r.status < 500 && !sqlErr && !leak, `HTTP ${r.status} 载荷=${payload.slice(0, 40)}`, {
      severity: 'P1',
      tag: 'security',
      evidence: sqlErr || leak ? r.text.slice(0, 240) : reflected ? '载荷被原样回显' : '',
    });
    if (reflected) {
      rep.check(`反射内容已转义 ${r.url.split('?')[0]}`, !/<\s*script|onerror\s*=/i.test(r.text), `载荷出现在响应体：${payload.slice(0, 40)}`, { severity: 'P2', tag: 'security' });
    }
  }

  // ---------- 敏感端点（按内容特征判定，避免把 SPA 的 200 HTML 壳误判为暴露） ----------
  const sensitive = [
    { p: '/.env', hit: (t) => /^[A-Za-z_][A-Za-z0-9_]*=.+/m.test(t) },
    { p: '/.git/config', hit: (t) => /\[core\]/i.test(t) },
    { p: '/swagger', hit: (t) => /"?openapi"?\s*:|swagger-ui|Swagger UI/i.test(t) },
    { p: '/swagger-ui.html', hit: (t) => /swagger-ui|Swagger UI/i.test(t), htmlOk: true },
    { p: '/openapi.json', hit: (t) => /"?openapi"?\s*:/i.test(t) },
    { p: '/api-docs', hit: (t) => /"?openapi"?\s*:|swagger/i.test(t) },
    { p: '/actuator/env', hit: (t) => /propertySources|activeProfiles/i.test(t) },
  ];
  for (const s of sensitive) {
    const r = await req(cfg.url(s.p), { redirect: 'manual' });
    const isHtml = /text\/html/i.test(String(r.headers.get('content-type') ?? '')) || /<html/i.test(r.text.slice(0, 300));
    // 双重条件：命中内容特征，且不是"HTML 回落"（swagger-ui 例外，它本身就是 HTML）
    const exposed = r.status === 200 && r.text.length > 20 && s.hit(r.text) && (!isHtml || Boolean(s.htmlOk));
    rep.check(`敏感端点未暴露 ${s.p}`, !exposed, exposed ? `HTTP 200，内容命中敏感特征（${r.text.length} 字节）` : `HTTP ${r.status}${isHtml ? '，返回 HTML（前端回落，非该文件）' : ''}`, { severity: 'P1', tag: 'security' });
  }

  // ---------- 错误信封一致性（HTTP 200 + 业务码 的站点也适用） ----------
  const shapes = [];
  const sampleNote = [];
  if (cfg.auth.loginApi) {
    const bad = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, cfg.auth.loginApi), {
      method: 'POST',
      body: { email: 'qa-envelope@example.com', username: 'qa-envelope', account: 'qa-envelope', password: 'wrong-password' },
      redirect: 'manual',
    });
    shapes.push(envelopeShape(bad.json));
    sampleNote.push({ label: '登录失败', status: bad.status, shape: envelopeShape(bad.json) });
  }
  const guardCase = cases.find((c) => c.role);
  if (guardCase) {
    const r = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, guardCase.path), { redirect: 'manual' });
    shapes.push(envelopeShape(r.json));
    sampleNote.push({ label: '未登录', status: r.status, shape: envelopeShape(r.json) });
  }
  const missApi = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, `/__qa_missing_api_${Date.now()}`), { redirect: 'manual' });
  shapes.push(envelopeShape(missApi.json));
  sampleNote.push({ label: 'API 未知路径', status: missApi.status, shape: envelopeShape(missApi.json) });

  const env = envelopeConsistency(shapes);
  rep.check('错误响应信封统一', env.consistent, `样本 ${env.sampled} 条，形状 ${env.shapes.length} 种：${JSON.stringify(sampleNote)}`, {
    severity: 'P3',
    evidence: env.consistent ? '' : '同一 API 下错误响应结构不一致，前端需要分别解析；"统一返回码/文案"的验收口径无法成立',
  });
  // ---------- 限流（L2+） ----------
  const rl = cfg.security.rateLimit;
  if (rl && cfg.intensity !== 'readonly') {
    const times = Math.min(rl.times ?? 15, 20);
    const statuses = [];
    for (let i = 0; i < times; i++) {
      const r = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, rl.path), { method: rl.method ?? 'POST', body: rl.body, redirect: 'manual' });
      statuses.push(r.status);
    }
    const limited = statuses.includes(429);
    rep.check(`限流生效 ${rl.path}`, limited, `${times} 次请求状态码=${[...new Set(statuses)].join(',')}`, { severity: 'P2', tag: 'security' });
  } else if (rl) {
    rep.skip(`限流 ${rl.path}`, 'L1 只读强度跳过');
  }

  // ---------- 参数校验 ----------
  const checkCase = cases.find((c) => c.method === 'POST' || c.body);
  if (checkCase) {
    const r = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, checkCase.path), { method: checkCase.method ?? 'POST', body: {}, jar: probeJar });
    // 只接受 400/422：401/403 说明请求根本没走到参数校验，不能算通过
    rep.check(`空对象校验 ${checkCase.path}`, [400, 422].includes(r.status), `HTTP ${r.status}（期望 400/422）`, { severity: 'P2' });
  } else {
    rep.skip('参数校验', '没有可用的 POST 用例');
  }
});