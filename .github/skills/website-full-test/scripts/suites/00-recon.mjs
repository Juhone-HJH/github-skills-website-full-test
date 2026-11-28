/**
 * 00 侦察：指纹、路由、接口面、设计令牌、基线控制台错误。
 * 只依赖 HTTP；有 Playwright 时额外抓 XHR 与计算样式。
 */
import { main } from '../lib/suite.mjs';
import { req, extractLinks, htmlMeta, headerMap } from '../lib/http.mjs';
import { judgeNotFound, compareShell } from '../lib/site.mjs';

await main('00-recon', '侦察', async ({ cfg, rep }) => {
  const home = await req(cfg.url('/'), { redirect: 'follow' });
  rep.check('首页可访问', home.status === 200, `HTTP ${home.status} ${home.error ?? ''}`);

  const meta = htmlMeta(home.text);
  rep.ok('首页标题', meta.title || '(空)');
  rep.check('首页非空渲染', meta.textLen > 20, `可见文本 ${meta.textLen} 字符`);

  const headers = headerMap(home);
  const signals = {
    server: headers.server ?? '',
    poweredBy: headers['x-powered-by'] ?? '',
    via: headers.via ?? '',
    csp: Boolean(headers['content-security-policy']),
    hsts: Boolean(headers['strict-transport-security']),
    contentType: headers['content-type'] ?? '',
  };
  rep.ok('技术指纹', JSON.stringify(signals));

  // 路由爬取：BFS 深度 2
  const limit = cfg.checks.links?.limit ?? 40;
  const seen = new Map();
  const queue = [{ path: '/', depth: 0 }];
  while (queue.length && seen.size < limit) {
    const { path, depth } = queue.shift();
    if (seen.has(path)) continue;
    const r = path === '/' ? home : await req(cfg.url(path), { redirect: 'follow' });
    const m = htmlMeta(r.text);
    seen.set(path, { path, status: r.status, ms: Math.round(r.ms), title: m.title, textLen: m.textLen, depth });
    if (depth < 2 && r.status === 200) {
      for (const link of extractLinks(r.text, cfg.url('/'))) {
        if (!seen.has(link) && seen.size + queue.length < limit) queue.push({ path: link, depth: depth + 1 });
      }
    }
  }
  const routes = [...seen.values()];
  const bad = routes.filter((r) => r.status === 0 || r.status >= 400);
  rep.check(`路由探活（${routes.length} 条）`, bad.length === 0, bad.length
    ? `异常 ${bad.length} 条：${bad.slice(0, 10).map((b) => `${b.status || '请求失败'} ${b.path}`).join(', ')}`
    : '全部 < 400', { severity: 'P1' });

  // 未知路径：真 404 / 客户端 404 / SPA 全回落
  const missingPath = `/__qa_missing_${Date.now()}`;
  const notFound = await req(cfg.url(missingPath), { redirect: 'follow' });
  const judge = judgeNotFound({ status: notFound.status, html: notFound.text, homeHtml: home.text });
  rep.check('未知路径返回 404 语义', judge.ok, judge.detail, { severity: 'P2' });

  const shell = compareShell(home.text, notFound.text);
  rep.check('无 SPA 全回落', !shell.same, shell.same ? `任意路径都返回同一壳（标题「${shell.homeTitle}」），/robots.txt 与 /sitemap.xml 也会被吞成 HTML` : '未知路径与首页内容不同', { severity: 'P2' });

  // robots / sitemap
  const robots = await req(cfg.url('/robots.txt'), { redirect: 'follow' });
  const sitemap = await req(cfg.url('/sitemap.xml'), { redirect: 'follow' });
  const robotsIsHtml = /<html/i.test(robots.text.slice(0, 200));
  const sitemapIsHtml = /<html/i.test(sitemap.text.slice(0, 200));
  rep.ok('robots.txt', robots.status === 200 && !robotsIsHtml ? `${robots.text.length} 字节` : `HTTP ${robots.status}${robotsIsHtml ? '，返回 HTML（被前端回落）' : ''}`);
  rep.ok('sitemap.xml', sitemap.status === 200 && !sitemapIsHtml ? `${(sitemap.text.match(/<loc>/g) ?? []).length} 条 URL` : `HTTP ${sitemap.status}${sitemapIsHtml ? '，返回 HTML（被前端回落）' : ''}`);

  // 浏览器增强：XHR 接口面 + 计算样式分布
  let apiSurface = [];
  let styleHints = null;
  try {
    const { launch, newContext } = await import('../lib/browsers.mjs');
    const { observe, goto } = await import('../lib/ui.mjs');
    const browser = await launch(cfg.engines[0] ?? 'chromium');
    const ctx = await newContext(browser, cfg.viewports[0]);
    const page = await ctx.newPage();
    const obs = observe(page);
    const apiCalls = new Set();
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.origin !== new URL(cfg.site.baseUrl).origin) return;
      if (r.resourceType() === 'xhr' || r.resourceType() === 'fetch') apiCalls.add(`${r.method()} ${u.pathname}`);
    });
    await goto(page, cfg, '/', { settle: 800 });
    styleHints = await page.evaluate(() => {
      const fonts = {};
      const colors = {};
      for (const el of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(el);
        if (!el.textContent?.trim()) continue;
        const f = `${cs.fontFamily.split(',')[0].trim()}|${cs.fontSize}|${cs.fontWeight}`;
        fonts[f] = (fonts[f] ?? 0) + 1;
        colors[cs.color] = (colors[cs.color] ?? 0) + 1;
      }
      const top = (o, n = 8) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n);
      return { fonts: top(fonts), colors: top(colors) };
    });
    const issues = obs.drain();
    rep.check('首页无控制台错误', issues.console.length === 0 && issues.pageErrors.length === 0, JSON.stringify([...issues.console, ...issues.pageErrors].slice(0, 5)));
    apiSurface = [...apiCalls].slice(0, 60);
    await browser.close();
  } catch (e) {
    rep.skip('浏览器增强侦察', String(e?.message ?? e).slice(0, 200));
  }

  // 给下一步用的建议配置
  const suggest = {
    pages: routes.filter((r) => r.status === 200 && r.textLen > 20).slice(0, 12).map((r) => ({ path: r.path, expectText: r.title })),
    api: apiSurface.map((s) => {
      const [method, path] = s.split(' ');
      return { method, path };
    }).slice(0, 20),
    styleHints,
  };
  rep.ok('侦察摘要', JSON.stringify(suggest).slice(0, 4000));
  console.log('\n--- 回填 qa.config.mjs 的候选（复制后按需删减）---');
  console.log(JSON.stringify(suggest, null, 2));
});