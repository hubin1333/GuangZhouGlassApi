# 广州玻璃 ERP API —— 腾讯云 SCF + 云数据库 MySQL 部署方案

> 适用项目：`e:\2026\9\GuangZhouGlass\Api`（Koa 2 + Sequelize + MySQL）
> 目标形态：**SCF Web 函数**（HTTP 直通）+ **TencentDB for MySQL**（同 VPC 内网访问）

---

## 0. 方案结论

| 项目 | 结论 |
|---|---|
| SCF 函数类型 | **Web 函数**（不是事件函数）。Koa 直接监听 `0.0.0.0:9000`，SCF 做 HTTP 透传，无需 `serverless-http` 适配 |
| 运行环境 | **Nodejs18.15**（`/var/lang/node18/bin/node`），项目依赖均为纯 JS，无原生模块，Windows 下安装的 `node_modules` 可直接部署到 Linux |
| 数据库 | TencentDB for MySQL 8.0，与 SCF 同地域、同 VPC，走内网 |
| 访问入口 | **函数 URL（公网）**，HTTPS，零额外网关配置；需要自有域名时改用 API 网关触发器 |
| 代码包 | 约 **31 MB**（含 `node_modules`，未压缩 118 MB），低于控制台 50 MB 直传上限 |
| 主要改造 | 端口环境变量化、数据库连接环境变量化、冷启动禁用 Sequelize 自动 DDL、移除 `force:true` |

> 重要：当前 API **没有统一鉴权中间件**，除登录外的业务接口均为匿名可调用。公网暴露前请务必阅读第 9 节“安全风险”。

---

## 1. 架构

```
浏览器 / Vue 前端
        │ HTTPS
        ▼
SCF 函数 URL（公网）
        │ HTTP 直通 → 容器内 0.0.0.0:9000
        ▼
SCF Web 函数（Nodejs18.15，Koa）
        │ 内网 3306（同 VPC）
        ▼
TencentDB for MySQL 8.0（xun_ri_glass）
        │
        └─ 如需调用外部短信 API（NAT 网关 → 公网）
```

关键链路：

1. 前端 `Web/public/config.js` 的 `webApiBaseUrl` 改为函数 URL。
2. 函数 URL 将请求原样转发到容器 9000 端口，Koa 路由无需改动。
3. Koa 内 Sequelize 通过 VPC 内网地址连接 RDS。
4. 若函数绑定了 VPC，默认**不能访问公网**；短信接口需要配置 NAT 网关。

---

## 2. 已完成的代码适配（本次改动）

| 文件 | 改动 | 原因 |
|---|---|---|
| `main.js` | 端口改为 `process.env.PORT || 10011`，监听 `0.0.0.0` | SCF Web 函数固定要求 9000 端口；本地仍保持 10011 |
| `src/db/seq_mysql.js` | 数据库地址/账号/密码/端口/连接池全部支持环境变量 | 云上不能写死 `localhost / root / 123456` |
| `src/db/seq_mysql.js` | 连接池默认 `max=2`，增加 `acquire/idle` | SCF 多实例运行，连接池过大会打满 RDS 连接数 |
| `src/db/seq_mysql.js` | SCF 环境或 `DB_AUTO_SYNC=false` 时禁用 `Model.sync` | 避免每次冷启动执行 20 多次 `ALTER TABLE`，拖慢启动并产生锁冲突 |
| `src/db/seq_mysql.js` | `dialectModule` 改为真实 `mysql2` 模块 | 原写法解构结果为 `undefined`，属于隐式回退 |
| `src/router/role.model.js` | `sync({ force: true })` 改为 `sync()` | 原代码每次启动都会 **DROP 并重建 `sys_role`**，云上会丢数据 |
| `scf_bootstrap` | 新增 SCF Web 函数启动脚本 | SCF 只识别该文件名，内容为导出 `PORT=9000` 并启动 `main.js` |
| `.gitattributes` | 强制 `scf_bootstrap` 使用 LF | 脚本在 Windows CRLF 下会报 `bad interpreter` |

