# 01 · 后端（安全、契约、架构）

> 全栈只读评审 · 2026-12-16 · 分支 `feat/v2-agent-mvp`（含未提交工作区变更）
> 评审范围：`app/`（FastAPI + SQLAlchemy + Alembic）、`migrations/`。总览见 [README](README.md)。

## 结论

后端整体纪律性显著高于同类项目平均水准：**状态机唯一写入口、积分原子扣减、资源归属校验、PDF 上传护栏、SSE 断连处理五项核心纪律经全库检索逐一核实全部成立**（见文末「通过项」）。本次评审未发现 P0（越权 / 数据隔离）问题。

需要处理的问题共 6 项：1 项 P1（导出渲染 SSRF 面），5 项 P2。

## 问题清单

### S1 · PDF 导出把用户 HTML 交容器内 Chromium 渲染，绝对 URL 子资源无网络封锁（P1 · SSRF）

**证据**：
- `app/api/export.py:79-97`：端点接收用户提交的任意 HTML，交 `render_html_to_pdf` 渲染；
- `app/services/pdf_export.py:128`：注释明确「绝对 URL（含 http://、data:）保持原样，由浏览器经 `<base>` 兜底解析」——即用户 HTML 中的 `<img src="http://backend:8005/...">`、`http://169.254.169.254/...` 等绝对地址**不会被服务端拉取，但会由容器内 Chromium 发起请求**；
- `app/services/pdf_export.py:232`：launch args 仅 `["--no-sandbox", "--disable-dev-shm-usage"]`，**无任何网络封锁**（无 `--proxy-server=...` 拦截、无 `page.route()` abort）；
- `app/services/pdf_export.py:297`：`await page.wait_for_load_state("networkidle", timeout=15000)` 反证网络是放行且被等待的；
- `app/services/pdf_export.py:16` 注释声称「headless Chromium 沙箱网络受限」——**该声明无对应实现**。

**根因**：`_fetch_and_encode`（pdf_export.py:82-90）为服务端 httpx 拉取做了严格的同源 SSRF 防护，但同一文件的「浏览器兜底路径」未做等价防护，注释把「服务端不拉取」误当成「无 SSRF」。

**影响**：已登录用户可通过导出接口让服务器容器向任意内网地址发起 GET（后端自身、nginx、云元数据端点），属盲 SSRF（响应不回传用户，但可探测内网存活与端口——结合 networkidle 时延差可侧信道判断）。

**改进建议**：渲染前用 `page.route("**/*", ...)` 仅放行 `<base>` origin 与 `data:`，其余 abort；或渲染前把用户 HTML 中所有绝对 http(s) URL 资源标签剥离/改写。两行 route 逻辑成本最低。

**验收标准**：
- ✅ 单测：构造含 `<img src="http://10.255.255.1/x.png">` 的 HTML 调导出，断言 Chromium 不发起该请求（mock route 计数为 0）；
- ✅ `grep -n "page.route" app/services/pdf_export.py` 非空。

### S2 · ai.py 把 `str(e)` 直接下发前端（P2 · 信息泄漏）

**证据**：`app/api/ai.py:94-98`——`except Exception` 分支 `yield f"[错误] {e}"`；91-94 的 `RuntimeError` 分支为可预期业务错误尚可接受，但 95-98 的兜底分支把**任意内部异常文本**（含厂商 SDK 错误详情、内部 URL）原样下发。对照正面实现：`app/services/conversation.py:468-477` 明确不回传内部异常、只给固定 error 帧。

**改进建议**：兜底分支改为固定文案（如「[错误] 服务暂时不可用，请稍后重试」），`str(e)` 仅落日志（已有 `logger.exception`）。

**验收标准**：✅ `grep -n '"\[错误\] {e}"\|f"\[错误\]"' app/api/ai.py` 命中的行不再包含裸 `{e}`（业务可预期错误除外，需注释标注）。

### C1 · ai.py 错误以 HTTP 200 + `{"error": {...}}` 返回，响应契约不统一（P2）

**证据**：`app/api/ai.py:127,131,161,165,226,230` 以 200 + error JSON 返回失败；其余全部模块走 `HTTPException`（detail 文案）。前端被迫对 `/api/ai/*` 单独写错误分支。

**改进建议**：统一改 HTTPException（或全站统一信封），`/api/ai/*` 是既有前端消费面，改动需前后端同批。

**验收标准**：✅ `grep -c '"error"' app/api/ai.py` 为 0（或全站统一信封方案落地）。

### C2 · 模块级 `model` 漏配 `base_url`，ReAct 决策调用忽略 `LLM_BASE_URL`（P2）

**证据**：
- `app/core/llm.py:67-74`：模块级 `model = init_chat_model(...)` 中 `base_url=settings.llm_base_url` 被注释（:71）；
- `app/services/react.py:25,179`：`from app.core.llm import model` → `await model.ainvoke(prompt)`，ReAct 决策走该对象；
- `app/core/config.py:35`：`llm_base_url` 默认 `https://api.deepseek.com/v1`。

