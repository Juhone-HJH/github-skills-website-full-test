# website-full-test

一个与 AI、工具、操作系统无关的「网站全量测试」skill：给出站点（本地源码 / 已部署 URL / 已部署 + SSH），产出一份可交付的中文测试报告。

## 内容

```
index.js                     DSH 插件入口：把 skills/ 下的技能注册成 skill provider
cordis.patch.yaml            插件行：insert -> name: ./index.js
icon.svg                     插件图标
skills/website-full-test/
  SKILL.md                   执行协议：接入模式、流程、铁律、判定口径、报告契约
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

## 安装

### DeepSeek Harness：插件方式（推荐）

```
dsh plugin add github:Juhone-HJH/github-skills-website-full-test
```

或在 **Plugins** 页面点 **Add plugin** 填仓库地址。安装后技能名就是 `website-full-test`，
文件全部留在包里，不需要往 `~/.dsh/skills` 复制任何东西；升级用 `dsh plugin` 重装即可。

插件做了什么：`cordis.patch.yaml` 插入一行 `name: ./index.js`，`index.js` 用
`ctx.skills.registerProvider()` 注册一个 provider，扫描同包内的 `skills/*/SKILL.md`，
并把 `resourceBase` 指向 `skills/<name>/`，所以 `references/` 与 `scripts/` 的相对路径依然可用。

### DeepSeek Harness：手工兜底

把 `skills/website-full-test/` 整个目录复制到 `~/.dsh/skills/website-full-test/` 即可，
效果等价（走的是内置的 filesystem provider）。两条路同时存在时按 provider 优先级去重，不会重复出现。

### 其他宿主

| 宿主 | 放哪里 |
|---|---|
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

## 默认未覆盖（一定要知道，别当成“通过”）

- **弹窗、上传**：配置驱动。不配 `checks.dialogs` / `checks.uploads` 就不执行，报告里必须写“未覆盖”。
- **搜索、下载**：没有内置用例，需人工走查或自行补 `checks`。
- **对比度**：按计算色值判定，忽略背景图与渐变，可能漏报；字体渲染跨机器有差异。
- **性能**：在 localhost / 内网采集，不能外推公网生产。
- **兼容性**：Firefox 不支持 `isMobile`，移动视口自动降级为 viewport + hasTouch，报告需注明。
- **兼容性引擎**：默认 `engines: ['chromium','msedge','chrome','firefox']`，其中 `msedge` / `chrome` 走本机渠道，非 Windows 或 CI 环境会失败——改成 `['chromium','firefox']`。
- **无 Node 环境**：脚本跑不了，只能用 curl / PowerShell 做接口层，或按 `references/checklist.md` 人工执行。
- **回归**：只复跑 `regressions.json` 的结构化用例，前序失败项需人工定性后补入。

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

## 维护者备忘（DSH 插件部分）

- patch 行必须写成 `- insert: [{ id, name }]`，`name` 是插件说明符；**`type: skill` 这种写法 loader 不认**，
  而且指向不存在的行 id 时整条 patch 会被“警告后跳过”——插件显示 active，但一个技能都不注册，排查起来很费时间。
- 不要让 `@deepseek-ai/dsh-skill-filesystem` 的 `customSkillDirs` 用相对路径：它按进程 cwd 解析，不按 patch 文件，
  发布出去的包必然扫不到；用绝对路径则不可移植。所以这里是自带 provider + `import.meta.url`。
- 技能 frontmatter 只认 `name` / `description` / `whenToUse` / `metadata` / `disable-model-invocation` / `user-invocable`，
  `title`、`version` 会被忽略（留着当文档可以）。
- 版本号有三个，含义不同：`package.json` 是插件/发布版本（0.2.x），`SKILL.md` 的 `version` 与
  `scripts/lib/config.mjs` 的 `SKILL_VERSION` 是技能内容版本（1.2.0，会写进每份报告的 `skillVersion` 字段）。
  改技能内容时同步后两者，别跟包版本混用。
