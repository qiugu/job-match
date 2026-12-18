# 02 · 前端（请求层、渲染安全、类型、状态、构建）

> 全栈只读评审 · 2026-12-16 · 分支 `feat/v2-agent-mvp`（含未提交工作区变更）
> 评审范围：`frontend/src/`（React 18 + TS + Vite + TanStack Router，zustand，Tiptap）。总览见 [README](README.md)。

## 结论

前端安全面表现优秀：**游客态「业务请求 = 0」红线经 store 全分支核实成立，约 50 处 `dangerouslySetInnerHTML` 全部经 DOMPurify 白名单清洗，`strict: true` 且零 `@ts-ignore`，事件/定时器清理到位，前后端契约抽查无漂移**。本次未发现安全类缺陷。

问题集中在**体积与可维护性**：2 项 P1（无代码分割 + 巨石组件），6 项 P2。

## 问题清单

### F1 · 无代码分割 + 重依赖并存，首屏体积风险（P1）

**证据**：
- `frontend/vite.config.ts`（全文 78 行）无任何 `rollupOptions.output.manualChunks` / 分包配置；
- `frontend/package.json:25-91`：echarts ^6、framer-motion、`@heroui/react` 全量包与 `@radix-ui/*` 多包并存；markdown 渲染链路 4 套并存（markdown-it、markdown-exit、streamdown、turndown）+ Tiptap 全家。

**影响**：echarts / HeroUI / markdown 渲染器全部进主 chunk，首次加载即付出全量成本；echarts 仅分析页使用，却非懒加载。

**改进建议**：分两步——① echarts、MarkdownPreview、编辑器 Tiptap 链路改动态 `import()`（TanStack 路由级 code-splitting 已具备基建）；② 评估 markdown-exit 与 markdown-it 二选一、streamdown 仅流式场景保留。

**验收标准**：✅ `pnpm build` 产物 `dist/assets/` 中无单个 chunk > 1MB（echarts/tiptap 进入按路由懒加载 chunk）；✅ `grep -c "manualChunks" vite.config.ts` ≥ 1 或等价的动态 import 方案落地。

### F2 · `match/page.tsx` 1667 行巨石组件（P1 · 协作成本）

**证据**：`frontend/src/app/app/dashboard/match/page.tsx`（1667 行，全库最大组件）。行数 top5：match/page.tsx 1667、jobs/page.tsx 934（见 F3，死代码）、MarkdownPreview.tsx 854、ConversationMatchPage.tsx 825、SidePanel.tsx 816。

**影响**：岗位看板 + 会话 + 匹配三块业务耦合在单文件，多人协作合并冲突高发，任何局部改动都承担全文件回归风险。

**改进建议**：按「看板视图 / 会话列表 / 匹配面板」拆三个子组件目录；拆分前确认 vitest 覆盖（现有 39 个测试文件是对应安全网）。

**验收标准**：✅ 拆分后单文件 < 500 行；✅ `pnpm test` 全绿。

### F3 · 死代码未清理（P2）

**证据**：
- `frontend/src/app/app/dashboard/jobs/page.tsx`（934 行）：全库检索无任何 import——`routes/app/dashboard/jobs.tsx:11-18` 仅做重定向；
- `frontend/src/app/app/dashboard/page.tsx`：同样无 import；
- `frontend/src/hooks/useResumeDirectorySync.ts` + `resumeFileSync.ts`：仅被 `providers.tsx:11,17` **注释掉的代码**引用。

**改进建议**：删除三个死文件与注释引用；`routes/app/dashboard/jobs.tsx` 的重定向保留（外部链接兼容）。

**验收标准**：✅ 删除后 `grep -rn "dashboard/jobs/page\|useResumeDirectorySync" frontend/src` 为 0；✅ `pnpm build` 成功。

### F4 · 看板 jobs/sessions 一次性 fetch 无失效机制（P2）

