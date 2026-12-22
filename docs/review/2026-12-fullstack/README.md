# 全栈只读评审总览（2026-12）

> 全栈只读评审 · 2026-12-16 · 分支 `feat/v2-agent-mvp`（含未提交工作区变更）
> 分册：[01 后端](01-backend.md) · [02 前端](02-frontend.md) · [03 工程设施](03-engineering.md) · [04 文档一致性](04-docs-consistency.md)
> 上一轮评审（2026-10-27，六分册）保留在 `docs/review/` 根目录，本轮独立存放、互不覆盖。

> **整改进度（2026-12-18）**：阶段 1 已完成，复盘见 `docs/fixes/FIX_review_phase1.md`。
>
> | ID | 状态 | 说明 |
> | --- | --- | --- |
> | S1 | ✅ 已修复 | 渲染前注册路由拦截，真实 Chromium 复现由命中 1 次降为 0 |
> | S2 | ✅ 已修复 | 4 个兜底分支改固定文案 |
> | C2 | ✅ 已修复 | `build_decision_model()` 显式传 `base_url` |
> | H1 | ✅ 已处理 | 权限 600、16 个备份移入 `backups/`；**私钥与证书保留在仓库根**（部署契约要求），与下方原文的挪位建议不同 |
> | D1 | ✅ 已处理 | `AGENTS.md` 已提交建立基线；`.ai-coding-kit/` 被 `.gitignore` 忽略，无版本保护 |
>
> 阶段 2、3 未开始。下文为评审当时的原始结论，未随整改改写。

## 一、总结论

**未发现 P0（越权 / 数据隔离 / 凭据入库）问题。** 后端核心纪律（状态机唯一写入口、积分原子扣减、资源归属校验、上传护栏、SSE 断连）经全库检索逐条核实全部成立；前端游客红线与 XSS 白名单防线完整；git/Docker/CI 三条凭据泄露路径均已排除。

共确认 **25 项问题：6 项 P1、19 项 P2**，集中在四个短板：

1. **导出渲染 SSRF 面**（S1）：用户 HTML 交容器内 Chromium 渲染，绝对 URL 子资源无网络封锁；
2. **质量门禁整体缺位**（E1/E2/F7）：CI 只有部署不等测试，后端零 lint/type 工具，前端 build 不跑 typecheck；
3. **体积与可维护性**（F1/F2）：无代码分割 + 1667 行巨石组件；
4. **AI 协作规则链的持久化**（D1，P2）：规则链空模板问题在评审进行中已被并行会话回填修复，但回填内容尚未提交、且 adapter 重装会覆盖。

**交付前共撤销/失效 7 项指控**（见第五节），包括两个一度判为 P1 的高危指控——这正是逐条回读源码复核的价值。

## 二、问题总表

严重度判据：**P0** 安全或数据隔离风险 → 立即修；**P1** 契约/正确性缺陷或影响协作可用性；**P2** 可维护性与工程质量。

