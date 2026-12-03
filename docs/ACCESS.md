# Cloudflare Access（可选）

先按[部署说明](DEPLOYMENT.md)完成密码模式部署，确认 `/ready` 返回 200、能够登录管理面板，再添加 Access。本页使用绑定到 Worker 的自定义域名；不需要额外搭建 Tunnel。

启用后，Cloudflare 在边缘要求身份验证，Worker 再校验 `Cf-Access-Jwt-Assertion` 的签名、Audience 和有效期。只有同时设置 `ACCESS_TEAM_DOMAIN` 和 `ACCESS_AUD`，Worker 才会开启这项校验。

## 保护范围

| 路径 | Access | 应用自身认证 |
| --- | --- | --- |
| `/admin`、`/admin/`、`/admin.html`、`/admin.css`、`/admin.js` | 需要 | 面板 API 使用管理员会话；仅 Access 模式可免面板密码 |
| `/api/*` | 需要 | 管理员会话，或已验证的仅 Access 模式 |
| `/v1/*`、`/models` 等客户端入口 | 不需要 | 客户端 `gw_` 密钥 |
| `/health`、`/ready`、`/setup` | 不需要 | 公开存活检查、部署检查和本地密钥生成工具 |

## 1. 在同一个 Access 应用中添加两个路径

1. 将自定义域名绑定到 Worker，确认该域名可访问现有面板。
2. 在 Cloudflare 的 **Zero Trust → Access controls → Applications** 中新建自托管应用（Self-hosted）。
3. 在这个应用中使用 **Add public hostname** 添加下面两条入口。域名相同，路径不同。
4. 为应用设置允许访问的邮箱或身份组，并选择登录方式。
5. 保存应用，记录它的 **Application Audience (AUD) Tag**，以及 Zero Trust 团队域名，例如 `your-team.cloudflareaccess.com`。

| Public hostname | Path | 覆盖内容 |
| --- | --- | --- |
| `gateway.example.com` | `admin*` | 面板 HTML、CSS 和 JavaScript |
| `gateway.example.com` | `api/*` | 全部后台 API |

将示例域名替换为自己的域名。控制台 Path 字段填写不带前导 `/` 的部分；若界面要求完整地址，则使用 `gateway.example.com/admin*` 和 `gateway.example.com/api/*`。

`admin*` 的星号需要保留：`admin.css`、`admin.js` 与 `admin` 是同层路径，单独保护 `admin` 或 `admin/*` 不会完整覆盖这些文件。模板设置了 `run_worker_first = true`，这些资源也会经过 Worker 的 Access 校验。

同一个应用可以配置多个 public hostname/path，共用一个 AUD。平台的 [Access 应用 API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/methods/create/) 使用 `destinations` 数组表示这些入口；路径匹配规则见[官方 Application paths 文档](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/)。已有两个分立应用也可继续使用，`ACCESS_AUD` 支持用逗号分隔多个 AUD。

不要把整个网关域名都纳入此应用，否则模型客户端也会收到 Access 登录要求。

## 2. 配置 Worker

下面使用 `[vars]` 保存非机密的团队域名和 AUD。在自己部署用的 Wrangler 配置中，将它们加入已有 `[vars]`，保留原本的其他设置：

```toml
[vars]
ALLOWED_ORIGIN = "*"
ACCESS_TEAM_DOMAIN = "your-team.cloudflareaccess.com"
ACCESS_AUD = "替换为此应用的AUD"
```

团队域名只填主机名，不带 `https://` 或路径。AUD 填实际应用值。这里不要设置 `ACCESS_ONLY`，先验证“Access 登录 + 面板密码”的流程。

管理员密码、会话密钥和加密主密钥仍通过 **Worker 的 Variables and Secrets** 或 Wrangler Secret 命令保存。默认必需列表保持：

```toml
[secrets]
required = ["ADMIN_PASSWORD", "SESSION_SECRET", "MASTER_ENCRYPTION_KEY"]
```

保存配置后执行 `npm run deploy`，或让连接自己仓库的 Workers Builds 部署。更新现有实例时保留 Worker 名称、D1 绑定和原加密主密钥，具体见[升级说明](UPGRADING.md)。

如果已经把 Access 参数保存成 Worker Secrets，可以继续使用该形式，不要再添加同名 `vars`。本地开发时，设置了 `secrets.required` 的项目只会加载声明过的 secrets；需要在自己的配置里加入要测试的 Access secret 名称，或按[部署说明](DEPLOYMENT.md)使用本地配置。

## 3. 验证后选择登录模式

