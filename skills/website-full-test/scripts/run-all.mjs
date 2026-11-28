/**
 * 用法：node run-all.mjs [--only 10,20,30] [--stop-on-fail]
 * 默认跑完全部套件（测试报告需要完整覆盖）；加 --stop-on-fail 才会在第一个非零退出的套件后中止。
 * 在 qa-<date> 目录内运行（套件按 cwd 读取 qa.config.mjs）。
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ORDER = ['00-recon', '10-func', '20-api', '30-perf', '40-ui', '50-compat', '60-exception', '70-tracking', '80-regression', '90-fallback'];

const args = process.argv.slice(2);
const onlyArg = args.find((a) => a.startsWith('--only'));
const only = onlyArg ? onlyArg.split('=')[1]?.split(',') ?? args[args.indexOf(onlyArg) + 1]?.split(',') : null;
const stopOnFail = args.includes('--stop-on-fail');

const all = readdirSync(path.join(here, 'suites')).filter((f) => f.endsWith('.mjs')).sort();
const ordered = [
  ...ORDER.map((id) => `${id}.mjs`),
  ...all.filter((f) => !ORDER.includes(f.replace(/\.mjs$/, ''))),
].filter((f) => all.includes(f));
const plan = only ? ordered.filter((f) => only.some((o) => f.startsWith(o.trim()))) : ordered;

const cfg = await loadConfig();
console.log(`\n被测站点：${cfg.site.baseUrl}（${cfg.env}，强度 ${cfg.intensity}）`);
console.log(`计划执行 ${plan.length} 个套件：${plan.join(', ')}\n`);

const results = [];
const runStart = Date.now();
for (const file of plan) {
  const started = Date.now();
  console.log(`\n>>> ${file}`);
  const r = spawnSync(process.execPath, [path.join(here, 'suites', file)], { stdio: 'inherit' });
  results.push({ suite: file.replace(/\.mjs$/, ''), exitCode: r.status ?? 1, ms: Date.now() - started });
  if (stopOnFail && (r.status ?? 1) !== 0) {
    console.log(`\n--stop-on-fail：${file} 返回非零，跳过剩余 ${plan.length - results.length} 个套件`);
    break;
  }
}

// 汇总：只统计本次实际执行过的套件，避免上次遗留的 cases/*.json 混进来
const casesDir = cfg.paths.cases;
const ran = new Set(results.map((r) => r.suite));
const cases = readdirSync(casesDir)
  .filter((f) => f.endsWith('.json') && f !== 'summary.json' && !f.endsWith('.suggested.json'))
  .map((f) => {
    try {
      return JSON.parse(readFileSync(path.join(casesDir, f), 'utf8'));
    } catch {
      return null;
    }
  })
  .filter(Boolean)
  .filter((c) => ran.has(c.suite))
  // 过滤上一轮遗留：只收本轮开始之后写入的结果（崩溃未更新的旧 JSON 会被排除）
  .filter((c) => {
    const t = new Date(c.startedAt ?? 0).getTime();
    return Number.isFinite(t) && t >= runStart - 5000;
  });

const totals = cases.reduce((acc, c) => {
  acc.total += c.summary.total;
  acc.pass += c.summary.pass;
  acc.fail += c.summary.fail;
  acc.skip += c.summary.skip;
  return acc;
}, { total: 0, pass: 0, fail: 0, skip: 0 });

const summary = {
  generatedAt: new Date().toISOString(),
  site: cfg.site,
  env: cfg.env,
  intensity: cfg.intensity,
  cases,
  totals,
  runs: results,
};
writeFileSync(path.join(casesDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');

console.log('\n' + '='.repeat(78));
console.log('套件'.padEnd(18) + '通过'.padStart(6) + '失败'.padStart(6) + '跳过'.padStart(6) + '耗时'.padStart(10));
for (const c of cases) {
  console.log(
    c.title.padEnd(18) +
      String(c.summary.pass).padStart(6) +
      String(c.summary.fail).padStart(6) +
      String(c.summary.skip).padStart(6) +
      `${(c.summary.ms / 1000).toFixed(1)}s`.padStart(10),
  );
}
console.log('-'.repeat(78));
console.log('合计'.padEnd(18) + String(totals.pass).padStart(6) + String(totals.fail).padStart(6) + String(totals.skip).padStart(6));
console.log('='.repeat(78));
console.log(`汇总：${path.join(casesDir, 'summary.json')}`);
console.log('下一步：node report-build.mjs 生成报告草稿，再按 references/triage.md 定性失败项。');

const failedSuites = results.filter((r) => r.exitCode !== 0);
if (failedSuites.length) {
  console.log(`\n有 ${failedSuites.length} 个套件返回非零：${failedSuites.map((s) => s.suite).join(', ')}`);
  console.log('失败不等于缺陷——按 references/triage.md 逐条定性。');
  process.exitCode = 1;
}