| ID | 严重度 | 一句话描述 | 证据位置 | 分册 |
| --- | --- | --- | --- | --- |
| S1 | P1 | PDF 导出把用户 HTML 交容器内 Chromium 渲染，绝对 URL 子资源无网络封锁（盲 SSRF） | pdf_export.py:128,232,297 | [01](01-backend.md) |
| H1 | P1 | TLS 私钥 + 用户库 + 19 个备份散落仓库根，且 .env/.key 权限 644 | ls -la 实测；compose:11-12 | [03](03-engineering.md) |
| E1 | P1 | CI 无质量门禁：唯一 workflow 是部署，不等测试 | .github/workflows/ 仅 deploy.yml | [03](03-engineering.md) |
| E2 | P1 | 后端零 lint/type 工具；前端 lint 存在但不进 CI | pyproject.toml:35-36 | [03](03-engineering.md) |
| D1 | P2 | AI 规则链空模板已被并行会话回填修复；残余风险：回填未提交 + adapter 重装会覆盖 | .workbuddy/memory/2026-12-16.md；文件 mtime 21:55-21:59 | [04](04-docs-consistency.md) |
| F1 | P1 | vite 无代码分割 + echarts/HeroUI/4 套 markdown 库并存，首屏体积风险 | vite.config.ts 全文；package.json:25-91 | [02](02-frontend.md) |
| F2 | P1 | match/page.tsx 1667 行巨石组件 | frontend/src/app/app/dashboard/match/page.tsx | [02](02-frontend.md) |
| S2 | P2 | ai.py 兜底分支把 str(e) 直接下发前端 | ai.py:94-98 | [01](01-backend.md) |
| C1 | P2 | ai.py 错误以 200+{"error"} 返回，响应契约不统一 | ai.py:127,131,161,165,226,230 | [01](01-backend.md) |
| C2 | P2 | 模块级 model 漏配 base_url，LLM_BASE_URL 对 ReAct 决策路径零引用 | llm.py:67-74; react.py:25,179 | [01](01-backend.md) |
| S3 | P2 | 用户文本直拼 prompt（custom_instructions 进 SYSTEM、决策 prompt），危害受工具白名单兜底 | ai_proxy.py:181-182; react.py:170-175 | [01](01-backend.md) |
| A1 | P2 | API 层直写 ORM 绕过 service（多处，与 service 链路并存） | jobs.py:255-260,324-370; match.py:212-224 | [01](01-backend.md) |
| C3 | P2 | "unspported" 错别字前后端契约双向固化 | agent.py:19 ↔ jobmatch.ts:177 | [01](01-backend.md) |
| F3 | P2 | 死代码：jobs/page.tsx(934 行)、dashboard/page.tsx、resumeFileSync 链路 | jobs.tsx:11-18; providers.tsx:11,17 | [02](02-frontend.md) |
| F4 | P2 | 看板 jobs/sessions 一次性 fetch 无失效机制 | match.tsx:43-56 | [02](02-frontend.md) |
| F5 | P2 | i18n zh/en 互缺 key（en 缺 6 / zh 缺 4） | zh.json vs en.json | [02](02-frontend.md) |
| F6 | P2 | any 约 75 处（业务侧集中 3 文件，ProseMirror 内部可豁免） | ResumeCardItem.tsx:28-33 等 | [02](02-frontend.md) |
| F7 | P2 | build 不跑 typecheck/lint，类型错误可静默上线 | package.json:11,21-22 | [02](02-frontend.md) |
| H2 | P2 | .dockerignore 不排私钥/证书/根目录 yaml（仅本地手跑构建时进 context） | .dockerignore:1-22 | [03](03-engineering.md) |
| E3 | P2 | 后端容器以 root 运行（前端镜像已有 USER，对照成立） | Dockerfile 无 USER | [03](03-engineering.md) |
| E4 | P2 | nginx 无 CSP；/assets/ location 因 add_header 继承丢全部安全头 | nginx.ssl.conf:90-93,110-121 | [03](03-engineering.md) |
| E5 | P2 | checkout@v5 / nginx:1.27-alpine 未 pin digest | deploy.yml:77; compose:4 | [03](03-engineering.md) |
| E6 | P2 | pytest 无独立配置（--basetemp 等约束靠记忆） | 无 pytest.ini/[tool.pytest] | [03](03-engineering.md) |
| E7 | P2 | frontend 服务无 healthcheck；私钥挂载路径随 H1 调整 | compose:75-100,11-12 | [03](03-engineering.md) |
| H3 | P2 | 依赖滞后待核：pnpm 8、@google/generative-ai（deprecated）、langchain>=0.2 下限 | package.json:9,14; pyproject.toml:21-24 | [03](03-engineering.md) |

## 三、优先级矩阵（影响 × 成本）

| | 低成本 | 中成本 | 高成本 |
| --- | --- | --- | --- |
| **高影响** | S1（~10 行 route 封锁）· C2（取消一行注释）· S2（改 2 行文案）· H1（chmod + mv） | E1（前置 job）· C1（前后端同批） | F2（巨石拆分）· F1（分包+依赖收敛） |
| **低影响** | D1（提交规则链基线）· H2/E5（补 ignore/pin）· E6（pytest 配置）· F5（补 key）· C3（改名）· F3（删死码） | E4（CSP 渐进）· E3（非 root）· F4/F7 | A1（分层约定落地，随触碰迁移） |

## 四、整改路线图（**待评审**——实施需用户明确批准，遵循「方案评审 → 实施 → 单元测试 → 代码审查」）

> 前置条件已满足：测试基线先于结构性改造（后端 49 + 前端 39 个测试文件已存在）。

