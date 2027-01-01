# XiaoC Private 第四批生产发布记录

第四批于 2027-01-01（Asia/Shanghai）完成生产发布并关闭。本轮计划内优化结束，进入日常使用观察阶段。

## 生产版本

- Private `main` 已推送发布提交 `4ce5a699761232c0395d3ff123dcb5be88b26340`。Vercel 于 13:59:39 创建生产部署 `dpl_4oGti4EnCMD5xxwiFeMhHeWBLmfg`。查询部署 Git SHA、READY 状态及 `memory-api-beta.vercel.app` 的实际绑定均一致。构建清单与提交各有 12 个 API 输出或入口。 [生产部署](https://vercel.com/hxj1/memory-api/4oGti4EnCMD5xxwiFeMhHeWBLmfg)
- 本批仅发布后端，现有数据库及 iOS 发布版本继续使用。iOS 离线估算修复随发布代码保留，等下一次需要兼容 OTA 时一起发布。额外模型请求为 0。

## 发布验收

- 生产 `chat-usage-summary` 无鉴权返回 `401 authentication_required`。复用 Private 现有 Vault 鉴权对空合成账户作只读请求，得到 HTTP 200。用户消息、助手记录及模型请求各自为 0，费用、最新记录及空 Token 小计为 `null`，覆盖来源与截断标记符合契约。探针未写入业务数据，查看结果仅投影状态和布尔判断。
- 用发布提交在网络隔离下执行五项定向用例，验证跨窗续轮用途、请求与消息独立计数、已知费用小计和未知费用、历史兼容及缓存分桶。另对同一提交的聊天请求入口注入合成 Prompt、正文、凭据和回复，确认它们均未进入 V2 日志，同时保留续轮用途、两处断点标记、部署版本及未知费用。沿用此前 214 项关联回归及静态检查。
- V2 日志按限定字段构造，过滤查询截至 14:03:41 尚无该部署自然产生的 V2 样本。日志内容隔离以上述发布源码与合成发射结果为证，生产自然使用量、供应商费用覆盖率和缓存分布交由日常使用观察。

## 回退

将 Private Vercel Production 切回第三批 B 部署 `dpl_7ZxpeAs8wqjjwST38ehtMuLMRTd2`，再核对生产别名、READY 及只读鉴权探针。第四批无需数据库迁移或回退，现有 iOS 无需切换。 [第三批 B 部署](https://vercel.com/hxj1/memory-api/7ZxpeAs8wqjjwST38ehtMuLMRTd2) · [本地验收与统计限制](private-batch4-local-validation.md)
