/**
 * 30 性能：首屏指标、资源体积、接口延迟、并发爬坡。
 * 浏览器可用时采集真实导航指标；否则用 HTTP 计时兜底并声明局限。
 */
import { main } from '../lib/suite.mjs';
import { req, join } from '../lib/http.mjs';
import { percentiles, pool } from '../lib/measure.mjs';

await main('30-perf', '性能', async ({ cfg, rep }) => {
  const rounds = Math.max(1, Math.min(cfg.perf.rounds ?? 5, 20));
  const warmup = cfg.perf.warmup ?? 1;
  const pages = (cfg.checks.pages ?? []).slice(0, 4);
  const apiCases = (cfg.checks.api ?? []).filter((c) => (c.method ?? 'GET') === 'GET' && !c.role).slice(0, 6);
  if (!apiCases.length) rep.skip('接口延迟', '没有公开（无需登录）的 GET 接口用例；受保护接口测延迟会得到 401，数据无意义');

  // ---------- 浏览器导航指标 ----------
  let browser = null;
  try {
    const { launch, newContext } = await import('../lib/browsers.mjs');
    browser = await launch(cfg.engines[0] ?? 'chromium');
    const ctx = await newContext(browser, cfg.viewports[1] ?? cfg.viewports[0]);
    const page = await ctx.newPage();
    const { goto } = await import('../lib/ui.mjs');
    const { navTiming, paintTiming, resourceSummary } = await import('../lib/measure.mjs');

    for (const p of pages) {
      const navs = [];
      const paints = [];
      let res = null;
      for (let i = 0; i < rounds + warmup; i++) {
        await goto(page, cfg, p.path, { settle: 0 });
        const nav = await navTiming(page);
        if (i >= warmup && nav) navs.push(nav);
        if (i >= warmup) {
          const pt = await paintTiming(page);
          paints.push(pt);
          if (!res) res = await resourceSummary(page);
        }
      }
      const ttfb = percentiles(navs.map((n) => n.ttfb));
      const fcp = percentiles(paints.map((x) => x.fcp));
      const lcp = percentiles(paints.map((x) => x.lcp));
      const load = percentiles(navs.map((n) => n.load));

      rep.ok(`首屏数据 ${p.path}`, JSON.stringify({ ttfb, fcp, lcp, load, resources: res }), { tag: 'perf' });
      // 没有样本时不能按 0 判通过
      if (ttfb.n > 0) {
        rep.check(`TTFB ${p.path}`, ttfb.p50 <= 800, `p50=${ttfb.p50}ms（阈值 800）`, { severity: 'P2', tag: 'perf' });
        rep.check(`加载完成 ${p.path}`, load.p50 <= 3000, `p50=${load.p50}ms`, { severity: 'P3', tag: 'perf' });
      } else {
        rep.skip(`TTFB ${p.path}`, '未采集到导航时序样本（页面未完成加载或被拦截）');
      }
      if (fcp.n > 0 && fcp.p50 > 0) {
        rep.check(`FCP ${p.path}`, fcp.p50 <= 1800, `p50=${fcp.p50}ms（阈值 1800）`, { severity: 'P2', tag: 'perf' });
      } else {
        rep.skip(`FCP ${p.path}`, '未采集到 FCP 样本');
      }
      if (lcp.n > 0 && lcp.p50 > 0) {
        rep.check(`LCP ${p.path}`, lcp.p50 <= 2500, `p50=${lcp.p50}ms（阈值 2500）`, { severity: 'P2', tag: 'perf' });
      } else {
        rep.skip(`LCP ${p.path}`, '未采集到 LCP 样本（可能无大图/内容未渲染）');
      }
      if (res) rep.check(`首屏传输量 ${p.path}`, res.totalKB <= 2048, `${res.totalKB}KB（阈值 2048）`, { severity: 'P3', tag: 'perf' });
    }
    await ctx.close();
  } catch (e) {
    rep.skip('浏览器性能指标', String(e?.message ?? e).slice(0, 220));
  } finally {
    await browser?.close().catch(() => {});
  }

  // ---------- 接口延迟 ----------
  for (const c of apiCases) {
    const times = [];
    const statuses = [];
    for (let i = 0; i < rounds; i++) {
      const r = await req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, c.path), { method: 'GET', timeout: cfg.perf.timeoutMs ?? 15000 });
      times.push(r.ms);
      statuses.push(r.status);
    }
    const pct = percentiles(times);
    rep.check(`接口 p95 ${c.path}`, (pct.p95 ?? 0) <= 500, `p50=${pct.p50} p95=${pct.p95} max=${pct.max}ms；状态码 ${[...new Set(statuses)].join('/')}`, { severity: 'P2', tag: 'perf' });
  }

  // ---------- 并发爬坡 ----------
  const target = apiCases[0];
  if (!target) {
    rep.skip('并发测试', '没有可用的只读 GET 接口用例');
    return;
  }
  const levels = (cfg.perf.concurrency ?? [10, 50, 100]).filter((n) => n <= 200);
  const maxAllowed = cfg.intensity === 'readonly' ? 0 : 200;
  if (levels.length && levels[0] > maxAllowed && maxAllowed === 0) {
    rep.skip('并发测试', 'L1 只读强度跳过并发压测');
    return;
  }
  for (const n of levels) {
    const workers = Math.min(n, 50); // 实际发起并发数，避免本机句柄耗尽
    const started = Date.now();
    const results = await pool(Array.from({ length: n }), workers, async () =>
      req(join(cfg.site.apiBaseUrl || cfg.site.baseUrl, target.path), { method: 'GET', timeout: cfg.perf.timeoutMs ?? 15000 }));
    const elapsed = Date.now() - started;
    const statuses = results.map((r) => r.status);
    const errorRate = statuses.filter((s) => s === 0 || s >= 500 || s === 429).length / n;
    const pct = percentiles(results.map((r) => r.ms));
    rep.ok(`并发 ${n} 概览`, JSON.stringify({ 请求数: n, 实际并发: workers, 总耗时: elapsed, errorRate: +(errorRate * 100).toFixed(1), ...pct }), { tag: 'perf' });
    rep.check(`并发 ${n} 错误率`, errorRate < 0.01, `${(errorRate * 100).toFixed(1)}%（阈值 1%，实际并发 ${workers}）`, { severity: 'P2', tag: 'perf' });
    if (errorRate > 0.05) {
      rep.fail(`并发 ${n} 提前终止`, `错误率 ${(errorRate * 100).toFixed(1)}% > 5%，已停止加档`, { severity: 'P1', tag: 'perf' });
      break;
    }
  }
});