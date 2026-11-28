# 执行手册：环境、套件、采集与排错

## 1. 一次性准备

```powershell
# 建产出目录并复制资产
$run = ".\qa-$(Get-Date -Format yyyyMMdd)"
New-Item -ItemType Directory -Force $run | Out-Null
Copy-Item -Recurse "<skill>\scripts\*" $run
cd $run
Copy-Item qa.config.example.mjs qa.config.mjs

# 安装浏览器驱动（有 Playwright 时）
npm install            # 或 pnpm i，见 package.json
npx playwright install chromium firefox

node doctor.mjs        # 先自检：配置/连通性/引擎/账号
```

Linux/macOS 同理，用 `cp -r`。**没有 Node 时脚本无法运行**（90-fallback 本身也是 Node）：只能用 curl/PowerShell 做接口层断言，或按 `references/checklist.md` 人工执行，并在报告里标明方法。

## 2. 配置 `qa.config.mjs`

```js
export default {
  site: {
    name: '被测站',
    baseUrl: 'http://localhost:3001',
    apiBaseUrl: 'http://localhost:3100',   // 同源可留空
  },
  env: 'staging',            // production | staging | local；不填按 production 处理
  intensity: 'standard',     // readonly | standard | maximum
  allowProductionWrite: false, // env=production 时，写操作（提交/上传/重复提交）需显式 true

  accounts: {
    user:  { role: 'user',  email: 'demo@example.com', password: '******' },
    admin: { role: 'admin', email: 'admin@example.com', password: '******' },
  },
  auth: {
    loginPath: '/login',
    emailSelector: 'input[name="email"]',
    passwordSelector: 'input[name="password"]',
    submitSelector: 'form',
    successPathPrefix: '/dashboard',   // 登录后应进入的前缀
    loginApi: '/api/auth/login',       // 有接口登录时（HTTP 层用）
    mePath: '/api/me',                 // 可选：会话探针，用于验证登录/登出是否真的生效
  },
```

### Bearer / JWT 站点（登录返回 token 而不是 Set-Cookie）

```js
  auth: {
    // ...页面登录字段同上
    loginApi: '/api/v1/auth/login',
    emailField: 'username',       // 请求体里的账号字段名（默认 email，失败会自动退试 username）
    passwordField: 'password',
    tokenPath: ['data.access_token', 'access_token'],  // 响应里取令牌的路径，可给多个候选
    tokenHeader: 'authorization', // 默认；部分站点用 X-Token
    tokenPrefix: 'Bearer ',       // 默认
    logoutMethod: 'POST',         // 默认 GET；登出接口是 POST 时必填
    mePath: '/api/v1/auth/me',
  },

  // 侦察结果回填：页面、表单、接口、埋点
  checks: {
    pages: [
      { path: '/', expectText: '首页标题' },
      { path: '/pricing', expectText: '价格' },
    ],
    forms: [
      { path: '/contact', selector: 'form#contact', required: ['email','message'] },
    ],
    dialogs: [                        // 可选：原生弹窗；clickText 必填，action 默认 dismiss
      { path: '/settings', clickText: '删除', action: 'dismiss' },
    ],
    uploads: [                        // 可选：上传；会真实落盘，生产需 allowProductionWrite
      { path: '/files', selector: 'input[type=file]', submitText: '上传' },
    ],
    errorPath: '',                    // 可选：能触发 500 的路径，用于验证 500 兜底页
    api: [
      { method: 'GET',  path: '/api/me', role: 'user', expect: 200 },
      { method: 'GET',  path: '/api/admin/users', role: 'user', expect: 403 },
      { method: 'GET',  path: '/api/admin/users', role: 'admin', expect: 200 },
    ],
  },

  viewports: [
    { name: 'desktop-1920', width: 1920, height: 1080 },
    { name: 'desktop-1440', width: 1440, height: 900 },
    { name: 'laptop-1366',  width: 1366, height: 768 },
    { name: 'tablet-768',   width: 768,  height: 1024, isMobile: true, hasTouch: true },
    { name: 'mobile-390',   width: 390,  height: 844,  isMobile: true, hasTouch: true },
  ],
  engines: ['chromium', 'msedge', 'chrome', 'firefox'],

  perf: { rounds: 10, concurrency: [10, 50, 100], timeoutMs: 20000 },
  tracking: { patterns: ['/collect', '/gtag', '/api/events', 'google-analytics'] },
  security: { payloads: 'standard' },   // standard | extended
  design: { grid: 4, tokens: {} },      // grid 填了才按间距网格判违规；tokens 无设计稿留空
  page: { waitUntil: 'load', settleMs: 400, idleTimeoutMs: 3000 }, // SPA 建议不要用 networkidle
  outDir: '.',                          // 相对本目录
};
```

`site.apiBaseUrl` 留空表示与 Web 同源。所有路径都相对站点根，不要写完整域名。

## 3. 套件清单与运行

