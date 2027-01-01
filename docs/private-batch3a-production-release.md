# XiaoC Private 第三批 A 生产发布记录

发布窗口为 2027-01-01（Asia/Shanghai）。范围为跨来源主动联系及表达连续性。沿用 151 项关联回归、6 项隔离 SQL 验收和五种来源的原生 PostgreSQL 并发证据。

第三批 A 生产发布已关闭，以本记录的生产验收和调度恢复结果为准。

## Git 与生产目标

- 发布提交 `cfccd5002e882583044ca4bfc4f55b7ed3130cde` 已推送到 Private `main`。GitHub 上 Vercel 状态为 success。09:11:29 创建的生产部署 `dpl_BWMVixu6AiPXy1iDRdenRyhb9DJb` 为 READY。独立核对 Git SHA 一致，生产别名 `memory-api-beta.vercel.app` 已指向该部署，Functions 为 12/12。 [第三批 A 生产部署](https://vercel.com/hxj1/memory-api/BWMVixu6AiPXy1iDRdenRyhb9DJb)
- 发布前生产对应第二批 `53f780823e7c6e2fbec1c8f7ad49daf3ae2c256b` 与 `dpl_5SEXCz96A1CAwUUQCDwiR8x2yCmC`。 [上一生产部署](https://vercel.com/hxj1/memory-api/5SEXCz96A1CAwUUQCDwiR8x2yCmC)
- 两个后台入口及两个兼容入口对无鉴权探针均返回 `401 authentication_required`。未手动触发生产 worker 或付费模型测试。未发布 OTA 或执行客户端构建。

## Supabase 增量迁移

- 在已登录 Chrome 的 Private `main PRODUCTION` 核对表字段、第二批回执 RPC、迁移角色权限及任务时间字段触发器。`messages` 约 17,601 行，表总占用 107 MB。先逐条并发创建两个部分索引，索引均为 ready、valid，验证定义与迁移一致。
- 安装 `supabase_private_proactive_contact.sql`，文件 SHA-256 为 `094d1719de4d2a22e32ea68c041b92537d0b472694178c5269da929d41a673da`。09:04:24 完成函数写后核对。读取函数体 SHA-256 为 `94e9e982b4038ca8f36afb5d6e763eec4dc086a6061fcf93d2775469f923d623`，写入函数体 SHA-256 为 `a687a4f98ce0aa54719c08e640d6859382356462b57e6836605824b7d0a5ace3`，均与仓库一致。两个 RPC 均使用固定 `search_path` 和 `SECURITY DEFINER`，执行权限仅授予服务角色。迁移未改写存量聊天、记忆或回执。
- 生产合成事务验证了 owner 隔离、普通聊天不挤出主动记录、历史转述正文隔离、跨窗发言状态、另一来源先发送后的拒绝、新用户回复阻断，以及任务和朋友圈私聊回执重放。事务回滚后确认消息、窗口、任务、activity 和朋友圈记录均无测试行。服务角色通过 PostgREST 独立核对两个 RPC，各返回 HTTP 200，结果分别为空快照及不存在任务的 `stale`。

## Worker 排空与回退

- 该生产项目调度 job 6 `moment_interaction_check` 每分钟运行，job 7 `xiaoc_background_check` 每五分钟运行。预检未发现兼容入口 `moment_xiaoc_check` 和 `xiaoc_proactive_check` 的调度。09:05:56 暂时关闭 job 6 与 job 7，最后一次旧调度均在 09:05:00 开始。首次只读复查中 `pg_net` 待发送请求和两类处理中任务均为 0。
- 超过 Private Hobby Fluid Compute 函数 300 秒最长运行窗口后，09:11:09 最终确认两条调度仍处于暂停，最后旧调度时间未推进，网络队列及两类处理中任务仍为 0。随后推送并验证新部署，09:12:48 原样恢复 job 6 与 job 7。09:13:00 朋友圈 worker 首次自然运行返回 HTTP 200，检查和失败数均为 0。 [Vercel 函数时限](https://vercel.com/docs/functions/configuring-functions/duration)
- 09:15:00 两条调度均自然运行成功，`pg_net` 记录各自按响应结构匹配的 HTTP 200。朋友圈互动和通用后台中的 proactive 检查与失败数均为 0，两个 job 分别保持每分钟和每五分钟周期。
- 回退时先暂停并排空同两条调度，再切回 `dpl_5SEXCz96A1CAwUUQCDwiR8x2yCmC`，核对别名后恢复原调度。保留新增 RPC、索引和已提交回执，按回执处理在途或结果不明的任务。现有 iOS 客户端兼容。 [本批发布与回退方案](private-batch3a-release.md#发布顺序与回退)
