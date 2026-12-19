# 对话建议短语实施记录（M17 / N-29）

> 归属：`docs/v2/DESIGN_conversation_page.md` §3 M17、§10 N-29、§13 验收断言 13。
> 实施日期：2026-11-27。分支：`feat/v2-agent-mvp`。

## 一、问题与结论

现有 `conversation.inputPlaceholder` 已写着「帮我写一段打招呼话术 / 按这个岗位匹配简历」，但它只是提示文本、不可点击。用户仍须自行组织措辞，首次使用门槛高。

**结论**：缺口在交互层，不在意图层。后端 ReAct 的 `DECISION_PROMPT` 规则 2/3 与降级路径 `heuristic_decision()` 已能把「打招呼 / 匹配 / 列简历」映射到生成或工具动作；短语作为独立请求直接提交即可复用现有的上下文装配、计费、确认带闭环（点击绝不写输入框）。

## 二、交互决策（已由用户确认，方案 A）

| 维度 | 取值 | 理由 |
| --- | --- | --- |
| 呈现 | composer 上方常驻 3 枚 chip | 全程可复用，不只在空态出现；不打断工序台结构 |
| 内容 | 打招呼（1 分）/ 按岗位匹配（5 分）/ 有哪些简历（0 分） | 覆盖两类生成 + 一个零成本探索入口 |
| 触发 | **点击绝不写输入框**；生成类（1/5 分）弹费用确认条，确认后直接作为请求提交（绕过 input state）；0 分免确认 | 社区最佳实践：建议不进输入框；生成会扣积分，须显式确认后才发 |
| 输入框占位符 | 中性文案「说出你的目标，或贴入岗位描述…」，**不含任何具体建议示例** | NN/g：placeholder 示例一输入即消失、无法核对、对比度不足；具体建议只活在上方的 chip（N-29） |
| 轮换 | 按本会话已产出动作派生下一组（N-30），恒定 3 枚、末位 0 分 | 社区实践：示例用过即轮换；只补尚未尝试的能力，避免与确认带同能力双入口 |
| 依赖 | 未绑定岗位时匹配 chip 标 `aria-disabled`，点击提示先贴 JD | 保留可聚焦与可解释性（触屏也能拿到提示），避免静默失败 |
| 单价 | 与页头价目条同源（复用 `COVER_LETTER_COST` / `RESUME_MATCH_COST`） | 避免两处硬编码漂移 |

## 三、改动清单

**代码**
- `frontend/src/components/conversation/suggestions.ts`（新增）：`nextSuggestions(used)` 纯函数，四态轮换规则集中在此，不依赖渲染环境。
- `frontend/src/components/conversation/ComposerDock.tsx`：新增建议短语区、`pickSuggestion()`、`jobBound` / `onNeedJd` / `usedActions` 三个 prop；令牌走 Tailwind 映射类而非内联 style（内联会压过 `hover:` 变体）。
- `frontend/src/components/conversation/ConversationMatchPage.tsx`：向 ComposerDock 传入 `jobBound`，缺岗位提示写入 `notice`；从 `turns` 派生 `usedActions`（排除运行中/中断/`final`）。
- `frontend/src/i18n/locales/zh.json` / `en.json`：新增 6 个文案键，中英双写。
- `app/services/react.py`：`heuristic_decision()` 补充英文关键词（greeting / cover letter / follow-up / interview / tailor / match resume / list my resumes）。**这是顺带修的既有缺口**：英文界面短语在 LLM 未配置时原本无法命中降级意图。

**测试**
- `frontend/tests/conversation-suggestions.test.ts`（新增，11 例）：纯函数四态轮换 + 恒 3 枚/末位 0 分 + 非生成动作不参与、点击不写输入框且生成类弹费用确认、无岗位拦截、单价同源、双语文案与降级关键词可识别。
- `tests/test_agent_kernel.py`：在 `test_heuristic_decision_picks_scene` 内追加 5 条英文降级断言。

**文档**
- `docs/v2/DESIGN_conversation_page.md`：M17、N-29、验收断言 13。
- 本文件。

## 四、验证证据

| 检查项 | 结果 |
| --- | --- |
| 前端全量（`pnpm exec vitest run`） | 39 files / **314 passed**（原 300 + 建议短语 11 + 首页入口 2 + placeholder 防回归 1） |
| 后端全量（`uv run pytest --basetemp=.pytest-tmp -q`） | **350 passed**，7 条既有 pymupdf DeprecationWarning |
| 前端类型检查（`tsc --noEmit`） | 16 条既有错误（next 模块缺失、旧测试类型转换），本次改动文件**零新增** |
| 代码审查 | chip 描边/底色改用 `border-line-strong bg-paper text-ink`，消除内联 style 对 hover 变体的覆盖；轮换规则抽为纯函数，组件只消费不判定 |

## 五、边界

- 建议短语绝不写入输入框；生成类弹费用确认条，确认后才直接作为请求提交，取消则不发；0 分短语免确认。
- 轮换只认 `deliverable.action` 为 `cover_letter` / `match` 的完成轮次；`final`、中断、运行中轮次不触发轮换。未区分话术的 greeting/followup/interview 子类（后端未在 `done` 帧回传 `scene`），故「已有话术」按大类处理。
- 英文降级关键词仅覆盖三条建议短语的措辞；用户自由输入的其它英文表达仍以 LLM 决策为准。
- 既有边界不变：`ContextInspector` 的实时数据仍需后端 `done.context` 或 `GET /{job_id}/context`；真实登录态逐像素截图未纳入本次验证。