浏览器打开自定义域名的 `/admin`，应先完成 Access 登录，再显示面板密码登录。确认页面样式、按钮和后台列表都可用。

如果希望 Access 验证通过后直接进入面板，在已有 `[vars]` 中增加：

```toml
ACCESS_ONLY = "on"
```

仅 Access 模式下，如果团队域名和 AUD 使用上面的 `vars` 配置，必需 secret 列表可改为：

```toml
[secrets]
required = ["MASTER_ENCRYPTION_KEY"]
```

`ACCESS_ONLY` 必须放在 `[vars]` 下，不能放到 `[secrets]` 下。只有团队域名与 AUD 完整配置，并且当前请求的 Access JWT 验证成功，才会免面板密码。

| 登录方式 | `secrets.required` |
| --- | --- |
| 密码，或 Access + 密码 | `ADMIN_PASSWORD`、`SESSION_SECRET`、`MASTER_ENCRYPTION_KEY` |
| 密码哈希，或 Access + 密码哈希 | `ADMIN_PASSWORD_HASH`、`SESSION_SECRET`、`MASTER_ENCRYPTION_KEY` |
| 仅 Access，Access 参数放在 `vars` | `MASTER_ENCRYPTION_KEY` |

`secrets.required` 是部署检查，不会自动创建或删除 secret。只使用密码哈希或仅 Access 的既有实例，应先调整自己的列表再更新，否则 Wrangler 会要求补齐模板默认的管理员密码。密码哈希格式和本地配置说明见[部署说明](DEPLOYMENT.md)。

## 验证清单

| 检查 | 预期结果 |
| --- | --- |
| 自定义域名 `/admin` | 未登录时进入 Access 登录；登录后面板及静态资源正常加载 |
| 同一浏览器 `/api/auth/me` | 完成所选登录流程后返回 200 |
| 自定义域名 `/v1/models`，不带 `gw_` 密钥 | 返回网关的 401 JSON，不跳转 Access |
| `/v1/models`，带有效 `gw_` 密钥 | 返回该密钥可用的模型目录；仍受上游连通性影响 |
| `/ready` | 配置和数据库正常时返回 200 |
| 可访问的其他 Worker 入口 `/admin`，不带 Access JWT | Worker 返回 403；不会绕过后台保护 |

若部署了覆盖全部 Worker 或域名的额外 Access 策略，也需要检查它们是否误拦 `/v1/*`。Worker 内部不要求模型客户端携带 Access JWT，并不能替客户端绕过边缘策略。

## 关闭 Access 或回滚到密码模式

按以下顺序操作，保留可用登录方式：

1. 在 Worker 中恢复 `ADMIN_PASSWORD`（或有效的 `ADMIN_PASSWORD_HASH`）以及独立的 `SESSION_SECRET`，将 `secrets.required` 恢复成上表对应的密码模式列表。保留原 `MASTER_ENCRYPTION_KEY`。
2. 移除 `ACCESS_ONLY` 并部署。通过现有 Access 登录后，确认面板密码也能正常登录。
3. 从自己的 Wrangler 配置和 Worker 运行时设置中移除 `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`、`ACCESS_ONLY`，然后部署。原先存为 Secret 的字段，也要从 Worker Secrets 中删除，单纯改 `vars` 或 required 列表不会删除它们。
4. 最后删除或停用边缘 Access 应用/策略，再验证 `/admin` 可使用密码登录、`/v1/models` 仍要求网关密钥。

只删除 Cloudflare 中的 Access 应用，Worker 里的 JWT 校验仍会继续，面板会返回 403。需要完成上面的 Worker 配置移除步骤。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 面板 HTML 出现但无样式或按钮失效 | 确认同一 Access 应用覆盖 `admin*`，包括 `/admin.css` 和 `/admin.js` |
| Worker 返回 `cloudflare access required` | 检查当前域名是否匹配应用、AUD 是否对应、团队域名是否只含主机名 |
| API 请求跳转登录，面板反复检查失败 | 确认 `admin*` 和 `api/*` 在同一应用中；清除旧会话后重新登录 |
| 模型客户端收到 HTML 登录页 | 移除覆盖全站的 Access 规则，使模型 API 路径继续由 `gw_` 密钥认证 |
| 部署提示缺少 `ADMIN_PASSWORD` 或 `SESSION_SECRET` | 对照所选登录方式调整自己的 `secrets.required`，不要通过替换加密主密钥解决 |
| `/ready` 报 Access 配置不完整 | 同时设置团队域名和 AUD；仅 Access 模式还需要 `ACCESS_ONLY = "on"` |

平台步骤参考：[创建自托管公开应用](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)。
