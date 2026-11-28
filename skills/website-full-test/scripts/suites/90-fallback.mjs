/**
 * 90 零依赖兜底：只要求 Node 18+，不装 Playwright 也能跑。
 * 覆盖：可达性、响应头、Cookie/会话、越权、注入（L2+）、404 语义、敏感端点、CORS、限流（L2+）、sitemap 探活。
 */
import { main } from '../lib/suite.mjs';
import { allowsProbes } from '../lib/config.mjs';
import { req, headerMap, loginHttp, join, htmlMeta, loginLooksOk } from '../lib/http.mjs';
import { judgeNotFound, compareShell } from '../lib/site.mjs';

const SQL_ERR = /(SQL syntax|syntax error at or near|You have an error in your SQL|SQLSTATE|ORA-\d{5}|unclosed quotation|PrismaClient|SequelizeDatabaseError)/i;
const STACK = /(at\s+[\w$]+\s+\(.*:\d+:\d+\)|\/node_modules\/|\.ts:\d+:\d+|Traceback \(most recent call last\))/i;

await main('90-fallback', '零依赖兜底', async ({ cfg, rep }) => {
  // 可达性
  const home = await req(cfg.url('/'), { redirect: 'follow' });
  const meta = htmlMeta(home.text);
  rep.check('首页可达', home.status > 0 && home.status < 400, home.status === 0 ? `请求失败：${home.error}` : `HTTP ${home.status}`, { severity: 'P0' });
  rep.check('首页有内容', home.status === 200 && meta.textLen > 20, `${meta.textLen} 字符；标题「${meta.title}」`);

  // 响应头
  const h = headerMap(home);
  rep.check('nosniff', /nosniff/i.test(h['x-content-type-options'] ?? ''), h['x-content-type-options'] ?? '(缺失)', { severity: 'P2', tag: 'security' });
  rep.check('frame 保护', /deny|sameorigin/i.test(h['x-frame-options'] ?? '') || /frame-ancestors/i.test(h['content-security-policy'] ?? ''), h['x-frame-options'] ?? '(缺失)', { severity: 'P2', tag: 'security' });
  rep.check('无 X-Powered-By', !h['x-powered-by'], h['x-powered-by'] ?? '(无)', { severity: 'P2', tag: 'security' });
  rep.check('CORS 非通配', h['access-control-allow-origin'] !== '*', h['access-control-allow-origin'] ?? '(无)', { severity: 'P2', tag: 'security' });

  // 404 语义（与 60-exception 同一口径）
  const miss = await req(cfg.url(`/__qa_${Date.now()}`), { redirect: 'follow' });
  const judge = judgeNotFound({ status: miss.status, html: miss.text, homeHtml: home.text });
  rep.check('未知路径 404 语义', judge.ok, judge.detail, { severity: 'P2' });
  const shell = compareShell(home.text, miss.text);
  rep.check('未知路径不被前端回落', !shell.same, shell.same ? `与首页同壳（标题「${shell.homeTitle}」）` : '与首页内容不同', { severity: 'P2' });

  // sitemap 路由批量探活
  const sitemap = await req(cfg.url('/sitemap.xml'), { redirect: 'follow' });
  const locs = [...sitemap.text.matchAll(/<loc>\s*(https?:\/\/[^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]);
  if (sitemap.status === 200 && locs.length) {
    const sample = locs.slice(0, 20);
    const bad = [];
    for (const loc of sample) {
      const r = await req(loc, { redirect: 'follow', timeout: 12000 });
      if (r.status === 0 || r.status >= 400) bad.push(`${r.status || '请求失败'} ${loc}`);
    }
    rep.check(`sitemap 探活（${sample.length} 条）`, bad.length === 0, bad.slice(0, 5).join('; '), { severity: 'P2' });
  } else {
    rep.skip('sitemap 探活', `sitemap HTTP ${sitemap.status}${locs.length ? '' : '，未解析到 <loc>'}`);
  }

  // 敏感端点（按内容特征判定；SPA 的 200 HTML 壳不算暴露）
  const SENSITIVE = [
    { p: '/.env', hit: (t) => /^[A-Za-z_][A-Za-z0-9_]*=.+/m.test(t) },
    { p: '/.git/config', hit: (t) => /\[core\]/i.test(t) },
    { p: '/swagger-ui.html', hit: (t) => /swagger-ui|Swagger UI/i.test(t), htmlOk: true },
    { p: '/openapi.json', hit: (t) => /"?openapi"?\s*:/i.test(t) },
    { p: '/actuator/health', hit: (t) => /"status"\s*:\s*"?(UP|DOWN)/i.test(t) },
  ];
  for (const s of SENSITIVE) {
    const r = await req(cfg.url(s.p), { redirect: 'manual' });
    const isHtml = /text\/html/i.test(String(r.headers.get('content-type') ?? '')) || /<html/i.test(r.text.slice(0, 300));
    const exposed = r.status === 200 && r.text.length > 20 && s.hit(r.text) && (!isHtml || Boolean(s.htmlOk));
    rep.check(`敏感端点未暴露 ${s.p}`, !exposed, exposed ? 'HTTP 200，内容命中敏感特征' : `HTTP ${r.status}${isHtml ? '，HTML 回落' : ''}`, { severity: 'P1', tag: 'security' });
  }

  // 登录 + 会话
  const accounts = Object.entries(cfg.accounts ?? {}).map(([key, v]) => ({ role: v.role ?? key, ...v }));
  let jar = null;
  if (cfg.auth.loginApi && accounts.length) {
    const l = await loginHttp(cfg.site.apiBaseUrl || cfg.site.baseUrl, accounts[0], cfg.auth);
    const okLogin = loginLooksOk(l.res);
    jar = l.jar;
    rep.check('接口登录成功', okLogin, `HTTP ${l.status}，响应：${l.res.text.slice(0, 120)}`, { severity: 'P0' });
    if (okLogin) {
      const setCookies = l.res.setCookie ?? [];
      if (setCookies.length) {
        const flags = setCookies.map((c) => ({ name: c.split(';')[0].split('=')[0], httpOnly: /HttpOnly/i.test(c), secure: /Secure/i.test(c), sameSite: /SameSite=(\w+)/i.exec(c)?.[1] ?? '未设置' }));
        rep.ok('Cookie 属性', JSON.stringify(flags));
        rep.check('Cookie 有 HttpOnly+SameSite', flags.every((f) => f.httpOnly && f.sameSite !== '未设置'), JSON.stringify(flags), { severity: 'P2', tag: 'security' });
      } else {
        rep.ok('会话载体', '未下发 Set-Cookie（Bearer/Token 模式）');
      }
      // 登录后会话探针
      if (cfg.auth.mePath) {
        const me = await req(cfg.url(cfg.auth.mePath), { jar, redirect: 'manual' });
        rep.check('登录后会话可用', me.status > 0 && me.status < 400, `me HTTP ${me.status}`, { severity: 'P1' });
      }
    }
  } else {
    rep.skip('接口登录', '未配置 auth.loginApi 或账号');
  }

  // 未登录访问受保护路径/接口
  if (cfg.auth.protectedPath) {
    const r = await req(cfg.url(cfg.auth.protectedPath), { redirect: 'manual' });
    rep.check('未登录拦截受保护页', [302, 303, 307, 401, 403].includes(r.status), `HTTP ${r.status} → ${r.location ?? ''}`, { severity: 'P1', tag: 'authz' });
  }
  for (const c of (cfg.checks.api ?? []).filter((x) => x.role).slice(0, 10)) {
    const r = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, c.path), { method: c.method ?? 'GET', redirect: 'manual' });
    rep.check(`未登录拦截 ${c.path}`, [401, 403, 302, 307].includes(r.status), `HTTP ${r.status}`, { severity: 'P1', tag: 'authz' });
  }

  // 越权：低权账号访问高权接口
  if (cfg.auth.loginApi && accounts.length >= 2) {
    const low = accounts[0];
    const highCase = (cfg.checks.api ?? []).find((c) => c.role && /admin|super|owner|manager/i.test(c.role));
    if (highCase) {
      const { jar: lowJar } = await loginHttp(cfg.site.apiBaseUrl || cfg.site.baseUrl, low, cfg.auth);
      const r = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, highCase.path), { jar: lowJar, redirect: 'manual' });
      rep.check('水平/垂直越权', [401, 403].includes(r.status), `${low.role} 访问 ${highCase.path} → HTTP ${r.status}${r.status === 404 ? '（404 无法证明拦截生效）' : ''}`, { severity: 'P0', tag: 'authz' });
    } else {
      rep.skip('越权用例', '配置里没有 admin 类角色的接口用例');
    }
  }

  // 注入（L2+）
  if (!allowsProbes(cfg)) {
    rep.skip('SQLi/XSS 注入', 'L1 只读强度不发送攻击载荷（生产默认）');
  } else if (!(cfg.security.targets ?? []).length) {
    rep.skip('SQLi/XSS 注入', '未配置 security.targets');
  } else {
    for (const t of (cfg.security.targets ?? []).slice(0, 5)) {
      for (const payload of [`' OR '1'='1`, `1' OR '1'='1'--`, `<script>alert(1)</script>`]) {
        const u = new URL(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, t.path));
        let r;
        if (t.method === 'POST' || t.body) r = await req(u.toString(), { method: 'POST', body: { ...(t.body ?? {}), [t.field]: payload }, jar });
        else {
          u.searchParams.set(t.field, payload);
          r = await req(u.toString(), { jar });
        }
        const bad = r.status >= 500 || SQL_ERR.test(r.text) || STACK.test(r.text);
        rep.check(`注入安全 ${t.path}`, !bad, `HTTP ${r.status}；载荷 ${payload.slice(0, 30)}`, { severity: 'P1', tag: 'security', evidence: bad ? r.text.slice(0, 200) : '' });
      }
    }
  }

  // CORS 反射
  const origin = `http://qa-cors-${Math.random().toString(36).slice(2, 8)}.example`;
  const pre = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, cfg.auth.loginApi || '/api/me'), {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': 'POST' },
    redirect: 'manual',
  });
  const ph = headerMap(pre);
  const reflected = ph['access-control-allow-origin'] === origin || ph['access-control-allow-origin'] === '*';
  const creds = ph['access-control-allow-credentials'] === 'true';
  rep.check('CORS 不反射任意 Origin', !(reflected && creds), `ACAO=${ph['access-control-allow-origin'] ?? '(无)'} ACAC=${ph['access-control-allow-credentials'] ?? '(无)'}`, { severity: 'P2', tag: 'security' });

  // 限流（L2+）
  if (cfg.security.rateLimit && allowsProbes(cfg)) {
    const rl = cfg.security.rateLimit;
    const statuses = [];
    for (let i = 0; i < Math.min(rl.times ?? 15, 20); i++) {
      const r = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, rl.path), { method: rl.method ?? 'POST', body: rl.body, redirect: 'manual' });
      statuses.push(r.status);
    }
    rep.check('限流生效', statuses.includes(429), `状态码序列 ${[...new Set(statuses)].join(',')}`, { severity: 'P2', tag: 'security' });
  } else if (cfg.security.rateLimit) {
    rep.skip('限流', 'L1 只读强度跳过');
  }

  // 响应时间（单次，非压测）
  const slow = await req(cfg.url('/'), { timeout: 15000 });
  rep.check('首页响应时间', slow.status > 0 && slow.ms < 3000, `${Math.round(slow.ms)}ms（简单阈值 3000）`, { severity: 'P3', tag: 'perf' });
  rep.ok('HTTP 基线', `耗时 ${Math.round(slow.ms)}ms，${(slow.text.length / 1024).toFixed(1)}KB，标题「${meta.title}」`);
});