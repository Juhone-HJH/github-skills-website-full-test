/**
 * 80 回归：复跑 regressions.json 里的历史缺陷用例，并汇总前序套件失败项。
 *
 * regressions.json 格式（放在 qa.<date> 目录）：
 * [
 *   { "id": "Q1", "title": "完课判定可绕过", "level": "P0",
 *     "method": "GET", "path": "/api/lessons/xxx", "role": "user",
 *     "expectStatus": 200, "expectText": "\"done\": false",
 *     "expectAbsent": "\"done\": true" }
 * ]
 * 期望状态/文本全满足 → 记为已修复；否则未修复。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { main, readCases } from '../lib/suite.mjs';
import { accountList } from '../lib/config.mjs';
import { req, join, loginHttp } from '../lib/http.mjs';

await main('80-regression', '缺陷回归', async ({ cfg, rep }) => {
  const file = `${cfg.paths.root}/regressions.json`;
  let entries = [];
  if (!existsSync(file)) {
    rep.skip('回归用例', `缺少 ${file}；把历史缺陷按模板写成数组后可复跑`);
  } else {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    entries = Array.isArray(parsed) ? parsed : [];
    if (!entries.length) rep.skip('回归用例', 'regressions.json 为空');
  }

  // 角色会话
  const jars = new Map();
  for (const acc of accountList(cfg)) {
    if (!cfg.auth.loginApi) break;
    const { jar, status } = await loginHttp(cfg.site.apiBaseUrl || cfg.site.baseUrl, acc, cfg.auth);
    if (status < 400) jars.set(acc.role, jar);
  }

  const notFixed = [];
  for (const e of entries) {
    const jar = e.role ? jars.get(e.role) : undefined;
    const url = join(cfg.site.apiBaseUrl || cfg.site.baseUrl, e.path);
    const r = await req(url, { method: e.method ?? 'GET', body: e.body, jar, redirect: 'manual', timeout: cfg.perf.timeoutMs ?? 15000 });
    const statusOk = e.expectStatus === undefined || r.status === e.expectStatus;
    const textOk = !e.expectText || r.text.includes(e.expectText);
    const absentOk = !e.expectAbsent || !r.text.includes(e.expectAbsent);
    const fixed = statusOk && textOk && absentOk;

    rep.check(`${e.id} ${e.title}`, fixed, fixed
      ? '符合修复后预期'
      : `HTTP ${r.status}；期望状态=${e.expectStatus ?? '任意'}；应含=${e.expectText ?? '-'}；不应含=${e.expectAbsent ?? '-'}`, {
      severity: e.level ?? 'P2',
      tag: 'regression',
      evidence: r.text.slice(0, 200),
    });
    if (!fixed) {
      notFixed.push({ id: e.id, title: e.title, level: e.level ?? 'P2', path: e.path, method: e.method ?? 'GET', actual: `HTTP ${r.status}`, expected: e.expectText ? `包含 ${e.expectText}` : `状态 ${e.expectStatus ?? '任意'}` });
    }
  }

  if (notFixed.length) {
    const out = `${cfg.paths.cases}/regressions.suggested.json`;
    writeFileSync(out, JSON.stringify(notFixed, null, 2), 'utf8');
    rep.ok('回归建议清单', `${notFixed.length} 条未修复，已写入 ${out}`);
  }

  // 前序套件失败项汇总
  const cases = await readCases(cfg.paths.cases);
  const failed = cases
    .filter((c) => c.suite !== '80-regression')
    .flatMap((c) => (c.rows ?? []).filter((x) => x.pass === false).map((x) => ({ suite: c.suite, name: x.name, detail: x.detail })));
  rep.ok('前序失败项汇总', failed.length ? `${failed.length} 条待复核（明细见 cases/*.json）` : '没有失败项');
  for (const f of failed.slice(0, 20)) {
    rep.skip(`待复核 [${f.suite}] ${f.name}`, '来自前序套件失败项，未自动复跑；按 triage 定性后写入 regressions.json 才能纳入回归');
  }
  if (failed.length > 20) rep.ok('其余失败项', `另有 ${failed.length - 20} 条，见 cases/*.json`);
});