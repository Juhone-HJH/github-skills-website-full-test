/**
 * 浏览器引擎探测与启动（Playwright）。
 * 缺 Playwright / 缺浏览器时抛可读错误，由套件降级为 SKIP，不崩进程。
 */
let pw = null;

export async function playwright() {
  if (pw) return pw;
  try {
    pw = await import('playwright');
    return pw;
  } catch (err) {
    throw new Error(
      `Playwright 未安装（${err?.code ?? 'ERR_MODULE_NOT_FOUND'}）。` +
        `执行 npm i && npx playwright install chromium firefox，或跳过浏览器类套件、改用 suites/90-fallback.mjs。`,
    );
  }
}

/** headless 启动失败但本机有完整 Chromium 时，退回有头模式（Windows 桌面可用）。 */
async function chromiumLaunch(opts = {}) {
  const p = await playwright();
  try {
    return await p.chromium.launch({ args: ['--no-sandbox'], ...opts });
  } catch (err) {
    const msg = String(err?.message ?? err);
    if (/headless_shell|Executable doesn't exist/i.test(msg) && !opts.headless) {
      try {
        return await p.chromium.launch({ args: ['--no-sandbox'], headless: false });
      } catch {
        throw err;
      }
    }
    throw err;
  }
}

const LAUNCH = {
  chromium: () => chromiumLaunch(),
  msedge: async () => (await playwright()).chromium.launch({ channel: 'msedge', args: ['--no-sandbox'] }),
  chrome: async () => (await playwright()).chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] }),
  firefox: async () => (await playwright()).firefox.launch(),
};

/** 探测引擎可用性：[{ name, ok, version|reason }] */
export async function probeEngines(names = ['chromium', 'msedge', 'chrome', 'firefox']) {
  const out = [];
  for (const name of names) {
    const launcher = LAUNCH[name];
    if (!launcher) {
      out.push({ name, ok: false, reason: '未知引擎' });
      continue;
    }
    let browser = null;
    try {
      browser = await launcher();
      out.push({ name, ok: true, version: browser.version() });
    } catch (e) {
      out.push({ name, ok: false, reason: String(e?.message ?? e).split('\n')[0].slice(0, 200) });
    } finally {
      await browser?.close().catch(() => {});
    }
  }
  return out;
}

export async function launch(name = 'chromium') {
  const launcher = LAUNCH[name];
  if (!launcher) throw new Error(`不支持的引擎：${name}`);
  return launcher();
}

/**
 * 按视口建 context（移动端带 isMobile/hasTouch，忽略证书错误）。
 * Firefox 不支持 isMobile，会自动降级为 viewport + hasTouch，并在 ctx.__qaNote 里留说明。
 */
export async function newContext(browser, viewport, { engine = '' } = {}) {
  const base = {
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
    ignoreHTTPSErrors: true,
    locale: 'zh-CN',
  };
  const wantMobile = Boolean(viewport.isMobile);
  try {
    const ctx = await browser.newContext({ ...base, isMobile: wantMobile, hasTouch: Boolean(viewport.hasTouch) });
    ctx.setDefaultTimeout(15000);
    ctx.setDefaultNavigationTimeout(30000);
    return ctx;
  } catch (e) {
    const msg = String(e?.message ?? e);
    if (wantMobile && /isMobile is not supported/i.test(msg)) {
      const ctx = await browser.newContext({ ...base, isMobile: false, hasTouch: true });
      ctx.setDefaultTimeout(15000);
      ctx.setDefaultNavigationTimeout(30000);
      ctx.__qaNote = `${engine || '该引擎'} 不支持 isMobile，已降级为 viewport+hasTouch`;
      return ctx;
    }
    throw e;
  }
}

/** 第一个可用引擎（按配置顺序）。 */
export async function firstAvailable(names) {
  for (const name of names) {
    try {
      const b = await launch(name);
      return { name, browser: b };
    } catch {}
  }
  throw new Error('没有可用的浏览器引擎');
}