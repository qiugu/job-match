# 2.0 Agent MVP 实施记录与差异勘误

> 分支：`feat/v2-agent-mvp`（基于 `main` @ `12902a9`） · 日期：2026-11-14
> 状态：代码、迁移与测试已完成；**未 push、未部署**，未新增 workflow 文件。
> 权威需求仍是 [`PLAN_conversation_memory.md`](PLAN_conversation_memory.md)（含 MVP 复审修订）。本文件只记录实现口径、与规划的偏差裁决、审查结论与验收证据，不替代规划。

---

## 一、交付范围

| 层面 | 交付内容 | 主要文件 |
| --- | --- | --- |
| 数据层 | `UserPreference` / `ConversationMessage` 两模型 + 单 head Alembic 迁移 | `app/models/user_preference.py`、`app/models/conversation_message.py`、`migrations/versions/s4t6u8w0x2y4_add_conversation_memory.py` |
| API 契约 | 会话 GET/DELETE、偏好 GET/PUT、选简历 POST、对话 SSE POST；岗位 purge 显式清消息；两个旧 POST 生成路由标 `deprecated` | `app/api/conversations.py`、`app/api/preferences.py`、`app/schemas/conversation.py`、`app/api/jobs.py`、`app/api/cover_letter.py`、`app/api/match.py` |
| Agent 内核 | 三层上下文装配、显式偏好服务、单次比较式选简历、8 个确定性工具、有限 5 步 ReAct、流式话术 | `app/services/context.py`、`preferences.py`、`resume_select.py`、`tools.py`、`react.py`、`conversation.py`、`llm_text.py`、`agent.py` |
| SSE 编排 | 8 类帧协议、积分预扣/失败归还、状态推进、断连片段落库 | `app/services/conversation.py` |
| 前端 | 对话式 match 页（SSE 分帧、ReAct 轨迹、简历纠正、偏好、历史）、strangler 回滚开关、zh/en 双写 | `src/components/conversation/ConversationMatchPage.tsx`、`src/lib/conversationStream.ts`、`src/lib/jobmatch.ts`、`src/routes/app/dashboard/match.tsx`、`src/i18n/locales/*.json` |
| 测试 | 会话/偏好越权与删除语义、上下文裁剪、工具白名单、transition、积分、SSE 帧与断连、SSE 分帧与护栏 | `tests/test_conversation_memory.py`、`test_agent_kernel.py`、`test_conversation_stream.py`、`frontend/tests/conversation-stream.test.ts` |

## 二、数据层与迁移执行证据

迁移 `s4t6u8w0x2y4`，`down_revision = r3s5t7u9v1w3`（接实施前的唯一 head），保持单 head，`tests/test_migration_graph.py` 断言通过。

| 验证项 | 实测结果 |
| --- | --- |
| 迁移前备份 | `jobmatch.db.bak.20261113212803` |
| `alembic upgrade head` | 成功 |
| `alembic current` / `alembic heads` | 均为 `s4t6u8w0x2y4 (head)` |
| 表结构 | `user_preferences`、`conversation_messages` 列与索引符合模型定义 |
| SQL 冒烟 | 两表 INSERT + JOIN SELECT 可跑通，验证后 `rollback()`，未污染真实库 |

模型沿用项目既有约定：`String(32)` 主键、`_id()` / `_now()`、无 DB 外键、归属在应用层校验。

## 三、接口契约

| 端点 | 语义 |
| --- | --- |
| `GET /api/preferences` · `PUT /api/preferences` | 显式偏好；PUT 只提交显式字段（用 `model_fields_set`），`null` 表示清空 |
| `POST /api/conversations/resumes/select` | 单次比较式选简历，0 积分、计入 `llm_usage`；静态子路径声明在 `/{job_id}` 之前 |
| `GET /api/conversations/{job_id}` · `DELETE /api/conversations/{job_id}` | 取值 / 删除会话；DELETE **仅删 `conversation_messages`**，岗位卡与话术、匹配资产全部保留 |
| `POST /api/conversations/{job_id}/message` | SSE 流，`job_id="new"` 为保留字，首轮带 `jd_text` 确定性建档 |

