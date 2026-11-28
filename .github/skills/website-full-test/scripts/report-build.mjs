/**
 * 报告草稿生成：把 cases/*.json 汇总成 report-draft.md，统计数字不会和人手填的对不上。
 * 用法：node report-build.mjs [--out report.md]
 * 生成后人工补：缺陷复现步骤、影响面、修复建议、结论。
 */
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './lib/config.mjs';

const cfg = await loadConfig();
const outArg = process.argv.indexOf('--out');
const outFile = path.resolve(process.cwd(), outArg > -1 ? process.argv[outArg + 1] : 'report-draft.md');

const summaryFile = path.join(cfg.paths.cases, 'summary.json');
let cases = [];
if (existsSync(summaryFile)) {
  cases = JSON.parse(readFileSync(summaryFile, 'utf8')).cases ?? [];
} else {
  cases = readdirSync(cfg.paths.cases)
    .filter((f) => f.endsWith('.json') && f !== 'summary.json' && !f.endsWith('.suggested.json'))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(path.join(cfg.paths.cases, f), 'utf8'));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

const rows = cases.flatMap((c) => (c.rows ?? []).map((r) => ({ ...r, suite: c.suite, suiteTitle: c.title })));
const totals = rows.reduce(
  (a, r) => {
    a.total += 1;
    if (r.skipped) a.skip += 1;
    else if (r.pass === true) a.pass += 1;
    else if (r.pass === false) a.fail += 1;
    return a;
  },
  { total: 0, pass: 0, fail: 0, skip: 0 },
);

const fails = rows.filter((r) => r.pass === false);
const defects = fails.filter((r) => r.defectId || r.triage === 'defect');
const nonDefects = fails.filter((r) => r.triage === 'non-defect');
const pending = fails.filter((r) => !defects.includes(r) && !nonDefects.includes(r));