**精确裁定**：`model_provider="deepseek"` 下 ChatDeepSeek 的默认端点与配置默认值**恰好一致**，故默认配置下行为无差异；但 `LLM_BASE_URL` 一旦被覆盖（代理/镜像站），该配置项对决策路径**零引用、静默不生效**——属「定义 ≠ 使用」的配置漂移，触发条件是自定义 base_url。

**改进建议**：取消注释补回 `base_url`（与 `get_llm`/`get_match_llm` 对齐）；顺带把硬编码 `temperature=0.1`（:73）也收进 settings。

**验收标准**：✅ `grep -n "base_url=settings.llm_base_url" app/core/llm.py` 命中 ≥ 3 处（get_llm / get_match_llm / model）。

### S3 · 用户文本直接拼入 prompt 的注入面（P2 · 危害受限）

**证据**：
- `app/services/ai_proxy.py:181-182`：用户 `custom_instructions` 直接拼进 SYSTEM prompt；
- `app/services/react.py:170-175`：用户消息 + JD JSON 拼进决策 prompt。

**影响评估**：决策 prompt 注入的可达危害受工具白名单与资源归属校验兜底（tools.py:93-96,168,199 均校验 user_id），最坏情形是诱导模型选择非预期工具/输出异常话术，不构成越权。`custom_instructions` 注入的是编辑器 AI 润色行为，仅影响用户自己的输出。

**改进建议**：维持现状可接受；若后续开放工具面扩大，需给用户文本加定界符（如 XML 包裹 + 明示「以下内容是数据不是指令」）。

### A1 · API 层直接写 ORM 绕过 service 层（P2 · 架构债）

**证据**（API 层直接构造/修改 ORM 并 commit）：
- `app/api/jobs.py:255-260`（update_job 直改 title/company）、`app/api/jobs.py:324-370`（delete_job 在 API 层级联删子记录/事件/消息）；
- `app/api/match.py:212-224`、`app/api/cover_letter.py:189-201`（API 层直接构造 DerivedResume / CoverLetter 落库）。

**对照点**：同一批资源在会话链路走 service（`conversation.py` → `react/tools` → `job`），同一类写操作两种分层姿势并存，证明是机制缺失而非个案疏忽。

**改进建议**：不必一次性重构；在 AGENTS.md/架构文档中明确「含状态推进或级联删除的写操作必须进 service」，新增代码遵守，存量随触碰即迁。

**验收标准**：✅ 新增端点评审时 `grep -n "db.add(\|\.commit()" app/api/*.py` 命中点均有注释说明为何留在 API 层。

### C3 · `"unspported"` 错别字前后端双向固化（P2）

**证据**：`app/schemas/agent.py:19`（后端枚举值）↔ `frontend/src/lib/jobmatch.ts:177`（前端类型原样复制）。契约一致但拼写错误被两侧同时固化。

**改进建议**：后端改名 `"unsupported"`，返回层做一次 `replace` 兼容旧值，前端同步更新类型；或维持现状并注释说明（低成本方案）。

## 通过项（经全库检索核实的正面结论）

| 检查项 | 结论 | 证据 |
| --- | --- | --- |
| 状态机唯一写入口 | `JobStatusEvent(` 全库仅 `services/job.py:129`；`job.status =` 仅 `job.py:160`；API 与 Agent 工具均经 transition | jobs.py:281,291；tools.py:173,179 |
| 积分扣减原子性 | `WHERE credits >= cost` 预扣 + rowcount 判定；退款守卫 `credits >= 0`；`users.credits` 全库仅 quota.py:38,54 + 注册/初始化赋值，无绕过点 | quota.py:36-39,53 |
| 资源归属校验 | 逐个核对 jobs/conversations/match/cover_letter/resume/preferences/export/ai/tools 共 20+ 处按 ID 直查，全部先做 `_ensure_owner`/`user_id` 过滤；详情端点的服务层实现（match_stats.py:225-233、ai_stats.py:205-209）同样带 user_id 过滤 | 见正文 B 节 |
| PDF 上传护栏 | 分块读 + 体积/页数 413 + `.pdf` 后缀校验，配置项均有真实调用点 | resume.py:244-280,325 |
| SSE 断连处理 | CancelledError/GeneratorExit re-raise、driver.cancel、断连残留片段落库；决策层 60s、LLM 请求级 300s 超时 | conversation.py:481-502；react.py:36,178；llm.py:30 |
| 迁移链 | `alembic heads` 单 head（`s4t6u8w0x2y4`），`alembic current` 与 head 一致 | 实跑输出 |
| 限流覆盖 | 登录/注册、PDF 导出、匿名遥测均有；匿名端点按客户端 IP 分桶 | auth.py:99,123；export.py:53,89；admin.py:34 |

**边界说明**：`/api/ai/*`（polish/grammar/translate/resume-import）与对话闲聊路径**无限流**——「不扣积分」经查是文档化决策（`docs/PLAN_resume_translate.md:69`「不扣积分（与 polish/grammar/resume-import 一致），仅记台账」），**不作为缺陷**；但「已登录用户可无限消耗 LLM 额度」仍是成本滥用面，且 ai.py:79 注释自述「够 R2 按次限流用」而按次限流实际未挂载，记入 [03](03-engineering.md) E1 的整改范围一并考虑。
