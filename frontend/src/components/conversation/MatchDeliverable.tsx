/**
 * 匹配产物卡（action = match）：对话内回答「匹配度 / 总结 / 具体优化项」三件事，
 * 简历正文让位给「预览 / 编辑」。
 *
 * 1. 匹配度：analysis.score（×100 取整）+ 目标岗位 + 满足/部分/缺失计数；
 * 2. 总结：analysis.summary（缺失时回退到回复文本）；
 * 3. 具体优化项：analysis.requirements 逐条，一条一行组：
 *    requirement（JD 要求）+ evidence（原简历依据）+ suggestion（优化建议）——
 *    依据/建议为空或「无」的行省略；strength 映射 满足 / 部分 / 缺失 / 无证据；
 * 4. 优化后简历：不在对话流里铺开全文——「预览简历」弹框只读查看；
 *    「编辑简历」先 acceptMatch 幂等落库为「我的简历」（重复点击复用同一记录），
 *    再跳 /app/workbench/<masterResumeId> 进编辑器；对话页不重复造编辑能力。
 *
 * 匹配产物是简历不是话术：不提供「复制话术」按钮。
 */
import { useMemo, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Check, Eye, Minus, PenLine, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslations } from "@/i18n/compat/client";
import type { MatchAnalysis, MatchRequirement } from "@/lib/jobmatch";
import { renderMarkdownToHtml } from "@/utils/markdownRender";
import type { Deliverable as DeliverableData } from "./types";
import { useCountUp, useRevealText, useStaggeredCount } from "./useRevealText";

interface MatchDeliverableProps {
  data: DeliverableData;
  /**
   * 「编辑简历」：由编排层先落库再跳编辑器（返回 Promise 以便按钮展示进行中/失败）。
   * 未提供（历史消息缺少 derived id）时编辑按钮禁用。
   */
  onEdit?: () => Promise<void>;
  /**
   * 本页在线发起的轮次：匹配度滚动、总结按打字机露出、优化项逐条入场、
   * 简历入口最后出现；历史轮次不传，直接整段显示。
   */
  reveal?: boolean;
}