- **阶段 1 · 立即修（安全与卫生，半天）**：S1（page.route 封外链 + 单测断言）、S2（错误文案）、C2（补 base_url，顺带 temperature 入 settings）、H1（chmod 600 + 密钥/备份挪位，**涉及生产 compose 挂载路径，需与下次部署同批**）、D1（提交规则链基线，5 分钟）。
- **阶段 2 · 门禁与契约（1 个迭代）**：E2（ruff 接入 + 存量清零）→ E1（deploy.yml 前置测试 job，纯文档提交沿用 `[skip ci]`）→ F7（build 绑定 tsc，先清存量报错）→ C1（/api/ai/* 响应统一，前后端同批）。
- **阶段 3 · 结构与体验（按迭代排）**：F1（echarts/编辑器/Markdown 懒加载 → 依赖二选一）、F3（删死码）、F5/F6/C3（小项批量）、E4（CSP report-only 起步）、E3/E5/E6/E7/H2/H3、A1（写入架构约定，新增代码强制）、F2（match/page 拆分，放最后，拆前确认测试覆盖）。

**耦合项提示**：E1 与 F7 必须同批（先有 tsc 门禁再进 CI，否则 CI 挂在存量报错上）；H1 的 compose 挂载路径变更与服务器端部署脚本必须同批（只改本地会断 nginx 证书挂载）。

**工作量粗估**：阶段 1 约 0.5 天；阶段 2 约 1-1.5 天；阶段 3 各小项 0.5-1 天/项，F1/F2 各 1-2 天。

## 五、交付前撤销的指控

| 原指控 | 原判 | 撤销原因 |
| --- | --- | --- |
| rsync 未排私钥会把私钥上传生产服务器 | P1 | CI 在全新 runner 上 checkout，未跟踪文件根本不存在于工作区，rsync 无从上传；生产私钥走 Secrets 路径，属预期运维（deploy.yml:20-22 注释已说明） |
| `/api/ai/*` 与对话闲聊不扣积分是计费缺陷 | P1 | `docs/PLAN_resume_translate.md:69` 明文决策「不扣积分（与 polish/grammar/resume-import 一致），仅记台账」；剩余「无限流」部分降为 P2 并入 E1 整改考虑 |
| 根目录 auth.yaml/reg.yaml 等含凭据 | P1 候选 | 实读为 playwright-cli ARIA 页面快照，无敏感字段（.gitignore:95 注释亦明示） |
| llm.py 漏配 base_url 导致 ReAct 走错端点 | P1 | 复核发现 `model_provider="deepseek"` 的默认端点与 `LLM_BASE_URL` 默认值恰好一致，默认配置下行为无差异；仅自定义 base_url 时漂移 → 降为 P2（C2） |
| Dockerfile 会把 TLS 私钥打进镜像层 | P1 候选 | COPY 为白名单式（:49,:94-96），镜像层无泄露；仅本地构建上下文含私钥 → 降为 P2（H2） |
| 后端存在越权端点（按 ID 直查不过滤） | P0 候选 | 逐个核对 20+ 处按 ID 直查，全部先做归属校验或 user_id 过滤（含服务层详情函数）；**查过、没有**，作为通过项记录 |
| AGENTS.md + aick 规则链整链空模板（评审快照 21:53 判 P1） | P1 → 失效 | 评审进行中（21:55–21:59）并行会话完成回填，architecture/api-contract/glossary/test-strategy 均已 0 TODO 且内容与代码事实一致（`.workbuddy/memory/2026-12-16.md` 有当日记录）；残余「未提交 + 重装覆盖」风险降为 P2（D1） |

## 六、本轮评审方法说明

- 探查：3 个只读子代理分维度探查（后端 A-G / 前端 A-H / 设施 A-H）+ 文档一致性主评自查；
- 复核：全部高严重度指控由主评逐条回读源码验证（S1/C2/S2/H1/G2 实读文件、越权指控全库检索、C4 复核 workflow 全文），低severity项抽查关键证据；
- 已知局限：`get_translation_call_detail` 归属校验仅核到 docstring + where 子句层面（ai_stats.py:205-209）；H3 依赖 CVE 未联网核实（标「待核」）；前端游客红线为 store 层全分支核实，未逐一审计路由组件层的零散 API 调用（靠 Gate 模式 + 约定保证，无编译期强制）。
