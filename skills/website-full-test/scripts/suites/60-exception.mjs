/**
 * 60 异常：断网、慢网、非法/空值/超长输入、404/500、重复提交、返回、会话过期。
 */
import { main } from '../lib/suite.mjs';
import { allowsProbes, allowsWrite } from '../lib/config.mjs';
import { req, htmlMeta } from '../lib/http.mjs';
import { judgeNotFound, compareShell, looksLike404 } from '../lib/site.mjs';
import { launch, newContext } from '../lib/browsers.mjs';
import { observe, goto, bodyText, submit, shot, renderedSignature } from '../lib/ui.mjs';

await main('60-exception', '异常场景', async ({ cfg, rep }) => {
  // ---------- HTTP 层：404 / 500 ----------
  const home = await req(cfg.url('/'), { redirect: 'follow' });
  const missing = await req(cfg.url(`/__qa_missing_${Date.now()}`), { redirect: 'follow' });
  const judge = judgeNotFound({ status: missing.status, html: missing.text, homeHtml: home.text });
  rep.check('未知路径 404 语义', judge.ok, judge.detail, { severity: 'P2' });

  const shell = compareShell(home.text, missing.text);
  rep.check('未知路径不被前端回落', !shell.same, shell.same
    ? `与首页同壳（标题「${shell.homeTitle}」/正文 ${shell.otherLen} 字符）：用户与监控都拿不到 404 信号`
    : '与首页内容不同', { severity: 'P2' });

  if (cfg.checks.errorPath) {
    const err = await req(cfg.url(cfg.checks.errorPath), { redirect: 'follow' });
    rep.check('500 页面状态', err.status === 500, `HTTP ${err.status}`, { severity: 'P2' });
    rep.check('500 不泄露堆栈', !/(at\s+\S+\s+\(.*:\d+:\d+\)|node_modules|Traceback)/i.test(err.text), err.text.slice(0, 200), { severity: 'P1', tag: 'security' });
  } else {
    rep.skip('500 页面', '未配置 checks.errorPath（知道可触发 500 的路径时填入）');
  }

  // ---------- 浏览器层 ----------
  let browser;
  try {
    browser = await launch(cfg.engines[0] ?? 'chromium');
  } catch (e) {
    rep.skip('浏览器异常用例', String(e?.message ?? e).slice(0, 220));
    return;
  }

  const ctx = await newContext(browser, cfg.viewports[0]);
  const page = await ctx.newPage();
  const obs = observe(page);

  // 断网：在已加载页面里制造请求失败，看应用有没有反馈、会不会白屏
  try {
    await goto(page, cfg, '/');
    obs.drain();
    await ctx.setOffline(true);
    const probe = await page
      .evaluate(async () => {
        try {
          const r = await fetch(location.href, { cache: 'no-store' });
          return { ok: r.ok, status: r.status };
        } catch (e) {
          return { error: String(e) };
        }
      })
      .catch((e) => ({ error: String(e?.message ?? e) }));
    await page.waitForTimeout(600);
    const text = await bodyText(page).catch(() => '');
    const appFriendly = /网络|连接|离线|重试|无法访问|offline|稍后/i.test(text);
    const usable = text.trim().length > 5;
    rep.check('断网页面不白屏', usable, `${text.trim().length} 字符`, { severity: 'P1' });
    rep.check('断网有明确提示', appFriendly, appFriendly
      ? '应用内出现离线/重试提示'
      : `请求已失败（${probe.error ? 'fetch 抛错' : `HTTP ${probe.status}`}），但页面没有任何离线提示`, {
      severity: 'P2',
      evidence: await shot(page, `${cfg.paths.shots}/exception-offline.png`).catch(() => ''),
    });
    await ctx.setOffline(false);
    const recovered = await page
      .evaluate(async () => {
        try {
          const r = await fetch(location.href, { cache: 'no-store' });
          return r.ok;
        } catch {
          return false;
        }
      })
      .catch(() => false);
    rep.check('恢复网络后可用', recovered === true, recovered ? '恢复后请求成功' : '恢复网络后请求仍失败');
  } catch (e) {
    rep.fail('断网用例异常', String(e?.message ?? e).slice(0, 300));
    await ctx.setOffline(false).catch(() => {});
  }

  // 慢网
  try {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 1500, downloadThroughput: 80 * 1024, uploadThroughput: 40 * 1024,
    });
    const t0 = Date.now();
    const resp = await goto(page, cfg, '/', { settle: 0 });
    const ms = Date.now() - t0;
    const text = await bodyText(page);
    rep.check('慢网仍可加载', (resp?.status() ?? 0) < 400 && text.trim().length > 5, `${ms}ms，正文 ${text.trim().length} 字符`, { severity: 'P2' });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  } catch (e) {
    rep.skip('慢网用例', String(e?.message ?? e).slice(0, 200));
  }

  // 404 页面在浏览器中的呈现（先取"渲染后的首页签名"，再比未知路径，避免拿服务端 HTML 比渲染结果）
  try {
    await goto(page, cfg, '/');
    const homeSig = await renderedSignature(page);
    const resp = await page.goto(cfg.url(`/__qa_missing_${Date.now()}`), { waitUntil: 'load' }).catch(() => null);
    await page.waitForTimeout(800);
    const sig = await renderedSignature(page);
    const status = resp?.status() ?? 200;
    const sameShell = Boolean(homeSig.title) && homeSig.title === sig.title
      && Math.abs(homeSig.text.length - sig.text.length) <= Math.max(12, homeSig.text.length * 0.05)
      && homeSig.text.slice(0, 120) === sig.text.slice(0, 120);
    const client404 = looksLike404(sig.text) || /404|not\s*found/i.test(sig.title);
    const ok = status === 404 || client404 || (!sameShell && sig.text.trim().length > 0);
    rep.check('404 浏览器呈现', ok, ok
      ? `HTTP ${status}${client404 ? '，页面渲染了 404 视图' : ''}`
      : `HTTP ${status} 且与首页同壳、无 404 文案：用户看到的是"不存在的页面长得像首页"`, {
      severity: 'P2',
      evidence: await shot(page, `${cfg.paths.shots}/exception-404.png`),
    });
  } catch (e) {
    rep.fail('404 渲染异常', String(e?.message ?? e).slice(0, 200));
  }

  // 空值提交
  const form = (cfg.checks.forms ?? [])[0];
  if (form && allowsProbes(cfg)) {
    try {
      await goto(page, cfg, form.path);
      obs.drain();
      await submit(page, form.selector ?? 'form');
      await page.waitForTimeout(700);
      const invalid = await page.locator(':invalid').count().catch(() => 0);
      const text = await bodyText(page);
      const hint = /必填|不能为空|请输入|required|invalid|格式/.test(text);
      rep.check('空值提交被拦截', invalid > 0 || hint, `原生校验 ${invalid} 项；提示=${hint}`, { severity: 'P1' });
    } catch (e) {
      rep.fail('空值提交异常', String(e?.message ?? e).slice(0, 200));
    }
  } else {
    rep.skip('空值提交', !allowsProbes(cfg) ? 'L1 只读强度不提交表单（可能产生副作用）' : '未配置 checks.forms');
  }

  // 超长输入
  try {
    await goto(page, cfg, '/');
    const inputs = page.locator('input[type=text], input[type=search], input[type=email], textarea');
    if (await inputs.count()) {
      const long = 'a'.repeat(5000);
      await inputs.first().fill(long).catch(async () => {
        await inputs.first().pressSequentially('a'.repeat(200));
      });
      const v = await inputs.first().inputValue().catch(() => '');
      const alive = await page.evaluate(() => document.body != null);
      rep.check('超长输入不崩溃', alive, `输入长度 ${v.length}`, { severity: 'P2' });
    } else {
      rep.skip('超长输入', '页面无文本输入框');
    }
  } catch (e) {
    rep.fail('超长输入异常', String(e?.message ?? e).slice(0, 200));
  }

  // 重复提交（会真实写入，只在允许写时执行）
  if (!form) {
    // 空值提交里已经 skip 过，这里不重复报
  } else if (!allowsWrite(cfg)) {
    rep.skip('重复提交', 'L1 只读或未允许生产写入：跳过（重复提交会落库）');
  } else {
    try {
      await goto(page, cfg, form.path);
      const btn = page.locator(`${form.selector ?? 'form'} button[type=submit], ${form.selector ?? 'form'} button`).first();
      const before = obs.drain().httpErrors.length;
      if (await btn.count()) {
        await btn.click({ noWaitAfter: true }).catch(() => {});
        await btn.click({ noWaitAfter: true }).catch(() => {});
        await page.waitForTimeout(1000);
        const errs = obs.drain().httpErrors.filter((x) => x.startsWith('5'));
        rep.check('重复提交不产生 5xx', errs.length === 0, errs.join('; ') || '无服务端错误', { severity: 'P2' });
      } else {
        rep.skip('重复提交', '未找到提交按钮');
      }
    } catch (e) {
      rep.skip('重复提交', String(e?.message ?? e).slice(0, 160));
    }
  }

  // 后退（需要第二个可导航页面，否则明确跳过）
  const secondPath = cfg.checks.pages?.[1]?.path ?? (cfg.auth.loginPath && cfg.auth.loginPath !== '/' ? cfg.auth.loginPath : null);
  if (!secondPath) {
    rep.skip('后退用例', '缺少可导航的第二页（配置 checks.pages[1] 或 auth.loginPath）');
  } else {
    try {
      await goto(page, cfg, '/');
      const first = page.url();
      await page.goto(cfg.url(secondPath), { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(300);
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(400);
      rep.check('浏览器后退可用', page.url().replace(/\/$/, '') === first.replace(/\/$/, ''), `当前 ${page.url()}（期望回到 ${first}）`, { severity: 'P2' });
    } catch (e) {
      rep.skip('后退用例', String(e?.message ?? e).slice(0, 160));
    }
  }

  // 会话过期
  if (cfg.auth.protectedPath) {
    try {
      await ctx.clearCookies();
      const resp = await page.goto(cfg.url(cfg.auth.protectedPath), { waitUntil: 'domcontentloaded' }).catch(() => null);
      const url = page.url();
      const text = await bodyText(page);
      const redirected = url.includes(cfg.auth.loginPath) || /登录|sign in|未授权/i.test(text) || (resp?.status() ?? 0) === 401;
      if (redirected) {
        rep.check('会话失效后跳登录', true, `${url}（HTTP ${resp?.status()}）`, { severity: 'P1' });
      } else {
        const interactive = await page.locator('input, button, a[href], [role=button]').count().catch(() => 0);
        if (interactive === 0) {
          rep.skip('会话失效后跳登录', `受保护页返回 HTTP ${resp?.status()} 但页面无任何可交互元素（可能是纯前端壳/SSR 空壳），无法判断客户端守卫是否生效`);
        } else {
          rep.check('会话失效后跳登录', false, `清除 Cookie 后 ${url}（HTTP ${resp?.status()}）仍渲染出可交互页面，疑似守卫未生效`, { severity: 'P1' });
        }
      }
    } catch (e) {
      rep.fail('会话过期用例异常', String(e?.message ?? e).slice(0, 200));
    }
  } else {
    rep.skip('会话过期', '未配置 auth.protectedPath');
  }

  await ctx.close();
  await browser.close().catch(() => {});
});