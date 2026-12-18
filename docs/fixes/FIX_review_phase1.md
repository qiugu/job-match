# FIX · 2026-12 全栈评审阶段 1 修复复盘

> 对应评审：[`docs/review/2026-12-fullstack/README.md`](../review/2026-12-fullstack/README.md) 整改路线图阶段 1
> 修复项：S1（导出 SSRF）、S2（错误细节泄漏）、C2（决策模型 base_url）、H1（敏感文件权限与备份归位）、D1（规则链基线）
> 日期：2026-12-18 · 分支：`feat/v2-agent-mvp`

## 1. S1 · PDF 导出的渲染期网络封锁

**预期行为**：导出 HTML 由用户提交，渲染时浏览器只应加载字体源同源的资源。
**实际行为**：HTML 中任意绝对 URL 的子资源（`<img src="http://内网地址/...">`）都会被服务器容器内的 Chromium 请求。

**复现条件（稳定复现）**：本机起两个 HTTP 服务，A 作字体源、B 作跨源目标，用真实 Chromium 调 `render_html_to_pdf` 渲染含 `<img src="http://127.0.0.1:B/...">` 的 HTML。

| | 修复前 | 修复后 |
| --- | --- | --- |
| 跨源目标 B 的命中数 | **1** | **0**（日志：`已拦截导出渲染中的跨源请求（SSRF 防护）`） |
| 同源 A 的命中数 | 0 | 2（字体内联 + 经 `<base>` 的图片，正常路径未受影响） |
| `font_fallback_used` | — | `False` |

**根因**：`_fetch_and_encode` 只约束了服务端 httpx 拉取这一条路径；HTML 中的绝对 URL 由 Chromium 经 `<base href>` 兜底加载，这条路径没有任何拦截。模块注释里「沙箱网络受限」的说法没有对应实现。

**修复**：`app/services/pdf_export.py` 在 `page.set_content` 之前注册 `page.route("**/*", …)`：

- 放行 http(s) 且 `host:port` 与字体源**完全相等**的请求（新增 `_is_same_origin`，`_fetch_and_encode` 改为复用它）；
- 放行 `data:` / `blob:` / `about:` 这类不发网络请求的地址（内联字体即 `data:` URL）；
- 其余一律 `abort` 并记 warning 日志。精确相等而非前缀匹配，`frontend:3005.evil.com` 这类伪造 host 不能通过。

## 2. S2 · AI 接口兜底错误不再回传内部异常文本

**根因**：`app/api/ai.py` 四个端点的通用 `except Exception` 分支直接返回 `str(e)`。服务层主动抛出的 `RuntimeError` / `ValueError` 已逐个核对，都是固定的用户文案（如「LLM 未配置」），不存在泄漏。

**修复**：新增常量 `INTERNAL_ERROR_MESSAGE`（「AI 服务暂时不可用，请稍后重试」），polish / grammar / resume-import / translate 四个通用兜底分支改用它；异常细节只经 `logger.exception` 进日志。业务错误分支保持原样。

## 3. C2 · 决策模型补回 `base_url`

**根因**：`app/core/llm.py` 的模块级 `model`（`services/react.py` 的 ReAct 决策循环在用）把 `base_url` 注释掉了。默认配置下 `deepseek` provider 的默认端点与 `LLM_BASE_URL` 默认值相同，问题被掩盖。

**修复**：构造逻辑收进 `build_decision_model()`，显式传入 `base_url=settings.llm_base_url`，与 `get_llm` / `get_match_llm` 保持一致。

**行为变更（需知悉）**：如果部署环境的 `LLM_BASE_URL` 被覆盖成非默认值（代理或镜像站），决策调用此后会真正走该地址，此前实际走的是 provider 默认端点。默认配置下行为不变。

## 4. H1 · 敏感文件权限与备份归位

- `chmod 600`：`.env`、`jdmatch.site.key`（含已过期私钥）、`jobmatch.db` 及其 WAL/SHM、全部备份。
- 16 个 `jobmatch.db.bak.*` 从仓库根移入 `backups/`（`*.db.bak.*` 在任意层级均被 `.gitignore` 覆盖，`backups` 已在 `.dockerignore` 中）。
- **与评审建议的出入**：私钥与证书保留在仓库根。`deploy.yml` 的部署契约是把私钥写在仓库根并 `chmod 600`，`docker-compose.yml` 也从根目录挂载；挪动需要同时改部署 workflow 与 compose，不在阶段 1 范围内。

## 5. D1 · 规则链基线

回填后的 `AGENTS.md` 单独提交，建立可 diff、可恢复的基线。`.ai-coding-kit/` 已被 `.gitignore` 忽略，无法进入 git；若重跑 `aick adapter install workbuddy`，AGENTS.md 用 `git diff` 审查覆盖情况，`.ai-coding-kit/` 下的手填内容目前没有任何版本保护。

## 变更范围

| 文件 | 改动 |
| --- | --- |
| `app/services/pdf_export.py` | 新增 `_is_same_origin`、`_make_render_route_guard`；渲染前注册路由拦截；模块注释改为与实现一致 |
| `app/api/ai.py` | 新增 `INTERNAL_ERROR_MESSAGE`；4 个兜底分支改用固定文案 |
| `app/core/llm.py` | 新增 `build_decision_model()`；模块级 `model` 改由它构造 |
| `tests/test_pdf_export_service.py` | 新增 2 个用例（fake page 记录放行/拦截决策，不启动 chromium） |
| `tests/test_ai_error_leak.py`（新） | 5 个用例：4 个端点的兜底分支不泄漏内部细节，加 1 个业务错误仍正常回显的对照 |
| `tests/test_llm_decision_model.py`（新） | 3 个用例：工厂存在、显式带 `base_url`、模块级 `model` 可用 |

## 回归测试

```
uv run pytest tests/ --basetemp=.pytest-tmp -q
360 passed, 7 warnings
```

新增的 8 个用例在修复前全部失败，修复后全部通过。

## 遗留风险

- S1 的单测用 fake page 验证拦截逻辑；真实 Chromium 的验证已固化为集成测试 `test_render_blocks_cross_origin_with_real_chromium`，**默认跳过**（需要本机装有 playwright Chromium），用 `PDF_EXPORT_E2E=1 uv run pytest tests/test_pdf_export_service.py -k real_chromium` 运行。已确认：拦截失效时该测试会失败，不是“无论如何都通过”。
- 拦截器对每个被拦截的请求记一条 warning。导出 HTML 有体积上限，日志量可控，但被持续攻击时日志会增多。
- `build_decision_model()` 的 `temperature=0.1` 仍是硬编码，未收进配置。
- `build_decision_model` 在模块导入时执行，测试通过替换 `init_chat_model` 来断言参数。
- 备份文件名在若干历史文档中被当作执行记录引用（如 `PLAN_unified_observability.md`），这些文档未改动，文件现已位于 `backups/`。

## 界面验证（临时环境，真实浏览器）

用临时数据库起后端（AI 地址指向不通端口）和前端开发服务，浏览器自动化走两个用户流程（验证后已停服务并清理临时数据，脚本未入库）：

- **校对报错**：登录 → 工作台 → 点「校对」，提示条显示「AI 服务暂时不可用，请稍后重试」，整页无内部地址或异常类名。
- **导出 PDF**：工作台 → 导出 → PDF，下载到 10.8KB 的 A4 文件（595×842），中文文本可提取，说明拦截未误伤正常导出。
