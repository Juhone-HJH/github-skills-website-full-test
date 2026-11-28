/**
 * 50 兼容：引擎 × 视口 × 页面矩阵 + 导航交互冒烟。
 * 缺失引擎、单格建 context 失败都记 SKIP 并说明原因，不让一个格子打断整轮。
 */
import { main } from '../lib/suite.mjs';
import { probeEngines, launch, newContext } from '../lib/browsers.mjs';
import { observe, goto, layoutMetrics, shot, clickFirstNav } from '../lib/ui.mjs';

await main('50-compat', '兼容性', async ({ cfg, rep }) => {
  const engines = await probeEngines(cfg.engines ?? ['chromium']);
  for (const e of engines) {
    if (e.ok) rep.ok(`引擎可用 ${e.name}`, e.version ?? '');
    else rep.skip(`引擎 ${e.name}`, e.reason ?? '不可用');
  }
  const usable = engines.filter((e) => e.ok).map((e) => e.name);
  if (!usable.length) {
    rep.skip('兼容矩阵', '没有任何可用浏览器引擎；请 npx playwright install，或改用系统浏览器手动验证');
    return;
  }

  const pages = (cfg.checks.pages ?? [{ path: '/' }]).slice(0, 5);
  const viewports = cfg.viewports.slice(0, 6);
  const totalCells = usable.length * viewports.length * pages.length;
  rep.ok('矩阵规模', `${usable.length} 引擎 × ${viewports.length} 视口 × ${pages.length} 页面 = ${totalCells} 格`);

  for (const engine of usable) {
    let browser;
    try {
      browser = await launch(engine);
    } catch (e) {
      rep.skip(`引擎启动 ${engine}`, String(e?.message ?? e).slice(0, 160));
      continue;
    }
    for (const vp of viewports) {
      let ctx;
      try {
        ctx = await newContext(browser, vp, { engine });
      } catch (e) {
        rep.skip(`${engine}/${vp.name} 建会话`, String(e?.message ?? e).slice(0, 200));
        continue;
      }
      if (ctx.__qaNote) rep.ok(`${engine}/${vp.name} 降级说明`, ctx.__qaNote);
      const page = await ctx.newPage();
      const obs = observe(page);
      for (const p of pages) {
        const label = `${engine}/${vp.name} ${p.path}`;
        try {
          const resp = await goto(page, cfg, p.path, { settle: 250 });
          const status = resp?.status() ?? 0;
          const m = await layoutMetrics(page);
          const issues = obs.drain();

          rep.check(`${label} 状态`, status > 0 && status < 400, `HTTP ${status}`, { severity: 'P1' });
          rep.check(`${label} 渲染`, m.textLen > 20, `${m.textLen} 字符`, {
            severity: 'P1',
            evidence: await shot(page, `${cfg.paths.shots}/compat-${engine}-${vp.name}-${slug(p.path)}.png`),
          });
          rep.check(`${label} 无横向溢出`, m.overflowX <= 1, `${m.overflowX}px`, { severity: 'P1' });
          rep.check(`${label} 无控制台错误`, issues.console.length === 0 && issues.pageErrors.length === 0, [...issues.console, ...issues.pageErrors].slice(0, 2).join(' | '), { severity: 'P2' });
          rep.check(`${label} 图片完整`, m.brokenImages.length === 0, m.brokenImages.slice(0, 3).join(', '), { severity: 'P2' });

          if (p === pages[0]) {
            const nav = await clickFirstNav(page);
            if (!nav.clicked) rep.skip(`${label} 导航可点击`, nav.reason ?? '未找到可点击的站内导航');
            else {
              rep.check(`${label} 导航可点击`, Boolean(nav.changed), JSON.stringify(nav), { severity: 'P1' });
              await goto(page, cfg, p.path, { settle: 120 }).catch(() => {});
            }
          }
        } catch (e) {
          rep.fail(`${label} 异常`, String(e?.message ?? e).slice(0, 240), { severity: 'P1' });
        }
      }
      await ctx.close().catch(() => {});
    }
    await browser.close().catch(() => {});
  }
});

function slug(s) {
  return String(s).replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 50) || 'page';
}