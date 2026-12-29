# XiaoC Private 跨窗口记忆生产发布

- Git：`main` 已推送 `8ed6cccaff7b0ebe52c51580c6c7855b033ba5ab`，包含三个阶段及获准随发的 Prompt 提交 `4a2cba2`。未纳入阶段四脚本或数据。
- Supabase：在个人版项目的 SQL Editor 执行 `supabase_xiaoc_cross_window_phase3.sql`，事务成功。写后验证新表存在，服务端可执行 Core 和偏好 RPC，authenticated 不能直接执行。未修改已有聊天或记忆记录。
- Vercel：生产域名 `memory-api-beta.vercel.app` 已指向 READY 部署 `dpl_3ej3wo6ZsDadLBycBksWAnaEuwMH`，提交为 `8ed6ccc`。生产环境 `XIAOC_PRIVATE_CROSS_WINDOW_HISTORY_ENABLED=true`、`XIAOC_PRIVATE_CURRENT_MEMORY_ENABLED=true`。两个入口的无鉴权探针均返回预期的 401；真实聊天与回查体验需用已登录 App 确认。
- 后端回退：Vercel Instant Rollback 至上一个生产部署 `dpl_4B3ecgyW1TKreVAwywLqeDGAkR4j`。若只撤销能力，两个生产开关设为 `false` 后重新部署。生产新增 SQL 保留，不回写用户记忆。
- iOS 既有生产 runtime 为 `f99ca8ce487660cc259f371e99212dd11a28ef43`。上一个可重发的 OTA group：`8abeebf7-518f-47b0-99d9-c37e695f6da7`。
- iOS OTA：生产渠道发布成功，group `52a41598-9d71-4855-b055-86244fcdc8eb`，runtime 与旧组一致，Git 为 `8ed6ccc`。不需要新原生包；真机是否已拉取此 group 尚待确认。