**证据**：`frontend/src/routes/app/dashboard/match.tsx:43-56`——仅在 `view=board` 时一次性 fetch，无失效/轮询；在 ConversationMatchPage 内新建岗位/会话后返回看板需整页重进才刷新。项目无 react-query 类服务器缓存层，属机制缺失。

**改进建议**：短期在返回看板的导航事件上重取；长期引入 TanStack Query 统一服务器状态（与现有 zustand 客户端状态分层，不冲突）。

### F5 · i18n zh/en 互缺 key（P2）

**证据**：`frontend/src/i18n/locales/` zh 1268 key / en 1266 key。en 缺 `home.features.preview.description`、`workbench.basicPanel.layoutLeft/Center/Right`、`workbench.projectPanel.*`（technologies 等）；zh 缺 `workbench.projectItem/educationItem` 的 technologies/location 共 4 key。缺 key 处英文界面回退显示中文或键名。

**改进建议**：补齐后加一条 vitest 断言（两 locale key 集合一致）防回潮。

**验收标准**：✅ 新增单测：`Object.keys(zh).length === Object.keys(en).length` 且递归子键集合相等。

### F6 · `any` 约 75 处，业务侧集中在少数文件（P2）

**证据**：`frontend/src/components/editor/extensions/align.ts`（ProseMirror 内部类型，约 40 处，可接受）；业务侧 `ResumeCardItem.tsx:28-33`（resume: any）、`registry.ts:28`（data: any）、`resumes/utils.ts:45,93`。`tsconfig strict: true`（tsconfig.json:7）、`@ts-ignore/@ts-expect-error` 全库 0 处。

**改进建议**：业务侧三处补真实类型；align.ts 的 ProseMirror any 可保留并加文件级注释豁免。

### F7 · build 不含类型守卫，与 CI 缺失叠加（P2）

**证据**：`frontend/package.json:11` `build = vite build`（不跑 tsc/eslint）；`package.json:21-22` typecheck/lint 脚本存在但无绑定（无 husky/lint-staged）；CI 层面无任何门禁（见 [03](03-engineering.md) E1）。类型错误可以静默上线。

**改进建议**：`build` 改为 `tsc --noEmit && vite build`（已知 `tsc --noEmit` 有存量报错，需先清零或按文件白名单过渡）。

**验收标准**：✅ `grep -n "tsc" frontend/package.json` 的 build 行含 `--noEmit`。

## 通过项（经核实或全库检索的正面结论）

| 检查项 | 结论 | 证据 |
| --- | --- | --- |
| 游客态红线「业务请求 = 0」 | store 全分支核实：createResume/syncResume/deleteResume/loadResumes 游客分支均提前 return 或只写 localStorage（`jdmatch.guest.draft`）；AI/PDF 由 useGuestGate 登录墙拦截 | useResumeStore.ts:292-300,520-521,1050-1075,1137-1138,379-381；useGuestMode.ts:20,40-52 |
| 渲染安全 | 约 50 处 dangerouslySetInnerHTML 全部经 `sanitizeResumeHtml`（DOMPurify ALLOWED_TAGS/ATTR/URI 白名单 + FORBID_TAGS + `_blank` 补 noopener）；markdown-it `html:true` 但注入前统一清洗 | sanitize.ts:21-98；richText.ts:124-141；markdownRender.ts:315-322 |
| 令牌与 401/429 | sessionStorage + HttpOnly Cookie 双通道；401 清令牌跳登录带 redirect；429 带冷却期换算；改密回发新令牌 | auth.ts:7-18,44-61,81-88；useAuthStore.ts:48-52,125-146 |
| 类型纪律 | strict: true；零 @ts-ignore | tsconfig.json:7 |
| 事件/定时器清理 | addEventListener 16 处对 removeEventListener 15 处，抽查均正确清理（含卸载时作废在途请求） | EditorHeader.tsx:123-125；match/page.tsx:387-394 |
| 前后端契约 | JobStatus 枚举、credits/remaining_credits、ConversationSummary 逐字段对应 snake_case | jobmatch.ts:361,249 ↔ agent.py:61；conversation.py:41-49 |
