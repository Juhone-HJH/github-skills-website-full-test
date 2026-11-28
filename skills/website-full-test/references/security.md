# 安全测试：强度、载荷与边界

目标不是“把能打的都打一遍”，而是**用最小影响证明风险是否存在**。默认只做可回滚、只读的验证。

## 1. 强度与授权

| 等级 | 内容 | 前置 |
|---|---|---|
| L1 | 响应头、错误页、敏感字段、Cookie 属性、TLS、**固定敏感路径探测**（不做目录爆破） | 生产可做 |
| L2 | SQLi/XSS 只读载荷、越权（自有账号交叉）、开放重定向、路径穿越（只读）、限流观察 | 默认 |
| L3 | 账号锁定探测（≤20 次/账号）、IDOR 枚举（≤100 个 ID）、恶意文件上传、并发压测 | 非生产 + 明确同意 |

**生产环境默认 L1。** 用户要求更高强度时，先确认：站点归属、是否允许写数据、是否允许制造错误、是否有回滚方案。

## 2. 立即停止条件

- 出现 5xx 风暴（>50%）或数据库报错；
- 单请求持续 >10s，或连接被重置；
- 站点对其他用户不可用（自己再访问一次判断）；
- 发现真实用户数据可被读取/改写（记录下来，停止继续取数据）。

## 3. 载荷（只读、可识别、可回滚）

### SQL 注入

在参数、搜索框、登录名、排序字段、分页参数处尝试：

```
' OR '1'='1
" OR "1"="1
' OR 1=1--
') OR ('1'='1
1' AND SLEEP(3)--
' UNION SELECT NULL--
%00
```

判定：返回 500、SQL 语法错误、`You have an error in your SQL syntax`、Prisma/Sequelize 堆栈、返回行数异常增多、时间盲注出现 3s 延迟。**只读**：不加 `INSERT/UPDATE/DELETE` 子句；`SLEEP` 只测一次。

### XSS

```
<script>alert(1)</script>
"><img src=x onerror=alert(1)>
javascript:alert(1)
{{7*7}}
<svg/onload=alert(1)>
"><svg onload=confirm(1)>
```

判定：响应体未转义地回显、`innerHTML` 执行、DOM 中生成可执行节点、存储型在下一次页面加载时触发、CSP 缺失且能内联执行。**用无副作用的 `alert/confirm`**，不用窃取 Cookie 的载荷。

### 越权

| 类型 | 做法 | 期望 |
|---|---|---|
| 水平 | A 的 token 访问 B 的资源 ID | 403/404 |
| 垂直 | 普通用户 token 调管理接口 | 403 |
| 未登录 | 不带 token 调受保护接口 | 401 |
| 令牌篡改 | 改 payload 的 `role`/`sub`，保留签名 | 401 |
| 旧令牌 | 登出后复用旧 token | 401 |
| 参数越权 | 请求体里加 `role: admin`、`isAdmin: true` | 被忽略或拒绝 |

### 敏感信息

- 响应头：`X-Powered-By`、`Server` 版本、`X-AspNet-Version`；
- 错误体：堆栈、SQL、文件绝对路径、框架版本、内部主机名；
- 前端产物：`.map` 文件、源码里的密钥/内网地址（`grep -r "api_key\|secret\|token" dist/`）；
- 接口：`/swagger`、`/openapi.json`、`/actuator`、`/.git/config`、`/.env` 是否可访问。

### 响应头与 Cookie

期望（按需）：`Content-Security-Policy`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY` 或 CSP `frame-ancestors`、`Referrer-Policy`、`Strict-Transport-Security`（https）、CORS 不通配。Cookie：`HttpOnly`、`Secure`、`SameSite=Lax/Strict`，登出后失效。

### CORS

用**随机域名**发预检，不要只看 `*`：

```
OPTIONS <api>/auth/login
Origin: http://qa-cors-<随机>.example
Access-Control-Request-Method: POST
Access-Control-Request-Headers: content-type,authorization
```

判定表：

| 响应的 ACAO | ACAC | 结论 |
|---|---|---|
| `*` | 无 | 可接受（无凭证的公开读接口） |
| `*` | `true` | 非法组合，浏览器会拒绝；记 P3 |
| 回显请求的 Origin | `true` | **P2 起**：Cookie 会话下可被任意站点带凭证读取；Bearer 存储（localStorage）时不可直接利用，需在报告中说明 |
| 回显请求的 Origin | 无 | 若接口返回敏感数据，记 P2 |
| 固定白名单 | 任意 | 正常 |

取证要写清：请求 Origin、响应 ACAO/ACAC、该站点用 Cookie 还是 Bearer（看登录是否 `Set-Cookie`、前端是否存 localStorage）。

### 其他

| 项 | 载荷/做法 | 期望 |
|---|---|---|
| 开放重定向 | `?next=https://evil.example` | 只允许白名单/相对路径 |
| 路径穿越 | `../../etc/passwd`、`..%2f..%2f` | 拒绝或规范化 |
| 命令注入 | `; id`、`| whoami`、`$(id)` | 不执行、不返回输出 |
| SSRF | 让服务端请求 `http://127.0.0.1:22`、`http://169.254.169.254/` | 拒绝内网地址（**只发一次，不扫段**） |
| 限流 | 登录/短信/导出连续 10–20 次 | 返回 429 并带 `Retry-After` |
| CSRF | 跨站构造写请求 | 校验 Origin/CSRF token |
| 大文件/畸形上传 | 超大、双扩展名、伪装 MIME、SVG 带脚本 | 拒绝或安全存储（L3） |

## 4. 证据怎么留

每个安全结论至少留：

```json
{
  "id": "SEC-01",
  "type": "SQLi",
  "endpoint": "GET /v1/search?q=",
  "payload": "' OR '1'='1",
  "request": "…（脱敏）",
  "status": 500,
  "responseSnippet": "…PrismaClientKnownRequestError…",
  "expected": "400 或空结果",
  "impact": "错误体泄露内部堆栈",
  "level": "P1"
}
```

脱敏规则：真实手机号/邮箱/身份证/token 只保留前后各 2 位；Cookie 只留属性不留值。

## 5. 报告口径

- 说清**是否可利用**：只是回显 ≠ 可利用（要说明执行条件）；
- 无法确认时写“疑似 + 依据 + 复现方法”，不写成已确认；
- 给出修复建议与验证方式（例如“改为参数化查询后重放同一载荷应返回 400 且无堆栈”）；
- 生产环境不要贴出可直接利用的完整 URL + 载荷组合，报告里用相对路径与占位符。