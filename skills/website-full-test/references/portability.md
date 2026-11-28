# 可移植性：任何 AI / 任何工具都能用

本 skill 只依赖两样东西：**被测站点**和**执行者手上的能力**。不要求特定模型、特定 Agent 框架、特定操作系统或特定工具。

## 1. 三条原则

1. **能力探测优先于假设。** 开工先列出手上有什么：浏览器自动化？curl/HTTP 客户端？SSH？截图能力？设计稿？再决定跑哪些阶段。
2. **同一种检查允许不同实现。** “登录后首页可访问”可以用 Playwright、Selenium、浏览器 MCP、curl + Cookie、甚至人工点击完成；判定标准相同，报告里注明用的是什么方法。
3. **降级要显式。** 能力缺失 → 换等价手段 → 仍不可行则记为“覆盖缺口”，绝不用“通过”顶替。

## 2. 能力 → 实现对照

| 检查 | 首选实现 | 备选 1 | 备选 2 | 备选 3 |
|---|---|---|---|---|
| 页面可达/跳转 | Playwright `page.goto` | curl `-L -o /dev/null -w '%{http_code} %{url_effective}'` | 浏览器 MCP 打开并读 DOM | 人工点击 + 截图 |
| 表单提交 | Playwright `fill/submit` | HTTP POST（需知道字段名） | 浏览器 MCP 填表 | 人工 |
| 控制台错误 | Playwright `page.on('console')` | CDP `Runtime.consoleAPICalled` | 浏览器 DevTools 人工看 | — |
| 断网/慢网 | `context.setOffline` / CDP `Network.emulateNetworkConditions` | DevTools 节流 | 改 hosts 指向黑洞地址 | 人工拔网（不推荐） |
| 截图 | Playwright `screenshot` | CDP `Page.captureScreenshot` | 浏览器 MCP 截图 | 系统截图工具 |
| 接口/权限/注入 | Node `fetch` / `scripts/lib/http.mjs` | curl | PowerShell `Invoke-WebRequest` | Python `requests` |
| 性能指标 | `performance.getEntriesByType('navigation')` | `curl -w` 计时（仅 TTFB） | Lighthouse CLI | 浏览器 Performance 面板 |
| 兼容矩阵 | Playwright engines | 系统 Chrome/Edge/Firefox 手动 + 截图 | BrowserStack 等云真机 | 只测单引擎并声明 |
| SSH 取证 | `ssh` / `plink` | 云控制台 VNC | 让用户代跑命令并把输出贴回 | — |

## 3. 零依赖底座：`suites/90-fallback.mjs`

只要求 **Node 18+**（自带 `fetch`），不装 Playwright 也能跑：

- 可达性、响应头（nosniff / frame / referrer / CORS 通配）、`Server` 指纹；
- 未知路径的 404 语义（含 SPA 回落判定）与 `robots/sitemap` 回落识别；
- 固定敏感路径探测（`.env`、`.git/config`、swagger、actuator，按内容特征判定）；
- 登录（兼容 HTTP 200 + 业务码）、Cookie 属性、登录后会话探针；
- 未登录拦截、跨角色越权（需配置 `checks.api` + 账号）；
- CORS 随机 Origin 反射检测；
- 注入载荷（**仅 L2+**）、限流观察（**仅 L2+**）；
- `sitemap.xml` 路由批量探活。

导出 `cases/90-fallback.json`。它能覆盖报告里“接口与安全”的大部分结论，避免“没装浏览器就交白卷”。**它不测**：登出（需 `10-func`）、500 兜底页（需 `checks.errorPath`）、超大/非法参数（需自定义 `checks.api`）、上传与 UI。

## 4. 换 shell / 换系统

| 场景 | 命令等价 |
|---|---|
| Bash | `curl -sS -o /dev/null -w '%{http_code}\n' URL` |
| PowerShell | `Invoke-WebRequest -Uri URL -MaximumRedirection 0` / `curl.exe` |
| cmd | `curl.exe -s -o NUL -w "%{http_code}" URL` |
| 路径分隔 | 脚本内部一律 `node:path`，不要硬编码 `\\` 或 `/` |

非 Windows 重点：

- Chromium 需要 `--no-sandbox`（CI/容器内 root 用户）；
- Playwright 浏览器安装：`npx playwright install chromium firefox`（内网/离线环境需提前装或用 `channel: chrome|msedge` 复用系统浏览器）；
- Firefox 的 Playwright 构建与系统 Firefox 不是同一个，兼容矩阵里要写清用的是哪个版本。

## 5. 换 AI / 换 Agent 框架

skill 目录是**普通文件**（`SKILL.md` + `references/` + `scripts/`），任何框架读取即可：

- Claude Code / Codex / Cursor / 自研 Agent：把本目录放进其 skills 或规则目录，或直接把 `SKILL.md` 内容贴进对话；
- 没有 skill 机制的模型：把 `SKILL.md` 作为提示词，把 `references/checklist.md` 作为待办清单；
- 没有文件系统的模型：只喂 `SKILL.md` + `report-template.md`，用对话收集证据。

为了让任意模型都能照做，遵守：

- 所有判定都写**可观察条件**（状态码、文本、计算样式、耗时），不写“看起来正常”；
- 所有产出写**固定路径与格式**（`cases/*.json`、`shots/*.png`、`report.md`）；
- 不依赖隐含上下文：报告要能让没参与测试的人复现。

## 6. 最小可行测试（时间/工具极度受限）

按优先级取前四层，仍然能出结论：

1. 主链路状态码与跳转（HTTP）；
2. 登录 + 一个越权用例（HTTP 换 Cookie）；
3. 响应头与错误泄露（HTTP）；
4. 404/500 兜底页（HTTP）；
5. 若能开浏览器：首屏截图 + 控制台错误 + 一次表单空提交；
6. 若能 SSH：日志里 5xx 计数与慢请求。

报告里明确“本轮为最小可行范围”，并列出未覆盖项。