/**
 * 上下文抽屉：展示后端 build_context() 实际装配的三层内容
 * （L3 偏好与长效记忆 / L2 岗位与选中简历、最近产出 / L1 最近 6 轮）及早前统计、剔除清单。
 *
 * 数据由 GET /api/conversations/{job_id}/context 按需拉取，与决策层同一装配
 * 口径；不展示 system prompt 原文、工具 schema 与模型名。
 */
import { useTranslations } from "@/i18n/compat/client";
import type { ConversationContextDetail } from "@/lib/jobmatch";

interface ContextInspectorProps {
  open: boolean;
  onClose: () => void;
  context: ConversationContextDetail | null;
  loading?: boolean;
  error?: boolean;
  /** 新会话尚未绑定岗位时没有可装配的上下文 */
  jobBound?: boolean;
}

export function ContextInspector({
  open,
  onClose,
  context,
  loading = false,
  error = false,
  jobBound = true,
}: ContextInspectorProps) {
  const t = useTranslations("conversation");
  if (!open) return null;

  const toneLabel = (tone: string | null | undefined) => {
    if (tone === "formal") return t("toneFormal");
    if (tone === "friendly") return t("toneFriendly");
    if (tone === "concise") return t("toneConcise");
    return t("none");
  };
  const statusLabel = (status: string) => {
    if (status === "greeting_sent") return t("contextStatusGreetingSent");
    if (status === "resume_ready") return t("contextStatusResumeReady");
    if (status === "applied") return t("contextStatusApplied");
    if (status === "closed") return t("contextStatusClosed");
    return status || t("none");
  };
  const artifactLabel = (type: string) => {
    if (type === "cover_letter") return t("contextArtifactCoverLetter");
    if (type === "match") return t("contextArtifactMatch");
    return type;
  };
  const actionLabel = (key: string, count: number) => {
    if (key === "cover_letter") return t("contextActionCoverLetter", { count });
    if (key === "match") return t("contextActionMatch", { count });
    if (key === "final") return t("contextActionFinal", { count });
    return `${key} ×${count}`;
  };
  const selectedByLabel = (value: string) => {
    if (value === "auto") return t("contextSelectedByAuto");
    if (value === "user") return t("contextSelectedByUser");
    if (value === "fallback") return t("contextSelectedByFallback");
    if (value === "none") return t("contextSelectedByNone");
    return value || t("none");
  };
  const roleLabel = (role: string) => {
    if (role === "user") return t("userRole");
    if (role === "assistant") return t("assistantRole");
    if (role === "tool") return t("contextRoleTool");
    return role;
  };

  const earlierActions = context
    ? Object.entries(context.earlier.actions).filter(([, count]) => count > 0)
    : [];

  return (
    <aside
      className="absolute inset-y-0 right-0 z-40 w-[min(380px,92vw)] overflow-y-auto border-l border-line bg-ppcard p-5 shadow-[-8px_0_24px_rgba(0,0,0,0.08)]"
      aria-label={t("contextTitle")}
    >
      <div className="mb-5 flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">{t("contextTitle")}</h2>
        <button
          type="button"
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-lg border border-line text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
          aria-label={t("close")}
        >
          ×
        </button>
      </div>

      {!jobBound ? (
        <p className="text-[12px] text-xai-mute">{t("contextNoJob")}</p>
      ) : loading && !context ? (
        <p className="text-[12px] text-xai-mute">{t("contextLoading")}</p>
      ) : error && !context ? (
        <p className="text-[12px] text-danger">{t("contextLoadFailed")}</p>
      ) : !context ? (
        <p className="text-[12px] text-xai-mute">{t("contextUnavailable")}</p>
      ) : (
        <>
          {/* L3 固定偏好 + 自由文本长期记忆（跨会话） */}
          <section className="mb-5 border-t border-line pt-4 first:border-t-0 first:pt-0">
            <h3 className="mb-2 text-[11.5px] font-semibold text-ink">{t("contextL3")}</h3>
            <dl className="space-y-1.5 text-[12px] leading-relaxed text-ink-2">
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-xai-mute">{t("tone")}</dt>
                <dd className="min-w-0 flex-1 break-words">
                  {toneLabel(context.preferences.tone)}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-xai-mute">{t("salutation")}</dt>
                <dd className="min-w-0 flex-1 break-words">
                  {context.preferences.salutation || t("none")}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-xai-mute">{t("maxLength")}</dt>
                <dd className="min-w-0 flex-1 break-words">
                  {context.preferences.max_length === null
                    ? t("contextUnlimited")
                    : context.preferences.max_length}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-xai-mute">{t("defaultResume")}</dt>
                <dd className="min-w-0 flex-1 break-words">
                  {context.preferences.default_resume_title ||
                    context.preferences.default_resume_id ||
                    t("none")}
                </dd>
              </div>
            </dl>
            <div className="mt-2">
              <h4 className="mb-1.5 text-[11px] font-medium text-ink-3">
                {t("contextMemories")}
              </h4>
              {context.memories.length === 0 ? (
                <p className="text-[11.5px] text-xai-mute">
                  {t("contextMemoriesEmpty")}
                </p>
              ) : (
                <ul className="space-y-1">
                  {context.memories.map((memory) => (
                    <li
                      key={memory.id}
                      className="flex gap-1.5 text-[11.5px] leading-relaxed"
                    >
                      <span className="shrink-0 text-xai-mute" aria-hidden>
                        •
                      </span>
                      <span className="min-w-0 flex-1 break-words">
                        {memory.content}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {/* L2 任务上下文（岗位快照 + 选中简历 + 最近产出 + JD 原文） */}
          <section className="mb-5 border-t border-line pt-4 first:border-t-0 first:pt-0">
            <h3 className="mb-2 text-[11.5px] font-semibold text-ink">{t("contextL2")}</h3>
            <dl className="space-y-1.5 text-[12px] leading-relaxed text-ink-2">
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-xai-mute">{t("contextJob")}</dt>
                <dd className="min-w-0 flex-1 break-words">
                  {context.job.title || t("none")}
                  {context.job.company ? ` · ${context.job.company}` : ""}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-xai-mute">{t("contextJobStatus")}</dt>
                <dd className="min-w-0 flex-1 break-words">
                  {statusLabel(context.job.status)}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-xai-mute">{t("contextJdSummary")}</dt>
                <dd className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                  {context.job.jd_summary || t("none")}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-xai-mute">{t("contextResume")}</dt>
                <dd className="min-w-0 flex-1 break-words">
                  {context.resume ? (
                    <>
                      <span>{context.resume.title || context.resume.id}</span>
                      <span className="ml-1 text-[11px] text-xai-mute">
                        {t("contextSelectedBy", {
                          method: selectedByLabel(context.resume.selected_by),
                        })}
                      </span>
                      {context.resume.reason && (
                        <p className="mt-0.5 text-[11px] text-xai-mute">
                          {context.resume.reason}
                        </p>
                      )}
                    </>
                  ) : (
                    <span className="text-xai-mute">{t("contextResumeNone")}</span>
                  )}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-xai-mute">{t("contextLastArtifact")}</dt>
                <dd className="min-w-0 flex-1 break-words">
                  {context.last_artifact ? (
                    <span title={context.last_artifact.id}>
                      {artifactLabel(context.last_artifact.type)} ·{" "}
                      <span className="font-mono text-[11px] text-xai-mute">
                        {context.last_artifact.id.slice(0, 8)}
                      </span>
                    </span>
                  ) : (
                    <span className="text-xai-mute">{t("contextLastArtifactNone")}</span>
                  )}
                </dd>
              </div>
            </dl>
            <div className="mt-2">
              <div className="mb-1 flex items-baseline justify-between gap-2">
                <h4 className="text-[11px] font-medium text-ink-3">{t("contextJdFull")}</h4>
                <span className="text-[10.5px] text-xai-mute">
                  {t("contextJdFullMeta", { chars: context.job.jd_total_chars })}
                </span>
              </div>
              <div className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-paper-2/40 p-2.5 text-[12px] leading-relaxed">
                {context.job.jd_text || t("none")}
              </div>
            </div>
          </section>

          {/* 早前轮次：确定性统计，不调模型 */}
          {context.earlier.turns > 0 && (
            <section className="mb-5 border-t border-line pt-4 first:border-t-0 first:pt-0">
              <h3 className="mb-2 text-[11.5px] font-semibold text-ink">
                {t("contextEarlier")}
              </h3>
              <p className="text-[12px] text-xai-mute">
                {t("contextEarlierTurns", { turns: context.earlier.turns })}
              </p>
              {earlierActions.length > 0 && (
                <ul className="mt-1 flex flex-wrap gap-1">
                  {earlierActions.map(([key, count]) => (
                    <li
                      key={key}
                      className="rounded-md bg-paper-2 px-1.5 py-0.5 text-[11px] text-ink-3"
                    >
                      {actionLabel(key, count)}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* L1 最近轮次（工作记忆窗口） */}
          <section className="mb-5 border-t border-line pt-4 first:border-t-0 first:pt-0">
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <h3 className="text-[11px] font-medium text-ink-3">{t("contextL1")}</h3>
              <span className="text-[10.5px] text-xai-mute">
                {t("contextHistoryMeta", {
                  inWindow: context.window.messages_in_window,
                  total: context.window.messages_total,
                  turnLimit: context.window.turn_limit,
                  messageCap: context.window.message_cap,
                })}
              </span>
            </div>
            {context.history.length === 0 ? (
              <p className="text-[12px] text-xai-mute">{t("none")}</p>
            ) : (
              <ul className="space-y-1.5">
                {context.history.map((item, i) => (
                  <li
                    key={item.message_id || i}
                    className="rounded-lg border border-line bg-paper-2/30 p-2 text-[12px] leading-relaxed"
                  >
                    <span className="mr-1.5 text-[11.5px] font-medium text-ink-3">
                      {roleLabel(item.role)}
                    </span>
                    <span className="whitespace-pre-wrap break-words">{item.content}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 剔除清单：明确哪些内容没有进入上下文 */}
          <section className="border-t border-line pt-4">
            <h3 className="mb-2 text-[11.5px] font-semibold text-ink">{t("contextExcluded")}</h3>
            <ul className="space-y-1 text-[11.5px] text-xai-mute">
              {context.excluded.out_of_window > 0 && (
                <li>
                  {t("contextExcludedWindow", {
                    count: context.excluded.out_of_window,
                    turnLimit: context.window.turn_limit,
                    messageCap: context.window.message_cap,
                  })}
                </li>
              )}
              {context.excluded.tool > 0 && (
                <li>{t("contextExcludedTool", { count: context.excluded.tool })}</li>
              )}
              {context.excluded.interrupted > 0 && (
                <li>
                  {t("contextExcludedInterrupted", {
                    count: context.excluded.interrupted,
                  })}
                </li>
              )}
              {context.excluded.payload > 0 && (
                <li>{t("contextExcludedPayload", { count: context.excluded.payload })}</li>
              )}
              {context.excluded.system > 0 && (
                <li>{t("contextExcludedSystem", { count: context.excluded.system })}</li>
              )}
              <li>{t("contextExcludedJdFull")}</li>
              <li>{t("contextExcludedResume")}</li>
            </ul>
          </section>

          {context.tokens > 0 && (
            <p className="mt-5 border-t border-line pt-3 text-[11px] tabular-nums text-xai-mute">
              {t("contextTokens", { tokens: context.tokens })}
            </p>
          )}
        </>
      )}
    </aside>
  );
}
