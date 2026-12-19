/**
 * 流式正文的平滑展开（打字机）。
 *
 * 为什么需要：后端确实按 token 发 SSE `message` 帧，前端的 fetch reader 也逐块
 * 解析、逐帧 append。但当前模型是推理模型——先在隐藏的 reasoning_content 里
 * 思考数秒（不展示），真正的正文往往在 100~200ms 内集中到达；直接渲染就表现为
 * 「等几秒，然后整段瞬间蹦出」，看起来不像流式。
 *
 * 做法：已到达的正文按「可读速度」逐字露出，积压多时自动提速（约
 * CATCH_UP_SECONDS 秒内追齐），不丢内容、不拖慢长文本。数据仍以服务端为准，
 * 这里只影响展示节奏。
 *
 * 仅用于本页在线发起的轮次（历史轮次直接整段显示）；用户开启「减少动态效果」
 * 时同样跳过动画。
 */
import { useEffect, useRef, useState } from "react";

/** 基础展开速度：每秒 45 字（中文可读节奏） */
const BASE_CPS = 45;
/** 积压时最长追齐时间（秒）：长文本不会按 45 字/秒拖成十几秒 */
const CATCH_UP_SECONDS = 1.2;

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useRevealText(
  full: string,
  reveal: boolean
): { text: string; typing: boolean } {
  const active = reveal && !prefersReducedMotion();
  const [shown, setShown] = useState(() => (active ? 0 : full.length));
  // 已展开到的位置（浮点，保证低帧率下也持续推进）
  const posRef = useRef(active ? 0 : full.length);
  const rafRef = useRef(0);

  useEffect(() => {
    // 非展开模式（历史轮次 / 减少动态效果）：渲染端直接用 full，无需动画
    if (!active) return;
    let last = 0;
    const tick = (ts: number) => {
      const target = full.length;
      const remaining = target - posRef.current;
      if (remaining <= 0) {
        rafRef.current = 0;
        return;
      }
      const dt = last ? Math.min((ts - last) / 1000, 0.05) : 1 / 60;
      last = ts;
      const cps = Math.max(BASE_CPS, remaining / CATCH_UP_SECONDS);
      // 兜底每帧至少前进 0.6 字，低帧率下不会看起来卡住
      posRef.current = Math.min(target, posRef.current + Math.max(cps * dt, 0.6));
      const next = Math.floor(posRef.current);
      setShown((prev) => (prev === next ? prev : next));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [active, full]);

  const clamped = Math.min(shown, full.length);
  return {
    text: active ? full.slice(0, clamped) : full,
    typing: active && clamped < full.length,
  };
}


/**
 * 数值滚动（匹配度百分比等）：active 时从 0 缓动到 target（easeOutCubic）。
 * 历史轮次 / 减少动态效果直接返回 target。
 */
export function useCountUp(target: number, active: boolean, durationMs = 800): number {
  const [value, setValue] = useState(() => (active ? 0 : target));

  useEffect(() => {
    if (!active || durationMs <= 0 || prefersReducedMotion()) return;
    const startedAt = performance.now();
    let raf = 0;
    const tick = (ts: number) => {
      const progress = Math.min(1, Math.max(0, (ts - startedAt) / durationMs));
      const eased = 1 - Math.pow(1 - progress, 3);
      setValue(target * eased);
      if (progress < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, target, durationMs]);

  if (!active || prefersReducedMotion()) return target;
  return value;
}

/**
 * 逐条露出计数：active 且 start 为 true 时从 0 开始按 intervalMs 递增到 total；
 * 用于匹配优化项等列表的「流式」逐条入场。历史轮次 / 未开始 / 减少动态效果返回边界值。
 */
export function useStaggeredCount(
  total: number,
  active: boolean,
  start: boolean,
  intervalMs = 110
): number {
  const [count, setCount] = useState(() => (active ? 0 : total));

  useEffect(() => {
    if (!active || !start || total <= 0 || prefersReducedMotion()) return;
    const startedAt = performance.now();
    let raf = 0;
    const tick = (ts: number) => {
      const next = Math.min(total, Math.floor((ts - startedAt) / intervalMs) + 1);
      setCount(next);
      if (next < total) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, start, total, intervalMs]);

  if (!active) return total;
  if (!start) return 0;
  if (prefersReducedMotion()) return total;
  return Math.min(count, total);
}
