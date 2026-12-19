# 2.0 代码审查：实现 vs 规划 / 交互设计

> 审查对象：分支 `feat/v2-agent-mvp`（未提交工作树，基于 `main` @ `12902a9`）
> 审查基准：[`PLAN_conversation_memory.md`](PLAN_conversation_memory.md)（含 2026-11-09 MVP 复审修订）与 [`IMPLEMENTATION_conversation_memory.md`](IMPLEMENTATION_conversation_memory.md)
> 审查日期：2026-11-14 · 方法：逐文件读码 + 实测探针 + 全量回归

---

## 一、总体判定

**架构与规划高度对齐；契约层有 1 项 P0 数据一致性缺陷、3 项 P1 功能回归；交互层有 1 项 P1 反馈语义错误、9 项 P2 状态与可用性偏差。当前不具备可上线状态。**

审查分两个维度，勿混读：

| 维度 | 结论 | 详见 |
| --- | --- | --- |
| 实现 vs 需求文档（数据、契约、状态机、计费） | 主干正确，1 个 P0 + 3 个 P1 回归 | §二 – §五 |
| **交互 vs 设计稿** | **无 v2 页面级设计稿可对标**；按 `DESIGN.md` 通用规范判定，视觉令牌基本正确，但 5 处交互状态（成功反馈、轨迹可见、可纠正、滚动、破坏性确认）与规划自述铁律有落差 | **§六** |

对齐良好的部分（逐条核过，非"看起来像"）：

| 规划条目 | 实现落点 | 判定 |
| --- | --- | --- |
| §0.2/§3.1 有限 5 步 ReAct | `services/react.py:35,206-244` | ✅ 硬上限，超限转 final 并汇报 |
| §2B.1 工具≠LLM 生成 | `services/tools.py:219-230` 白名单 8 个确定性工具，生成动作在循环终点 | ✅ |
| §2B.3 三层结构 | Schema(`extra="forbid"`) / 执行层复用服务 / 观测层 | ⚠️ 观测层失效，见 P2-1 |
| §2C 三态记忆 | 6 条窗口 + payload 剔除 + `user_preferences` 单行 | ⚠️ 当前消息重复入历史，见 P2-2 |
| §4 API 契约 | 会话 GET/DELETE、偏好 GET/PUT、选简历、SSE POST | ✅（选简历路径按勘误 #1 收敛） |
| §4.1 SSE 8 类帧 | `conversation.py:68` + 8 类事件 | ✅ 含 `X-Accel-Buffering: no` |
| §4.1 计费与断连 | 预扣 → 失败退款 → 有产出断连落 interrupted 不退款 | ✅ 单测覆盖 |
| §4 删除语义解耦 | 删会话只删消息；岗位 purge 显式清消息 | ✅ 双向测试 |
| §4.2 strangler | 两个旧 POST 标 `deprecated=True`，前端双层开关 | ✅ |
| §2.1 数据模型 | 两表 + 单 head 迁移 `s4t6u8w0x2y4` | ✅ 已实测生效（见 §四） |

偏差集中在**入口改造的"周边能力等价性"**与**跨会话对象归属**两处 —— 与实施记录 §十「换入口时必须逐项列清单迁移附属能力」的教训同源。

---

## 二、P0 缺陷（必须修）

### P0-1 岗位状态推进不落库，但状态事件照写：破坏"状态变了必有事件"不变量

**现象（实测，非推断）**：对**已有岗位卡**的会话生成匹配简历后，`jobs.status` 停留在 `greeting_sent`，而 `job_status_events` 多出一条 `greeting_sent → resume_ready`。

探针复现（隔离库，会话 A 持 job / 会话 B 调 `promote_for_action` 后提交 / 会话 C 回读）：

```
jobs.status 落库值 = greeting_sent
状态事件条数 = 1 [('greeting_sent', 'resume_ready')]
```

**根因**：SSE 生成器自建会话（`services/conversation.py:197` `async with AsyncSessionLocal() as db`），但 `job` 实例来自 **API 请求会话**（`api/conversations.py:169` `db.get(Job, job_id)`）。`promote_for_action(db2, job_from_request)` 中 `transition()`（`services/job.py:160`）走的是 **ORM 属性赋值**：

```python
job.status = new_status      # 对象属于会话 A，不在会话 B 的 unit of work 里
job.updated_at = occurred
await record_status_event(db, ...)   # 事件加入会话 B → 会被 commit
```

