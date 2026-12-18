# 项目 AI 协作规则

> 本文件只保存跨任务稳定且必须遵守的规则。请先填写项目事实；不确定的内容标记为 `TODO`，禁止 AI 自行猜测。

## 1. 项目事实

- 项目名称：JDMatch（AI 简历匹配与定制助手；仓库名 matcher，Python 包名 jobmatch，前端包名 job-match）
- 产品目标：上传简历、粘贴目标岗位 JD，由大模型完成针对性匹配与改写，产出可直接投递的定制简历与求职话术；配套所见即所得简历编辑器、A4 实时预览、PDF 导出、岗位投递跟踪与统计分析
- 前端技术栈：React 18 · TanStack Start / Router · Vite 7 · Tailwind CSS 3 · HeroUI · Tiptap v3 · Zustand · ECharts；包管理用 pnpm；代码位于 `frontend/`
- 后端技术栈：Python 3.12 · FastAPI · SQLAlchemy 2（async + aiosqlite）· Pydantic v2 · LangChain / LangGraph · Alembic · PyJWT · Playwright（服务端 PDF 渲染）；依赖用 uv 管理；代码位于仓库根目录 `app/`
- 数据库 / 缓存 / 消息队列：SQLite（默认 `./jobmatch.db`，由 `DATABASE_URL` 配置），schema 由 Alembic 统一管理（`migrations/`）；无缓存、无消息队列
- 部署方式：生产为 Docker Compose（nginx 为唯一对外入口，宿主仅暴露 80/443，`/` → frontend:3005，`/api` 与 `/health` → backend:8005）；CI/CD 为 `.github/workflows/deploy.yml`（push main 触发：rsync 上传 → 服务器构建镜像 → 备份数据库 → `alembic upgrade head` → 健康检查）；本地开发用 `./start.sh` 一键拉起后端 8005 / 前端 3005
- 关键模块：请维护在 `.ai-coding-kit/resources/docs/architecture.md`

## 2. 开始任务前

1. 先检查 `git status`，识别用户已有未提交修改；不得覆盖、丢弃或重置这些修改。
2. 阅读与当前任务相关的目录、实现、测试和文档；优先复用现有模式。
3. 不要仅凭文件名推断行为，必须查看实现和调用方。
4. 需求不清楚时列出关键假设、风险和待确认项；低风险可逆事项可明确假设后继续。
5. 用户明确要求只分析时，只读，不修改文件、不执行有副作用的命令。

## 3. 实现原则

- 优先做最小必要变更；不要顺手重构无关模块。
- 复用项目已有的分层、命名、错误处理、日志和依赖注入方式。
- 不创建与现有抽象重复的 Manager / Context / Runtime / Base 类，除非说明现有结构为何不足。
- 不引入新依赖，除非说明收益、替代方案、维护成本和安全影响。
- 不改变公共 API、数据格式或持久化语义，除非需求明确要求并说明兼容策略。
- 不通过删除测试、放宽断言、跳过校验或吞掉异常来让任务“通过”。
- 不硬编码密钥、令牌、个人数据或环境特定地址；不得把秘密写入日志。
- 对并发、事务、重试、幂等、超时和异步任务要明确失败语义。

## 4. 前后端契约

- API 路径、请求 / 响应 Schema、错误格式、鉴权和分页规则以 `.ai-coding-kit/resources/docs/api-contract.md` 为准。
- 有契约变更时，先同步接口定义和消费者，再实现双方；检查向后兼容性。
- 前端必须覆盖 Loading、Empty、Success、Error 和必要的权限状态。
- 服务端必须自行验证身份和权限，不能依赖前端隐藏按钮。

## 5. 数据库和外部副作用

- 数据库结构变更必须包含迁移策略、回滚或前向修复策略、数据兼容性和验证方法。
- 生产数据、生产数据库、云资源和正式部署操作必须人工明确批准。
- 对消息队列 / 邮件 / 支付 / 第三方 API 等外部副作用，明确幂等键、重试边界和重复执行行为。
- 默认使用本地或测试环境；不将生产凭据暴露给 Agent。

## 6. 验证命令（项目真实入口）

| 检查 | 命令 |
|---|---|
| 前端安装 / 启动 | `cd frontend && pnpm install`；启动 `pnpm dev`（http://localhost:3005） |
| 前端 lint | `cd frontend && pnpm lint`（eslint） |
| 前端类型检查 | `cd frontend && pnpm typecheck`（tsc --noEmit） |
| 前端测试 | `cd frontend && pnpm test`（vitest run） |
| 前端构建 | `cd frontend && pnpm build`（prebuild 会先生成 sitemap） |
| 后端 lint | 暂未配置 lint 工具（无 ruff / mypy），无需执行 |
| 后端单元测试 | 仓库根目录 `uv run pytest tests/ -q`（沙箱内须加 `--basetemp=.pytest-tmp`，且不可并发运行） |
| 后端集成测试 | 同上 pytest 套件（含路由级用例：`test_auth_routes.py`、`test_jobs.py` 等） |
| 数据库迁移检查 | 仓库根目录 `uv run alembic current` / `uv run alembic history`；升级 `uv run alembic upgrade head`（应用启动也会自动执行，重启前先备份 `jobmatch.db`） |
| E2E 测试 | 无独立 E2E 套件；编辑器 Markdown 往返验证用 `cd frontend && node scripts/editor-probe/run.mjs`（Vite 打包 + 真实 Chromium） |

执行前先查看 package scripts、Makefile、pyproject.toml、CI 配置等真实入口。不要臆造命令。

## 7. 完成标准

- 需求验收条件有对应实现和验证证据。
- 相关测试、类型检查、Lint、构建已运行；未运行的项目明确说明原因。
- 检查 `git diff`，确认没有无关变更、秘密或意外生成文件。
- 高风险变更经过人工审查；必要时有回滚方案。
- 最终汇报：变更摘要、关键设计、文件清单、验证命令及结果、未验证项、风险和后续工作。

## 8. 文档导航

- 架构与模块边界：`.ai-coding-kit/resources/docs/architecture.md`
- API 契约：`.ai-coding-kit/resources/docs/api-contract.md`
- 领域词汇：`.ai-coding-kit/resources/docs/domain-glossary.md`
- 测试策略：`.ai-coding-kit/resources/docs/test-strategy.md`
- 决策记录：`.ai-coding-kit/resources/docs/adr/`
- 安全和 Agent 权限：`.ai-coding-kit/resources/docs/ai-security-policy.md`
