# 接入：本地源码、已部署 URL、已部署 + SSH

先定形态，再决定怎么起服务和取证。**任何形态都必须先证明“能稳定访问被测环境”**（首页 200、账号能登录），再开始跑套件。

## 形态 A：本地源码，尚未部署

### 1. 识别技术栈

按顺序看：`package.json`（scripts/deps）→ `docker-compose.yml` / `Dockerfile` → `requirements.txt` / `pyproject.toml` → `go.mod` → `pom.xml`。把结论写进报告“被测版本”。

常见启动方式：

| 栈 | 安装 | 生产态启动 |
|---|---|---|
| Node（Next.js） | `pnpm i` 或 `npm ci` | `pnpm build && pnpm start -- -p 3001` |
| Node（Vite/SPA） | `pnpm i` | `pnpm build` + 静态服务器或 `pnpm preview` |
| Node（NestJS/Express） | `pnpm i` | `pnpm build && node dist/main.js` |
| Python（Django） | `pip install -r requirements.txt` | `python manage.py migrate && gunicorn ...` |
| Python（FastAPI） | 同上 | `uvicorn app:app --port 8000` |
| Go | `go mod download` | `go build -o app && ./app` |
| Java | `mvn -q package` | `java -jar target/*.jar` |
| 容器 | — | `docker compose up -d --build`，`docker compose ps` 看端口 |

### 2. 读配置，不要猜

`.env` / `.env.example` / `config/*.yml` 里找：端口、API base、数据库连接、外部服务开关、鉴权密钥。**只读取，不回显密钥到报告**（截图与报告里脱敏）。

### 3. 起依赖

数据库、缓存、对象存储常由 compose 提供。缺依赖时页面会 500 或白屏——这是环境问题，不是产品缺陷，先在报告“环境”里排除。

### 4. 必须同时验证「生产构建」

`dev` 模式会掩盖：hydration mismatch、静态化/缓存差异、压缩与路径问题、环境变量未注入、SSR 报错。**生产构建失败本身就是 P0**。

### 5. 数据准备

用 seed/迁移建最小数据；测试写入的数据统一前缀 `qa-<timestamp>-`，结束删除。演示数据缺口（如列表恒空导致某流程无法验收）要写成“验收口径不可达”，不能算通过。

### 6. 收尾

停掉自己起的进程/容器（记录 PID 或 compose 服务名），删除临时上传与测试数据；被改动过的状态恢复原值。

## 形态 B：已部署 URL

1. `HEAD /` 与 `GET /`：状态码、跳转链（是否 http→https→www 多跳）、`Server`/`X-Powered-By` 指纹、安全响应头。
2. `robots.txt`、`sitemap.xml`、`/favicon.ico`：摸路由与规范域名。
3. 未登录访问受保护路径：期望跳登录（302/200 登录页），不是 500。
4. 用账号登录，确认会话 Cookie 属性（`HttpOnly`、`Secure`、`SameSite`）。
5. 记录基线：首屏耗时、控制台错误、失败请求，后续都以此为对照。

**生产环境默认 L1**：只读、可点击，不写数据、不发攻击载荷、不压测。

## 形态 C：已部署 + SSH

### 1. 连接前

- 确认私钥路径、端口、用户、是否需要 `sudo`；
- Linux/macOS 上私钥权限必须是 `600`，否则 ssh 拒绝；
- **不要**把私钥复制进工作区或贴进报告；命令里的密码/token 用环境变量，不落日志。

### 2. 只读校验

```bash
ssh -i <key> -p <port> <user>@<host> "whoami; hostname; uptime"
```

Windows 自带 OpenSSH 客户端，PowerShell 里同样可用；没有 ssh 时用 `plink -i <key> -P <port> <user>@<host>`。

### 3. 建隧道（把远端服务映射到本地，后续套件直接打 127.0.0.1）

```bash
ssh -i <key> -p <port> -N -L 3001:127.0.0.1:3001 <user>@<host>
```

- 后台运行：追加 `-f`，或放进后台作业管理；记录 PID 便于收尾；
- 若 Web 与 API 分离，再开一条 `-L 3100:127.0.0.1:3100`；
- 隧道只绑 `127.0.0.1`，不要 `-g` 暴露到局域网。

### 4. 服务端取证（只读）

| 目的 | 命令 |
|---|---|
| 找进程与端口 | `ss -ltnp` 或 `netstat -tulpn`；`ps -ef \| grep -E 'node\|java\|gunicorn\|uvicorn'` |
| 应用日志 | `journalctl -u <svc> -n 200 --no-pager`；pm2：`pm2 logs --lines 200 --nostream`；容器：`docker logs --tail 200 <c>` |
| 反代配置 | `nginx -T`、`cat /etc/nginx/sites-enabled/*`（只读） |
| 磁盘/内存 | `df -h`、`free -m` |
| 数据库 | **只读**：`psql "<dsn>" -c "select ... limit 20"`；MySQL 加 `--default-character-set=utf8mb4` |

数据库只用于**交叉验证接口结论**（例如接口说已完课、库里是否真写了），不导出明文用户数据到本地；查询里带 `limit`，禁止 `update/delete/drop`。

### 5. 边界

- 不改配置、不重启服务、不清理日志、不动 `crontab`；
- 不在服务器上安装压测/扫描工具（除非用户明确授权）；
- 发现服务端异常（OOM、5xx 风暴）立即停手并报告。

## 形态 D：仅 API

只有 base URL（+ 文档/OpenAPI）时，跑 `20-api`、`60-exception`（HTTP 层）、`90-fallback`；报告明确“未覆盖 UI/兼容/视觉”。Swagger/OpenAPI JSON 能拿到就用它生成接口清单。

## 常见接入故障

| 现象 | 大概率原因 | 处理 |
|---|---|---|
| 首页 502/504 | 服务没起、反代目标错、端口不对 | 看进程与 nginx upstream |
| 页面白屏但接口 200 | 前端资源路径错、hydration 崩、CSP 拦截 | 看控制台与 Network；查 `Content-Security-Policy` |
| 登录一直 401 | Cookie 被 `Secure` 拦截（http 访问）、跨域丢 Cookie、时钟偏差 | 换 https 或本地 hosts；检查 `SameSite` |
| 隧道通了但页面资源 404 | 前端写死了绝对地址（`http://host:port`） | 用 hosts 指向本地，或改测远端直连 |
| 本机正常、远端 500 | 环境变量/依赖缺失、数据库迁移未跑 | 对比 `.env` 与迁移状态 |
| CDN 缓存旧页面 | 部署后未刷新 | 加随机查询串或强制刷新，并在报告注明 |