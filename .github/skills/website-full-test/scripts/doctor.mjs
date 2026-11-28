/**
 * 开工自检：配置是否合法、目标是否可达、浏览器引擎是否可用、账号能否登录。
 * 用法：node doctor.mjs
 * 退出码：0 全通过 / 1 有硬性问题（配置或连通性） / 2 配置加载失败
 */
import { loadConfig, accountList, SKILL_VERSION } from './lib/config.mjs';
import { req, loginHttp, htmlMeta, loginLooksOk } from './lib/http.mjs';

const rows = [];
const add = (ok, label, detail, { hard = false } = {}) => {
  rows.push({ ok, label, detail, hard });
  console.log(`${ok ? 'PASS' : hard ? 'FAIL' : 'WARN'}  ${label}${detail ? ' :: ' + detail : ''}`);
};
const skip = (label, detail) => {
  rows.push({ ok: null, label, detail });
  console.log(`SKIP  ${label}${detail ? ' :: ' + detail : ''}`);
};

let cfg;
try {
  cfg = await loadConfig();
} catch (e) {
  console.error(`\n配置无法加载：\n${e?.message ?? e}\n`);
  console.error('提示：复制 scripts/qa.config.example.mjs 为 qa.config.mjs，至少填写 site.baseUrl。');
  process.exit(2);
}

console.log(`\nwebsite-full-test v${SKILL_VERSION} 自检 · ${new Date().toLocaleString('zh-CN')}\n`);

add(true, '配置加载', `${cfg.site.baseUrl} / env=${cfg.env} / 强度=${cfg.intensity}`);
if (cfg.intensityDowngraded) {
  add(false, '强度保护', `请求 ${cfg.requestedIntensity} 但 env=production 且 allowProductionWrite!=true，已降级为 readonly`);
}

// 连通性
const home = await req(cfg.url('/'), { redirect: 'follow', timeout: 15000 });
const meta = htmlMeta(home.text);
add(home.status > 0 && home.status < 400, '首页可达', `HTTP ${home.status} ${Math.round(home.ms)}ms${meta.title ? ` · ${meta.title}` : ''}`, { hard: true });

const robots = await req(cfg.url('/robots.txt'), { redirect: 'manual' });
const sitemap = await req(cfg.url('/sitemap.xml'), { redirect: 'manual' });
const robotsHtml = robots.status === 200 && /<html/i.test(robots.text.slice(0, 200));
const sitemapHtml = sitemap.status === 200 && /<html/i.test(sitemap.text.slice(0, 200));
add(true, 'SEO 文件', `robots HTTP ${robots.status}${robotsHtml ? '（返回 HTML，疑似前端回落）' : ''} / sitemap HTTP ${sitemap.status}${sitemapHtml ? '（返回 HTML，疑似前端回落）' : ''}`);

// 浏览器引擎
try {
  const { probeEngines } = await import('./lib/browsers.mjs');
  const engines = await probeEngines(cfg.engines);
  for (const e of engines) {
    if (e.ok) add(true, `引擎 ${e.name}`, e.version ?? '');
    else add(false, `引擎 ${e.name}`, e.reason ?? '不可用');
  }
} catch (e) {
  add(false, 'Playwright', String(e?.message ?? e).slice(0, 180));
  console.log('       → 可先跑 suites/90-fallback.mjs（零依赖），或 npm i && npx playwright install chromium');
}

// 账号
const accounts = accountList(cfg);
if (!accounts.length) skip('账号登录', '未配置 accounts（只能测游客态）');
else if (!cfg.auth.loginApi) skip('账号登录', '未配置 auth.loginApi（可在浏览器里手工验证）');
else {
  for (const acc of accounts) {
    const { jar, status, res } = await loginHttp(cfg.site.apiBaseUrl || cfg.site.baseUrl, acc, cfg.auth);
    if (!loginLooksOk(res)) {
      add(false, `账号 ${acc.role}`, `登录未成功（HTTP ${status}，响应 ${String(res.text ?? '').slice(0, 80)}）——检查凭据/字段名/loginApi`);
      continue;
    }
    let meNote = '';
    if (cfg.auth.mePath) {
      const me = await req(cfg.url(cfg.auth.mePath), { jar, redirect: 'manual' });
      meNote = `，me HTTP ${me.status}`;
    }
    add(true, `账号 ${acc.role}`, `登录成功${meNote}`);
  }
}

// 输出目录
add(true, '输出目录', cfg.paths.root);

console.log('\n' + '-'.repeat(66));
const hard = rows.filter((r) => r.ok === false && r.hard).length;
const soft = rows.filter((r) => r.ok === false && !r.hard).length;
const skipped = rows.filter((r) => r.ok === null).length;
console.log(`硬性问题 ${hard} · 警告 ${soft} · 跳过 ${skipped}`);

if (hard) {
  console.log('\n先解决硬性问题再开跑，否则后续套件结果没有意义。');
  process.exitCode = 1;
} else if (soft) {
  console.log('\n有警告但不阻断：对应能力会以 SKIP 出现在报告“覆盖缺口”里。');
} else {
  console.log('\n自检通过，可以执行 node suites/00-recon.mjs 或 node run-all.mjs。');
}