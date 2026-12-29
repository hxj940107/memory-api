# 小C Private 第四阶段执行记录

基线 `8ed6ccc`。21 个案例及每组 3 次的判定沿用 [评测方案](cross-window-memory-phase4-evaluation-plan.md)；本记录更新实际执行参数和状态。现有业务代码、正式 System Prompt、开关默认值和 Public 版均未修改。

## 确认后的设置与成本

- 主聊天明确选择 `anthropic/claude-sonnet-4.6`。用户确认 Memory Judge、grounding 与 Active Context 用个人版同款 `anthropic/claude-haiku-5.5`。同一上游和参数，只有两项测试功能开关不同；正式 Persona/关系资料不用来造 fixture，两组共享合成 System Prompt。预算采用实际代码的 Active Context 上限 1,800，而非设计初稿预算的 1,200。
- Sonnet 4.6 每百万 token 输入 **US$3**、输出 **US$15**、缓存读 **US$0.30**、5 分钟写 **US$3.75**、1 小时写 **US$6**。Haiku 5.5 分别为 **US$0.10 / 0.50 / 0.01 / 0.125 / 0.20**。以原方案 168 首轮、30 次回查续答及后台调用规模按普通输入重算约 **US$8.48**（Sonnet 约 8.24，Haiku 约 0.24）；这是参考情境，实际是否低于 8 美元以冒烟价格及短合成 Prompt 的实际使用量重估。 [Sonnet 4.6 标价](https://openrouter.ai/anthropic/claude-sonnet-4.6) · [Haiku 5.5 标价](https://openrouter.ai/anthropic/claude-haiku-5.5)
- 单独测试 Key 须设不重置、最高 **US$10** 的额度。真实请求串行，每次发送前按请求 UTF-8 字节、1h 高档写价、输出上限和额外余量预占，另保留 **US$0.25**。实际计费逐笔对到账本；结果费用缺失、计费异常、模型/上游变化、或存在未结算请求即停，不自动重试。到 **US$8** 或下一笔的保守预占可能跨越 US$8 时提前停；未经用户再次确认不继续。全量预测取各类冒烟调用的较高观测成本或均值上浮 25%，再加余量。
- 如果重估无法低于 8 美元，先汇报。首选缩减为 **01、03、04、05、07、08、10、11、12、14、16、17–20** 这 15 例，每组仍各独立重复 3 次，覆盖核心检索、切窗、写入和四种归属。若再需缩减，应先确认；任何缩减都不跳过对应对照组。

## 执行入口和记录

- 入口为 [run-cross-window-eval.sh](../scripts/run-cross-window-eval.sh)。`dry` 运行成对模拟冒烟，`dry-matrix` 让全部 21 例在两组各走一次，只用预置完成体。真实 `smoke` 跑 01/07/11/17 各一对。通过后 `full <同一输出目录>` 重用对应首轮，不重复付费并按预测检查全量预算。
- 运行器从指定 Git 版本只复制聊天 API、运行库和必要 schema，另造合成提示文件，隔离 Node 文件读写。使用 PGlite 内存数据库并执行实际 SQL 及现有聊天 handler；替换 Supabase 传输层、Vercel 后台调度端口和气象响应，保留真实上下文组装、工具调度和 Memory 处理。它可检验应用与 SQL 行为，但不会测到真实 PostgREST 网络延迟、生产数据库计划或移动端 UI。
- 输入仅来自 [fixtures.mjs](../scripts/cross-window-eval/fixtures.mjs) 和运行器合成数据，禁止加载真实提示文件、私人历史、生产 Supabase 或数据库备份。实际出站允许范围是独立 OpenRouter key 的额度查询与文本模型；其他副作用在隔离层阻断或替身处理。
- `config.json` 记录代码、脚本、SQL 基线、合成提示/案例、数据库引擎及模型参数。逐请求的实际费用写入 `billing.jsonl`；`transport.jsonl`、`model-results.jsonl` 记出站请求/结果；`turns.jsonl` 和 `case-results.jsonl` 留逐轮与重复级记录，包括候选、实际传给模型的原话、Core 与最终记忆状态。模型或 SQL 错误原样记录到合成输出目录，不改产品。 `metrics.json` 生成客观观测，主观评分留空。 `blind-review.md` 仅面向人工，随机交换每对顺序，含案例及重复编号。组别对应关系只存 `blind-key.private.json`，人工评分完成后再打开。
- 入口需要 `XIAOC_EVAL_PGLITE_DIR`（离线 PGlite dist）、`XIAOC_EVAL_AUX_MODEL_CONFIRMED=anthropic/claude-haiku-5.5` 与独立 `XIAOC_EVAL_OPENROUTER_API_KEY`。严禁把 Key 作为命令行位置参数、放进 fixture 或写进 Git。

## 已有结果

- 预算闸门独立合成测试 **4/4** 通过，包括单在途、8/10 美元边界、未知费用阻断及模型上限。
- 四例成对环境演练与全矩阵一次重复均已完成。全矩阵 **21/21 对、56 个输入轮** 使用的是占位完成体，生成了隔离的记录和盲评格式样本。实际旧版 SQL 在 14 的关闭组两个窗口各返回一次「失效 PIN」错误，开启组可继续；这是合成本地环境的可复现行为，未在真实模型评测中验证。
- **真实冒烟在首个请求停住。** 评测只从 `.env.local` 提取独立的 `XIAOC_EVAL_OPENROUTER_API_KEY`。Key 限额预检成功；随后案例 01 的 A 组首个 Sonnet 4.6 请求收到 OpenRouter **HTTP 403**，供应商明确返回 `This model is not available in your region`，路由失败步骤为地域限制检查。未重试、未切模型或进入全量。**模型请求尝试 1 次，成功完成 0 次，Key 账面费用 US$0**。由于错误回包没有逐笔 usage，预算账本按设计暂保留 US$0.06132 预占，等待核对；预占不是费用。

本次受阻产物保存在本机 `/private/tmp/xiaoc-cw-eval-results.59Jp1i`，包含请求配置、失败回包与账本，密钥未写入产物。没有实际模型回复可供评分，也没有实际质量、稳定性、缓存或延迟结果。后续需要在供应商正式支持同一模型的隔离环境中继续，保留并核对本次尝试的账本。

### 全局 VPN 后重试

从同一评测执行环境检查出口，Cloudflare 与 IPinfo 均报告国家代码 `JP`（日本）；未保存完整 IP。不同目的地址的路由或地域识别仍可能不同，该结果不能证明 OpenRouter 也把请求归为日本。本次沿用同一 Key、模型和上游，首个 Sonnet 4.6 请求再次被 OpenRouter 以 403 拒绝，失败步骤仍为地域限制检查。重试产物：`/private/tmp/xiaoc-cw-eval-results.uh1x36b7`。未继续其他请求，累计两次尝试、无成功生成、Key 账面 US$0。两次 403 都缺逐笔 usage，账本保留各自预占，不能据此把预占当支出。