本地回归已验证：`PORT=19011 node main.js` 启动成功，`GET /api/dep/` 返回 200。

---

## 3. 前置准备

1. 腾讯云账号完成实名认证。
2. 开通：**云函数 SCF**、**云数据库 MySQL**、**私有网络 VPC**、（如需短信）**NAT 网关**。
3. 地域统一选择 **广州（ap-guangzhou）**，SCF 与 RDS 必须同地域才能走内网。
4. 统计本地库大小，评估 RDS 磁盘：

```powershell
mysql -uroot -p -e "SELECT table_schema, ROUND(SUM(data_length+index_length)/1024/1024,1) AS MB FROM information_schema.tables WHERE table_schema='xun_ri_glass' GROUP BY table_schema;"
```

---

## 4. 创建并初始化 RDS MySQL

### 4.1 购买实例

| 配置项 | 建议值 |
|---|---|
| 地域 | 广州（与 SCF 一致） |
| 版本 | MySQL 8.0 |
| 架构 | 生产建议“高可用版”；测试可用“基础版” |
| 规格 | 1 核 2 GB 起（数据量大或并发高再升配） |
| 磁盘 | 50 GB 起，开启自动扩容 |
| 网络 | 选择与 SCF 相同的 **VPC + 子网** |
| 安全组 | 新建或选择允许 3306 的安全组 |

### 4.2 创建库和账号

在 RDS 控制台 → 数据库管理：

```sql
CREATE DATABASE IF NOT EXISTS xun_ri_glass
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_general_ci;

CREATE USER 'glass_app'@'%' IDENTIFIED BY '替换为强密码';
GRANT ALL PRIVILEGES ON xun_ri_glass.* TO 'glass_app'@'%';
FLUSH PRIVILEGES;
```

> 生产环境建议只授予 `SELECT, INSERT, UPDATE, DELETE`，不授予 `DROP/ALTER`。

### 4.3 网络与白名单

- RDS 安全组入站规则：允许 **SCF 所在子网网段** 访问 `3306`。
- 不要对公网开放 3306；SCF 走 VPC 内网地址。
- 记录 RDS 的 **内网地址**（形如 `xxx.sql.tencentcdb.com`）和端口。

### 4.4 关键参数

在 RDS 控制台 → 参数设置：

| 参数 | 建议 | 说明 |
|---|---|---|
| `time_zone` | `+08:00` | 与代码 `timezone: '+08:00'` 保持一致 |
| `character_set_server` | `utf8mb4` | 中文数据 |
| `max_connections` | 不低于 100 | 需大于 SCF 最大实例数 × 单实例连接池上限 |
| `sql_mode` | 如遇 `ONLY_FULL_GROUP_BY` 报错再调整 | 见 11.4 |

### 4.5 导入现有数据（推荐）

本地停止写入后导出：

```powershell
& "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysqldump.exe" `
  -h 127.0.0.1 -P 3306 -uroot -p `
  --default-character-set=utf8mb4 `
  --single-transaction --set-gtid-purged=OFF --routines --triggers `
  xun_ri_glass > "$env:TEMP\xun_ri_glass.sql"
```

导入 RDS（在能访问 RDS 内网的机器上执行；或临时开启 RDS 公网地址后导入再关闭）：

```powershell
mysql -h <RDS内网地址> -P 3306 -uglass_app -p `
  --default-character-set=utf8mb4 xun_ri_glass < "$env:TEMP\xun_ri_glass.sql"
```

验证：

```sql
USE xun_ri_glass;
SHOW TABLES;
SELECT COUNT(*) FROM sys_user;
```

> 备选方案（空库、无存量数据）：在本机临时用 RDS 地址启动一次服务，并设置 `DB_AUTO_SYNC=true`，让 Sequelize 建表；确认表结构完整后再改回 `DB_AUTO_SYNC=false`。生产环境不要长期开启自动同步。

---

## 5. 创建 SCF Web 函数

### 5.1 打包代码

SCF 不会执行 `npm install`，必须把 `node_modules` 一起打包。

**方式 A：控制台上传（Windows 推荐）**

`scf_bootstrap` 在 Windows 压缩时可能丢失可执行权限，建议**不打包该文件**，改为在控制台“启动命令”中粘贴内容：

```powershell
cd e:\2026\9\GuangZhouGlass\Api
Compress-Archive -Path main.js,config.js,package.json,package-lock.json,src,node_modules `
  -DestinationPath "$env:TEMP\gzg-api-scf.zip" -Force
```

