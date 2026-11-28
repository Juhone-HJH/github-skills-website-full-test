/**
 * 页面/响应签名工具：用于区分"真 404"与"SPA 全回落"，以及识别错误信封。
 * 纯字符串处理，无依赖。
 */

/** 去掉脚本/样式/标签，折叠空白，得到可比较的正文。 */
export function collapse(html = '') {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function titleOf(html = '') {
  return (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html))?.[1] ?? '').trim();
}

/** 页面里是否有"内容不存在"的意思（服务端渲染或静态兜底页）。 */
export function looksLike404(html = '') {
  return /(404|页面不存在|页面走丢|页面未找到|找不到(该|此)?页面|内容已删除|not\s*found|page\s+not\s+found)/i.test(collapse(html));
}

/**
 * 比较两个页面是否是同一个"壳"。
 * 判据：标题相同 + 正文长度接近 + 正文前缀相同。
 * 用于识别 SPA 的 history fallback：任意路径都返回 index.html。
 */
export function compareShell(homeHtml = '', otherHtml = '') {
  const t1 = titleOf(homeHtml);
  const t2 = titleOf(otherHtml);
  const a = collapse(homeHtml);
  const b = collapse(otherHtml);
  const sameTitle = Boolean(t1) && t1 === t2;
  const tolerance = Math.max(8, Math.round(a.length * 0.05));
  const sameLen = Math.abs(a.length - b.length) <= tolerance;
  const sameHead = a.slice(0, 160) === b.slice(0, 160);
  return {
    same: sameTitle && sameLen && sameHead,
    sameTitle,
    homeLen: a.length,
    otherLen: b.length,
    homeTitle: t1,
    otherTitle: t2,
  };
}

/**
 * 未知路径的 404 判定。
 * @returns {{ok:boolean, kind:string, detail:string}}
 *   kind: real-404 | client-404 | spa-fallback | wrong-status
 */
export function judgeNotFound({ status, html, homeHtml, isBrowser = false }) {
  if (status === 404) return { ok: true, kind: 'real-404', detail: 'HTTP 404' };

  if (status === 200) {
    if (looksLike404(html)) return { ok: true, kind: 'client-404', detail: 'HTTP 200 但页面呈现 404 文案' };
    const cmp = compareShell(homeHtml, html);
    if (cmp.same) {
      return {
        ok: false,
        kind: 'spa-fallback',
        detail: `HTTP 200 且与首页同壳（标题「${cmp.otherTitle}」，正文 ${cmp.otherLen}/${cmp.homeLen} 字符）：无真实 404，
          未知路径被 history fallback 吞掉${isBrowser ? '；浏览器端也未渲染 404 视图' : ''}`.replace(/\s+/g, ' '),
      };
    }
    return { ok: false, kind: 'wrong-status', detail: 'HTTP 200 且页面不是 404 文案，也不是首页壳（疑似软 404）' };
  }

  if ([401, 403].includes(status)) {
    return { ok: false, kind: 'wrong-status', detail: `HTTP ${status}：未知路径被鉴权层拦截，而不是返回 404` };
  }
  return { ok: false, kind: 'wrong-status', detail: `HTTP ${status}` };
}

/** 从 JSON 响应里取信封键集合（如 code,message,data / error / success）。 */
export function envelopeShape(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  return Object.keys(json).sort().join(',');
}

/** 判断响应是否像统一信封（键集合稳定）。 */
export function envelopeConsistency(shapes) {
  const list = shapes.filter(Boolean);
  const uniq = [...new Set(list)];
  return { consistent: uniq.length <= 1, shapes: uniq, sampled: list.length };
}