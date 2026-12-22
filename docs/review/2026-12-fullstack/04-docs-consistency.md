# 04 · 文档一致性（声明 vs 代码实际）

> 全栈只读评审 · 2026-12-16 · 分支 `feat/v2-agent-mvp`（含未提交工作区变更）
> 评审范围：`AGENTS.md`、`.ai-coding-kit/resources/docs/`、`docs/README.md` 索引、`docs/ANALYTICS.md` / `docs/v2/*` 抽查。总览见 [README](README.md)。

## 结论

项目自有文档体系（docs/README 索引、ANALYTICS 口径、v2 设计稿契约）**质量很高：索引文件全部存在、口径三处连动一致、设计稿契约与代码实现抽查全部对上**。评审期间发现的「AI 协作规则链整链空模板」问题已在评审进行中由并行会话回填修复（见 D1），残余风险降为 P2。

## 问题清单

### D1 · AGENTS.md + aick 规则链整链空模板——评审期间已修复，残余风险为「未提交」（P2）

**评审快照（21:53，已失效）**：当时工作区 `AGENTS.md` 为 80 行全 TODO 模板，`git diff` 显示原 145 行项目实拍版被删；`.ai-coding-kit/resources/docs/architecture.md`（20 处 TODO）、`api-contract.md`（10 处）等整条规则链均为空模板，而 `.codebuddy/CODEBUDDY.md` 声明其为「唯一项目规则源」。

**当前实态（21:59 后复核）**：并行会话已于 21:55–21:59 完成回填（见 `.workbuddy/memory/2026-12-16.md` 当日日志）：architecture.md / api-contract.md / domain-glossary.md / test-strategy.md 全部 **0 处 TODO**，内容经抽查与代码事实一致（角色隔离、游客红线、DeepSeek 依赖边界、uv/pnpm 命令均准确）；AGENTS.md 仅剩 1 处「TODO」字样，属模板说明文字本身，非未填项。

**残余风险（P2，建议处理）**：
1. 回填内容**未提交**——当前仍处于 `git status` 修改态，误 `checkout` 即丢失整条规则链；
2. `aick adapter install workbuddy` 重新生成模板时可能再次覆盖手写内容，且无 git 基线可供 diff/恢复。

**改进建议**：尽快提交这批文件（AGENTS.md + `.ai-coding-kit/resources/docs/`）；如需重跑 adapter install，先提交基线再执行，重装后用 `git diff` 审查覆盖面。

**验收标准**：✅ `git status` 不再列出 AGENTS.md 与 `.ai-coding-kit/`；✅ `grep -c "TODO" .ai-coding-kit/resources/docs/architecture.md` 保持为 0。

## 抽查通过项（声明 vs 代码实际）

| 文档声明 | 核实结果 | 证据 |
| --- | --- | --- |
| `docs/README.md` 六节索引（长期规范/PLAN/FIX/v2/archive/评审） | 全部 27 个被索引文件逐一存在，无死链 | 实测 ls 逐一核对 |
| `docs/v2/DESIGN_conversation_page.md:83` 契约 `GET /api/conversations?limit=30&cursor=<last_message_at>\|<id>` | 已实现且语义一致：游标解码、`limit: int = Query(30, ge=1, le=100)`、`next_cursor` 返回 | app/api/conversations.py:94-214 |
| 「`GET /api/conversations` 只返回有消息的 job，按 last_message_at 倒序，游标翻页不重复不遗漏」（v2 设计稿 :391） | 排序键 `(last_at desc, Job.id desc)` 与游标 `<last_message_at>\|<id>` 匹配，防同刻重复 | conversations.py:176-186 |
| `docs/ANALYTICS.md` 统计口径三处连动（后端 ALLOWED_DAYS / 前端 ANALYTICS_DAYS / RANGE_LABEL_KEY） | 三处均为 `(7, 14, 30, 90, 180)`，且注释互相引用归档保留期 JOB_RETENTION_DAYS | job_stats.py:42-43；jobmatch.ts:594；analytics/page.tsx:93-100 |
| Alembic 迁移链（docs/v2/IMPLEMENTATION 记录） | 单 head（`s4t6u8w0x2y4`），`alembic current` 与 head 一致，无漂移 | 实跑 alembic heads/current |
| `docs/README.md` 「评审分册 2026-10-27 评审」 | 六分册存在；其中 01/03 后经修订（mtime 2026-11-05/09），索引描述未更新——极小偏差，仅记录不计问题 | docs/review/ 文件 mtime |

## 存量评审（2026-10-27）遗留问题追踪说明

`docs/review/README.md`（上一轮评审总览）所列问题在本次评审中的对应关系：

- 上轮后端/前端维度的高严重度项（鉴权、隔离、渲染注入）在本轮逐条复核中**均未复现**，说明前轮整改有效；
- 本轮新增发现（S1 SSRF、E1 CI 门禁等）均为上轮未覆盖的面（导出渲染链路、设施层），与上轮结论互补、无冲突。两轮报告独立存放，互不覆盖。
