# Worker PURGE

部署在 Cloudflare Workers 上的自托管 AI 网关。你可以从管理台接入多个上游，为每个客户端密钥分配允许访问的上游和模型，再按模型设置路由。网关支持 OpenAI 兼容入口、Anthropic Messages 入口和可选的请求提示词处理。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/aozorae/worker-purge)

**首次部署推荐上方按钮。** 使用你自己的 Cloudflare 和 GitHub 账号，填写三个 Secret，Cloudflare 会创建 Worker、静态管理台和独立 D1。数据库表在首次访问时自动初始化。也可使用[命令行部署](docs/DEPLOYMENT.md#命令行部署与本地开发)。

需要先有你可用的上游 API Key；网关部署成功后，在管理台中添加它。模板不附带模型额度或共享密钥。[详细部署与故障排查](docs/DEPLOYMENT.md) · [已有实例升级](docs/UPGRADING.md)

## 来源、使用边界与免责声明

- 本项目早期内置提示词包参考并同步自 [dsh-purge Community](https://github.com/kingcharleslzy-ai/dsh-purge)。Worker PURGE 不是 dsh-purge 插件，也不是 DeepSeek、Anthropic、OpenAI 或 Cloudflare 的官方产品。上游作者不负责本项目的部署、维护或支持。提示词包中源自上游的内容保留[上游 MIT 许可证及版权声明](docs/dsh-purge-LICENSE.txt)。
- 本项目面向自托管、开发测试和经授权的接入。只接入你有权使用的账号、API 密钥和数据，遵守适用法律、上游服务条款和使用政策；请勿用本项目规避访问控制、滥用服务或处理未经授权的内容。
- 提示词处理可能改变发送给上游的内容以及模型行为；不保证效果、稳定性或输出正确。可以在「上游」页面逐个关闭注入。上线前请用自己的配置验证，生产环境的访问控制、费用、配额、数据处理和模型输出由部署者负责。
- 请求由所选上游处理，网关不会改变上游的数据保留政策。项目默认只保留请求摘要；确需在网关记录正文时，先取得用户同意，再单独启用。项目按原样提供，不保证适用于任何特定用途。

## 一键部署与首次接入

1. 准备管理员密码，并用密码管理器或[离线密钥生成页](public/setup.html)生成两组独立随机值。生成页在 GitHub 文件页通过 **Download raw file** 下载后，用浏览器打开即可；无需安装 Node。也可分别运行两次 `openssl rand -hex 32`。
2. 点击上方 **Deploy to Cloudflare**，登录并授权创建你自己的代码仓库，确认 Worker 名称和 D1 名称，在部署表单填写下表。构建命令留空，部署命令使用自动识别的 `npm run deploy`。
3. 部署完成后打开 Worker 地址，自动进入 `/admin`。页面会先检查配置和数据库；如有缺项，直接显示需要修复的字段。全部就绪后，用刚设置的管理员密码登录。
4. 添加上游：选择协议，填写上游 Base URL 和上游 API Key；再创建客户端密钥，勾选该上游。保存只显示一次的 `gw_…` 令牌。
5. 在「接入检查」读取模型目录；将客户端 Base URL 设为 `https://你的Worker地址/v1`、API Key 设为 `gw_…`，选用上游实际支持的模型发送一次测试聊天。

| 部署字段 | 填什么 | 后续更新 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | 自己的管理员密码，建议至少 12 位 | 可修改，别把上游 API Key 填在这里 |
| `SESSION_SECRET` | 第一组独立随机值，建议 64 位十六进制 | 保留原值；变更会使现有会话失效 |
| `MASTER_ENCRYPTION_KEY` | 第二组独立随机值，建议 64 位十六进制 | **必须保留并备份**，丢失后旧上游密钥无法解密 |

三项均作为 **Worker Secrets** 保存，示例文件故意留空，不含通用默认密码。两组密钥至少 32 字节，不能相同。`ALLOWED_ORIGIN` 默认 `*`，需要时可改成你的浏览器客户端域名。

### 部署和更新由谁负责？

| 环节 | 默认方式 |
| --- | --- |
| 首次安装 | 官方 Deploy to Cloudflare 按钮，自动创建用户的仓库和资源 |
| 用户仓库后续代码部署 | Cloudflare Workers Builds |
| 代码验证 | GitHub Actions CI：类型检查、单元测试、Worker + D1 全流程冒烟测试 |
| 本地开发 / 手动部署 | Wrangler CLI，见[部署文档](docs/DEPLOYMENT.md#命令行部署与本地开发) |

本仓库不要求用户额外配置 GitHub Actions 部署密钥。Workers Builds 会构建用户自己的仓库；原项目后续更新需要用户同步代码，**不会自动覆盖用户仓库或替换 Secret**。更新时保留已有 Worker 名称、D1 绑定和主密钥，详见[升级说明](docs/UPGRADING.md)。

## 密钥与路由

- **密钥 → 允许上游：** 按名称勾选，可调整回退顺序。空选择表示不允许访问任何上游；命中路由时也不会越过授权范围。停用上游不会接收请求。
- **密钥 → 模型白名单：** 留空表示不限制模型名称；可填写精确名称、末尾 `*` 的前缀模式或单独的 `*`。它只限制模型名称，不会额外授权上游。
- **密钥 → 专属模型路由：** 按顺序从上到下匹配，目标从已勾选的上游里选择。撤销某个上游时，需一起改掉仍指向它的专属规则。
- **全局路由：** 按名称选择上游，支持新建、编辑、启用、停用和删除。优先级数值越高越先匹配；同优先级按模型模式排序。专属规则优先于全局规则；找不到可用的匹配时，选授权列表里第一个启用的上游。

## 客户端接入与模型目录

将客户端的 OpenAI 兼容 Base URL 设为 `https://<worker>/v1`，API Key 使用管理台签发的 `gw_…`，不是上游的 API Key。模型目录和聊天接口都需要网关密钥；`/health`、`/ready` 无需密钥。

```bash
curl -fsS 'https://<worker>/v1/models' -H "Authorization: Bearer $GATEWAY_KEY"
```

`GET /v1/models` 从密钥允许且已启用的上游读取真实目录，再按模型白名单及该模型实际命中的路由筛选，不再返回固定的示例。只有 DeepSeek 时，列表只会显示该上游报告且当前密钥可路由的模型。如果第二个上游有独有模型，但默认回退仍指向第一个上游，请为对应模型建立路由。

目录不是实时推理探针：模型列出后，仍可能因权限、余额、请求格式或上游状态而调用失败。没有可用的授权上游时返回空列表；全部授权且启用的上游目录读取失败时返回 `502`；只有部分目录读取成功时，仅返回可确认的条目，并附 `X-Model-Catalog-Partial: true`。不支持列出模型的兼容服务不会被编造目录，它仍可按原有聊天路由用已知模型名称调用。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/health` | Worker 健康探针，不探测上游 |
| GET | `/ready` | 检查配置和 D1 初始化；失败返回 503 和字段提示，不探测上游 |
| GET | `/setup` | 无网络请求的部署密钥生成工具，也可下载 HTML 离线运行 |
| GET | `/v1/models` | 当前密钥可路由的真实模型目录 |
| POST | `/v1/chat/completions` | OpenAI 兼容聊天入口 |
| POST | `/v1/messages` | Anthropic Messages 形状入站 |
| GET / POST / PUT / DELETE | `/api/upstreams`、`/api/keys`、`/api/routes` | 管理接口，更新或删除时加 `/ID` |

`/v1/messages` 目前接收 Anthropic Messages 形状的文本请求，响应统一为 OpenAI 格式，并非完整 Anthropic SDK 协议兼容端点。跨协议转换不支持工具调用或非文本内容。Gemini 上游按 OpenAI 兼容协议访问，不是原生 Gemini 适配器。通用 OpenAI 上游不会自动收到 DeepSeek 专用的 `/beta` 路径和 assistant prefix；请求提示词处理可按上游关闭。

## 记录与维护

- 上游 API Key 用 AES-GCM 加密后存入 D1；客户端令牌只存哈希。不要在 Git、日志或截图中保存明文密钥。
- 请求记录和后台审计分开；在线保留窗口为七天。正文默认不采集，明确开启后只记录最后一条用户文本和可见回复，不追溯旧请求。
- 模板默认关闭 Workers Observability 日志，应用自身的七天请求摘要仍保存在 D1。Cloudflare 和模型服务按各自账户的实际用量计费；不承诺无限免费。
- `src/router.ts` 是聊天路由顺序的来源，`src/models.ts` 用同一顺序筛选目录；`public/` 为管理台；`src/migrations/` 管理 D1 结构。历史提示词包名不随产品改名，集中在 `prompts/`。

```bash
npm ci
npm run check
```

开发环境要求 Node.js 22.13+。`npm run check` 包括类型、单元测试和本地真实 Worker 运行时冒烟测试：空库、并发初始化、登录、加密存储、密钥签发、模型目录、非流式 / SSE 聊天、跨域、重启后的数据保留和缺配置提示。测试上游完全在本地模拟，不需要 Cloudflare 凭据或付费 API Key。

## 许可证

项目采用 [MIT License](LICENSE)。来自 dsh-purge 的内容同时保留[原作者的版权与 MIT 声明](docs/dsh-purge-LICENSE.txt)。