SSE 帧：`reasoning` / `tool_call` / `tool_result` / `resume_selected` / `message`（逐 delta）/ `stage`（匹配进度）/ `done` / `error`。响应头带 `Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`。

## 四、计费、状态机与并发红线

- 工具 0 积分；生成动作按既有单价（话术 `cover_letter_cost=1`、匹配 `resume_match_cost=5`）。每轮最多一个生成动作 ⇒ 单轮最多扣一次。
- 扣减/归还只走 `services/quota.py` 的独立短事务；SSE 生成器自管 `AsyncSessionLocal()`，消息与产物落库同样走独立短事务，生成期间不持有请求会话的写锁。
- `mark_job` 工具与话术/匹配产物落库均经 `services/job.py::transition()` / `promote_for_action()`，不直接写 `job.status`。
- 客户端在 `done` 前断连：已生成片段以 `interrupted` 状态落库（不退款，与既有 regenerate 语义一致）；尚无任何产出就断连则退款。断连兜底用保留强引用的 fire-and-forget task，避免事件循环回收未完成任务。

## 五、与规划文档的偏差裁决（勘误）

实施前评审确认「按代码现状修订」口径，共 6 处，均以本文件为准：

| # | 规划表述 | 代码事实 / 裁决 |
| --- | --- | --- |
| 1 | §2B.2 `list_resumes` 对应 `GET /api/resumes`；§4 规划 `POST /api/resumes/select` | 真实端点是 `GET /api/master-resumes`。工具直接复用 `list_resume_summaries()` 查询服务，**不新增别名端点**；选简历端点收敛为 `POST /api/conversations/resumes/select` |
| 2 | §4 表格下写「2.0 不再保留非对话式入口」 | 与 §4.2 / §7.1 的 strangler 修订冲突。以 MVP 复审为准：两个旧 POST 生成路由标 `deprecated=True` 但保留，前端入口默认切新页且留两层回滚开关 |
| 3 | §2B.2 明确 `select_resume` **不是工具**，§4.1 SSE 示例却发 `tool_call` | 不注册为 tool；改用 `resume_selected` 轨迹帧 + `role=tool` 的一条会话消息承载结果 |
| 4 | §2.2「删除岗位级联清空会话」；§2.1.2 编号重复 | 项目无 DB 级联，`jobs.py` 的 purge 是应用层显式删除 ⇒ 在两种删除模式里显式 `sa_delete(ConversationMessage)`。反向（删会话）绝不碰资产。编号重复属文档笔误，不另行发文 |
| 5 | §2A.4 上下文示例含 `current.intent` / `current.scene` | 与 §3「意图判断由 Reason 完成、无独立意图分类器」自相矛盾。实现里 `current` 只带 `message`；`scene` 由决策层 `AgentDecision` 产出（greeting / followup / interview），请求里的 `scene` 仅作兜底默认值 |
| 6 | §2B 早期表格把「生成话术」列为工具 | MVP 复审已修正：LLM 生成动作是 ReAct 终点、不是工具。白名单固定 8 个确定性工具，生成动作在终点触发 |

## 六、代码审查结论与修复清单

按「可读性/注释、性能与安全、项目风格」三项审查本分支新增代码，共修复 8 项：

