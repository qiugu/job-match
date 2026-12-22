/**
 * 会话列表单行（设计稿 §1.3）。
 *
 * - 标题：岗位名；元信息：公司 · 末条预览 · 步数；
 * - 状态点 4px 只读，不提供点击改状态入口（M12）；
 * - 正在生成的会话用钴蓝脉冲点替换状态点（前端本地状态 streamingJobId）；
 * - 选中态为白底 + 3px 钴蓝左规，与正文引文同一母题，不用整块填充；
 * - 悬停态在右侧暴露「更多」下拉（删除会话），点击更多不触发行打开。
 */
import { useState } from "react";
import { MoreHorizontal, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslations } from "@/i18n/compat/client";
import type { ConversationSummary } from "@/lib/jobmatch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  formatSessionTime,
  STATUS_DOT,
  STATUS_I18N_KEY,
} from "./sessionShared";

interface SessionRowProps {
  session: ConversationSummary;
  active: boolean;
  streaming: boolean;
  onOpen: (jobId: string) => void;
  onDelete: (jobId: string) => void;
}

export function SessionRow({
  session,
  active,
  streaming,
  onOpen,
  onDelete,
}: SessionRowProps) {
  const t = useTranslations("dashboard");
  const tc = useTranslations("conversation");
  const tCommon = useTranslations("common");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const meta = [
    session.company,
    session.last_preview,
    session.step_count > 0 ? `${session.step_count} 步` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      className={cn(
        "group relative flex w-full min-w-0 items-center rounded-lg transition-colors",
        active
          ? "bg-ppcard text-ink"
          : "text-ink-3 hover:bg-paper-2 hover:text-ink"
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(session.job_id)}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-0.5 px-3 py-2 text-left",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
        )}
      >
        {active && (
          <span
            aria-hidden
            className="absolute bottom-1.5 left-0 top-1.5 w-[3px] bg-cobalt"
          />
        )}
        <span className="flex w-full min-w-0 items-center gap-2">
          <span
            aria-hidden
            className={cn(
              "size-1 shrink-0 rounded-full",
              streaming && "animate-pulse"
            )}
            style={{
              backgroundColor: streaming
                ? "var(--cobalt)"
                : STATUS_DOT[session.status],
            }}
          />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[13px]",
              active && "font-medium"
            )}
            title={session.title}
          >
            {session.title}
          </span>
          <span className="shrink-0 text-[10px] tabular-nums text-xai-mute">
            {formatSessionTime(session.last_message_at)}
          </span>
        </span>
        <span
          className="w-full truncate pl-3 text-[11px] text-xai-mute"
          title={meta}
        >
          {meta || t(STATUS_I18N_KEY[session.status])}
        </span>
      </button>

      {/* 更多操作：悬停/聚焦时露出，点击不触发打开会话。
          删除走确认弹窗（仅清消息，岗位资产保留），不是无撤销的直删。 */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={tc("moreActions")}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-xai-mute transition-colors",
              "hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt",
              "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            )}
          >
            <MoreHorizontal size={14} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          side="right"
          className="theme-xai w-40 rounded-xl border-2 border-ink bg-ppcard p-1.5"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <DropdownMenuItem
            onSelect={() => setConfirmOpen(true)}
            className="h-9 cursor-pointer gap-2.5 rounded-lg px-2.5 text-[13px] text-xai-del focus:bg-xai-del-bg focus:text-xai-del"
          >
            <Trash2 size={14} className="text-xai-mute" />
            {tc("deleteSession")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent
          onClick={(e) => e.stopPropagation()}
          className="theme-xai max-w-sm rounded-xl border-2 border-ink bg-ppcard p-5"
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[15px] font-medium text-xai-text">
              {tc("deleteSession")}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[13px] text-xai-mute">
              {tc("deleteSessionConfirm")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-4">
            <AlertDialogCancel
              onClick={(e) => {
                e.stopPropagation();
                setConfirmOpen(false);
              }}
              className="h-9 rounded-lg border-2 border-ink bg-paper px-3 text-[13px] text-ink hover:bg-paper-2"
            >
              {tCommon("cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.stopPropagation();
                onDelete(session.job_id);
                setConfirmOpen(false);
              }}
              className="border-none bg-danger text-white hover:bg-danger/90 focus:ring-danger"
            >
              {tCommon("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
