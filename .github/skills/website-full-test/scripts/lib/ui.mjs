/**
 * 页面层通用操作：观测、导航、登录、点击、截图、布局指标。
 * 只接受 Playwright 的 page/context；不绑定具体站点。
 */
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * 挂载观测器：控制台错误、未捕获异常、失败请求、>=400 响应、原生弹窗。
 * 弹窗默认 dismiss（取消），避免自动点掉"确认删除"这类破坏性操作；
 * 需要确认时用 handle.setDialogPolicy('accept')。
 */
export function observe(page, { ignore = [/favicon\.ico/, /\.map(\?|$)/], dialogPolicy = 'dismiss' } = {}) {
  const state = { console: [], pageErrors: [], failed: [], httpErrors: [], dialogs: [], dialogPolicy };

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const t = msg.text();
    const loc = msg.location?.() ?? {};
    if (ignore.some((re) => re.test(t) || re.test(String(loc.url ?? '')))) return;
    state.console.push(t.slice(0, 400));
  });
  page.on('pageerror', (err) => state.pageErrors.push(String(err?.message ?? err).slice(0, 400)));
  page.on('requestfailed', (r) => {
    const url = r.url();
    if (ignore.some((re) => re.test(url))) return;
    state.failed.push(`${r.failure()?.errorText ?? 'failed'} ${url.slice(0, 200)}`);
  });
  page.on('response', (r) => {
    if (r.status() < 400) return;
    const url = r.url();
    if (ignore.some((re) => re.test(url))) return;
    state.httpErrors.push(`${r.status()} ${url.slice(0, 200)}`);
  });
  page.on('dialog', async (d) => {
    state.dialogs.push({ type: d.type(), message: d.message(), handled: state.dialogPolicy });
    if (state.dialogPolicy === 'accept') await d.accept().catch(() => {});
    else await d.dismiss().catch(() => {});
  });

  return {
    state,
    /** 切换后续弹窗的处理方式 */
    setDialogPolicy(policy) {
      state.dialogPolicy = policy === 'accept' ? 'accept' : 'dismiss';
    },
    drain() {
      const snap = {
        console: [...state.console],
        pageErrors: [...state.pageErrors],
        failed: [...state.failed],
        httpErrors: [...state.httpErrors],
        dialogs: [...state.dialogs],
      };
      state.console.length = 0;
      state.pageErrors.length = 0;
      state.failed.length = 0;
      state.httpErrors.length = 0;
      state.dialogs.length = 0;
      return snap;
    },
    snapshot: state,
  };
}

/**
 * 导航：默认等 load（SPA 用 networkidle 会白等），再给一段有限的网络空闲窗口。
 * 策略可用 cfg.page 覆盖。
 */
export async function goto(page, cfg, p = '/', { waitUntil, settle } = {}) {
  const policy = cfg?.page ?? {};
  const resp = await page.goto(cfg.url(p), { waitUntil: waitUntil ?? policy.waitUntil ?? 'load', timeout: 30000 });
  await page
    .waitForLoadState('networkidle', { timeout: policy.idleTimeoutMs ?? 3000 })
    .catch(() => {});
  await sleep(settle ?? policy.settleMs ?? 400);
  return resp;
}

export async function bodyText(page) {
  return page.evaluate(() => document.body?.innerText ?? '');
}

/** 标题 + 正文前缀，用于判断两个页面是不是同一个壳。 */
export async function renderedSignature(page) {
  return page.evaluate(() => ({
    title: document.title,
    text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 500),
  }));
}

export async function fill(page, selector, value) {
  const el = page.locator(selector).first();
  await el.waitFor({ state: 'visible', timeout: 15000 });
  await el.fill(String(value));
  return true;
}

/** 提交表单：优先 requestSubmit，退化为 submit 事件。 */
export async function submit(page, selector = 'form') {
  return page.evaluate((sel) => {
    const f = document.querySelector(sel);
    if (!f) return false;
    if (typeof f.requestSubmit === 'function') f.requestSubmit();
    else f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    return true;
  }, selector);
}

export async function clickText(page, text, { tag = 'a,button,[role=button]', timeout = 8000 } = {}) {
  const loc = page.locator(tag).filter({ hasText: text }).first();
  try {
    await loc.waitFor({ state: 'visible', timeout });
    await loc.click({ timeout });
    return true;
  } catch {
    return false;
  }
}