| # | 类别 | 问题 | 修复 |
| --- | --- | --- | --- |
| 1 | 类型 | `ConversationMatchPage` 首轮建档后 `created` 由 `unknown` 索引经 `??` 推断成 `{}`，TS2322 / TS2345 | 统一用 `str()` 归一为 string |
| 2 | 交互竞态 | 首轮 `tool_result` 把 `jobId` 改成真实 id 会触发历史拉取，服务端此时尚未落 assistant 消息，快照覆盖正在逐字输出的气泡 | 历史 effect 增加 `if (streaming) return`，并把 `streaming` 纳入依赖，本轮结束后再同步最终历史 |
| 3 | **安全** | `generation_failed` / `internal_error` 帧把 `str(exc)`（厂商报错、路径、堆栈片段）回传浏览器 | 改为通用文案，异常详情只写服务端日志 |
| 4 | 功能 | 前端把 `scene` 写死 `greeting`，用户说「跟进/面试回复」仍按打招呼生成 | 决策层输出 `scene`，透传到 `run_cover_letter_stream` 与 `cover_letters.scene` |
| 5 | 观测 | `record_span(..., latency_ms=0)` 是假数据 | 用 `time.perf_counter()` 记录生成段真实耗时 |
| 6 | 注释 | `context.py` docstring 称「job 为 None 时返回最小上下文、不查库」，与实现（自动回查）不符 | 更正 docstring，并说明 `current` 不预置 intent/scene 的原因 |
| 7 | 健壮性 | `resume_select._fallback()` 里 `next(..., candidates[0])` 的 default 立即求值，空候选会抛 `IndexError` | 入口 guard 返回「简历库为空」结构化结果 |
| 8 | 契约/风格 | `ResumeSelectOut` 静默丢弃 `selected_by`；import 顺序、PEP8 空行 | 补齐字段（前端类型同步）、整理 import 与顶层定义空行 |

未发现遗留的高危项：工具白名单封闭、参数走 Pydantic `extra="forbid"`、跨用户归属校验在 API 与工具层各兜一次、SSE 不长期持事务、游客态前端不发后端业务请求。

## 七、验证证据

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 后端新增单测 | `pytest tests/test_conversation_memory.py tests/test_agent_kernel.py tests/test_conversation_stream.py --basetemp=.pytest-tmp -q` | 23 passed |
| 后端全量回归 | `pytest tests --basetemp=.pytest-tmp -q` | **340 passed**，7 条既有的 PyMuPDF DeprecationWarning（与本次改动无关） |
| 前端全量测试 | `vitest run --no-file-parallelism --pool=forks --poolOptions.forks.singleFork=true` | **38 files / 299 passed** |
| 类型检查 | `tsc --noEmit --pretty false` | 16 条既有报错（Next 遗留模块、admin/locale 类型、测试 fixture），**本次改动相关 0 条** |
| 生产构建 | `vite build --outDir /tmp/jdmatch-v2-build --emptyOutDir` | `✓ built in 2.04s`，exit 0，client + server 产物齐全 |
| 应用装配 | `app.openapi()` | 正常生成；4 个新路径全部注册，两个旧 POST `deprecated=True` |

本机约束：`pytest` 必须带 `--basetemp=.pytest-tmp`（系统临时目录不可写）；vitest 并发模式在本沙箱会被终止，须单进程；`pnpm build` 会触发 safe-delete 守卫，故用 `vite build` 直连验证。

## 八、已知边界与后续事项

1. **未合并、未部署**：分支未 push；`push main` 会触发生产部署，纯文档推送需在 commit message 带 `[skip ci]`。
2. **strangler 只承诺一个迭代**：旧 POST 路由与前端回滚开关（`localStorage["jdmatch.v2.conversation.enabled"]="false"` 或改 `USE_CONVERSATION_UI`）在下一迭代按产品级验收数据决定去留。
3. **决策质量依赖 LLM**：LLM 未配置 / 决策异常时降级为 `heuristic_decision()` 关键词兜底；这是降级路径而非独立意图分类器。
4. **`export_pdf` 只返回确定性事实与导出指令**，不在 Agent 工具层触发 Chromium 渲染（避免长时间占用请求与 SQLite 连接）；实际导出仍走 `/api/export/pdf`。
5. **前端 `tsc` 非绿色基线**：16 条既有报错属历史遗留，本次未扩大也未修复；后续按 `docs/M0.1_frontend_build_baseline.md` 单独处理。
6. **选简历不做缓存**：按 MVP 复审，不建 `resume_match_scores` 表；纠正路径（指定 `resume_id`）0 LLM 调用、0 积分。
7. 会话消息里的 `payload` 会存 `match_analysis` 等结构化结果，上下文装配按规划剔除 `payload`，不会把大 JSON 重放进决策 prompt。

