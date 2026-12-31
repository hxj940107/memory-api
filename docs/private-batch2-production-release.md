# XiaoC Private 第二批生产发布记录

发布窗口为 2027-01-01（Asia/Shanghai）。范围为 R2 跨功能事实来源保护和 R3 朋友圈互动幂等。沿用 321 项相关回归、7 项隔离 SQL 验收和原生 PostgreSQL 18.4 并发证据。现有 iOS 客户端兼容本批后端。

第二批已关闭。沿用下列生产验收及调度恢复记录。

## Git 与后端

- 发布提交 `53f780823e7c6e2fbec1c8f7ad49daf3ae2c256b` 已快进推送到 Private `main`。GitHub 上 Vercel 状态为 success。独立核对生产别名 `memory-api-beta.vercel.app` 指向 READY deployment `dpl_5SEXCz96A1CAwUUQCDwiR8x2yCmC`，该 deployment 的 Git SHA 与发布提交一致，创建时间为 00:53:14（Asia/Shanghai）。Functions 为 12/12。 [第二批生产部署](https://vercel.com/hxj1/memory-api/5SEXCz96A1CAwUUQCDwiR8x2yCmC)
- 发布前生产对应 `7d21e1a9c93a19d698e1327edd4116d9871ca13c`，上一 READY deployment 为 `dpl_HpNoMjXnTfVoVyJJKoWFa91wjBad`。 [上一生产部署](https://vercel.com/hxj1/memory-api/HpNoMjXnTfVoVyJJKoWFa91wjBad)
- 新生产后端的 `moment_interaction_check`、兼容 `moment_xiaoc_check` 和 `GET /api/chat?action=turn_status` 对无鉴权探针均返回 `401 authentication_required`。R2 以实际上线 Git SHA、合成来源元数据和既有本地行为测试确认，没有发起线上模型对话。本批未发布 OTA、构建客户端或安排真机验收。

## Supabase 增量迁移

- 在已登录 Chrome 中确认 Private `main PRODUCTION`，PostgreSQL 17.6。使用 SQL Editor 的 `postgres` 角色核对 public schema 安装权限、UUID 与 JSONB 字段、现有业务唯一键和回执列。`moment_xiaoc_activity` 没有启用的用户定义触发器。迁移前目标 RPC 不存在。
- 执行 `supabase_private_moment_activity_receipts.sql`，文件 SHA-256 为 `57e11b87c57f7ce3047475ded0e70220bdd4f7111904bb616b3449ac98d63aff`。事务仅安装 `xiaoc_commit_moment_activity` 与执行权限。未对存量聊天、记忆、朋友圈或历史回执运行回填、删除或更新。
- 数据库函数体 SHA-256 与仓库一致，为 `ab4d749e736ba8bebbd4f3fa59896db156190b1d8c07d264874540880ba9ee28`。已核对 `SECURITY DEFINER`、固定 `search_path` 及服务角色权限。`anon` 和 `authenticated` 均无执行权限。已认证 PostgREST 对不存在的合成 activity 返回 `200` 和 `stale`。
- 生产合成事务验证了点赞重放、跨 owner 拒绝、旧领取拒绝、评论回执和私聊 ID 复用，以及聊天消息的历史来源、窗口锚点与用户身份投影。事务回滚，按测试标识检查朋友圈、评论、activity、消息及窗口五张表均无残留。未发送通知或调用模型。

## 旧 worker 排空与回退

- 生产只有 `jobid=6` 调用 `moment_interaction_check`，频率每分钟。兼容入口 `moment_xiaoc_check` 没有配置调度。保留 `jobid=7` 的通用后台调度正常运行。仅将 `jobid=6` 暂停，记录时间为 00:47:34（Asia/Shanghai），最后一次旧调度开始于 00:47:00。暂停后检查 `pg_net` 待发送请求、处理中 activity 和到期 pending，均为 0。
- Private 项目使用 Fluid Compute。超过 Hobby 函数 300 秒最长运行窗口后，00:52:54 再次核对待发送请求、处理中 activity 和到期 pending 均为 0，随后推送生产分支。确认新部署已接管生产别名后，于 00:54:39 恢复 job 6 的原有每分钟调度。00:55:00 的首次自然执行返回 HTTP 200，检查、完成、延后及失败均为 0。 [Vercel 函数时限](https://vercel.com/docs/functions/configuring-functions/duration)
- 后端回退以 `dpl_HpNoMjXnTfVoVyJJKoWFa91wjBad` 为目标。先暂停同一互动调度，排空在途请求并确认作用域，再恢复该部署的生产别名，核对版本后恢复 job 6 的每分钟调度。数据库保留增量 RPC 与已有回执。现有 iOS 客户端无需回退。 [本批发布方案](private-batch2-release.md#生产发布与回退)