`db2.commit()` 只提交 `JobStatusEvent`，`job.status` 的变更因对象不属于 db2 而被丢弃；`get_db`（`core/database.py:104-106`）退出只 `close()` 不 commit，请求会话最终回滚。

**影响面**：
- 第 1 轮（建档）正常 —— 该轮 `job` 由生成器会话自己创建；**从第 2 轮起必现**。
- 岗位卡页状态错误（始终不是"简历已就绪"）；`mark_job` 的 `applied` 前置校验（要求 `resume_ready`）随之失败 → 对话里「确认已投递」被拒。
- 数据分析的 stage 漏斗与 `job_status_events` 口径失真，且是**反向破坏**：不是"状态变了没事件"，而是"有事件但状态没变"，比原来更难排查。

**修复建议**：生成器内所有写操作前用本会话重取实例，禁止跨会话传入 ORM 对象：

```python
# services/conversation.py，_persist_cover_letter / _persist_derived 内
job = await db.get(Job, job.id, populate_existing=True)
```

并补一条硬断言测试（当前 346 条全绿也没抓到，说明缺口在断言侧而非覆盖率）：

```python
await session.refresh(job)
assert job.status == JOB_STATUS_RESUME_READY
assert {e.to_status for e in events} == {job.status}   # 事件与状态恒一致
```

---

## 三、P1 功能回归（上线前必修）

### P1-1 `?job=&mode=&run=1` 深链失效：岗位卡「定制简历 / 重新匹配」落到空对话页

- 入口仍在：`app/dashboard/jobs/page.tsx:245` 仍 `push('/app/dashboard/match?job=<id>&mode=match&run=1')`。
- 旧页有完整处置：`match/page.tsx:614-632` 回填 JD、设 `currentJobId`、`run=1` 立即发起匹配。
- 新页**完全没有**解析 search：`ConversationMatchPage.tsx` 全文无 `useSearch` / `window.location.search`（已全文核对）。

用户实际路径：岗位卡点「生成定制简历」→ 落到对话页 → 侧栏「已有岗位」仍是「新会话」、JD 为空 → 回车发送 → 提示「首次对话请先粘贴岗位描述」。**任务在此中断，且 `run=1`「立即执行」语义彻底丢失。**

规划依据：§4.2 第 4 条明确要求「需适配为跳转到新的对话式入口并带上下文」。

**修复**：新页在 `authed` 后读 `window.location.search`，`job` 命中即复用 `handleSelectJob`；`run=1` 时自动发一条「按这个岗位生成定制简历」。

### P1-2 增长埋点 `first_match_success` 断裂：§7.1 验收本身失去数据源

埋点只存在于旧客户端函数内（`lib/jobmatch.ts:316-323` `createMatch()` 末尾），而新入口走 `/api/conversations/{job_id}/message`，**从不调用 `createMatch`**，页面内也无 `trackGrowthEvent`。

后果有两层，第二层更严重：
1. §7.1「漏斗对照：对话入口转化 ≥ 旧表单」这条验收指标**无数据可比**；
2. admin 既有增长漏斗会随入口切换立刻掉向 0 —— 这是**对外可见的数据断层**，不是内部指标缺失。

**修复**：在 `done` 帧 `action === "match"` 时（或后端 `_persist_derived` 成功后）记录 `first_match_success`。

### P1-3 「接受匹配结果 → 存入我的简历」闭环缺失

`acceptMatch`（`lib/jobmatch.ts:344`）唯一调用点是旧页 `match/page.tsx:649`。新页生成匹配后只落 `DerivedResume` 并回一句「可在岗位卡中查看匹配结果」，**没有采纳入口**，用户无法把匹配产物转正为「我的简历」并进编辑器微调。

这是 §0.4 铁律 2「关键结果需用户确认」在最强结果上的一处缺口 —— 话术可以复制，匹配简历不能只"看一眼"。属实施记录 §十 指出的同类问题：主流程对齐了，附属动作没列清单迁移。

**修复**：`done` 帧已带 `payload.derived_resume_id`（后端已写入），前端在匹配结果气泡上补「接受并去编辑」按钮，复用既有 `acceptMatch`。

---

## 四、P2 缺陷（建议本迭代修）

