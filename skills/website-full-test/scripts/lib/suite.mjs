/**
 * 套件生命周期：加载配置、建 Reporter、兜住异常、落盘、设置退出码。
 *
 * 用法：
 *   import { main, readCases } from '../lib/suite.mjs';
 *   await main('10-func', '功能测试', async ({ cfg, rep }) => { ... });
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';
import { Reporter } from './reporter.mjs';

export async function main(id, title, fn) {
  let cfg = null;
  let rep = null;
  try {
    cfg = await loadConfig();
    rep = new Reporter(id, title, cfg);
    if (cfg.intensityDowngraded) {
      console.warn(`[安全] env=production 且未设置 allowProductionWrite=true，强度 ${cfg.requestedIntensity} 已降级为 readonly。`);
    }
    await fn({ cfg, rep });
  } catch (err) {
    const msg = err?.stack ?? String(err);
    if (rep) rep.fail('套件执行异常', msg.slice(0, 2000));
    else console.error(msg);
  } finally {
    if (rep) {
      const out = rep.save(cfg.paths.cases);
      const s = rep.print();
      console.log(`明细：${out}`);
      process.exitCode = s.fail > 0 ? 1 : 0;
    } else {
      process.exitCode = 2;
    }
  }
}

/** 读 cases 目录里已完成的套件结果（跳过 summary 与草稿）。 */
export async function readCases(dir) {
  let files = [];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  return files
    .filter((f) => f.endsWith('.json') && f !== 'summary.json' && !f.endsWith('.suggested.json'))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}