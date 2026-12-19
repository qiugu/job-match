# v3 实施代码审查

> 日期：2026-11-25 · 审查对象：`feat/v2-agent-mvp` 本次变更（阶段 0–4）
> 依据：用户约定「单测后审查可读性/性能安全/项目风格」

## 一、结论

实现符合 v3 设计稿的对象模型与机制口径；P0 数据一致性缺陷已修复并有自动回归。
发现 **0 个阻断项**；R-1 / R-4 已在审查后即时修复，余 **1 个需本迭代处理项**、**3 个建议项**。测试全绿（350 + 300），
类型检查无新增错误。

---

## 二、可读性

| 检查项 | 结果 | 证据 |
| --- | --- | --- |
| 文件职责边界 | ✓ | `ConversationMatchPage.tsx` 从 646 行降到约 780 行但只做编排；8 个展示组件各自独立、props 显式。 |
| 关键口径注释 | ✓ | `types.ts` 顶部写明「一格 = 一次 Reason，非帧数」「create_job 不占步数」；`conversation.py` 的 P0 重取有根因注释。 |
| 命名一致性 | ✓ | `stepCount` / `artifactRef` / `stickToBottomRef` 语义自洽；后端 `steps` / `artifact_id` 前后端同名。 |
| 未使用代码 | ✓ 已清理 | 移除 `cn` 未用导入、`ConversationShell.errorPrefix` 未用 prop、`tool_call` 分支的无效 `outer` 取值。 |

R-1（低，**已修**）：`patchJobTitle` 函数名与行为不符——实际只是把选中岗位的 jd_text 回填输入框。已改名 `backfillJdFromJob`。

---

## 三、性能与安全

| 检查项 | 结果 | 说明 |
| --- | --- | --- |
| 会话列表 N+1 | ✓ | `list_conversations` 用 `GROUP BY` 子查询 + `scalar_subquery()` 一次查询返回分页页，不逐 job 查询。 |
| 游标稳定性 | ✓ | `(last_message_at, job_id)` 复合游标，避免同时间戳重复/遗漏；未用 offset（新消息会重排）。 |
| trace 写入 | ✓ | 旁路短事务 + 吞异常；`start_trace` 提前不增加主链路写锁持有时间。 |
| 跨会话状态 | ✓ | P0 修复后状态与事件同事务落地。 |
| 游客红线 | ✓ | `hasConversationCredentials()` 守卫保留；源码断言锁定。 |
| 越权 | ✓ | 列表端点按 `user_id` 过滤并有跨用户隔离测试；`_owned_job` 保留。 |
| 开放重定向 | ✓ | `/jobs` 重定向是站内静态路径；无外部 URL 注入面。 |
| XSS | ✓ | 所有文本走 React 转义；`navigator.clipboard.writeText` 只写剪贴板不注入 DOM。 |
| 步数尺上限 | ✓ | `StepRuler` 对 `used` 做 `min/max` 夹逼，不会渲染超出 5 格。 |

**需处理 R-2（中）**：`done.artifact_id` 与 `remaining_credits` 现在是无类型校验的 `unknown` 读取。
前端用 `str()` / `Number()` 兜底，但若后端下发非法值（如 `artifact_id` 为对象），
`str()` 返回空串、`Number()` 返回 NaN —— 已采纳按钮会静默不出现，余额不会误改（`Number.isFinite` 守卫）。
建议后端 schema 化 `done` 帧（当前是 `dict[str, Any]`），或在前端 helper 中加类型守卫断言并计数上报。
本迭代可接受（失败路径是「功能不可用」而非「数据错误」），但应登记为后续债。

---

## 四、项目风格与最佳实践

| 检查项 | 结果 | 证据 |
| --- | --- | --- |
| Calm 密度档 | ✓ | 控制台外壳 `data-density="calm"` 保留；新组件使用 `pp-card` / `pp-btn` 与令牌色。 |
| 中文小标签 | ✓ | 用 `.eb-zh`，未对中文套 mono + uppercase + 字距。 |
| 硬阴影 | ✓ | `3px 3px 0 var(--ink)`，无 blur。 |
| 键位提示 | ✓ | 用 `Cmd` / `Enter` 拉丁文，未用缺字形的 `⌘` / `↵`（设计稿渲染期踩坑）。 |
| i18n 双写 | ✓ | 新增 20 项均 zh/en 齐备，无硬编码界面文案。 |
| 状态只读 | ✓ | 侧栏/看板/工序头都无改状态入口；看板无拖拽。 |
| strangler | ✓ | `USE_CONVERSATION_UI` 开关与 localStorage 回滚通道保留，源码断言通过。 |

---

## 五、建议项（非阻断）

1. **R-3**：`ContextInspector` 当前只渲染静态说明。后端补齐 `done.context` 后需同步接入，
   但**不得**在此期间显示模拟数据（§15-E 已约束）。
2. R-4（**已修**）：`BoardView` 原用 `window.location.assign` 跳会话会整页刷新；已改为 `router.navigate`，保留 SPA 状态与侧栏滚动位置。
3. **R-5**：工序单的「观察」行用 `JSON.stringify(...).slice(0,160)` 截断，
   长中文可能在中途断开。后续可用 `summarize_observation` 的后端摘要字段替代。

---

## 六、审查覆盖边界

本次为静态代码审查 + 测试验证，未做真实登录态的浏览器交互走查（凭据受安全策略拦截）。
设计稿的视觉细节由 `docs/design-preview/conversation-v2.html` 的 Chromium 渲染验证覆盖，
两者是不同层面的验证，不可互相替代。
