/**
 * 性能采集与统计。纯计算 + page.evaluate，不依赖第三方库。
 */

export function percentiles(values) {
  const arr = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return { n: 0 };
  const at = (p) => arr[Math.min(arr.length - 1, Math.max(0, Math.ceil((p / 100) * arr.length) - 1))];
  return {
    n: arr.length,
    min: round(arr[0]),
    p50: round(at(50)),
    p95: round(at(95)),
    p99: round(at(99)),
    max: round(arr[arr.length - 1]),
    avg: round(arr.reduce((a, b) => a + b, 0) / arr.length),
  };
}

const round = (n) => Math.round(n * 10) / 10;

/** 导航时序（Navigation Timing Level 2）。 */
export async function navTiming(page) {
  return page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0];
    if (!n) return null;
    const r = (x) => Math.round(x * 10) / 10;
    return {
      ttfb: r(n.responseStart - n.startTime),
      dcl: r(n.domContentLoadedEventEnd - n.startTime),
      load: r(n.loadEventEnd - n.startTime),
      transferKB: Math.round((n.transferSize || 0) / 1024),
      decodedKB: Math.round((n.decodedBodySize || 0) / 1024),
      redirects: n.redirectCount,
    };
  });
}

/** FCP / LCP（PerformanceObserver，取不到返回 0）。 */
export async function paintTiming(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const out = { fcp: 0, lcp: 0 };
    try {
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      if (fcp) out.fcp = Math.round(fcp.startTime);
    } catch {}
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(out);
    };
    try {
      new PerformanceObserver((list) => {
        const e = list.getEntries().at(-1);
        if (e) out.lcp = Math.round(e.startTime);
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    } catch {}
    setTimeout(finish, 2500);
  }));
}

/** 页面资源总量（KB）与第三方域名数。 */
export async function resourceSummary(page) {
  return page.evaluate(() => {
    const entries = performance.getEntriesByType('resource');
    let transfer = 0;
    const hosts = new Set();
    for (const e of entries) {
      transfer += e.transferSize || 0;
      try {
        hosts.add(new URL(e.name).host);
      } catch {}
    }
    return { count: entries.length, totalKB: Math.round(transfer / 1024), hosts: [...hosts] };
  });
}

/** 并发执行：items 逐个交给 worker，最多 concurrency 个同时进行。 */
export async function pool(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}