## 九、回滚路径

- 前端入口：运行时 `localStorage.setItem("jdmatch.v2.conversation.enabled", "false")` 刷新即回旧表单页；或把 `match.tsx` 的 `USE_CONVERSATION_UI` 改为 `false` 重新构建。
- 数据：`s4t6u8w0x2y4` 提供 `downgrade()`；迁移前已有 `jobmatch.db.bak.20261113212803` 快照。
- 旧 POST 生成路由仍在，回滚前端后业务链路可继续工作。

## 十、补充修复：1.x「粘贴 JD 截图」能力回归

- **现象**：2.0 把 `/app/dashboard/match` 默认入口切到 `ConversationMatchPage` 后，新页只做了纯文本 JD 输入框，1.x 表单页的 `JdImageUploader`（拖放 / Ctrl+V 粘贴 / 图片链接、最多 4 张）没有一起迁移 ⇒ 用户侧表现为「粘贴图片功能被去掉」。旧页面与组件源码从未删除，回滚开关可立即恢复，但这属于入口改造时的功能回归。
- **修复**：对话页右栏 JD 输入复用同一个 `JdImageUploader`；`ConversationSendPayload` / `ConversationMessageIn` 新增 `jd_images`（最多 4 张 data URL）；`POST /api/conversations/{job_id}/message` 在**首轮建档前**调用既有 `resolve_jd_text()` 做多模态转写并并入 `jd_text`，`JDImageError → 400`、`RuntimeError → 503`；已有岗位卡沿用 `job.jd_text`，绝不重复 OCR。
- **语义**：允许「只贴截图、不填文本」；截图只在首轮消费一次，失败时前端保留附件可重试。OCR 走既有服务、不单独扣积分（与 1.x 生成端点一致）。
- **验收**：`tests/test_conversation_jd_images.py` 6 例（纯图片建档 / 400 / 503 / 已有岗位不重跑 OCR / 空 JD 仍 400 / 4 张上限）＋前端护栏 1 例；全量后端 346 passed、前端 300 passed、`tsc` 本次改动相关 0 条；OpenAPI 已含 `jd_images`（`maxItems=4`）。
- **教训**：垂直切片换入口时，旧页的附属交互能力（截图、快捷键、附件上限等）必须逐项列清单迁移，不能只对齐主流程。

## 十一、记忆装配最小改进（不新增表 / 无迁移）

按「不过度设计」口径收敛记忆系统，只改装配规则与契约，数据层零变更：

| 项 | 调整 |
| --- | --- |
| L1 窗口口径 | 从「最近 6 条消息」改为「最近 6 轮」（用户发言为一轮起点），总条数封顶 18 条；只收 `user` / `assistant` 的 `complete` 消息，`system` / `tool` / `interrupted` 不进窗口，头部半轮自动丢弃 |
| L2 任务快照 | 岗位快照补 `company` / `status`；选中简历标题取数据库现值（简历删除后引用自动失效）；新增 `last_artifact`（最近话术/匹配产出的类型与 id，不带全文） |
| 早前轮次 | 新增 `earlier = {turns, actions}` 确定性统计（话术/匹配/普通回复次数），不调 LLM、不落库 |
| 话术改写 | 生成话术时若本会话有 `last_artifact` 为话术，读取 `cover_letters` 现值前 800 字作为改写参考注入 prompt（`build_cover_letter_prompt`）；旧版仍在 `cover_letters`，不建版本表 |
| 上下文抽屉 | `GET /api/conversations/{job_id}/context` 补 `job.status`、`last_artifact`、`earlier`；`window` 改为按轮口径（`turn_limit` / `message_cap` / `turns_in_window` / `messages_in_window` / `messages_total`）；`excluded` 补 `tool`、`interrupted` |