| # | 问题 | 证据 | 影响 |
| --- | --- | --- | --- |
| 1 | **工具观测 span 全部落空** | `tools.py:252` 调 `record_span("")`；而 `trace_context` 只包住生成段（`conversation.py:359`），工具执行在其之前 → 走 `trace_observability.py:108` 的「缺少 trace 归属，跳过」分支 | §2B.3 观测层形同虚设；§7.1「工具调用错误率 < 5%」**无数据源**；每次工具执行还打一条 warning 噪声 |
| 2 | **当前消息重复进入上下文** | 先 `persist_message(user)`（`conversation.py:218`）再 `build_context`（`:226`），`_recent_messages` 取最近 6 条含该条 | `history` 末条 ≡ `current.message`；实际历史窗口退化为 5 条，偏离 §2A.4 |
| 3 | **积分余额不回写** | `done` 帧带 `remaining_credits`（`conversation.py:432`），前端 `done` 分支（`ConversationMatchPage.tsx:250-266`）未处理；旧链路均调 `applyCredits` | 顶栏余额不变，用户误判未扣费而重复发起 |
| 4 | **SSE 全程持有 DB 连接** | `conversation.py:197` 会话包裹整个生成期，且 SELECT 已 autobegin；SQLite 池上限 15 | 并发 SSE 挤占连接池，长读事务阻塞 WAL checkpoint；与文件头「不在生成期间持锁」的自述不符 |
| 5 | **0 积分路径无限流** | `/conversations/resumes/select` 每次 1 次 LLM、0 积分无限调用；每条只产生 `final` 的消息也各触发 1 次决策 LLM | 成本滥用面（旧链路每个动作都扣积分，天然限流）。项目已有 `SlidingWindowLimiter` 可直接复用 |
| 6 | **偏好面板脚注文案错用** | `ConversationMatchPage.tsx:615` 用 `t("clearConfirm")`（"仅清空对话消息，岗位卡…保留"）作偏好区脚注 | 语义错位，用户误读 |
| 7 | **清空会话无二次确认** | `handleClear`（`:303-316`）直接 DELETE，仅 `title` 提示 | 破坏性操作零确认 |
| 8 | **已选简历不可从历史恢复** | 切到已有岗位时 `setSelectedResume(null)`（`:336`），历史 effect 过滤掉 `role=tool`（`:140-149`），而 resume_selected 就在 tool 消息里 | 情景记忆"可见"打折：重开会话时侧栏显示「不设置」 |
| 9 | **driver 取消未等待** | `conversation.py:465-467` `driver.cancel()` 后不 `await`，外层 `async with` 随即关闭会话 | 断连路径下 driver 可能使用已关闭会话（race） |

---

## 五、P3 待办（记录即可）

1. `default_resume_id` 悬空：`models/user_preference.py:37` 注释称"删除简历后由偏好服务置空"，实际无此逻辑（全仓 `default_resume_id` 仅 13 处，无清理路径）；`_fallback` 会静默退化为 `candidates[0]`，功能可接受，注释失真。
2. `resume_select._fallback` 文案恒为「已用默认简历兜底」，但选中项可能只是第一份而非默认简历。
3. 两处未登记的计划偏差：`mark_applied`/`mark_closed` 合并为 `mark_job(outcome)`（§2B.2 列 2 个工具）；`conversation_messages` 新增 `status` 列（§2.1.2 未列）。建议补进勘误表。
4. `intent` 取值与 §2.1.2 枚举不一致（实现用 `final`/`interrupted`/`resume_selected`）。
5. `costHint` 为静态双价，非 §0.4 要求的「本轮预计最多 N 积分」；`done.cost` 已返回但无前置预告。
6. `GET /api/conversations/{job_id}` 无分页上限，长会话一次性返回全量。

---

## 六、交互与视觉评审

### 6.0 基准与一个前提事实

**本节评审时没有 v2 对话页的设计稿**（该缺口已于 2026-11-14 补上，见 §6.0a）。`docs/design-preview/` 当时仅有落地页样张（`index.html` + `shots/`，无对话页）；规划 §7 step 9 只给了 5 条交互要求（SSE 消费 / 轨迹展示 / 偏好设置 / 已选简历提示 / 对话历史），没有线框图、没有状态图。

因此本轮只能以两类依据判定，且必须说清边界：

| 依据 | 具体条款 |
| --- | --- |
| `docs/DESIGN.md` | §3.1 双密度（本页属 Calm）· §5.2 字号阶梯 · §6 形状重力 · §7 空间 · §10 组件（Button/Input/Card/Toast/Empty）· §12 可及性 |
| `docs/v2/PLAN_conversation_memory.md` | §0.4 三铁律（可观察/可纠正/积分可预判）· §2B.5 已选简历可纠正 · §4.1 前端消费要求 · §7 step 9 五项 |

