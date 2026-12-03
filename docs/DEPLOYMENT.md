# 部署与首次接入

## 浏览器一键部署

准备 Cloudflare 账号、GitHub 账号和自己的上游 API Key。源模板仓库必须公开，其他用户才能使用 Deploy to Cloudflare 按钮；私有仓库的维护者可先通过 CLI 验证。

1. 下载仓库中的 [public/setup.html](../public/setup.html)：GitHub 文件页选择 **Download raw file**，再用浏览器打开。点击「生成两组密钥」，将它们保存到密码管理器。工具没有外部资源，不发送网络请求，也不把值写入浏览器存储。
2. 在 [README](../README.md) 点击 **Deploy to Cloudflare**。Cloudflare 会在你的 GitHub 账户复制模板，并建立 Workers Builds 部署。如果按钮不可用，可以改用下方的[命令行部署](#命令行部署与本地开发)。
3. 设置 Worker 名称和数据库名称。保留绑定名 `DB`、`ASSETS`；不用找数据库 ID，Cloudflare 会创建 D1 并更新你自己的配置。
4. 在 Secret 表单填写 `ADMIN_PASSWORD`、`SESSION_SECRET`、`MASTER_ENCRYPTION_KEY`。前者是你的管理密码，后两者分别复制生成器的两组值。不要填示例文字、空格、密码或上游 API Key 来代替随机密钥。
5. 构建命令留空，部署命令为 `npm run deploy`。模板通过 `.nvmrc` 选择 Node.js 22，通过 `packageManager` 选择 npm 10.9.9，并固定兼容的开发依赖；无需手动设置构建环境。部署后访问 Worker 地址，页面先检查配置和 D1，再显示登录。
6. 登录后按页面引导添加上游、创建并授权 `gw_…` 客户端密钥、读取模型目录、配置客户端。最后用真实支持的模型发送一次聊天，验证上游权限和余额。

上游 API Key 在管理台里填写，不是这三个部署 Secret 之一。模型目录测试不发送推理请求；目录成功不能代替真实聊天验证。部分兼容服务不提供模型目录，使用它的已知模型名称在客户端测试即可。

## 自动配置的来源

| 文件 | 作用 |
| --- | --- |
| `wrangler.toml` | 公共 Worker 名、D1 和静态资源绑定；没有维护者账号或数据库 ID |
| `.dev.vars.example` | 让部署表单列出三个 Secret，示例值为空 |
| `package.json` 中 `cloudflare.bindings` | 部署字段的中文说明 |
| `.nvmrc` 和 `package.json` 中 `packageManager` | 为 Workers Builds 指定兼容的 Node.js 与 npm 版本 |
| `wrangler.toml` 中 `secrets.required` | Wrangler 部署时检查必需 Secret 是否存在 |
| `/ready` | 应用检查空值、长度、重复密钥、静态资源绑定和 D1 初始化；问题返回 503 |

Wrangler 的存在检查不会验证随机性。模板要求两组独立、至少 32 字节的密钥，推荐生成器给出的 64 位十六进制值。不要共享模板密码，也不要从管理员密码推导主密钥。

D1 表由应用运行时的版本迁移自动创建。访问 `/admin` 或 `/ready` 即可触发页面自检及初始化，无需执行 SQL。旧的 `db:remote` / `db:local` 初始 SQL 脚本不再作为部署步骤，避免绕开版本记录或只建立一部分表。

## 部署后怎么判断可用

| 检查 | 正常结果 | 证明了什么 |
| --- | --- | --- |
| `/health` | HTTP 200，`ok: true` | Worker 能处理请求，不访问数据库 |
| `/ready` | HTTP 200，两个 checks 都是 true | 当前配置完整，D1 已迁移且能连接 |
| 管理台登录、保存上游 | 成功 | 会话认证与上游密钥加密可用 |
| 接入检查读取模型 | 返回你的上游模型 | 客户端密钥、授权、上游目录和路由可用 |
| 客户端发聊天 | 收到完整回复 / SSE | 当前模型的推理链路可用 |

`/ready` 是公开的部署诊断接口，只展示字段名和固定错误说明，不展示密码或 Secret 值。它不检查真实上游余额、推理权限或模型效果。外部监控仅需存活时使用 `/health`；`/ready` 每次会查询 D1。

## 修复环境变量

Cloudflare → **Workers & Pages → 你的 Worker → Settings → Variables and Secrets**，添加或修改对应项，类型选 **Secret**，保存并部署。回到控制台点击「重新检查」。

注意这里是 **Worker 运行时设置**。**Build variables and secrets** 用于构建进程，单独填在那里不会自动成为 Worker 运行时 Secret。改正主密钥时，已有实例应找回原值；重新生成会让已保存的上游 API Key 无法解密。

| 现象 | 操作 |
| --- | --- |
| 按钮不能访问源仓库 | 维护者先公开模板；确认登录的 GitHub 账户及应用授权 |
| Wrangler 提示 missing required secrets | 返回部署表单填写三项；CLI 首次部署使用 `--secrets-file` |
| 自检提示 ADMIN_PASSWORD | 设置非空且非示例的管理员密码 |
| 自检提示 SESSION_SECRET / MASTER_ENCRYPTION_KEY | 核对对应字段和长度；新实例可重新生成独立值，旧实例保留主密钥 |
| 自检提示 DB | 核对 D1 绑定名为 `DB`；确认数据库存在，稍后重试；不要借用维护者的数据库 ID |
| 自检提示 ASSETS 或页面 404 | 使用完整仓库部署，保留 `[assets]` 配置和 `public/` |
| 登录 401 | 检查 ADMIN_PASSWORD；不是 Cloudflare 密码，也不是上游 Key |
| 登录 429 | 等一分钟再重试，避免重复猜测 |
| `/v1/models` 返回空数组 | 创建客户端密钥时勾选一个启用的上游，并核对模型白名单 / 路由 |
| 模型目录 502 | 检查上游 Base URL、API Key、网络和目录支持；用已知模型单独测试聊天 |
| 聊天提示 upstream authentication failed | 在管理台重新填写该上游的 API Key |
| 聊天提示 upstream key unavailable | 核对是否更换过主加密密钥；恢复原值或重新录入上游 Key |

## 命令行部署与本地开发

要求 Node.js 22.13+，使用锁文件安装：

```sh
npm ci
cp .dev.vars.example .dev.vars
```

编辑 `.dev.vars` 填写本地开发密码和两组密钥，再运行 `npm run dev`。本地 D1 与云端独立，首次访问自动建表。`.dev.vars` 已被 Git 忽略；它不会随 `wrangler deploy` 上传为线上 Secret。

首次云端部署可在本地创建 `.secrets.local.json`（已被 Git 忽略），例如：

```json
{
  "ADMIN_PASSWORD": "<你的管理员密码>",
  "SESSION_SECRET": "<第一组独立随机值>",
  "MASTER_ENCRYPTION_KEY": "<第二组独立随机值>"
}
```

用真实值替换尖括号中的内容。JSON 文件可保留密码中的 `$` 等字符，避免 dotenv 的变量展开。随后：

```sh
npx wrangler login
npm run deploy -- --secrets-file .secrets.local.json
```

同一次部署上传代码和 Secret，D1 自动创建。将 Wrangler 回写的资源名称与 ID 保留在自己的部署配置中。已有实例更新只需 `npm run deploy`，不要每次重新生成和上传主密钥。

可以先执行 `npm run check`；它不会部署到 Cloudflare。`npm run deploy:check` 单独检查配置与打包。

### 可选 Secret 与本地配置

启用 `secrets.required` 后，Wrangler 本地只加载列表中的 Secret，或 `[vars]` 中已声明的变量。要在本地测试 `OVERLAY_*`、Access 等可选 Secret，可复制 `wrangler.toml` 到被忽略的 `wrangler.local.toml`，从该副本删除整个 `[secrets]` 段，再运行：

```sh
npm run dev -- --config wrangler.local.toml
```

把该副本用于本地开发，不用来覆盖公共模板。线上通过 Worker Secret 配置的可选项不受本地文件筛选影响。

### 已有密码哈希或仅 Access 登录

默认模板面向密码登录。如果已有实例使用 `ADMIN_PASSWORD_HASH`，在该实例的部署配置中改为：

```toml
[secrets]
required = ["ADMIN_PASSWORD_HASH", "SESSION_SECRET", "MASTER_ENCRYPTION_KEY"]
```

哈希格式为 `pbkdf2_sha256$100000$<salt>$<64位小写十六进制摘要>`，必须使用本项目的哈希方式生成。仅 Access 登录的配置见 [ACCESS.md](ACCESS.md)，不能只删除密码而遗漏 Access 配置。首次普通用户部署保持默认三项即可。

## 官方机制参考

- [Deploy to Cloudflare：资源、Secret 表单与部署命令](https://developers.cloudflare.com/workers/platform/deploy-buttons/)
- [自动创建 D1 / KV / R2 与保留资源关联](https://developers.cloudflare.com/changelog/post/2025-10-24-automatic-resource-provisioning/)
- [Wrangler secrets.required 配置](https://developers.cloudflare.com/workers/wrangler/configuration/#secrets)
- [Worker Secret 与随代码上传 Secret](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Workers Builds 的 Node.js / npm 版本选择](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)