| 命令 | 产出 | 耗时量级 |
|---|---|---|
| `node doctor.mjs` | 自检：配置/连通/引擎/账号 | <1 min |
| `node suites/00-recon.mjs` | `cases/00-recon.json` + 控制台摘要 | 1–3 min |
| `node suites/10-func.mjs` | `cases/10-func.json` | 3–10 min |
| `node suites/20-api.mjs` | `cases/20-api.json` | 1–5 min |
| `node suites/30-perf.mjs` | `cases/30-perf.json` | 2–5 min |
| `node suites/40-ui.mjs` | `cases/40-ui.json` | 1–3 min |
| `node suites/50-compat.mjs` | `cases/50-compat.json` + 每格截图 | 5–15 min |
| `node suites/60-exception.mjs` | `cases/60-exception.json` | 3–8 min |
| `node suites/70-tracking.mjs` | `cases/70-tracking.json` | 1–3 min |
| `node suites/80-regression.mjs` | `cases/80-regression.json` | 看用例数 |
| `node suites/90-fallback.mjs` | `cases/90-fallback.json`（零依赖） | 1–3 min |
| `node run-all.mjs` | 汇总 `cases/summary.json`（只统计本轮） | 全量 |
| `node report-build.mjs` | `report-draft.md`（统计/失败/跳过/证据） | <1 min |

编排建议：先 `00`，回填配置，再并行 `10/20/30/40/60/70`，最后 `50`（最慢）与 `80`。

## 4. 浏览器引擎

- `chromium`：Playwright 自带，最稳；
- `msedge` / `chrome`：用系统安装的浏览器（`channel`），版本更接近用户；
- `firefox`：Playwright 自带构建；与系统 Firefox 版本不同，报告要写清。

探测不到某引擎时套件写 `SKIP + 原因`，不要伪造通过。headless 下某些动画/滚动行为与有头不同，交互类失败要先用有头复现。

## 5. 视口与移动端

移动端不只改宽度：`isMobile: true`、`hasTouch: true`、必要时设 `userAgent`。检查项：横向溢出、固定定位遮挡、触控目标尺寸、输入法弹起后表单是否可见、横屏（844×390）。

## 6. 网络异常

```js
await context.setOffline(true);              // 断网
await context.setOffline(false);

const cdp = await context.newCDPSession(page); // 慢网
await cdp.send('Network.emulateNetworkConditions', {
  offline: false, latency: 2000,
  downloadThroughput: 50 * 1024, uploadThroughput: 20 * 1024,
});
```

判定：断网时应有明确错误提示与重试入口；恢复网络后页面能自愈（不需要整页刷新算加分）。

## 7. 性能采集

```js
const nav = await page.evaluate(() => {
  const n = performance.getEntriesByType('navigation')[0];
  return { ttfb: n.responseStart - n.startTime, dcl: n.domContentLoadedEventEnd - n.startTime,
           load: n.loadEventEnd - n.startTime, transfer: n.transferSize };
});
const lcp = await page.evaluate(() => new Promise((res) => {
  new PerformanceObserver((l) => { const e = l.getEntries().at(-1); res(e ? e.startTime : 0); })
    .observe({ type: 'largest-contentful-paint', buffered: true });
  setTimeout(() => res(0), 3000);
}));
```

并发：对同一批只读接口按 `10/50/100` 递增，记录状态码分布与 p50/p95/p99；**递增过程中出现错误率 >1% 或 p95 翻 3 倍即停止加档**。

本机环境结论只能写“本机/内网”，不能外推生产。

## 8. 清理

- 关闭自建进程/容器，关掉 SSH 隧道（记录 PID 或 `pkill -f "ssh -N -L"` 前先确认只杀自己的）；
- 删除 `qa-<ts>-` 前缀的测试数据与临时上传；
- 恢复被改的状态（开关、排序、配置）；
- 保留 `cases/` 与 `shots/` 作为证据，报告里引用相对路径。

## 9. 排错

| 现象 | 处理 |
|---|---|
| `Executable doesn't exist` | `npx playwright install`，或改 `channel` 用系统浏览器 |
| 只装了系统 Edge、`chromium` 报 headless_shell 缺失 | 用 `engines: ['msedge']`；或 `npx playwright install chromium`；脚本已内置“headless 失败退回有头”兜底 |
| `playwright install` 卡在解压不动（zip 已下完但目录是空的） | 安装器在 Windows 上可能卡在解压/依赖校验；手动解压 zip 到 `%LOCALAPPDATA%\ms-playwright\<browser>-<rev>`，并创建 `INSTALLATION_COMPLETE` 空文件 |
| 启动报 `winldd-1007\PrintDeps.exe` 缺失 | 补 winldd 依赖：下载 `builds/winldd/1007/winldd-win64.zip` 解压到 `%LOCALAPPDATA%\ms-playwright\winldd-1007`，同样放 `INSTALLATION_COMPLETE` |
| Firefox 在移动视口报 `isMobile is not supported` | 脚本会自动降级为 viewport+hasTouch 并记一条说明；若仍失败，该格记 SKIP，矩阵其余格继续 |
| 强度显示 readonly、表单/上传都跳过 | `env=production` 时默认只读；确认授权后设 `allowProductionWrite: true` 或把 `env` 改成 staging |
| 报告数字比预期多/旧套件混进来 | 用 `run-all.mjs`（只统计本轮）；直接 `report-build` 会读当前 `cases/` 全部文件，先清理旧 JSON |
| 页面一直 `authenticating` | 检查登录接口/Cookie `SameSite`；隧道下改用 127.0.0.1 |
| 点击无效 | 元素被遮罩、`pointer-events:none`、动画未结束；先 `scrollIntoView` 再 `dispatchEvent` 兜底 |
| 断言随机失败 | 加等待条件（文本/URL/网络空闲），不要 `sleep` 堆时长；连续两次仍随机则记“不稳定” |
| 截图空白 | 页面未完成渲染；等 `networkidle` 或关键选择器出现再截 |
| 中文乱码 | 终端编码与文件编码统一为 UTF-8；PowerShell 先 `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)` |