**这本身是一条结论**：新入口是本次唯一新增的界面，却只有文字要求、没有交互稿，导致实现只能自行发明状态表现 —— 下表的偏差大多源自于此。当时建议补一份含**空态 / 流式中 / 错误 / 断连 / 移动端**五态的页面级交互稿——已于 2026-11-14 交付，见 §6.0a。

已核实的环境事实（避免误判）：`/app/dashboard` 布局在 `dashboard/client.tsx:314` 的 `<main data-density="calm">` 内，`pp-card` 因此解析为 1px 边 + 10px 圆角 + 无阴影，与既有控制台一致 ✓。

### 6.0a 设计稿（v3 已交付，2026-11-25）

| 文件 | 内容 |
| --- | --- |
| `docs/v2/DESIGN_conversation_page.md` | 设计稿 v3「工序台」：§1 对象模型与导航（会话为主轴）、机制清单 M1–M16、追溯矩阵、`done` 投影六态、步数计数、8 帧映射、计费规则、28 条交互规则、落地拆解与 12 条验收断言、7 项裁定 |
| `docs/design-preview/conversation-v2.html` | 可交互样张：八态 + 明暗 + 移动端双机 + 上下文抽屉 + 会话列表侧栏 + 看板视图；Chromium 实测同轴链 387 → 415 → 461 → 461（手稿区 / 序号轨 / 正文列 / composer 输入框） |
| `docs/design-preview/shots/conv-*.png` | 八态 + 墨版 + 抽屉 + 移动端截图 |

设计稿的形态结论仍是**去气泡化**（用户输入为 3px 墨规引文、产物为白卡稿件），但 v1 只做到形态层：没有 5 步上限、没有工具/解析/生成的区分、没有「生成即终点」的确认带、没有上下文装配的可见化。v2 补齐机制层后，I-1 / I-2 / I-4 / I-10 / I-11 的修法从「补文案、加确认」升级为**结构消除**。

**v3 补的是对象层**：v2 把机制做齐了，但导航仍按功能页组织——「简历匹配」和「岗位卡」两个菜单列的是同一批对象（`conversation_messages.job_id` 即会话主键），而用户真正的入口「上次那条对话」在侧栏里根本不存在。v3 把主轴换回会话列表，岗位降为会话属性，看板改名 `?view=board`。**这同时把 P1-1 深链问题结构性消除**：会话成为路由主键后，岗位卡推过来的 `?job=<id>` 不再是「带参数的匹配页」，而是「打开某条会话」，不再需要 `mode/run` 之类的补丁参数。

**v1 的两处事实错误已在 v2 更正**（据实现核对）：① `quota.refund_credits()` 已实现并在失败分支调用（`conversation.py:440/482`），出错态可写「已退还」，不需要「先中性文案」；② `reasoning` 帧确实由 `react.py:210` 发出，v1 关于「仅当模型支持推理内容」的保留不成立。仍缺的后端能力只有 `interrupt_id`（续写），因此 v2 不提供「免费继续」，只给「重新生成（再扣费）」。

### 6.1 规划交互要求逐条对照

| 规划要求 | 实现 | 判定 |
| --- | --- | --- |
| §4.1 前端 fetch + ReadableStream 逐 delta 追加 | `conversationStream.ts` 分帧 + `:243-249` 追加到当前气泡 | ✅ 且处理了跨 chunk 半帧与多字节 UTF-8 |
| §7 偏好设置 | 右侧折叠面板，四字段齐全 | ⚠️ 校验反馈与"可清空"不足，见 I-7 |
| §7 已选简历提示 | `:233-239` + 侧栏展示 | ⚠️ 纠正不闭环，见 I-4 |
| §7 对话历史区块 | 岗位下拉 + 切岗拉 `getConversation` | ⚠️ 无脏状态保护，见 I-5；深链缺失见 P1-1 |
| §7 ReAct 轨迹展示 | `<details>` 折叠列表 | ❌ 默认折叠 + 每轮清空，见 I-3 |
| §0.4 铁律1 每个工具调用可见 | 同上 | ❌ 流式进行中不可见 |
| §0.4 铁律2 关键结果可确认/纠正 | 简历可纠正、话术可直接用、匹配无采纳入口 | ❌ 见 P1-3 与 I-4 |
| §0.4 铁律3 积分可预判 | 静态 `costHint`；`done.remaining_credits` 未消费 | ❌ 见 P2-3 |
| §4.1 断连体验 | 后端落 interrupted、前端标注 | ✅ |
| 停止生成 | `Square` 按钮替换发送按钮 | ✅ |