/** 点击第一个可见、且指向其他页面的站内导航链接，用于兼容性交互冒烟。 */
export async function clickFirstNav(page, { timeout = 8000 } = {}) {
  const target = await page.evaluate(() => {
    const roots = [...document.querySelectorAll('header, nav, aside, [role=navigation]')];
    const zones = roots.length ? roots : [document.body];
    for (const zone of zones) {
      for (const a of zone.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href') ?? '';
        if (!href.startsWith('/') || href.startsWith('//')) continue;
        let path = href;
        try {
          path = new URL(href, location.href).pathname;
        } catch {}
        if (path === location.pathname) continue; // 指向当前页的链接点了不会跳，不能当冒烟对象
        const r = a.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          a.setAttribute('data-qa-nav', '1');
          return { href, text: (a.innerText || '').trim().slice(0, 40) };
        }
      }
    }
    return null;
  });
  if (!target) return { clicked: false, reason: '导航区没有指向其他页面的可见链接' };
  const before = page.url();
  await page.click('[data-qa-nav="1"]', { timeout }).catch(() => {});
  await page.waitForTimeout(700);
  return { clicked: true, ...target, changed: page.url() !== before, url: page.url() };
}

/** 等待 URL 满足条件；超时返回当前 URL（不抛错）。 */
export async function waitUrl(page, pred, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (pred(page.url())) return page.url();
    await sleep(200);
  }
  return page.url();
}

/**
 * 通用登录：清 Cookie + 前端存储 → 填表提交 → 等离开登录页。
 * Bearer 站点（token 在 localStorage）必须清存储，否则"登出"无效。
 */
export async function login(page, cfg, account, { retries = 1 } = {}) {
  const a = cfg.auth;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      await page.context().clearCookies();
      await clearStorage(page, cfg);
      await goto(page, cfg, a.loginPath, { settle: 200 });
      await fill(page, a.emailSelector, account.email);
      await fill(page, a.passwordSelector, account.password);
      const before = page.url();
      await submit(page, a.submitSelector);
      const url = await waitUrl(page, (u) => {
        if (u === before) return false;
        const path = new URL(u).pathname;
        return !path.includes(a.loginPath) || path.startsWith(a.successPathPrefix);
      }, 25000);
      const path = new URL(url).pathname;
      const ok = !path.includes(a.loginPath) || path.startsWith(a.successPathPrefix);
      if (ok) return { ok: true, url };
      if (attempt === retries) return { ok: false, url, error: '登录后未离开登录页（账号错误/选择器错/验证码）' };
    } catch (e) {
      if (attempt === retries) return { ok: false, url: page.url(), error: String(e?.message ?? e) };
    }
  }
  return { ok: false, url: page.url(), error: 'unknown' };
}

async function clearStorage(page, cfg) {
  try {
    if (!page.url().startsWith('about:')) {
      await page.evaluate(() => {
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch {}
      });
      return;
    }
    await page.goto(cfg.url('/'), { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await page.evaluate(() => {
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch {}
    });
  } catch {}
}

export async function shot(page, file, { fullPage = true } = {}) {
  await page.screenshot({ path: file, fullPage, animations: 'disabled' }).catch(() => {});
  return file;
}

/** 布局指标：横向溢出、正文长度、图片破损、超大固定元素。 */
export async function layoutMetrics(page) {
  return page.evaluate(() => {
    const d = document.documentElement;
    const text = (document.body?.innerText ?? '').trim();
    const imgs = [...document.images].map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth }));
    const broken = imgs.filter((i) => i.src && i.w === 0).map((i) => i.src.slice(0, 160));
    const bigFixed = [...document.querySelectorAll('body *')].filter((el) => {
      const cs = getComputedStyle(el);
      return (cs.position === 'fixed' || cs.position === 'sticky') && el.getBoundingClientRect().height > innerHeight * 0.5;
    }).length;
    return { overflowX: d.scrollWidth - d.clientWidth, textLen: text.length, brokenImages: broken, imageCount: imgs.length, bigFixed, title: document.title };
  });
}

/** 尺寸为 0 的可交互元素（疑似被隐藏/禁用）。 */
export async function invisibleInteractive(page) {
  return page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('a[href], button, input, select, textarea')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) out.push((el.outerHTML || '').slice(0, 120));
      if (out.length > 20) break;
    }
    return out;
  });
}