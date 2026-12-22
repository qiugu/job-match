# FIX · 对话页输入区高度拖拽失效 / 不灵活

> 日期：2026-12-21 · 分支：`feat/v2-agent-mvp`
> 涉及：`frontend/src/components/conversation/ComposerDock.tsx`、`ConversationShell.tsx`

## 预期 / 实际

- **预期**：拖动输入区顶部分割线（`role="separator"` 把手）可连续上下调整输入框高度，鼠标与触摸均可用。
- **实际**：可拖区域非常挑落点——抓在可见的分割线横线上拖不动；只有恰好落在竖条上下约 8px 的隐形带内才响应；底部紧邻建议短语行，超过 1px 即被截走；触摸端 16px 高命中带过低。

## 复现条件（真实 Chromium，稳定复现）

`GET /app/dashboard/match` → 量测 `role="separator"` 命中矩阵与不同起点拖拽结果：

| 落点（相对竖条中心） | 命中元素 | 向上拖 40px 后高度 |
| --- | --- | --- |
| 分割线上（-9px / -12px） | composer 根部 `border-t`（非把手） | 112 → 112（无响应） |
| 把手内（-4px / +6px） | 把手 | 112 → 152 |
| 竖条下方 +8px | 建议短语行 | 无响应（把手外） |

旧把手：高 16px（`h-4`），位于 `pt-1` 之后，composer 根部另画一条全宽 `border-t`；视觉横线落在把手命中带之外 5px。

## 根因

把手与「看起来可拖」的视觉分割线错位：分割线由 composer 根部绘制、不在指针事件目标内；把手命中带仅 16px 且与建议行/消息区直接相邻。用户抓线 → `pointerdown` 落在把手上方 → 不触发 `setPointerCapture`，拖拽无响应或变成选区。

另：`lostpointercapture` 未处理，捕获被动丢失（切窗/系统手势）后 `dragRef` 残留旧起始高度。

## 修复

- 分割线改由把手自身绘制（`border-t border-line-strong` 画在 `role="separator"` 上），composer 根部去掉 `border-t` 与 `pt-1`，`ConversationShell` 外层重复的 `border-t border-line` 移除（线即把手命中区，无线外缝隙）。
- 命中带 `h-4` → `h-6`（24px，WCAG 2.5.8 最小目标），可见竖条 `h-[3px] w-10` → `h-1 w-12`。
- 新增 `handleResizeLost`（`onLostPointerCapture`）保存并清理拖拽状态。

## 回归验证

- 真机探针（真实 Chromium，注册临时账号后清理）：命中带连续 24px（576–599）全覆盖分割线像素；起于分割线像素 / 上部 4px / 中心 / 下沿内侧 / 左端均可拖；触摸拖拽 112→172；1px 步进高度 1:1 递增；双击复位 152→112。
- `vitest run`：42 文件 339 项通过（`conversation-composer-resize.test.ts` 增补命中带/分割线归属/lostpointercapture 断言）。
- `eslint` 改动文件干净；`tsc --noEmit` 改动文件 0 报错。

## 遗留风险

- 视觉横线以上紧邻消息滚动区，起点落在横线上方 1px 仍会进入消息区（选区而非拖拽），属正常边界。
- 移动端 24px 低于 iOS 44px 建议值，进一步加高会压缩消息区；当前取 24px 折中。
