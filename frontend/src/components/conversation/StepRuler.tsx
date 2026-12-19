/**
 * 五格步数尺（M5）：一格 = 一次 Reason，不是帧数。
 * 空格是没花掉的预算；填满即达上限（独立态，不是「已产出」）。
 */
import { cn } from "@/lib/utils";
import { MAX_STEPS } from "./types";

interface StepRulerProps {
  used: number;
  capped?: boolean;
}

export function StepRuler({ used, capped = false }: StepRulerProps) {
  const n = Math.min(Math.max(used, 0), MAX_STEPS);
  return (
    <span
      className="inline-flex items-center gap-1"
      role="img"
      aria-label={`已用 ${n} 步，上限 ${MAX_STEPS} 步${capped ? "，已达上限" : ""}`}
    >
      {Array.from({ length: MAX_STEPS }, (_, i) => (
        <span
          key={i}
          aria-hidden
          className={cn(
            "size-1.5 rounded-full border",
            i < n
              ? capped && i === MAX_STEPS - 1
                ? "border-cobalt bg-cobalt"
                : "border-ink bg-ink"
              : "border-line bg-transparent"
          )}
        />
      ))}
      <span className="ml-1 text-[10px] tabular-nums text-xai-mute">
        {n}/{MAX_STEPS}
      </span>
    </span>
  );
}
