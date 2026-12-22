# 2.0 v3 实施记录：会话导航 + 工序台

> 日期：2026-11-25 · 分支：`feat/v2-agent-mvp`
> 依据：`docs/v2/DESIGN_conversation_page.md`（v3）、`docs/v2/REVIEW_v2_code_audit.md`
> 范围：把已实现的 2.0 Agent MVP 对齐到 v3 设计稿，修 P0 数据一致性缺陷与 P1 功能回归。

---

## 一、交付清单

### 阶段 0 · 后端地基

| 变更 | 文件 | 说明 |
| --- | --- | --- |
| P0-1 跨会话状态推进修复 | `app/services/conversation.py` | 生成器会话里 `db.get(Job, id, populate_existing=True)` 重取，再 `promote_for_action`；修复「只落事件不落状态」。 |
| 会话列表端点 | `app/api/conversations.py`、`app/schemas/conversation.py` | `GET /api/conversations?limit&cursor`，复合游标 `(last_message_at, job_id)`，只返回有消息的 job。 |
| trace 覆盖 ReAct | `app/services/conversation.py` | `start_trace` 提前到 ReAct 之前，`drive()` 内 `trace_context` 包住 ReAct，工具 span 有归属。 |
| 步数与产物 id 下发 | `app/services/conversation.py` | `reasoning` 帧驱动的 `steps` 写入消息 payload；`done` 帧带 `steps` / `limit_reached` / `artifact_id` / `remaining_credits`。 |
| 前端 API 契约 | `frontend/src/lib/jobmatch.ts` | `ConversationSummary` / `ConversationList` / `listConversations()`。 |
| P1-2 埋点 | `ConversationMatchPage.tsx` | `done.action === "match"` 时 `trackGrowthEvent("first_match_success")`。 |

### 阶段 1 · 导航重构

| 变更 | 文件 |
| --- | --- |
| 会话列表侧栏 + 搜索 + 视图切换 + 分页 | `frontend/src/components/session/{SessionSidebar,SessionRow,sessionShared}.tsx` |
| 看板视图（列表/看板同数据集不同投影） | `frontend/src/components/session/BoardView.tsx` |
| 侧栏接入 + 菜单删两项 | `frontend/src/app/app/dashboard/client.tsx` |
| `/jobs` 重定向到 `?view=board` | `frontend/src/routes/app/dashboard/jobs.tsx` |
| 深链 `?job=` / `?view=board` 解析 | `frontend/src/routes/app/dashboard/match.tsx` |
| 中英文案（新增 16 项） | `frontend/src/i18n/locales/{zh,en}.json` |

### 阶段 2 · 工序台结构

ConversationMatchPage 由单文件 22KB 拆为编排器 + 8 个展示组件：

`ConversationShell` / `TurnHeader` / `StepRuler` / `ProcessSheet` / `Deliverable` / `HandoffStrip` / `ContextInspector` / `ComposerDock`，共享类型在 `types.ts`。

### 阶段 3 · 行为接线

- 一格 = 一次 `reasoning` 帧（工具三帧共享一格）；`resume_selected` 是生成格内折角子行，不占步。
- `done.remaining_credits` 回写 `useAuthStore.applyCredits`（`final` 分支无此字段，不清零）。
- `done.limit_reached` → 独立「达上限」态，不出现「已产出」。
- 采纳闭环：`done.artifact_id` → `acceptMatch(id, true)`（P1-3）。
- 滚动策略：只在前次贴底时自动跟随，用户上翻后不拽回。
- 深链切换会话先 abort 当前流（N-27）。
- 清空会话二次确认（M13：只删消息）。

### 阶段 4 · 规范与打磨

- `docs/DESIGN.md` §4.4 补 `--mint` / `--butter` / `--blush` 深色翻深值（唯一事实源，与 globals.css 一致）。
- `docs/README.md` 与 `REVIEW_v2_code_audit.md` §6.0a 同步 v3 索引。

---

## 二、P0-1 修复机制与证据

根因：SSE 生成器自建 `AsyncSessionLocal()`，而 `job` 实例来自 API 请求会话。
`transition()` 用 ORM 属性赋值改 `job.status`，该变更不属于生成器会话，
`commit()` 只提交了 `record_status_event` 用 `db.add()` 加入的事件行。

结果：「有事件但状态没变」，且 `mark_job(applied)` 的前置校验（要求 `resume_ready`）随之失败。

修复（`conversation.py`）：

```python
else:
    # job 实例由 API 请求会话取出，而本生成器自管会话。
    # transition() 的 ORM 属性赋值只属于创建它的会话。
    job = await db.get(Job, job.id, populate_existing=True)
```

回归断言（`tests/test_conversation_list.py::test_status_persists_and_event_matches_after_generation`）：
生成成功后 `populate_existing=True` 穿透 identity map 读回 `jobs.status == resume_ready`，
并断言 `job_status_events` 末条 `to_status` 与之一致。

---

## 三、验证证据（本次实跑）

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 后端全量 | `.venv/bin/python -m pytest tests --basetemp=.pytest-tmp -q` | **350 passed** |
| 前端全量 | `vitest run --no-file-parallelism --pool=forks --poolOptions.forks.singleFork=true` | **300 passed (38 files)** |
| 类型检查 | `tsc --noEmit` | 16 个既有错误（未改动文件），**本次新增 0** |
| 源码断言 | `frontend/tests/conversation-stream.test.ts` | 9 passed（strangler / 游客红线 / 流式守卫均保留） |

> 注意：首次后台跑全量时出现 11 个 ERROR，串行重跑后全部消失——系后台测试与其他文件写操作并发干扰
> （见用户级约定「长任务后台命令不与其他文件操作并发」），非代码缺陷。

---

## 四、已知边界与未闭环项（诚实清单）

| 项 | 状态 | 原因 / 下一步 |
| --- | --- | --- |
| `ContextInspector` 实时数据 | 已接入 `GET /api/conversations/{job_id}/context` | 返回与 `build_context()` 同源的 L3 偏好 / L2 岗位（含状态）与 JD（原文 + 150 字摘要）+ 选中简历（取库内现值）+ 最近产出引用 / L1 最近 6 轮（上限 18 条）+ 早前统计与剔除计数；不返回 system prompt、工具 schema、模型名（§15-E）。 |
| 采纳按钮的 derived id | 已接 `done.artifact_id` | 需新后端部署后才生效；旧部署下按钮不渲染。 |
| `mark_applied` 确认带 | 预填指令由用户点发送 | 避免直接调工具绕过 ReAct 状态机；走 `mark_job` 工具经 `transition()`。 |
| 看板卡片「新建对话」 | 点卡片进入开场态 | 无消息岗位进入会话但 job 已绑定，页头显示岗位名而非「新会话」（N-26）。 |
| 真实登录态渲染截图 | 未取 | 凭据读取受安全策略拦截；设计稿样张已在 `docs/design-preview/conversation-v2.html` 独立验证。 |
| 深色填充色 | 文档对齐 CSS 实际值 | 文档写 `#1D4A33/#4A3D1C/#4A2622`，与 `globals.css` 一致。 |

---

## 五、回滚路径

1. **运行时**：`localStorage.setItem("jdmatch.v2.conversation.enabled", "false")` → 刷新回旧表单页。
2. **导航**：旧 `/app/dashboard/jobs` 重定向到 `?view=board`；如需恢复一级菜单，
   在 `dashboard/client.tsx` 的 `secondaryItems` 加回 `jobs` 项并删除 jobs.tsx 的 `beforeLoad`。
3. **P0 修复**：`db.get(..., populate_existing=True)` 可单独回退，不影响其他变更。
