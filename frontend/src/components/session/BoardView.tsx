/**
 * 看板视图（设计稿 §1.2 / N-26）：与会话列表同一数据集的不同投影。
 *
 * - 列表 = 有消息的线程；看板 = 全部岗位。删会话只删消息 ⇒ 看板有岗、
 *   列表无会话，这是语义解耦的结果而非缺陷，卡片显式给「新建对话」入口。
 * - 状态点只读：看板**禁拖拽**，状态只能由后端 transition() 按操作推进（M12）。
 * - 卡片点开即进入该会话；无消息岗位进入开场态但 job 已绑定。
 */
import { useMemo } from "react";
import { MessageSquarePlus } from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";
import { cn } from "@/lib/utils";
import type {
  ConversationSummary,
  JobStatus,
  JobSummary,
} from "@/lib/jobmatch";
import { formatSessionTime, STATUS_DOT } from "./sessionShared";

const COLUMNS: JobStatus[] = [
  "greeting_sent",
  "resume_ready",
  "applied",
  "closed",
];

interface BoardViewProps {
  jobs: JobSummary[];
  sessions: ConversationSummary[];
  onOpen: (jobId: string) => void;
}

export function BoardView({ jobs, sessions, onOpen }: BoardViewProps) {
  const t = useTranslations("dashboard");
  const tConv = useTranslations("conversation");
  const sessionById = useMemo(
    () => new Map(sessions.map((s) => [s.job_id, s])),
    [sessions]
  );
  const byStatus = useMemo(() => {
    const map: Record<JobStatus, JobSummary[]> = {
      greeting_sent: [],
      resume_ready: [],
      applied: [],
      closed: [],
    };
    for (const j of jobs) map[j.status]?.push(j);
    return map;
  }, [jobs]);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto p-4 md:grid-cols-2 xl:grid-cols-4">
      {COLUMNS.map((status) => (
        <section key={status} className="min-w-0">
          <div className="mb-2 flex items-center gap-2 border-b-2 border-ink pb-2">
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: STATUS_DOT[status] }}
            />
            <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
              {t(`jobStatus${status.charAt(0).toUpperCase()}${status.slice(1)}`)}
            </h2>
            <span className="text-[11px] tabular-nums text-xai-mute">
              {byStatus[status].length}
            </span>
          </div>
          <div className="space-y-2">
            {byStatus[status].length === 0 ? (
              <p className="rounded-lg border border-line px-3 py-4 text-center text-[11px] text-xai-mute">
                {tConv("boardEmpty")}
              </p>
            ) : (
              byStatus[status].map((job) => {
                const s = sessionById.get(job.id);
                return (
                  <article
                    key={job.id}
                    className="rounded-lg border border-line bg-ppcard p-3 shadow-[2px_2px_0_var(--ink)]"
                  >
                    <button
                      type="button"
                      onClick={() => onOpen(job.id)}
                      className="w-full text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
                    >
                      <p className="truncate text-[13px] font-medium text-ink" title={job.title}>
                        {job.title || tConv("untitledJob")}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-xai-mute">
                        {job.company || tConv("noCompany")}
                      </p>
                      {s ? (
                        <p
                          className={cn(
                            "mt-2 truncate text-[11px] text-ink-3"
                          )}
                          title={s.last_preview}
                        >
                          {formatSessionTime(s.last_message_at)} · {s.last_preview}
                          {s.step_count > 0 ? ` · ${s.step_count} 步` : ""}
                        </p>
                      ) : (
                        <p className="mt-2 text-[11px] text-xai-mute">
                          {tConv("conversationCleared")}
                        </p>
                      )}
                    </button>
                    {!s && (
                      <button
                        type="button"
                        onClick={() => onOpen(job.id)}
                        className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-line px-2 py-1.5 text-[11px] text-ink-3 hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
                      >
                        <MessageSquarePlus size={13} aria-hidden />
                        {tConv("newConversation")}
                      </button>
                    )}
                  </article>
                );
              })
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
