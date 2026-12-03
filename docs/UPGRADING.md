# 更新已有部署

公共模板面向新安装。已有实例升级时，需要继续使用自己的资源和密钥。不要用默认的 `worker-purge-template` 配置直接替换已运行服务的配置。

## 必须保留的内容

| 内容 | 原因 |
| --- | --- |
| 原 Worker `name`、域名和路由 | 换名字会创建另一个服务，原地址与 Secret 不会自动搬过去 |
| `DB` 对应的 `database_name` 和 `database_id` | 保留上游、客户端密钥、路由与记录 |
| `MASTER_ENCRYPTION_KEY` 原值 | 旧上游 API Key 的密文只能用原密钥读取 |
| `SESSION_SECRET` 原值 | 保持现有管理员会话 |
| 密码 / 密码哈希、Access、CORS 等自定义配置 | 沿用当前认证方式与允许来源 |

网关密钥的哈希、上游密钥的加密派生规则以及已有数据库迁移编号均沿用原实现。本轮没有重新加密现存数据，也没有重置已签发令牌。

## Workers Builds 用户

在自己的仓库同步新代码，检查 `wrangler.toml` 仍是自己的 Worker 名称与 D1 绑定，然后由 Workers Builds 发布。不要把原模板仓库的新默认名称或未填 ID 的段落覆盖到已初始化的配置。

Workers Builds 会同步你自己的仓库提交，不会自动从模板原仓库拉取更新。同步更新时保留自己的配置差异；普通发布不会重置 Worker Secrets。

## 维护者的本地生产配置

如果一份检出目录同时维护公共模板和既有生产实例，可把原生产配置保存为 `wrangler.production.toml`（已被 Git 忽略），保留原 Worker / D1 / 自定义变量，并加入模板的静态路由设置：

```toml
[assets]
directory = "./public"
binding = "ASSETS"
run_worker_first = true
html_handling = "none"
```

按现有认证方式设置 `[secrets].required`，详见 [DEPLOYMENT.md](DEPLOYMENT.md)。先做本地验证和试打包：

```sh
npm ci
npm run check
npm run deploy:check -- --config wrangler.production.toml
```

核对目标后发布已有服务：

```sh
npm run deploy -- --config wrangler.production.toml
```

无需再次 `d1 create`，也无需执行初始 SQL。部署后打开 `/ready` 应返回 200，再检查原上游和密钥仍可用。新增表结构由版本迁移自动应用；失败时返回 503，修复绑定后访问即可重试。

## 密钥误改后的处理

若 `MASTER_ENCRYPTION_KEY` 误改，先恢复原值，已保存的密文即可继续读取。原值丢失时，项目无法还原上游明文 API Key；可用新的主密钥，再逐个重新录入上游 API Key。客户端 `gw_…` 令牌单独存储为哈希，保留原数据库即可保留其身份。

## 回退

回退代码时继续保留同一数据库和 Secret。不要为回退删除迁移版本记录或重建数据库；跨数据库结构版本回退需先确认旧代码兼容，并在必要时使用自己的 D1 备份。本轮仅修改初始化的并发与错误处理，没有新增或删除 schema 版本。