**四个关键运行态都有对应表现**（空态 / 流式中 / 错误 / 断连）—— 这部分做得比多数 v2 增量功能完善，应予以肯定。

### 6.2 交互缺陷清单

| # | 问题 | 证据 | 规范依据 | 级别 |
| --- | --- | --- | --- | --- |
| I-1 | **成功提示被渲染成红色错误**：`notice` 单通道，渲染时恒定前缀 `errorPrefix` + `var(--danger)`；而「已保存」「会话已清空」也写入该通道 | `:444-448` 渲染；`:312` `cleared`、`:327` `saved` 赋值 | §10.9 Toast（右下堆叠、状态色竖条、4s 消失）；§4.2 语义色分填充/文字 | **P1（交互）** |
| I-2 | 自动滚动无条件执行，用户上翻历史被拽回底部 | `:159-161` 对 `[messages, trace, stage]` 直接 `scrollIntoView` | 对话产品惯例；§9.2 禁止滚动驱动动画但未覆盖此场景 | P2 |
| I-3 | 轨迹默认折叠、且每轮 `setTrace([])` 清空 → 流式中看不到工具调用，上一轮轨迹不可回看 | `:427-442`（`<details>` 无 `open`）；`:182` | §0.4 铁律1；§2C.3 情景记忆"可见" | P2 |
| I-4 | 「换一份简历」不是一键重做：选完仍需再输入一句话，而"换成X简历"这类话被决策层判为 `final` 时纠正根本不生效 | `:203,205` 带入下一条消息；`:533-546` 文案自认"下次生效"；后端 `conversation.py:284` 仅在 `generate` 分支使用 hint；`react.py:91-147` 无对应关键词分支 | §2B.5「用户可回复『换成后端简历』，Agent 用指定简历重做」 | P2 |
| I-5 | 流式进行中可切换岗位 → 标题已切、消息仍是旧岗位，旧流继续向旧气泡追加 | `:333-342` 无 `streaming` 守卫；`:131` 历史 effect 在 streaming 时提前 return | 状态一致性 | P2 |
| I-6 | 已登录用户首帧闪一次「请登录」卡片 | `:69` `useState(false)` + `:99-101` effect 置 true；`routes/app/dashboard.tsx` `ssr:false` | §10.8 空态不应误导 | P2 |
| I-7 | 偏好校验失败提示不可诊断（长度填 5 → 显示「加载失败」）；语气/称呼无法恢复默认 | `:328-330` catch 统一 `loadFailed`；`services/preferences.py:79-93` tone/salutation 不接受 null | §2.1.1「可查看/修改/清空」；§10.4 错误态需可读文案 | P2 |
| I-8 | 「清空会话」是 ~16px 文字链，点击即 DELETE，零确认；`title` 还错用了说明文案 | `:388-396` | §10.1 danger 变体 + §10.3 弹窗；§12 触达 ≥40×40 | P2 |
| I-9 | 本页新增控件无可见焦点：`outline-none` 后无任何 focus 补偿 | `:451-453`（消息输入）、`:490-502` / `:533-546` / `:558-605`（下拉与输入） | §10.4 focus `2px --cobalt` + `0 0 0 3px` ring；§12 焦点可见 ≥3:1 | P2 |
| I-10 | 移动端编排倒置：<lg 时侧栏（含首轮必填的 JD）落到对话区**下方** | `:383` `lg:grid-cols-[minmax(0,1fr)_320px]`；`:175` 首轮强校验 JD | §7 空间 / 移动端 gutter | P2 |
| I-11 | 仅 `⌘/Ctrl+Enter` 发送，无快捷键提示；与对话产品「Enter 发送」心智不符 | `:456-461`；placeholder 无提示 | — | P3 |
| I-12 | 视觉细节偏离 | 见 6.3 | §5.2 / §5.3 / §10.1 | P3 |

> I-9 的边界说明：JD 文本域（`:515-522`）复用了旧 composer 的同一段 class（旧页 `page.tsx:919` 完全一致，含 `focus-visible:outline-none`），属**既有模式**，不应记在本页账上；本页**新增**的消息输入框、岗位/简历/偏好下拉则完全没有焦点样式。

