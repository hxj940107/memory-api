# XiaoC Private 第一批生产发布记录

发布窗口为 2026-12-31（Asia/Shanghai）。范围为第一批聊天轮次恢复、诊断隐私及回归门。

## Git 与后端

- Private 仓库 `hxj940107/memory-api` 的 `main` 由 `b100ff2` 快进至 `7d21e1a9c93a19d698e1327edd4116d9871ca13c`，包含既有提交 `e8f9330` 和本次发布提交。
- GitHub 对应的 Vercel 提交状态为 success。生产别名 `memory-api-beta.vercel.app` 经独立查询指向 READY 部署 `dpl_HpNoMjXnTfVoVyJJKoWFa91wjBad`，部署创建时间为 23:08:22（Asia/Shanghai），Functions 为 12/12。
- 生产无鉴权检查中，新 `GET /api/chat?action=turn_status` 和现有 `GET /api/history?action=latest` 均返回 `401 authentication_required`。已鉴权服务角色通过 PostgREST 的合成只读 status 探针返回 `200` 和 `missing`，未落库。
- [生产部署](https://vercel.com/hxj1/memory-api/HpNoMjXnTfVoVyJJKoWFa91wjBad) · [后端回退部署](https://vercel.com/hxj1/memory-api/G11ksVtTiQq2TtNBEoNHbPrAfNvw)

## Supabase 迁移与生产验证

- 在已登录 Chrome 中核对 Private 项目的 `main PRODUCTION`。只读预检确认 `messages.id` 为 UUID 且是主键、`conversations.conversation_id` 为主键、消息列与 JSONB 元数据兼容、既有客户端插入隔离有效、迁移角色具有建表与外键权限、目标表和两个 RPC 原先均不存在。
- 执行 `supabase_private_chat_turns.sql` 事务成功。文件 SHA-256 为 `78b1debdd67b872cee5c72ffb8d686c54dae6eda446f709d890e925017a7ae9d`。迁移创建轮次表、索引和受保护 RPC，没有对历史聊天、记忆及旧轮次执行回填、删除或更新。
- 写后结果显示新表 RLS 已开启，`anon`、`authenticated` 和 `service_role` 都无直接表权限。两个 RPC 仅向服务角色开放运行，安全定义者及 search path 符合迁移。两条消息外键及摘录索引均存在，新表最初为 0 行。
- 数据库实查的两个函数体 SHA-256 与发布文件一致。轮次函数为 `ff226151d6719e71f7284b4ec8eb07869788fdcfa36c10a9b11be7758faa8d7a`，摘录维护函数为 `5003531d84821d163a1126398f98c002d016251be5ffe2804a9aa9cc50831201`。
- 生产 SQL 的合成事务验证了同 ID 重复领取、预处理失败后复用原消息、已开始且过期时不可重领、迟到结果提交，以及旧轮次无回复和已完成两种兼容状态。回滚后合成窗口在三张表均无残留。验证未调用模型、语音或媒体服务。
- 沿用 963 项本地回归及八个原生 PostgreSQL 并发连接的验收证据，本次没有重复全量回归。

## iOS OTA 与真机状态

- EAS 已完成的 Private iOS production Build 17 和 19 都采用 runtime `f99ca8ce487660cc259f371e99212dd11a28ef43`。本次用 production environment 计算的 iOS fingerprint 与之完全一致。
- iOS OTA 发布于 23:11:01（Asia/Shanghai），组 `994022ae-3ec9-4cfc-af8e-bd2296833faa`，更新 ID `01a2cca7-89f4-71d0-86b4-a082793280e8`。发布后独立核对到 active `production` 渠道、`production` 分支、iOS、production environment、目标 runtime 及提交 `7d21e1a`。只生成并上传 OTA bundle，未创建原生构建。
- EAS 将整个 Git 工作树标为 dirty，仓库中保留了发布前已存在、未跟踪的 `private-system-review/`。发布前后均确认了 `mobile/XiaoC` 相对目标提交无修改。
- 真机加载 OTA 待本人确认。关闭再打开 XiaoC，然后在已有的会话间切换一次，检查历史、附件预览和窗口归属。无需发送测试消息或人为诱发模型失败。
- [iOS OTA](https://expo.dev/accounts/hxj9417/projects/XiaoC/updates/994022ae-3ec9-4cfc-af8e-bd2296833faa) · [iOS OTA 回退组](https://expo.dev/accounts/hxj9417/projects/XiaoC/updates/52a41598-9d71-4855-b055-86244fcdc8eb)

## 回退目标

- **后端**。先核对在途轮次并尽量等已开始的请求结束，再用 Vercel Instant Rollback 恢复 `b100ff2` 的 `dpl_G11ksVtTiQq2TtNBEoNHbPrAfNvw`。核对生产别名和认证探针。
- **iOS**。将同 runtime 的上一 OTA 组 `52a41598-9d71-4855-b055-86244fcdc8eb` 重新发布至 iOS `production` 渠道。EAS 可使用 `update:republish --group 52a41598-9d71-4855-b055-86244fcdc8eb --destination-channel production --platform ios`，并加上回退描述。
- **数据库**。保留增量表和 RPC。回退无需运行删除或回写 SQL。若后端回退持续到摘录保留窗口之外，另按[发布方案](private-batch1-release.md)协调 service-only 清理 RPC。
