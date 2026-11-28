/**
 * 10 功能：页面跳转、表单、登录/登出、链接冒烟。
 * 浏览器缺失时自动降级为 HTTP 层检查并明确 SKIP 原因。
 */
import path from 'node:path';
import { writeFileSync, unlinkSync } from 'node:fs';
import { main } from '../lib/suite.mjs';
import { accountList, allowsProbes, allowsWrite } from '../lib/config.mjs';
import { req, extractLinks, htmlMeta } from '../lib/http.mjs';
import { launch, newContext } from '../lib/browsers.mjs';
import { observe, goto, login, submit, bodyText, layoutMetrics, shot, clickText } from '../lib/ui.mjs';

await main('10-func', '功能测试', async ({ cfg, rep }) => {
  const pages = (cfg.checks.pages ?? []).slice(0, 40);

  // ---------- HTTP 层：页面可达与标题 ----------
  for (const p of pages) {
    const r = await req(cfg.url(p.path), { redirect: 'follow' });
    const meta = htmlMeta(r.text);
    rep.check(`页面可达 ${p.path}`, r.status > 0 && r.status < 400, r.status === 0 ? `请求失败：${r.error}` : `HTTP ${r.status}`, { severity: 'P0', evidence: `${Math.round(r.ms)}ms` });
    if (p.expectText) {
      rep.check(`页面文案 ${p.path}`, r.text.includes(p.expectText), `查找「${p.expectText}」`, { severity: 'P2' });
    }
    if (r.status < 400) rep.check(`页面非空 ${p.path}`, meta.textLen > 20, `可见文本 ${meta.textLen} 字符`);
  }

  // ---------- 内部链接冒烟（HTTP） ----------
  const home = await req(cfg.url('/'), { redirect: 'follow' });
  const links = extractLinks(home.text, cfg.url('/')).slice(0, cfg.checks.links?.limit ?? 40);
  const broken = [];
  for (const link of links) {
    if (link === '/' || link.startsWith('#')) continue;
    const r = await req(cfg.url(link), { redirect: 'follow' });
    if (r.status === 0 || r.status >= 400) broken.push(`${r.status || '请求失败'} ${link}`);
  }
  rep.check(`内部链接冒烟（${links.length} 条）`, broken.length === 0, broken.slice(0, 10).join(', '), { severity: 'P1' });

  // ---------- 浏览器层 ----------
  let browser = null;
  try {
    browser = await launch(cfg.engines[0] ?? 'chromium');
  } catch (e) {
    rep.skip('浏览器功能用例', String(e?.message ?? e).slice(0, 220));
    return;
  }

  const ctx = await newContext(browser, cfg.viewports[0]);
  const page = await ctx.newPage();
  const obs = observe(page);

  try {
    for (const p of pages.slice(0, 12)) {
      await goto(page, cfg, p.path);
      const m = await layoutMetrics(page);
      const issues = obs.drain();
      rep.check(`渲染 ${p.path}`, m.textLen > 20, `正文 ${m.textLen} 字符`, { evidence: await shot(page, path.join(cfg.paths.shots, `func-${slug(p.path)}.png`)) });
      rep.check(`无控制台错误 ${p.path}`, issues.console.length === 0 && issues.pageErrors.length === 0, [...issues.console, ...issues.pageErrors].slice(0, 3).join(' | '), { severity: 'P2' });
      rep.check(`无横向溢出 ${p.path}`, m.overflowX <= 1, `scrollWidth-clientWidth=${m.overflowX}`, { severity: 'P2' });
    }
  } catch (e) {
    rep.fail('页面渲染遍历异常', String(e?.stack ?? e).slice(0, 800));
  }

  // 表单：空提交必须被拦（L1 只读不提交，避免触发写副作用）
  if (!allowsProbes(cfg)) rep.skip('表单空提交', 'L1 只读强度不提交表单（可能产生副作用）');
  for (const f of (allowsProbes(cfg) ? cfg.checks.forms ?? [] : []).slice(0, 10)) {
    try {
      await goto(page, cfg, f.path);
      const found = await page.locator(f.selector ?? 'form').count();
      if (!found) {
        rep.skip(`表单 ${f.path}`, `未找到 ${f.selector ?? 'form'}`);
        continue;
      }
      obs.drain();
      const before = page.url();
      const visibleFields = await page.locator(`${f.selector ?? 'form'} input:not([type=hidden]), ${f.selector ?? 'form'} textarea`).count();
      await submit(page, f.selector ?? 'form');
      await page.waitForTimeout(800);
      const after = page.url();
      const invalidCount = await page.locator(':invalid').count().catch(() => 0);
      const text = await bodyText(page);
      const hasHint = /必填|不能为空|请输入|请填写|required|invalid|格式|错误|请输入有效/.test(text);
      const issues = obs.drain();
      const serverError = issues.httpErrors.filter((x) => x.startsWith('5')).length > 0 || after.includes('/error');
      rep.check(
        `空提交被拦截 ${f.path}`,
        !serverError && (after === before || invalidCount > 0 || hasHint),
        `字段 ${visibleFields} 个；URL 变化=${after !== before}；原生校验=${invalidCount}；提示文本=${hasHint}`,
        { severity: 'P1', evidence: await shot(page, path.join(cfg.paths.shots, `func-form-${slug(f.path)}.png`)) },
      );
    } catch (e) {
      rep.fail(`表单用例异常 ${f.path}`, String(e?.message ?? e).slice(0, 400));
    }
  }

  // 原生弹窗（可选：checks.dialogs；必须给 clickText，避免误点破坏性按钮）
  for (const d of (cfg.checks.dialogs ?? []).slice(0, 5)) {
    if (!d.clickText) {
      rep.skip(`弹窗 ${d.path ?? '/'}`, '未指定 clickText，跳过（避免误点删除/提交类按钮）');
      continue;
    }
    try {
      await goto(page, cfg, d.path ?? '/');
      obs.drain();
      obs.setDialogPolicy(d.action ?? 'dismiss');
      const clicked = await clickText(page, new RegExp(d.clickText));
      await page.waitForTimeout(900);
      const seen = obs.drain().dialogs;
      obs.setDialogPolicy('dismiss');
      rep.check(`弹窗 ${d.path ?? '/'}「${d.clickText}」`, clicked && seen.length > 0, clicked ? `捕获 ${seen.length} 个弹窗：${JSON.stringify(seen.slice(0, 2))}` : '未找到触发元素', {
        severity: d.severity ?? 'P2',
      });
    } catch (e) {
      rep.skip(`弹窗 ${d.path ?? '/'}`, String(e?.message ?? e).slice(0, 160));
    }
  }

  // 上传（可选：checks.uploads）；只上传 1 个小文本文件，结束后删本地临时文件
  if (!allowsWrite(cfg)) rep.skip('文件上传', 'L1 只读或未允许生产写入：跳过上传（会落盘）');
  for (const u of (allowsWrite(cfg) ? cfg.checks.uploads ?? [] : []).slice(0, 5)) {
    const tmp = path.join(cfg.paths.root, `qa-upload-${Date.now()}.txt`);
    try {
      await goto(page, cfg, u.path ?? '/');
      const input = page.locator(u.selector ?? 'input[type="file"]').first();
      if (!(await input.count())) {
        rep.skip(`上传 ${u.path ?? '/'}`, `未找到 ${u.selector ?? 'input[type=file]'}`);
        continue;
      }
      writeFileSync(tmp, 'qa upload probe\n', 'utf8');
      obs.drain();
      await input.setInputFiles(tmp);
      if (u.submitText) await clickText(page, new RegExp(u.submitText));
      await page.waitForTimeout(1500);
      const issues = obs.drain();
      const failedReq = issues.httpErrors.filter((x) => /^(4|5)\d\d/.test(x));
      const files = await input.evaluate((el) => el.files?.length ?? 0).catch(() => 0);
      rep.check(`上传 ${u.path ?? '/'}`, failedReq.length === 0 && files > 0, failedReq.length ? `上传过程中出现失败响应：${failedReq.slice(0, 3).join('; ')}` : `已选择 ${files} 个文件${u.submitText ? `，点击「${u.submitText}」提交` : ''}`, { severity: 'P2' });
    } catch (e) {
      rep.skip(`上传 ${u.path ?? '/'}`, String(e?.message ?? e).slice(0, 160));
    } finally {
      try {
        unlinkSync(tmp);
      } catch {}
    }
  }

  // 登录 / 受保护页 / 会话保持
  const accounts = accountList(cfg);
  if (!accounts.length) rep.skip('登录相关用例', '未配置账号');
  for (const acc of accounts) {
    const r = await login(page, cfg, acc);
    rep.check(`登录成功 ${acc.role}`, r.ok, r.error ?? r.url, { severity: 'P0' });
    if (!r.ok) continue;

    if (cfg.auth.protectedPath) {
      const resp = await goto(page, cfg, cfg.auth.protectedPath);
      const st = resp?.status() ?? 0;
      rep.check(`受保护页可访问 ${acc.role}`, st > 0 && st < 400, `HTTP ${st}`, { severity: 'P1' });
    }

    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(500);
    const stillIn = !new URL(page.url()).pathname.includes(cfg.auth.loginPath);
    rep.check(`会话保持 ${acc.role}`, stillIn, page.url(), { severity: 'P1' });
    break; // 首个账号验证登录链路，其余角色在接口层覆盖
  }

  // 登出：用 HTTP 会话验证"登出后会话真的失效"（用 me/受保护接口探针，不看 URL）
  if (accounts.length && cfg.auth.logoutPath) {
    if (!cfg.auth.loginApi) {
      rep.skip('登出会话失效', '未配置 auth.loginApi，无法用 HTTP 会话验证；请在浏览器人工走查里确认');
    } else {
      const jar = await httpLogin(cfg, accounts[0]);
      const probePath = cfg.auth.mePath || cfg.auth.loginApi;
      const before = await req(cfg.url(probePath), { jar, redirect: 'manual' });
      if (!(before.status > 0 && before.status < 400)) {
        rep.skip('登出会话失效', `登出前会话探针异常（HTTP ${before.status}），检查 auth.mePath/loginApi`);
      } else {
        await req(cfg.url(cfg.auth.logoutPath), { jar, redirect: 'manual', method: cfg.auth.logoutMethod || 'GET' });
        const after = await req(cfg.url(probePath), { jar, redirect: 'manual' });
        const stillValid = after.status > 0 && after.status < 400;
        rep.check('登出后会话失效', !stillValid, `探针 ${probePath}：登出前 HTTP ${before.status} → 登出后 HTTP ${after.status}`, { severity: 'P1', tag: 'authz' });
      }
    }
  }

  await ctx.close();
  await browser.close();
});

function slug(s) {
  return String(s).replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60) || 'page';
}

async function httpLogin(cfg, account) {
  const { loginHttp } = await import('../lib/http.mjs');
  const { jar } = await loginHttp(cfg.site.apiBaseUrl || cfg.site.baseUrl, account, cfg.auth);
  return jar;
}