### 6.3 视觉规范对齐（Calm 档）

**做对的部分**（这几条是本项目历史高发区，值得明确记账）：

- 颜色全走令牌（`var(--paper-2)` / `var(--pp-card)` / `var(--line-strong)` / `var(--danger)` / `var(--ink)`），已核实四个变量在 `globals.css` 明暗两套中**都有独立取值**（`:64-65,80` 与 `:138-139,154`）→ 不会出现"深色下反色块硬编码"那类历史问题。
- 中文小标签统一 `.eb-zh`，未误用 mono + uppercase + 字距 ✓
- 主按钮 `pp-btn--punch` 在 Calm 下保留硬偏移阴影，与 `globals.css:481-494` 的显式设计决策一致（主操作需与次控件形态可区分）✓
- 游客态拦截先于任何业务请求 ✓

**偏离项**：

| 项 | 现状 | 规范 |
| --- | --- | --- |
| 标题字号 | `text-xl` = 20px | §5.2 阶梯为 h4 19 / h3 24，20px 不在阶梯上 |
| 次按钮变体 | 用 `pp-btn--ghost`，Calm 下呈 1px **ink** 边 | §3.1 Calm 应为 1px `--line`；项目已备 `pp-btn--calm`（line-strong 边、8px 圆角、无位移）却 **0 处引用** → 本页应改用 |
| 控件圆角 | `rounded-lg` = 8px | `--r-input` = 12px。属**全局缺失**（项目无 `.pp-input`），非本页独有，建议单独开一条统一 |
| 数字排版 | 成本提示「1 / 5」、字数未用 `tabular-nums` | §5.3 数字统一 tabular |
| 卡片内距 | 16px | §7 / §10.3 Calm 卡片 20px。既有控制台页面同样 `p-4`，属项目既有偏差，非本页新引入 |

---

## 七、验证证据（本次实跑）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| v2 新增后端单测 | `pytest tests/test_conversation_memory.py test_agent_kernel.py test_conversation_stream.py test_conversation_jd_images.py test_migration_graph.py --basetemp=.pytest-tmp -q` | **30 passed** |
| 后端全量回归 | `pytest tests --basetemp=.pytest-tmp -q` | **346 passed**，7 条既有 PyMuPDF warning |
| 前端对话流测试 | `vitest run tests/conversation-stream.test.ts`（单进程） | **9 passed** |
| 迁移已生效 | 直连 `jobmatch.db` | `alembic_version = s4t6u8w0x2y4`；两表 + 3 索引齐全；`status` 列存在 |
| P0-1 复现探针 | 隔离 SQLite，跨会话 `promote_for_action` | 状态未落库、事件已落库（见 §二） |

**结论**：既有测试全绿并不代表无缺陷 —— 缺口在**断言内容**（无一条断言"生成后 `job.status` 已推进"）与**前端联动**（`?job=` 深链、埋点、accept 均无护栏测试）。建议这三类各补一条回归测试，而不是笼统提高覆盖率。

---

## 八、修复优先级建议

1. **P0-1**：一行级修复（`db.get(Job, ...)` 重取）+ 一致性断言，不修则状态机与统计持续失真。
2. **P1-1 / P1-2**：不修则"换入口"这件事本身不成立 —— 老用户的主路径断掉、验收数据拿不到。
3. **P1-3 / I-4**：同一件事的两面 —— 匹配结果既不能采纳（P1-3），也不能一键重做（I-4），"可纠正"这条铁律只实现了一半。
4. **I-1**：成功提示显示成红色错误，是用户第一眼就会遇到的观感 bug，改动极小（拆 `notice` 的 kind），建议立刻修。
5. **I-3 / I-2 / I-9**：轨迹可见、滚动跟随、焦点可见 —— 三项都直接影响"Agent 自主但可观察"的核心体验，且都是独立小改动。
6. **P2-1 / P2-2 / P2-3**：观测与记忆口径问题，改动小、收益直接，建议随 P0/P1 一并处理。
7. **P2-4 / P2-5**：并发与成本，上线前至少加限流。
8. **建议补一份 v2 对话页交互稿**（空态 / 流式中 / 错误 / 断连 / 移动端五态）。本轮的交互偏差多数不是实现偷懒，而是**根本没有可对照的稿**：`DESIGN.md` 只定义到组件级，规划只写到"要有轨迹/要有偏好"，中间的页面编排无人定义。
