# XiaoC Private 第三批 B 生产发布记录

第三批 B 于 2027-01-01（Asia/Shanghai）完成生产发布并关闭。此后进入日常使用观察，等待用户反馈实际问题。第四批保留为待办，计划内优化暂停。

## 生产版本

- Private `main` 发布提交为 `6a2b953084e5338949a1fceeeed5e1333e695f09`。Vercel 于 09:41:32 创建生产部署 `dpl_7ZxpeAs8wqjjwST38ehtMuLMRTd2`。已核对 Vercel 的 Git SHA、READY 状态及生产别名 `memory-api-beta.vercel.app`。Private API 入口共 12 个。 [部署详情](https://vercel.com/hxj1/memory-api/7ZxpeAs8wqjjwST38ehtMuLMRTd2)
- 上一版为第三批 A 提交 `cfccd5002e882583044ca4bfc4f55b7ed3130cde`，部署 `dpl_BWMVixu6AiPXy1iDRdenRyhb9DJb`。 [回退目标](https://vercel.com/hxj1/memory-api/BWMVixu6AiPXy1iDRdenRyhb9DJb)

## 迁移及验收

- 在已登录的 Chrome 核对 Private Supabase `main PRODUCTION`。旧 RPC 的函数体与仓库一致。签名为 `(text,text) → jsonb`，使用 `SECURITY INVOKER` 和固定 `search_path`。服务角色具备依赖函数执行及所需表读取权限。
- 已安装 [增量 SQL](../supabase_private_main_chat_summary_evidence.sql)，文件 SHA-256 为 `dc47c31565579dcf64e745d3ced713dee6c9d35ac2463e06508c9f1a46c58915`。09:41:11 写后确认实际函数体 MD5 为 `56e87898b00ea0619f635b9082a5c9cf`，与仓库一致。迁移事务只替换函数和设置执行权限，历史摘要、聊天及记忆数据保持原值。
- 生产合成事务在 `service_role` 下验证旧 `core`、`address` 和新增 `superseded_summary_facts` 的返回形状。无同窗证据时返回空数组，合成摘要正文与分段原值保留。事务回滚后验证合成窗口及摘要均已清除。写后执行权限为服务角色允许、`anon` 和 `authenticated` 拒绝。
- 生产别名聊天入口对无鉴权探针返回 `401 authentication_required`。服务角色经 PostgREST 请求已回滚的窗口返回 `400 OWNED_CORE_CONVERSATION_NOT_FOUND`，确认 RPC 已可访问并拒绝不存在的窗口。
- 对发布提交以合成素材验证普通回合的相册边界、无法定位的纠正保留摘要，以及来源和时间吻合时只隐藏旧条目。同窗正例的数据库部分沿用隔离 PostgreSQL 证据，生产未创建称呼版本。沿用已通过的 165 项关联回归、10 个隔离 PostgreSQL 场景。验证范围只涉及 Private 后端、SQL 和合成素材，额外模型请求为 0。现有 iOS 客户端继续使用。

## 回退

将 Vercel Production 切回上述第三批 A 部署并复核生产别名。旧后端可兼容忽略 RPC 新增字段，可保留已安装 SQL。如需移除附加读取，只恢复 [原有 RPC 函数定义及权限](../supabase_xiaoc_dialogue_consistency.sql#L123)。