**明确未做**：新表、迁移、向量检索、LLM 自动总结、隐式行为推断、经历卡（`docs/PLAN_experience_memory.md` 仍按 `Plan.md` 延后）。

**验证**：
- 后端 `uv run pytest tests --basetemp=.pytest-tmp -q`：**369 passed, 1 skipped**；
- 前端 `pnpm exec vitest run --no-file-parallelism --pool=forks --poolOptions.forks.singleFork=true`：**41 files / 331 passed**；
- `npx tsc --noEmit --pretty false`：本次改动文件 0 报错（既有 i18n 遗留报错未扩大）；
- `npx vite build --outDir /tmp/jdmatch-v2-build --emptyOutDir`：`✓ built in 1.65s`。


## 十二、长期记忆：自由文本记忆（方案 A，保留固定偏好）

问题：只靠「语气 / 称呼 / 字数 / 默认简历」四个固定字段，表达不了「不要用感叹号」「只考虑远程岗位」这类长尾偏好。方案 A 在保留结构化偏好的同时叠加用户自由文本记忆，不做向量检索与自动总结。

| 项 | 实现 |
| --- | --- |
| 数据 | 新表 `user_memories`（`id` / `user_id` / `content` / `source=user\|agent` / `created_at` / `updated_at`），迁移 `t5u7v9w1x3y5_add_user_memories.py`；无外键，归属应用层校验。并发去重由 `(user_id, content)` 唯一索引兜底：迁移 `u6v8w0x2y4z6_add_memory_unique_constraint.py`（升级前先清理同用户同内容重复行，仅保留 id 最小一条） |
| 服务 | `app/services/memories.py`：`MEMORY_MAX_CHARS=200`、`MEMORY_LIMIT=50`、原文精确去重（幂等）、越权/不存在 404、`render_memory_guidance()` 渲染注入块 |
| 接口 | `GET / POST / PATCH / DELETE /api/memories`（`app/api/memories.py`）；401 未登录、404 非本人、400 校验失败 |
| Agent 工具 | `remember_memory`（`action=add\|update\|remove`，`content` / `memory_id`），与手填共用服务入口；决策提示新增规则：只记跨会话仍成立的事、一次性要求不记、不存敏感信息、先看 `user.memories` 去重 |
| 注入 | ① 决策上下文 `user.memories`；② 话术 `build_cover_letter_prompt(memories=...)`；③ 匹配 `run_match(guidance=...)` 追加到分析/优化提示词；ReAct 结束后重读偏好与记忆，同轮工具写入当轮生效 |
| 前端 | `PreferencesDrawer` 改为「记忆与偏好」：上方「我的记忆」列表（添加 / 行内编辑 / 删除 / 对话来源标记 / 加载与失败态），下方「常用设置」；`ContextInspector` L3 展示长期记忆；工序单工具名可读（记住偏好 / 更新偏好）；对话中工具写入后即时刷新 |

**明确未做**：向量库 / 语义检索、对话后异步总结、批量挖掘历史、记忆分类体系、版本树、过期机制。

**验证**：`tests/test_user_memories.py` 10 例（API 校验与越权 / 条数上限 / 工具增改删 / 上下文与抽屉 / 提示词注入 / 同轮写入生效 / 显式意图护栏 / 并发唯一冲突 / 旧表单入口注入 / 读取失败不扣费）＋ `tests/test_conversation_context.py` 7 例 ＋ `frontend/tests/memory-drawer.test.ts` / `context-inspector.test.ts` 各 6 例；后端全量 **383 passed / 1 skipped**，前端 **44 files / 352 passed**，`tsc --noEmit` 16 条既有报错（改动文件 0 报错），`vite build` 通过；本地 `alembic current` = `head` = `u6v8w0x2y4z6`，SQLite 已核实 `user_memories` 表与两条索引（含唯一索引 `uq_user_memories_user_content`）存在；两条迁移已在数据库副本上完成 `downgrade s4t6u8w0x2y4 → upgrade head` 往返验证。
