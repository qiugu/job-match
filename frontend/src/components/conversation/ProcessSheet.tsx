/**
 * 运行流程（原「工序单」，M6 / M7）：产物上方的整块可折叠面板，记录本轮
 * Agent 从思考到交付的完整运行轨迹，而不只是 LLM 的单段思考文字。
 *
 * 流程行（按发生顺序收录进 steps）：
 * - 思考（reasoning 帧，在线轮次逐字露出）
 * - 阶段（stage 帧：正在解析 JD… / 正在分析匹配度… / 正在优化简历…）
 * - 动作（tool_call，◆ 工具 0 分）+ 观察（tool_result）
 * - 解析（resume_selected 折角子行，不占步数）
 * - 生成（done 帧动作行 ●，话术 1 分 / 匹配 5 分）
 * 首轮 create_job 标「前置 · 不占步数」。
 *
 * 折叠规则：运行中默认展开并显示脉冲状态与当前阶段；回复结束（running 由
 * true → false）时整块自动折叠为一行摘要「运行流程 · N 步 · X 积分」，
 * 点击可再次展开查看完整轨迹（展开状态由用户后续手动控制，不会被自动覆盖）。
 * 历史轮次挂载时 running=false，同样以折叠行呈现，可点开查看。
 */
import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslations } from "@/i18n/compat/client";
import type { TurnStep } from "./types";
import { useRevealText } from "./useRevealText";

interface ProcessSheetProps {
  steps: TurnStep[];
  stepCount: number;
  /** 本轮仍在执行：默认展开、显示运行中脉冲与当前阶段；false 触发自动折叠 */
  running?: boolean;
  /** 本页在线发起的轮次：运行期间思考文字逐步露出；历史轮次直接整句显示 */
  reveal?: boolean;
}

/** 思考文字：在线运行中按打字机逐字露出，结束后 / 历史直接全文。 */
function StepReasoning({
  reasoning,
  reveal,
}: {
  reasoning: string;
  reveal: boolean;
}) {
  const { text, typing } = useRevealText(reasoning, reveal);
  return (
    <span className="break-words text-[12px] leading-relaxed text-ink-2">
      {text}
      {typing && (
        <span className="ml-0.5 animate-pulse text-cobalt" aria-hidden>
          ▍
        </span>
      )}
    </span>
  );
}

function FlowRow({
  glyph,
  label,
  children,
  trailing,
}: {
  glyph: string;
  label: string;
  children: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2 py-0.5 first:pt-0 last:pb-0">
      <span
        className="w-3 shrink-0 text-center text-[11px] leading-5 text-xai-mute"
        aria-hidden
      >
        {glyph}
      </span>
      <span className="eb-zh w-[4.25rem] shrink-0 pt-px text-[10px] leading-5 text-xai-mute">
        {label}
      </span>
      <div className="min-w-0 flex-1 leading-5">{children}</div>
      {trailing}
    </div>
  );
}

export function ProcessSheet({
  steps,
  stepCount,
  running = false,
  reveal = false,
}: ProcessSheetProps) {
  const t = useTranslations("conversation");
  // 初始：运行中展开，历史 / 已完成折叠；running 翻转时同步一次（结束即折叠）
  const [open, setOpen] = useState(running);
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) {
    setWasRunning(running);
    setOpen(running);
  }

  if (steps.length === 0) return null;

  const totalFee = steps.reduce(
    (sum, step) => sum + (step.generation?.fee ?? 0),
    0
  );
  // 即将全部阶段按发生顺序摊平后取最后一条（当前正在执行的进度）
  const latestStage = [...steps.flatMap((step) => step.stages ?? [])]
    .reverse()
    .find(Boolean);
  const actionName = (action: string) =>
    action === "match"
      ? t("actionMatch")
      : action === "cover_letter"
        ? t("actionCoverLetter")
        : action;

  return (
    <section
      className="mb-3 rounded-[6px] border border-line bg-paper-2/60"
      aria-label={t("processSheet")}
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-[6px] px-3 py-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
      >
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            running ? "animate-pulse bg-cobalt" : "bg-ink-3"
          )}
          aria-hidden
        />
        <span className="eb-zh shrink-0 text-[11px] text-ink">
          {t("processSheet")}
        </span>
        {running && (
          <span className="eb-zh shrink-0 text-[10px] text-cobalt">
            {t("runningLabel")}
          </span>
        )}
        {running && (
          <span className="min-w-0 flex-1 truncate text-[11px] text-ink-3">
            {latestStage || t("thinking")}
          </span>
        )}
        <span
          className={cn(
            "shrink-0 text-[10px] tabular-nums text-xai-mute",
            !running && "ml-auto"
          )}
        >
          {t("processCollapsed", { count: stepCount, cost: totalFee })}
        </span>
        <ChevronRight
          className={cn(
            "size-3 shrink-0 text-xai-mute transition-transform",
            open && "rotate-90"
          )}
          aria-hidden
        />
      </button>
      {open && (
        <div className="border-t border-line px-3 py-2">
          {steps.map((step) => {
            const fee = step.generation?.fee ?? 0;
            return (
              <div
                key={step.id}
                className="border-b border-dashed border-line py-1.5 first:pt-0 last:border-b-0 last:pb-0"
              >
                {!step.preamble && step.reasoning && (
                  <FlowRow glyph="·" label={t("thoughtLabel")}>
                    <StepReasoning
                      reasoning={step.reasoning}
                      reveal={reveal && running}
                    />
                  </FlowRow>
                )}
                {step.tool && (
                  <FlowRow glyph="◆" label={t("actionLabel")}>
                    <span className="text-[12px] text-ink">{step.tool}</span>
                    {step.preamble && (
                      <span className="ml-1.5 text-[11px] text-xai-mute">
                        {t("preambleNoStep")}
                      </span>
                    )}
                  </FlowRow>
                )}
                {step.observation && (
                  <FlowRow glyph="·" label={t("observeLabel")}>
                    <span className="break-all text-[11px] text-xai-mute">
                      {step.observation}
                    </span>
                  </FlowRow>
                )}
                {step.parse && (
                  <FlowRow glyph="◇" label={t("parseLabel")}>
                    <span className="text-[12px] text-ink-2">
                      {step.parse.title}
                    </span>
                    {step.parse.reason && (
                      <span className="ml-1 text-[11px] text-xai-mute">
                        · {step.parse.reason}
                      </span>
                    )}
                  </FlowRow>
                )}
                {(step.stages ?? []).map((stage, stageIndex) => (
                  <FlowRow
                    key={`${step.id}-stage-${stageIndex}`}
                    glyph="›"
                    label={t("stageLabel")}
                  >
                    <span className="text-[11.5px] text-ink-3">{stage}</span>
                  </FlowRow>
                ))}
                {step.generation && (
                  <FlowRow
                    glyph="●"
                    label={t("generationLabel")}
                    trailing={
                      <span
                        className={cn(
                          "shrink-0 pl-2 text-[10px] leading-5 tabular-nums",
                          fee > 0 ? "text-ink" : "text-xai-mute"
                        )}
                      >
                        {fee > 0 ? `${fee} ${t("creditsUnit")}` : "0"}
                      </span>
                    }
                  >
                    <span className="text-[12px] text-ink">
                      {actionName(step.generation.action)}
                    </span>
                  </FlowRow>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
