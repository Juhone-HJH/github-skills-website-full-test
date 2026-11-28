/**
 * 断言收集器：每个套件一个实例，结果落 cases/<id>.json。
 * 记录里带 severity/evidence，方便直接生成报告表格。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export class Reporter {
  constructor(id, title, cfg) {
    this.id = id;
    this.title = title;
    this.cfg = cfg;
    this.rows = [];
    this.startedAt = new Date().toISOString();
    this.t0 = Date.now();
    this.n = 0;
  }

  /** pass: true|false|null(跳过) */
  add({ name, pass, detail = '', severity = '', evidence = '', tag = '', skipped = false, triage = '', defectId = '', expected = '', repro = '' }) {
    this.n += 1;
    const row = {
      id: `${this.id}-${String(this.n).padStart(3, '0')}`,
      name,
      pass: skipped ? null : Boolean(pass),
      detail: String(detail ?? ''),
      severity,
      evidence,
      tag,
      skipped,
      // 定性字段：非缺陷/缺陷；供 report-build 分列统计
      triage,
      defectId,
      expected,
      repro,
    };
    this.rows.push(row);
    const tagText = skipped ? 'SKIP' : row.pass ? 'PASS' : 'FAIL';
    console.log(`[${tagText}] ${row.name}${row.detail ? ' :: ' + row.detail : ''}`);
    return row.pass;
  }

  check(name, pass, detail = '', extra = {}) {
    return this.add({ name, pass, detail, ...extra });
  }

  equal(name, actual, expected, detail = '', extra = {}) {
    const same = JSON.stringify(actual) === JSON.stringify(expected);
    return this.add({
      name,
      pass: same,
      detail: `${detail}${detail ? ' | ' : ''}实际=${JSON.stringify(actual)} 期望=${JSON.stringify(expected)}`,
      ...extra,
    });
  }

  ok(name, detail = '', extra = {}) {
    return this.add({ name, pass: true, detail, ...extra });
  }

  fail(name, detail = '', extra = {}) {
    return this.add({ name, pass: false, detail, ...extra });
  }

  skip(name, why, extra = {}) {
    return this.add({ name, pass: null, detail: why, skipped: true, ...extra });
  }

  get summary() {
    const pass = this.rows.filter((r) => r.pass === true).length;
    const fail = this.rows.filter((r) => r.pass === false).length;
    const skip = this.rows.filter((r) => r.skipped).length;
    return { suite: this.id, title: this.title, pass, fail, skip, total: this.rows.length, ms: Date.now() - this.t0 };
  }

  print() {
    const s = this.summary;
    console.log('\n' + '='.repeat(72));
    console.log(`${s.title} (${s.suite}): 通过 ${s.pass} / 失败 ${s.fail} / 跳过 ${s.skip} / 共 ${s.total}  (${s.ms}ms)`);
    for (const r of this.rows.filter((x) => x.pass === false)) console.log(`  FAIL ${r.name} :: ${r.detail}`);
    for (const r of this.rows.filter((x) => x.skipped)) console.log(`  SKIP ${r.name} :: ${r.detail}`);
    console.log('='.repeat(72) + '\n');
    return s;
  }

  save(dir) {
    const out = path.join(dir, `${this.id}.json`);
    mkdirSync(path.dirname(out), { recursive: true });
    const payload = {
      suite: this.id,
      title: this.title,
      startedAt: this.startedAt,
      finishedAt: new Date().toISOString(),
      env: {
        skillVersion: this.cfg?.skillVersion ?? '',
        baseUrl: this.cfg?.site?.baseUrl,
        apiBaseUrl: this.cfg?.site?.apiBaseUrl,
        environment: this.cfg?.env,
        intensity: this.cfg?.intensity,
        intensityRequested: this.cfg?.requestedIntensity,
        intensityDowngraded: this.cfg?.intensityDowngraded,
        node: process.version,
        platform: `${process.platform} ${process.arch}`,
      },
      summary: this.summary,
      rows: this.rows,
    };
    writeFileSync(out, JSON.stringify(payload, null, 2), 'utf8');
    return out;
  }
}