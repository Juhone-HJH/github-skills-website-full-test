/**
 * 40 UI：字体/字号/颜色/间距/触控目标/对比度/溢出/截断，与设计令牌比对。
 * 没有设计令牌时，只判定 WCAG 与站内一致性，不臆造“不一致”。
 */
import { main } from '../lib/suite.mjs';
import { launch, newContext } from '../lib/browsers.mjs';
import { observe, goto, layoutMetrics, shot } from '../lib/ui.mjs';

await main('40-ui', 'UI 与设计一致性', async ({ cfg, rep }) => {
  let browser;
  try {
    browser = await launch(cfg.engines[0] ?? 'chromium');
  } catch (e) {
    rep.skip('UI 审计', String(e?.message ?? e).slice(0, 220));
    return;
  }

  const desktop = cfg.viewports[0];
  const mobile = cfg.viewports.at(-1);
  const pages = (cfg.checks.pages ?? [{ path: '/' }]).slice(0, 4);

  try {
    // ---------- 桌面：样式分布 + 对比度 + 截断 ----------
    const ctx = await newContext(browser, desktop);
    const page = await ctx.newPage();
    const obs = observe(page);

    for (const p of pages) {
      await goto(page, cfg, p.path);
      const audit = await page.evaluate(() => {
        const parse = (c) => {
          const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(c);
          return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null;
        };
        const lum = ({ r, g, b }) => {
          const f = (v) => {
            const x = v / 255;
            return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const contrast = (fg, bg) => {
          const l1 = lum(fg);
          const l2 = lum(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const bgOf = (el) => {
          let cur = el;
          while (cur) {
            const c = parse(getComputedStyle(cur).backgroundColor);
            if (c && c.a > 0.5) return c;
            cur = cur.parentElement;
          }
          return { r: 255, g: 255, b: 255, a: 1 };
        };
        const cssPath = (el) => {
          const parts = [];
          let cur = el;
          while (cur && cur.nodeType === 1 && parts.length < 4) {
            let sel = cur.tagName.toLowerCase();
            if (cur.id) {
              sel += `#${cur.id}`;
              parts.unshift(sel);
              break;
            }
            const cls = (cur.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2);
            if (cls.length) sel += `.${cls.join('.')}`;
            parts.unshift(sel);
            cur = cur.parentElement;
          }
          return parts.join(' > ');
        };
        const fonts = {};
        const colors = {};
        const spacings = {};
        const lowContrast = [];
        const truncated = [];
        const tinyTargets = [];
        const seen = new Set();
        let count = 0;

        for (const el of document.querySelectorAll('body *')) {
          const cs = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          if (rect.width < 1 || rect.height < 1) continue;
          const text = (el.textContent ?? '').trim();
          const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);

          if (ownText && count < 500) {
            count++;
            const f = `${cs.fontFamily.split(',')[0].replace(/["']/g, '').trim()}|${cs.fontSize}|${cs.fontWeight}`;
            fonts[f] = (fonts[f] ?? 0) + 1;
            colors[cs.color] = (colors[cs.color] ?? 0) + 1;

            const fg = parse(cs.color);
            const bg = bgOf(el);
            if (fg && fg.a > 0.9) {
              const ratio = contrast(fg, bg);
              const size = parseFloat(cs.fontSize);
              const large = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700);
              const need = large ? 3 : 4.5;
              if (ratio < need) {
                const key = `${cs.color}|${Math.round(rect.width)}`;
                if (!seen.has(key) && lowContrast.length < 15) {
                  seen.add(key);
                  lowContrast.push({ color: cs.color, bg: `rgb(${bg.r},${bg.g},${bg.b})`, ratio: +ratio.toFixed(2), need, sample: text.slice(0, 24), size: cs.fontSize });
                }
              }
            }

            if (cs.textOverflow === 'ellipsis' || (cs.overflow === 'hidden' && el.scrollWidth > el.clientWidth + 2 && text)) {
              if (truncated.length < 8) truncated.push({ sample: text.slice(0, 36), clientW: el.clientWidth, scrollW: el.scrollWidth, selector: cssPath(el) });
            }
          }

          for (const side of ['marginTop', 'marginBottom', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight']) {
            const v = parseFloat(cs[side]);
            if (Number.isFinite(v) && v > 0) spacings[v] = (spacings[v] ?? 0) + 1;
          }

          if (['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) {
            const w = rect.width;
            const h = rect.height;
            if (w > 0 && h > 0 && (w < 44 || h < 44) && tinyTargets.length < 12) {
              tinyTargets.push({ tag: el.tagName, text: (el.innerText || el.value || '').trim().slice(0, 20), w: Math.round(w), h: Math.round(h), selector: cssPath(el) });
            }
          }
        }

        const grid = Object.entries(spacings).map(([v, n]) => ({ value: +v, count: n })).sort((a, b) => b.count - a.count);
        const offGrid = grid.filter((g) => g.count >= 3).slice(0, 40);
        const top = (o, n = 10) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ value: k, count: v }));
        return { fonts: top(fonts), colors: top(colors), lowContrast, truncated, tinyTargets, offGrid, elements: count };
      });

      rep.ok(`样式分布 ${p.path}`, JSON.stringify({ fonts: audit.fonts.slice(0, 5) }), { tag: 'ui' });
      rep.check(`对比度达标 ${p.path}`, audit.lowContrast.length === 0, audit.lowContrast.map((x) => `${x.color} on ${x.bg} = ${x.ratio}:1（需 ${x.need}）「${x.sample}」`).join('; '), { severity: 'P3', tag: 'ui' });
      // 44×44 是移动端 WCAG 2.5.5 口径，桌面只记录不判违规
      rep.ok(`点击目标尺寸（桌面参考） ${p.path}`, audit.tinyTargets.length ? `小于 44px 的元素 ${audit.tinyTargets.length} 个：${audit.tinyTargets.map((x) => `${x.tag} ${x.w}×${x.h}`).join(', ')}` : '无小于 44px 的目标', { tag: 'ui' });
      rep.ok(`文本截断 ${p.path}`, audit.truncated.length ? JSON.stringify(audit.truncated) : '无截断', { tag: 'ui' });
      const grid = Number(cfg.design.grid ?? 0);
      if (grid > 1) {
        const offGrid = audit.offGrid.filter((g) => g.value % grid !== 0);
        rep.check(`间距网格 ${p.path}`, offGrid.length === 0, offGrid.length ? `偏离 ${grid}px 网格：${JSON.stringify(offGrid.slice(0, 8))}` : `全部落在 ${grid}px 网格`, { severity: 'P3', tag: 'ui' });
      } else {
        rep.ok(`间距分布 ${p.path}`, audit.offGrid.length ? `高频间距：${JSON.stringify(audit.offGrid.slice(0, 8))}` : '无统计样本', { tag: 'ui' });
      }

      // 设计令牌比对
      const tokens = cfg.design.tokens ?? {};
      if (Object.keys(tokens).length) {
        const computed = await page.evaluate(() => {
          const body = getComputedStyle(document.body);
          const h1 = document.querySelector('h1');
          const primaryBtn = document.querySelector('button, a[class*="primary"], .btn-primary');
          return {
            fontFamily: body.fontFamily,
            baseFontSize: body.fontSize,
            color: body.color,
            backgroundColor: body.backgroundColor,
            h1Size: h1 ? getComputedStyle(h1).fontSize : null,
            primaryBg: primaryBtn ? getComputedStyle(primaryBtn).backgroundColor : null,
          };
        });
        for (const [k, expected] of Object.entries(tokens)) {
          const actual = computed[k];
          if (actual === undefined || actual === null) continue;
          rep.check(`设计令牌 ${k}`, String(actual).toLowerCase().includes(String(expected).toLowerCase()), `实测=${actual} 设计=${expected}`, { severity: 'P2', tag: 'ui' });
        }
      }

      const m = await layoutMetrics(page);
      rep.check(`无横向溢出 ${p.path}`, m.overflowX <= 1, `${m.overflowX}px`, { severity: 'P2', tag: 'ui' });
      rep.check(`图片完整 ${p.path}`, m.brokenImages.length === 0, m.brokenImages.join(', '), { severity: 'P2', tag: 'ui' });
      await shot(page, `${cfg.paths.shots}/ui-${slug(p.path)}.png`);
      const issues = obs.drain();
      if (issues.console.length) rep.ok(`控制台噪音 ${p.path}`, issues.console.slice(0, 3).join(' | '));
    }
    await ctx.close();

    // ---------- 移动端：触控目标与溢出 ----------
    if (mobile) {
      const mctx = await newContext(browser, mobile);
      const mpage = await mctx.newPage();
      for (const p of pages.slice(0, 2)) {
        await goto(mpage, cfg, p.path);
        const small = await mpage.evaluate(() => {
          const out = [];
          for (const el of document.querySelectorAll('a[href], button, input, select, textarea, [role=button]')) {
            const r = el.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) continue;
            if (r.width < 44 || r.height < 44) out.push(`${el.tagName} ${Math.round(r.width)}×${Math.round(r.height)}「${(el.innerText || '').trim().slice(0, 16)}」`);
            if (out.length >= 10) break;
          }
          return out;
        });
        rep.check(`移动端触控目标 ${p.path}`, small.length === 0, small.join('; '), { severity: 'P3', tag: 'ui' });
        const m = await layoutMetrics(mpage);
        rep.check(`移动端无横向溢出 ${p.path}`, m.overflowX <= 1, `${m.overflowX}px`, { severity: 'P1', tag: 'ui' });
        await shot(mpage, `${cfg.paths.shots}/ui-mobile-${slug(p.path)}.png`);
      }
      await mctx.close();
    }
  } finally {
    await browser.close().catch(() => {});
  }
});

function slug(s) {
  return String(s).replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60) || 'page';
}