产物约 31 MB，可直接在控制台上传。

**方式 B：Linux/WSL 打包（保留权限，适合自动化）**

```bash
cd /path/to/Api
chmod +x scf_bootstrap
zip -r gzg-api-scf.zip main.js config.js package.json package-lock.json src node_modules scf_bootstrap
```

### 5.2 控制台创建函数

进入 **Serverless 控制台 → 函数服务 → 新建**：

| 配置项 | 值 |
|---|---|
| 创建方式 | 自定义创建 / Web 函数 |
| 函数名称 | `guangzhou-glass-api` |
| 地域 | 广州 |
| 运行环境 | **Nodejs18.15** |
| 代码来源 | 本地上传 `gzg-api-scf.zip` |
| 内存 | 512 MB（冷启动要求高可设 1024 MB） |
| 超时时间 | 60 秒（复杂报表可设 120 秒） |
| 网络 | 选择 RDS 所在 VPC、子网、安全组 |
| 单实例并发度 | 10（ERP 并发不高，可显著减少冷启动和连接数） |
| 最大并发实例数 | 10（按需） |
| 启动命令 | 见下方（仅方式 A 需要） |

启动命令内容：

```bash
#!/bin/bash
export TZ=Asia/Shanghai
export PORT=9000
/var/lang/node18/bin/node main.js
```

> 使用 Nodejs20.19 时，二进制路径为 `/var/lang/node20/bin/node`。官方启动文件路径表目前只列出到 Node 18，优先选 18.15 最稳妥。

### 5.3 环境变量

在函数配置 → 环境变量中添加：

| 变量 | 示例值 | 说明 |
|---|---|---|
| `DB_HOST` | `xxx.sql.tencentcdb.com` | RDS 内网地址 |
| `DB_PORT` | `3306` | |
| `DB_NAME` | `xun_ri_glass` | |
| `DB_USER` | `glass_app` | 专用账号 |
| `DB_PASSWORD` | `******` | 强密码 |
| `DB_POOL_MAX` | `2` | 单实例连接池上限 |
| `DB_AUTO_SYNC` | `false` | **必须为 false**，禁止冷启动改表 |
| `DB_SSL` | `false` | RDS 未强制 SSL 时保持 false |
| `TZ` | `Asia/Shanghai` | |
| `NODE_ENV` | `production` | |

### 5.4 创建函数 URL

函数详情 → **函数 URL → 新建函数 URL**：

| 配置项 | 值 |
|---|---|
| 别名/版本 | 默认版本 |
| 公网访问 | 开启 |
| 内网访问 | 按需 |
| 授权类型 | **开放**（前端无法做 CAM 签名） |
| CORS | **不开启**（已由 `koa-cors` 统一处理，避免重复响应头） |

创建后获得：

```
https://<app-id>-<url-id>.<region>.tencentscf.com
```

> 需要自有域名/备案域名时，改用 **API 网关触发器 + 自定义域名**；函数 URL 不支持直接绑自定义域名。

---

## 6. 前端切换