/** 剥离 LLM 在简历正文前附加的说明性前言（与旧匹配页同口径）。 */
function stripMarkdownPreamble(md: string): string {
  if (!md) return md;
  let text = md.trim();
  const fenced = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  if (fenced) text = fenced[1].trim();
  const lines = text.split(/\r?\n/);
  const h1Index = lines.findIndex((line) => /^#\s+\S/.test(line));
  if (h1Index <= 0) return text;
  const preamble = lines.slice(0, h1Index);
  const hasAlignContainer = preamble.some((line) =>
    /^\s*:::(left|center|right)\b/i.test(line)
  );
  if (hasAlignContainer) return text;
  return lines.slice(h1Index).join("\n").trim();
}

/** 弹框内简历正文排版（只读预览）。 */
const RESUME_BODY_CLASS = [
  "text-[13px] leading-relaxed text-ink",
  "[&_h1]:mb-2 [&_h1]:mt-3 [&_h1]:text-[20px] [&_h1]:font-semibold [&_h1:first-child]:mt-0",
  "[&_h2]:mb-1.5 [&_h2]:mt-4 [&_h2]:text-[15px] [&_h2]:font-semibold",
  "[&_h3]:mb-1 [&_h3]:mt-3 [&_h3]:text-[13.5px] [&_h3]:font-semibold",
  "[&_p]:my-1.5",
  "[&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5",
  "[&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5",
  "[&_li]:my-0.5",
  "[&_a]:text-cobalt [&_a]:underline",
  "[&_strong]:font-semibold",
  "[&_blockquote]:my-1.5 [&_blockquote]:border-l-2 [&_blockquote]:border-line [&_blockquote]:pl-2",
  "[&_hr]:my-2 [&_hr]:border-line",
  "[&_table]:my-2",
  "[&_th]:border [&_th]:border-line [&_th]:px-1.5 [&_th]:py-1",
  "[&_td]:border [&_td]:border-line [&_td]:px-1.5 [&_td]:py-1",
].join(" ");

function isBlankOrNone(text: string): boolean {
  const v = text.trim();
  return !v || v === "无" || v.toLowerCase() === "none";
}

export function MatchDeliverable({
  data,
  onEdit,
  reveal = false,
}: MatchDeliverableProps) {
  const t = useTranslations("conversation");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState("");

  const match = data.match;
  const analysis: MatchAnalysis | null = match?.analysis ?? null;
  const optimized = stripMarkdownPreamble(match?.markdownContent ?? "");
  const resumeTitle = match?.resumeTitle || "";
  const reqs: MatchRequirement[] = analysis?.requirements ?? [];
  const fullSummary = (analysis?.summary || data.content || "").trim();

  const { text: summaryText, typing: summaryTyping } = useRevealText(
    fullSummary,
    reveal
  );
  // 总结打完再逐条露出优化项（110ms/条）；历史轮次或减少动态效果直接全量
  const visibleCount = useStaggeredCount(reqs.length, reveal, !summaryTyping, 110);
  const visibleReqs = reveal ? reqs.slice(0, visibleCount) : reqs;
  const resumeVisible = !reveal || (!summaryTyping && visibleCount >= reqs.length);

  const resumeHtml = useMemo(
    () => renderMarkdownToHtml(optimized),
    [optimized]
  );

  const rawScore = analysis?.score;
  const scorePct =
    typeof rawScore === "number" && Number.isFinite(rawScore)
      ? Math.round(rawScore > 1 ? rawScore : rawScore * 100)
      : null;
  const animatedScore = useCountUp(scorePct ?? 0, reveal && scorePct !== null, 700);
  // 统计随优化项逐条入场递增，而不是一出现就跳到最终数量
  const stats = visibleReqs.reduce(
    (acc, req) => {
      if (req.strength === "matched") acc.matched += 1;
      else if (req.strength === "weak") acc.weak += 1;
      else if (req.strength === "missing") acc.missing += 1;
      else acc.unsupported += 1;
      return acc;
    },
    { matched: 0, weak: 0, missing: 0, unsupported: 0 }
  );
  const role = (analysis?.role ?? "").trim();

  const handleEdit = async () => {
    if (!onEdit || editing) return;
    setEditError("");
    setEditing(true);
    try {
      await onEdit();
    } catch {
      setEditError(t("loadFailed"));
    } finally {
      setEditing(false);
    }
  };

  if (!data.content && !data.pending && !match) return null;

  // 兼容无结构化数据的旧消息（历史记录 / 回滚期）：仍渲染纯文本产物卡，但不放复制按钮。
  if (!match) {
    return (
      <article className="mb-2 rounded-xl border border-line bg-ppcard p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <header className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line pb-2 text-[11px] text-xai-mute">
          <span className="font-medium text-ink-2">{t("matchLabel")}</span>
          <span className="tabular-nums">
            {data.cost > 0 ? `${data.cost} ${t("creditsUnit")}` : t("free")}
          </span>
          {data.remainingCredits !== undefined && (
            <span className="tabular-nums">
              {t("remaining")} {data.remainingCredits}
            </span>
          )}
        </header>
        <p className="whitespace-pre-wrap text-[13.5px] leading-7 text-ink">
          {summaryText}
          {summaryTyping && (
            <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-ink-3 align-middle" aria-hidden />
          )}
        </p>
        {data.pending && (
          <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-ink-3 align-middle" />
        )}
        {data.interrupted && (
          <p className="mt-2.5 border-t border-line pt-2 text-[11.5px] text-xai-mute">
            {t("interruptedRefundHint")}
          </p>
        )}
      </article>
    );
  }

  return (
    <article className="mb-2 rounded-xl border border-line bg-ppcard p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <header className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line pb-2.5 text-[11px] text-xai-mute">
        <span className="font-medium text-ink-2">{t("matchLabel")}</span>
        {resumeTitle && (
          <span>
            {t("matchResumeUsed")}：{resumeTitle}
          </span>
        )}
        <span className="tabular-nums">
          {data.cost > 0 ? `${data.cost} ${t("creditsUnit")}` : t("free")}
        </span>
        {data.remainingCredits !== undefined && (
          <span className="tabular-nums">
            {t("remaining")} {data.remainingCredits}
          </span>
        )}
      </header>

      {/* 匹配度 + 总结 + 具体优化项（来自结构化分析结果）；简历全文让位给「预览 / 编辑」 */}
      {analysis ? (
        <section className="mb-3">
          {(scorePct !== null || role) && (
            <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              {scorePct !== null && (
                <span className="font-display text-[27px] font-semibold leading-none tracking-tight tabular-nums text-ink">
                  {Math.round(animatedScore)}%
                </span>
              )}
              {scorePct !== null && (
                <span className="text-[12px] text-ink-3">{t("matchScore")}</span>
              )}
              {role && (
                <span className="min-w-0 text-[12.5px] leading-snug text-ink-2">
                  · {role}
                </span>
              )}
            </div>
          )}

          {reqs.length > 0 && (
            <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] leading-none text-ink-3">
              <span className="inline-flex items-center gap-1">
                <Check size={11} className="text-green-ink" aria-hidden />
                {t("matchReqMet")}
                <span className="font-medium tabular-nums text-ink-2">
                  {stats.matched}
                </span>
              </span>
              {stats.weak > 0 && (
                <span className="inline-flex items-center gap-1">
                  <Minus size={11} className="text-amber-ink" aria-hidden />
                  {t("matchReqPartial")}
                  <span className="font-medium tabular-nums text-ink-2">
                    {stats.weak}
                  </span>
                </span>
              )}
              {stats.missing > 0 && (
                <span className="inline-flex items-center gap-1">
                  <X size={11} className="text-danger" aria-hidden />
                  {t("matchReqMissing")}
                  <span className="font-medium tabular-nums text-ink-2">
                    {stats.missing}
                  </span>
                </span>
              )}
            </p>
          )}

          {fullSummary && (
            <>
              <h4 className="mb-1 text-[12.5px] font-semibold text-ink">
                {t("matchSummary")}
              </h4>
              <p className="mb-3.5 whitespace-pre-wrap text-[13px] leading-relaxed text-ink-2">
                {summaryText}
                {summaryTyping && (
                  <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-ink-3 align-middle" aria-hidden />
                )}
              </p>
            </>
          )}

          {reqs.length > 0 && visibleReqs.length > 0 && (
            <>
              <h4 className="mb-2 text-[12.5px] font-semibold text-ink">
                {t("matchOptimizations")}
              </h4>
              <ul className="divide-y divide-line border-y border-line">
                {visibleReqs.map((req, i) => {
                  const meta =
                    req.strength === "matched"
                      ? { cls: "bg-mint text-green-ink", Icon: Check, label: t("matchReqMet") }
                      : req.strength === "weak"
                        ? { cls: "bg-butter text-amber-ink", Icon: Minus, label: t("matchReqPartial") }
                        : req.strength === "missing"
                          ? { cls: "bg-blush text-danger", Icon: X, label: t("matchReqMissing") }
                          : { cls: "bg-paper-2 text-ink-3", Icon: Minus, label: t("matchReqUnsupported") };
                  const requirement = (req.requirement ?? "").trim();
                  const evidence = (req.evidence ?? "").trim();
                  const suggestion = (req.suggestion ?? "").trim();
                  return (
                    <li
                      key={i}
                      className={cn(
                        "flex gap-2.5 py-2.5 first:pt-2 last:pb-0",
                        reveal && "pp-reveal-in"
                      )}
                    >
                      <span
                        className={cn(
                          "mt-[2px] inline-flex size-[18px] shrink-0 items-center justify-center rounded-full",
                          meta.cls
                        )}
                      >
                        <meta.Icon size={11} strokeWidth={2.5} aria-hidden />
                        <span className="sr-only">{meta.label}</span>
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] leading-relaxed text-ink">
                          {requirement}
                          {!isBlankOrNone(evidence) && (
                            <span className="text-ink-3">
                              <span className="sr-only">
                                {` ${t("matchReqEvidence")}`}
                              </span>
                              {" — "}
                              {evidence}
                            </span>
                          )}
                        </p>
                        {!isBlankOrNone(suggestion) && (
                          <p className="mt-1 text-[12px] leading-relaxed text-ink-2">
                            <span className="mr-1.5 text-[11.5px] text-ink-3">
                              {t("matchReqAdvice")}
                            </span>
                            {suggestion}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      ) : (
        fullSummary && (
          <p className="mb-3.5 whitespace-pre-wrap text-[13px] leading-relaxed text-ink-2">
            {summaryText}
            {summaryTyping && (
              <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-ink-3 align-middle" aria-hidden />
            )}
          </p>
        )
      )}

      {/* 优化后简历：点击弹框预览；编辑 = 落库为我的简历并进编辑器；
          在线轮次等总结与优化项都露出后再出现，形成完整收束 */}
      {resumeVisible && (
      <section
        className={cn(
          "flex flex-wrap items-center gap-2.5 border-t border-line pt-3.5",
          reveal && "pp-reveal-in"
        )}
      >
        <div className="min-w-[200px] flex-1">
          <p className="text-[12.5px] font-semibold text-ink">
            {t("matchResume")}
          </p>
          <p className="mt-0.5 text-[11.5px] text-ink-3">
            {optimized
              ? t("matchResumeMeta", { chars: optimized.length })
              : t("matchResumeLoading")}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          disabled={!optimized}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-ppcard px-3.5 text-[12.5px] text-ink transition-colors hover:bg-paper-2 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
        >
          <Eye size={14} aria-hidden />
          {t("matchPreview")}
        </button>
        <button
          type="button"
          onClick={() => void handleEdit()}
          disabled={!optimized || editing || !onEdit}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-cobalt px-3.5 text-[12.5px] font-medium text-paper transition-colors hover:bg-cobalt-deep disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
        >
          <PenLine size={14} aria-hidden />
          {editing ? t("matchEditing") : t("matchEdit")}
        </button>
      </section>
      )}
      {editError && !previewOpen && (
        <p className="mt-2 text-[12px] text-danger">{editError}</p>
      )}

      {data.pending && (
        <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-ink-3 align-middle" />
      )}
      {data.interrupted && (
        <p className="mt-2.5 border-t border-line pt-2 text-[11.5px] text-xai-mute">
          {t("interruptedRefundHint")}
        </p>
      )}

      {/* 只读预览弹框（portal 到 body，需显式带 theme-xai 继承控制台令牌） */}
      <DialogPrimitive.Root
        open={previewOpen}
        onOpenChange={(open) => {
          if (!open) setPreviewOpen(false);
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-[80] bg-black/40" />
          <DialogPrimitive.Content
            className="theme-xai fixed left-1/2 top-1/2 z-[81] flex max-h-[88vh] w-[min(920px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-ppcard shadow-2xl focus:outline-none"
          >
            <header className="flex shrink-0 items-center gap-3 border-b border-line bg-ppcard px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <p className="text-[11.5px] text-xai-mute">{t("matchPreviewTitle")}</p>
                <DialogPrimitive.Title className="truncate text-[15px] font-semibold text-ink">
                  {resumeTitle || t("matchResume")}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="sr-only">
                  {t("matchPreviewHint")}
                </DialogPrimitive.Description>
              </div>
              <DialogPrimitive.Close
                className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-line text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
                aria-label={t("close")}
              >
                <X size={16} aria-hidden />
              </DialogPrimitive.Close>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto bg-ppcard px-5 py-5 sm:px-10">
              <div
                className={cn(RESUME_BODY_CLASS, "mx-auto max-w-[780px]")}
                // renderMarkdownToHtml 内部已走 sanitizeResumeHtml 白名单清洗
                dangerouslySetInnerHTML={{ __html: resumeHtml }}
              />
            </div>
            {editError && (
              <p className="shrink-0 border-t border-line px-5 py-2 text-[11.5px] text-danger">
                {editError}
              </p>
            )}
            <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t border-line bg-paper-2/50 px-5 py-3">
              <p className="min-w-0 flex-1 text-[11.5px] leading-relaxed text-ink-3">
                {t("matchPreviewHint")}
              </p>
              <button
                type="button"
                onClick={() => void handleEdit()}
                disabled={editing || !onEdit}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-cobalt px-4 text-[12.5px] font-medium text-paper transition-colors hover:bg-cobalt-deep disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
              >
                <PenLine size={14} aria-hidden />
                {editing ? t("matchEditing") : t("matchEditInMyResumes")}
              </button>
            </footer>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </article>
  );
}
