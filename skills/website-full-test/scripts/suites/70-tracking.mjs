/**
 * 70 埋点：浏览/关键事件上报、payload 隐私检查、上报失败是否影响主流程。
 * 缺上报要判"失败"，不能只记录；GET 型上报（gtag/collect?en=page_view）也要能识别。
 */
import { main } from '../lib/suite.mjs';
import { launch, newContext } from '../lib/browsers.mjs';
import { observe, goto, clickText } from '../lib/ui.mjs';

const PII = [
  { name: '邮箱', re: /[\w.+-]+@[\w-]+\.[\w.]+/ },
  { name: '手机号', re: /\b1[3-9]\d{9}\b/ },
  { name: '身份证', re: /\b\d{17}[\dXx]\b/ },
  { name: 'token', re: /"(access_?token|refresh_?token|authorization|session_?id)"\s*:/i },
  { name: '密码字段', re: /"(password|passwd|pwd)"\s*:/i },
];

await main('70-tracking', '埋点与上报', async ({ cfg, rep }) => {
  const patterns = cfg.tracking.patterns ?? [];
  const events = cfg.tracking.events ?? [];
  if (!patterns.length) {
    rep.skip('埋点检查', '未配置 tracking.patterns（示例：/collect、/api/events、google-analytics）');
    return;
  }

  let browser;
  try {
    browser = await launch(cfg.engines[0] ?? 'chromium');
  } catch (e) {
    rep.skip('埋点检查', String(e?.message ?? e).slice(0, 200));
    return;
  }

  const ctx = await newContext(browser, cfg.viewports[0], { engine: cfg.engines[0] });
  const page = await ctx.newPage();
  const obs = observe(page, { ignore: [/favicon\.ico/] });

  const hits = [];
  page.on('request', (r) => {
    const url = r.url();
    if (!patterns.some((p) => url.includes(p))) return;
    hits.push({ url, method: r.method(), type: r.resourceType(), postData: r.postData() ?? '', at: Date.now() });
  });

  // 事件名可能出现在 URL 查询串（GET 上报）或请求体（POST 上报）
  const payloadOf = (h) => `${h.url} ${h.postData}`;

  const pages = (cfg.checks.pages ?? [{ path: '/' }]).slice(0, 6);
  for (const p of pages) {
    const before = hits.length;
    await goto(page, cfg, p.path, { settle: 800 });
    const delta = hits.length - before;
    rep.check(`页面浏览上报 ${p.path}`, delta > 0, delta > 0 ? `${delta} 次上报` : '未捕获到任何上报请求（漏埋/被拦截器过滤/过滤串不匹配）', { severity: 'P2', tag: 'tracking' });
  }

  // 关键事件：点第一个主 CTA
  const beforeClick = hits.length;
  const clicked = await clickText(page, /提交|开始|立即|购买|注册|登录|下载|创建/);
  if (clicked) {
    await page.waitForTimeout(1200);
    const d = hits.length - beforeClick;
    rep.check('主 CTA 点击上报', d > 0, d > 0 ? `${d} 次` : '点击后未捕获上报（若该 CTA 不要求埋点请从配置里去掉此预期）', { severity: 'P3', tag: 'tracking' });
  } else {
    rep.skip('主 CTA 点击上报', '未找到可点击的主按钮');
  }

  const allPayload = hits.map(payloadOf).join('\n');
  for (const ev of events) {
    rep.check(`事件存在 ${ev}`, allPayload.includes(ev), allPayload ? `上报内容${allPayload.includes(ev) ? '包含' : '不含'} ${ev}` : '未捕获到任何上报', { severity: 'P2', tag: 'tracking' });
  }

  // 隐私检查
  const leaks = [];
  for (const h of hits) {
    const raw = payloadOf(h);
    for (const rule of PII) {
      if (rule.re.test(raw)) leaks.push(`${rule.name} → ${raw.slice(0, 160)}`);
    }
  }
  rep.check('上报不含敏感信息', leaks.length === 0, leaks.slice(0, 5).join(' | ') || `检查 ${hits.length} 条上报`, { severity: 'P1', tag: 'tracking' });

  // 上报失败不阻塞主流程
  const issues = obs.drain();
  rep.check('上报失败不阻塞页面', issues.pageErrors.length === 0, issues.pageErrors.slice(0, 3).join(' | ') || '无页面级异常', { severity: 'P2', tag: 'tracking' });

  rep.ok('上报明细（节选）', JSON.stringify(hits.slice(0, 6).map((h) => ({ method: h.method, url: h.url.slice(0, 120), payload: h.postData.slice(0, 100) }))).slice(0, 2000));

  await ctx.close();
  await browser.close().catch(() => {});
});