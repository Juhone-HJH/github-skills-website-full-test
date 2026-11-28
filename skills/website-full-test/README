# website-full-test

一个与 AI、工具、操作系统无关的「网站全量测试」skill：给出站点（本地源码 / 已部署 URL / 已部署 + SSH），产出一份可交付的中文测试报告。

## 内容

```
SKILL.md                    执行协议：接入模式、流程、铁律、判定口径、报告契约
references/
  access-and-environments.md  本地起服、SSH 隧道、远程取证、只读查库
  portability.md              换 AI / 换工具 / 降级路径 / 最小可行测试
  checklist.md                功能、接口、兼容、UI、性能、异常、埋点检查项
  execution.md                配置、套件运行、视口/断网/性能采集、排错
  security.md                 强度分级、载荷、停止条件、脱敏
  triage.md                   FAIL 定性、误报模式、定级校准
  report-template.md          报告骨架与自检清单
scripts/
  doctor.mjs                  开工自检（配置/连通性/引擎/账号）
  run-all.mjs                 顺序执行并汇总（只统计本轮结果）
  report-build.mjs            从 cases/*.json 生成报告草稿
  lib/                        配置、断言、HTTP、浏览器、页面操作、性能统计、签名比对
  suites/                     00 侦察 … 90 零依赖兜底，共 10 个套件
  qa.config.example.mjs       配置模板
```

## 安装到任意 AI / 软件

skill 就是普通 Markdown + Node 脚本，按宿主的约定放进去即可：

| 宿主 | 放哪里 |
|---|---|
| DeepSeek Harness | `~/.dsh/skills/website-full-test/`（本仓库即该结构） |
| Claude Code | `~/.claude/skills/website-full-test/` |
| Cursor / Windsurf | 项目 `.cursor/rules/` 或宿主 skills 目录，或直接把 `SKILL.md` 贴进上下文 |
| 自研 Agent | 读 `SKILL.md` 作为系统提示，按需读 `references/*`，`scripts/` 复制到工作区执行 |
| 无文件系统 | 只喂 `SKILL.md` + `references/report-template.md`，用对话收集证据 |

## 快速开始

```powershell
mkdir qa-20260101; cd qa-20260101
Copy-Item -Recurse "<skill>/scripts/*" .
Copy-Item qa.config.example.mjs qa.config.mjs   # 填 baseUrl、env、账号、auth 选择器
npm i; npx playwright install chromium firefox  # 可选，没装也能跑 90-fallback
node doctor.mjs                                 # 自检：配置/连通/引擎/账号
node suites/00-recon.mjs                        # 侦察，回填 checks
node run-all.mjs                                # 全量
node report-build.mjs                           # 生成 report-draft.md
```

跑完按 `references/triage.md` 给失败项定性，在 `cases/*.json` 对应行写 `triage:"non-defect"` 或 `defectId`，再跑一次 `report-build.mjs`，失败的“已认定/已排除/待定性”三列会自动分账。

> `qa.config.mjs` 含账号口令：不要连同 `cases/`、`shots/` 一起交付；交付前删除或改环境变量注入。

## 已验证

在本地 fixture 站点（登录、表单、接口、404、埋点、限流、断网提示）上端到端跑通：
10 个套件、219 条断言、216 通过、0 失败、3 跳过（未配置 500 路径 / 无 POST 用例 / 无 sitemap），
跳过项均带原因出现在结果里。兼容矩阵为 **3 引擎 × 2 视口 × 2 页面 = 12 格全通过**
（Chromium 141.0.7390.37 / Edge 157.0.4341.42 / Firefox 142.0.1；Firefox 不支持 isMobile，移动视口自动降级并在结果里留说明）。
证据见 `default-workspace/qa/selfcheck/`（cases、shots、fixture、配置、report-draft.md）。

另有一个**缺陷复现站** `qa/selfcheck-spa/`（`spa-server.mjs` + 配置，SPA 全回落 + CORS 反射 + HTTP 200 业务码），
用来证明检查确实能抓到真实缺陷而不是只在健康站点上全绿：命中 17 条（404 语义、CORS 反射、断网无提示、安全响应头缺失）。
`doctor.mjs` 在该站点上也会正确把“HTTP 200 + code:1001”的登录判为未成功。

## 设计取向

- **证据优先**：每条结论都能落到状态码、响应片段、截图或计算样式。
- **拒绝假通过**：没工具、没账号、没设计稿都记为覆盖缺口，不用“通过”顶替。
- **可降级**：Playwright 缺失 → 零依赖 HTTP 套件；没有 SSH → 只做黑盒；没有设计稿 → 只做 WCAG 与站内一致性。
- **不改业务代码**：只加测试脚本与带前缀的测试数据，结束清理。