const SEV = ['P0', 'P1', 'P2', 'P3', ''];
const bySev = (list) => SEV.map((s) => ({ sev: s || '未定级', items: list.filter((r) => (r.severity ?? '') === s) })).filter((g) => g.items.length);
const skips = rows.filter((r) => r.skipped);
const perf = rows.filter((r) => r.tag === 'perf');
const security = rows.filter((r) => r.tag === 'security' || r.tag === 'authz');
const ui = rows.filter((r) => r.tag === 'ui');
const compat = rows.filter((r) => /\/[a-z]+-[\w-]+ \//.test(r.name) || /导航可点击/.test(r.name));

const when = new Date().toLocaleString('zh-CN', { hour12: false });
const md = [];
const p = (s = '') => md.push(s);

p(`# ${cfg.site.name} 测试报告（草稿）`);
p();
p(`> 由 report-build.mjs 于 ${when} 自动生成，skill v${cfg.skillVersion}。数字来自 cases/*.json；` +
  `缺陷复现步骤、影响面、修复建议与最终结论需人工补全（模板见 references/report-template.md）。`);
p();
p('| 项目 | 内容 |');
p('|---|---|');
p(`| 被测地址 | ${cfg.site.baseUrl} |`);
p(`| API 地址 | ${cfg.site.apiBaseUrl || '（同源）'} |`);
p(`| 环境 | ${cfg.env} |`);
p(`| 强度 | ${cfg.intensity}${cfg.intensityDowngraded ? `（请求 ${cfg.requestedIntensity}，因生产保护降级为只读）` : ''} |`);
p(`| 产出时间 | ${when} |`);
p(`| 执行套件 | ${cases.map((c) => c.title).join('、')} |`);
p(`| 断言总数 | ${totals.total} |`);
p(`| 通过 / 失败 / 跳过 | ${totals.pass} / ${totals.fail} / ${totals.skip} |`);
p(`| 已认定缺陷 / 已排除非缺陷 / 待定性 | ${defects.length} / ${nonDefects.length} / ${pending.length} |`);
p();

p('## 一、执行统计');
p();
p('| 套件 | 断言 | 通过 | 失败 | 跳过 | 耗时 |');
p('|---|---:|---:|---:|---:|---:|');
for (const c of cases) {
  p(`| ${c.title} | ${c.summary.total} | ${c.summary.pass} | ${c.summary.fail} | ${c.summary.skip} | ${(c.summary.ms / 1000).toFixed(1)}s |`);
}
p(`| **合计** | **${totals.total}** | **${totals.pass}** | **${totals.fail}** | **${totals.skip}** | — |`);
p();
p(`> 口径：失败 ${totals.fail} 条 = 已认定缺陷 ${defects.length} + 已排除非缺陷 ${nonDefects.length} + 待定性 ${pending.length}。` +
  `定性方法见 references/triage.md；在 cases/*.json 的对应行写入 \`triage: "non-defect"\` 或 \`defectId\` 后重跑本脚本，统计会自动分列。`);
p();

p('## 二、已认定缺陷');
p();
if (!defects.length) {
  p('尚未标记任何缺陷（在 cases 行上写 `defectId` 后重跑即可进入本节）。');
  p();
} else {
  p('| 编号 | 级别 | 套件 | 断言 | 实际/详情 | 证据 |');
  p('|---|---|---|---|---|---|');
  for (const r of defects) p(`| ${r.defectId || '-'} | ${r.severity || '-'} | ${r.suiteTitle} | ${r.name} | ${String(r.detail).slice(0, 160)} | ${String(r.evidence).slice(0, 120)} |`);
  p();
}

p('## 三、待定性失败（逐条复核）');
p();
if (!pending.length) {
  p('无待定性失败。');
  p();
} else {
  p('> 失败 ≠ 缺陷：先排除环境问题、脚本问题、口径问题（references/triage.md），再决定进“已认定缺陷”还是“已排除”。');
  p();
  for (const g of bySev(pending)) {
    p(`### ${g.sev}（${g.items.length} 条）`);
    p();
    for (const r of g.items) {
      p(`- **${r.name}**（${r.suiteTitle} / ${r.id}）— ${String(r.detail).slice(0, 300)}`);
      if (r.evidence) p(`  - 证据：${String(r.evidence).slice(0, 300)}`);
    }
    p();
  }
}

p('## 四、已排除（非缺陷）');
p();
if (!nonDefects.length) {
  p('尚未标记（在 cases 行上写 `triage: "non-defect"` 后重跑即可进入本节）。');
} else {
  p('| 套件 | 断言 | 排除理由 |');
  p('|---|---|---|');
  for (const r of nonDefects) p(`| ${r.suiteTitle} | ${r.name} | ${String(r.detail).slice(0, 200)} |`);
}
p();

p('## 五、覆盖缺口（跳过项）');
p();
if (!skips.length) p('无跳过项。');
else {
  p('| 套件 | 跳过项 | 原因 |');
  p('|---|---|---|');
  for (const r of skips) p(`| ${r.suiteTitle} | ${r.name} | ${String(r.detail).slice(0, 200)} |`);
}
p();

p('## 六、性能数据（原始断言）');
p();
if (!perf.length) p('本轮未采集（跳过或无可用用例）。');
else for (const r of perf) p(`- ${r.pass === false ? '❌' : r.skipped ? '⏭' : '✅'} ${r.name}：${r.detail}`);
p();

p('## 七、安全与权限（原始断言）');
p();
if (!security.length) p('本轮未执行。');
else for (const r of security) p(`- ${r.pass === false ? '❌' : r.skipped ? '⏭' : '✅'} ${r.name}：${r.detail}`);
p();

p('## 八、UI 与兼容（原始断言）');
p();
if (!ui.length && !compat.length) p('本轮未执行。');
else for (const r of [...ui, ...compat]) p(`- ${r.pass === false ? '❌' : r.skipped ? '⏭' : '✅'} ${r.name}：${r.detail}`);
p();

p('## 九、缺陷清单（人工补全）');
p();
p('| 编号 | 级别 | 标题 | 复现 | 期望 | 证据 | 影响 | 建议 |');
p('|---|---|---|---|---|---|---|---|');
p('| Q1 | | | | | | | |');
p();

p('## 十、结论（人工补全）');
p();
p('- 可上线 / 有条件上线（列出条件）/ 不可上线：');
p('- 阻塞项：');
p('- 遗留风险与覆盖缺口：');
p();
p('> 交付前删除 `qa.config.mjs`（含账号口令）或改用环境变量注入；确认 report.md 中无明文密码与真实用户隐私数据。');
p();

writeFileSync(outFile, md.join('\n'), 'utf8');
console.log(`报告草稿：${outFile}`);
console.log(`统计：断言 ${totals.total} / 通过 ${totals.pass} / 失败 ${totals.fail} / 跳过 ${totals.skip}`);
console.log(`失败分列：已认定缺陷 ${defects.length} / 已排除非缺陷 ${nonDefects.length} / 待定性 ${pending.length}`);
console.log('下一步：按 references/triage.md 复核待定性项，在 cases 行上标记后重跑本脚本，再补全缺陷清单与结论。');