修改 [config.js](file:///e:/2026/9/GuangZhouGlass/Web/public/config.js)：

```js
{
  "webApiBaseUrl": "https://<app-id>-<url-id>.<region>.tencentscf.com"
}
```

然后重新构建/部署 Web 静态站点。注意函数 URL 是 HTTPS，前端不能混用 HTTP。

---

## 7. 部署验收

### 7.1 基础连通性

```powershell
$url = "https://<app-id>-<url-id>.<region>.tencentscf.com"

# 1. 静态路由（不查库）
Invoke-RestMethod "$url/api/dep/"

# 2. 读取打包内置 JSON
Invoke-RestMethod "$url/api/json/CountryColumn"

# 3. 数据库查询
Invoke-RestMethod "$url/api/dep/getall"

# 4. POST 分页查询
Invoke-RestMethod -Uri "$url/api/dep/search" -Method Post `
  -ContentType "application/json" -Body '{"pageNum":1,"pageSize":10}'
```

预期：返回 `code: 200`，`/api/dep/getall` 能返回真实业务数据。

### 7.2 日志检查

SCF 控制台 → 日志查询，确认启动日志包含：

```
汽车玻璃仓库系统后台服务成功开启,正在监听9000端口
mysql数据库连接成功
```

若出现 `mysql数据库连接失败`，按第 11.2 节排查。

### 7.3 前端联调

打开 Web 页面，依次验证：登录 → 菜单/权限 → 客户/供应商/商品列表 → 订单/出入库/库存 → 表格列配置。

---

## 8. 更新、回滚与运维

### 8.1 日常更新

1. 本地改代码。
2. 重新执行 5.1 打包。
3. 控制台 → 函数详情 → 函数代码 → 上传 ZIP。
4. 观察日志与接口验收。

### 8.2 版本与回滚

- 每次发布前在控制台 **发布版本**，并给稳定版本绑定别名（如 `prod`）。
- 函数 URL 绑定到别名；回滚时把别名切回上一个版本即可。
- 保留最近 3-5 个版本的代码包。

### 8.3 冷启动

- 首次调用/扩缩容会经历冷启动（加载 118 MB `node_modules` + 建立数据库连接），通常 1-3 秒。
- 降低影响：
  - 单实例并发度设为 10，减少实例数量；
  - 内存设 512 MB 以上（CPU 随内存同比增加，启动更快）；
  - 对延迟敏感可购买 **预置并发**（会产生常驻费用）。

### 8.4 监控

- SCF 监控：调用次数、错误数、超时、运行时长、并发。
- RDS 监控：连接数、CPU、慢查询。
- 建议为 `max_connections` 使用率设置告警。

---

## 9. 限制与安全风险

### 9.1 SCF 硬限制

| 限制 | 数值 | 对本项目的影响 |
|---|---|---|
| 同步请求体 | 6 MB | Koa 里虽然配置了 50 MB，实际以 6 MB 为准；批量导入需分片 |
| 同步响应体 | 6 MB | 大列表导出接口可能触发 407，必须分页 |
| 执行超时 | 最长 900 秒（建议 60-120 秒） | 批量导入、复杂统计注意耗时 |
| 代码包 | zip 128 MB / 解压 512 MB | 当前 31 MB / 118 MB，安全 |
| 本地磁盘 | 仅 `/tmp` 可写，实例销毁即丢失 | 本项目未使用持久化文件写入 |
| 实例状态 | 无状态、随时回收 | 不能依赖内存缓存（`node-cache` 仅作短时优化，多实例会不一致） |

### 9.2 安全风险（务必处理）

当前代码**没有 token/session 鉴权中间件**，任何人拿到函数 URL 都可调用订单、客户、库存等接口。上线前至少选择一种：

1. **仅内网访问**：函数 URL 只开内网，前端通过 VPN/专线访问（最安全）。
2. **API 网关 + IP 白名单**：改用 API 网关触发器，限制办公网出口 IP。
3. **补充鉴权中间件（推荐）**：登录成功后签发 JWT，除登录/验证码接口外统一校验。
4. **临时缓解**：函数 URL 使用不可猜测路径前缀 + 定期更换，但这不构成真正的安全控制。

另外：

- `koa-cors` 当前允许任意来源（`origin: true`）。生产建议改为前端固定域名。
- 数据库密码保存在 SCF 环境变量中，控制台有权限的成员可见；请最小化授权并定期轮换。
- 不要在公网开放 RDS 3306。

### 9.3 外部依赖

- 短信登录调用 `https://api.4321.sh/sms/template`。函数绑定 VPC 后默认无公网出口，需购买 **NAT 网关** 并配置路由，否则验证码发送失败。
- 若暂时不用短信登录，可忽略 NAT。

---

## 10. 成本估算（量级参考）

| 资源 | 说明 |
|---|---|
| SCF | 按调用次数 + 资源使用量计费，含每月免费额度；低并发 ERP 通常费用很低 |
| 函数 URL | 不额外收费 |
| RDS MySQL | 主要成本项，1 核 2 GB 基础版约百元级/月，高可用版更高 |
| NAT 网关 | 仅短信功能需要，按规格 + 流量计费 |

具体价格以腾讯云控制台为准。

---

## 11. 常见问题排查

### 11.1 函数启动失败 / 返回 405

- 确认启动命令第一行是 `#!/bin/bash`，结尾为 LF。
- 确认监听地址是 `0.0.0.0:9000`，不是 `127.0.0.1`。
- 若 ZIP 内含 `scf_bootstrap` 但无执行权限（Windows 打包常见），删除该文件改用控制台启动命令，或在 Linux/WSL 下 `chmod +x` 后重新打包。

### 11.2 数据库连接失败

按顺序检查：

1. SCF 是否配置了与 RDS 相同的 **VPC + 子网**。
2. RDS 安全组是否放通该子网网段到 3306。
3. `DB_HOST` 是否用了 **内网地址**（不是公网地址）。
4. RDS 是否限制账号来源主机；`glass_app@'%'` 是否创建成功。
5. 连接数是否打满：调小 `DB_POOL_MAX` 或降低最大并发实例数。

### 11.3 冷启动慢或偶发超时

- 确认 `DB_AUTO_SYNC=false` 已生效，日志中不应出现建表/改表语句。
- 提高内存到 1024 MB。
- 开启预置并发（按成本权衡）。

### 11.4 SQL 报 `ONLY_FULL_GROUP_BY`

RDS 8.0 默认开启该模式。若历史 SQL 不符合规范：

```sql
SET GLOBAL sql_mode='STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';
```

或在 RDS 参数设置中修改 `sql_mode`，修改后建议重启生效并回归测试。

### 11.5 浏览器报 CORS 重复头

- 函数 URL 的 CORS 配置与 `koa-cors` 同时开启会导致重复响应头。
- 只保留一处：本方案保留应用内 `koa-cors`，函数 URL 关闭 CORS。

### 11.6 时间相差 8 小时

- 确认 `TZ=Asia/Shanghai` 环境变量已设置。
- 确认 RDS `time_zone` 为 `+08:00`。
- 代码中 Sequelize `timezone: '+08:00'` 保持不变。

### 11.7 修改了模型但线上表结构没变

- 这是预期行为：SCF 环境已禁用自动同步。
- 表结构变更请在 RDS 执行 SQL 迁移，或本地验证后单独执行迁移脚本，不要打开 `DB_AUTO_SYNC`。

---

## 12. 上线检查清单

- [ ] RDS 已创建，库/账号/字符集/时区正确
- [ ] 本地数据已完整导入并核对行数
- [ ] SCF Web 函数运行环境为 Nodejs18.15，监听 9000
- [ ] 环境变量齐全，`DB_AUTO_SYNC=false`
- [ ] SCF 与 RDS 同 VPC，安全组放通 3306
- [ ] 函数 URL 已开启，CORS 未重复配置
- [ ] 基础接口、数据库接口、POST 接口全部验收通过
- [ ] 前端 `webApiBaseUrl` 已切换并重新发布
- [ ] 鉴权方案已确定（JWT / IP 白名单 / 内网）
- [ ] 短信功能如需使用，NAT 网关已配置
- [ ] 已发布版本并绑定别名，具备回滚能力
- [ ] 日志与监控告警已开启

---

## 附录：官方文档

- [SCF 环境说明（Node.js 版本）](https://cloud.tencent.com/document/product/583/11060)
- [SCF 启动文件说明](https://cloud.tencent.com/document/product/583/56126)
- [SCF 函数 URL 概述](https://cloud.tencent.com/document/product/583/96099)
- [SCF 创建函数 URL](https://cloud.tencent.com/document/product/583/100227)
- [SCF 状态码（请求/响应 6 MB 限制）](https://intl.cloud.tencent.com/zh/document/product/583/35311)
