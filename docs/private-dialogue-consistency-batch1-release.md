# 个人版对话一致性第一批发布记录

- 日期为 2026-12-26（Asia/Shanghai）。发布提交为 `4f870cb7213a4431e3d6368dae7ee592453cd363`，已推送个人版 `main`。没有额外推送或代码变更。
- 个人版 Supabase 生产 SQL Editor 先执行 `supabase_xiaoc_dialogue_consistency.sql`，事务成功。文件 SHA-256 为 `bcf8ac5104dc30773568b249ed4b148d4f4b663f5bae7f7c70a1c9f6b9826eb7`。五个新增 RPC 均查到，`service_role` 可执行，`authenticated` 和 `anon` 均不可执行。基础 RPC 和依赖表权限已在生产预检。生产 `conversation_summary.updated_at` 为无时区时间戳，使用该类型重跑了 10 项隔离 SQL 测试，全部通过。
- 迁移前只读计数为 0 条带显式跨窗衍生标记的助手记录、0 个可通过分段来源 ID 匹配的摘要、0 个可通过来源 ID 匹配的共享上下文。无直接来源标记的旧摘要正文无法由该检查识别。未读取正文，未清理或回填历史。
- Vercel 对 `4f870cb` 的 GitHub 部署状态为成功。生产域名聊天入口返回 `authentication_required`，未发起模型请求。两项开关在上次记录中为 `true`，本次未修改。管理 API 连接超时，Vercel 控制台需处理账号安全设置，未独立核对当前别名所指提交与生产变量实时值。
- 回退目标为 `b9ac98c`。Vercel 恢复上一版后端即可，增量 RPC 留在数据库，历史数据保持原位。若用 Git 回退，单独 revert `4f870cb`，再按既有生产分支流程发布。
- 新部署 https://vercel.com/hxj1/memory-api/6QZBMjGAnfn549jDh7vSdFkhmWBf
- 回退部署 https://vercel.com/hxj1/memory-api/5ThqJfjfvcVapbLoi7FsxcgYmNb4
