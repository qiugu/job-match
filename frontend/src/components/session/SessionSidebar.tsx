/**
 * 会话列表侧栏主体（设计稿 §1.2）。
 *
 * 结构：新会话 + 视图切换 → 固定导航（数据分析 / 简历管理）→ 搜索 → 今天/更早分组 → 显示更早。
 * - 固定导航常驻顶部不随列表滚动；搜索紧贴被过滤的会话列表，两者之间不插导航；
 * - 会话行状态点只读；切会话前由调用方 abort 当前流（N-27）；
 * - 列表 = 有消息的线程；看板（?view=board）= 全部岗位，两个集合不重合（§1.4）；
 * - 搜索走服务端 GET /api/conversations?q=（岗位 / 公司 / 消息内容全量匹配，
 *   不受已加载分页限制），输入 250ms 防抖；搜索态扁平结果、不分组、不显示「显示更早」；
 * - 清除：输入有值时右侧 × 按钮 / Esc；⌘K / Ctrl K 聚焦搜索框；
 * - 未实现分页前只渲染已取回的页，不造假数据。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Plus, Search, LayoutGrid, List, X } from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";
import { listConversations, type ConversationSummary } from "@/lib/jobmatch";
import { cn } from "@/lib/utils";
import { SessionRow } from "./SessionRow";
import { groupSessions } from "./sessionShared";

interface SessionSidebarProps {
  sessions: ConversationSummary[];
  activeJobId: string;
  streamingJobId: string | null;
  view: "list" | "board";
  hasMore: boolean;
  onNew: () => void;
  onOpen: (jobId: string) => void;
  onDelete: (jobId: string) => void;
  onViewChange: (view: "list" | "board") => void;
  onLoadMore: () => void;
  /** 次级页入口（投递分析 / 简历管理）：渲染在会话列表之后、账号区之前。 */
  menuSlot?: ReactNode;
}

export function SessionSidebar({
  sessions,
  activeJobId,
  streamingJobId,
  view,
  hasMore,
  onNew,
  onOpen,
  onDelete,
  onViewChange,
  onLoadMore,
  menuSlot,
}: SessionSidebarProps) {
  const t = useTranslations("conversation");
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<ConversationSummary[] | null>(
    null
  );
  const [showEarlier, setShowEarlier] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const term = query.trim();
  const isSearch = term.length > 0;

  const { today, earlier } = useMemo(() => groupSessions(sessions), [sessions]);
  const visibleEarlier = showEarlier ? earlier : earlier.slice(0, 3);

  // ⌘K / Ctrl K 聚焦搜索框（社区侧栏惯例）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 服务端全量搜索：输入 250ms 防抖；sessions 刷新（如删除会话后）也会重查，
  // 避免搜索结果停留在已删除的旧数据上。
  useEffect(() => {
    if (!term) {
      setSearchResults(null);
      return;
    }
    let cancelled = false;
    setSearchResults(null);
    const timer = window.setTimeout(async () => {
      try {
        const res = await listConversations(30, null, term);
        if (!cancelled) setSearchResults(res.items);
      } catch {
        if (!cancelled) setSearchResults([]);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [term, sessions]);

  const clearSearch = () => {
    setQuery("");
    inputRef.current?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 主操作入口（Calm 次级按钮）+ 视图切换同一行：同屏「发送」是唯一钴蓝主按钮
          （DESIGN §10.1）；搜索独占下一整行（约 196px），与社区侧栏一致。 */}
      <div className="mb-3 flex items-center gap-1.5">
        <button
          type="button"
          onClick={onNew}
          className={cn(
            "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line-strong bg-ppcard px-3 text-[13px] font-medium text-ink transition-colors",
            "hover:bg-paper-2",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
          )}
        >
          <Plus size={15} aria-hidden className="shrink-0 text-ink-3" />
          <span className="truncate">{t("newSession")}</span>
        </button>
        <div
          role="group"
          aria-label={t("viewSwitch")}
          className="flex shrink-0 rounded-lg border border-line-strong p-0.5"
        >
          <button
            type="button"
            aria-pressed={view === "list"}
            onClick={() => onViewChange("list")}
            className={cn(
              "flex size-6 items-center justify-center rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt",
              view === "list" ? "bg-paper-2 text-ink" : "text-xai-mute"
            )}
          >
            <List size={13} aria-hidden />
          </button>
          <button
            type="button"
            aria-pressed={view === "board"}
            onClick={() => onViewChange("board")}
            className={cn(
              "flex size-6 items-center justify-center rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt",
              view === "board" ? "bg-paper-2 text-ink" : "text-xai-mute"
            )}
          >
            <LayoutGrid size={13} aria-hidden />
          </button>
        </div>
      </div>

      {/* 固定导航（数据分析 / 简历管理）常驻顶部，不随会话列表滚动/被推远；
          放在搜索框之上，保证「搜索紧贴它过滤的列表」不被导航隔断。 */}
      {menuSlot}

      {/* 搜索独占整行：紧贴被过滤的会话列表，中间不插任何导航项。 */}
      <div role="search" className="relative mb-3">
        <Search
          size={13}
          aria-hidden
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xai-mute"
        />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.preventDefault();
              clearSearch();
            }
          }}
          placeholder={t("searchSession")}
          aria-label={t("searchSession")}
          className="h-8 w-full rounded-lg border border-line-strong bg-paper pl-7 pr-7 text-[12px] text-ink placeholder:text-xai-mute focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
        />
        {query && (
          <button
            type="button"
            aria-label={t("clearSearch")}
            onClick={clearSearch}
            className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-xai-mute hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
          >
            <X size={12} aria-hidden />
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
        {isSearch ? (
          searchResults === null ? (
            <p className="px-3 py-6 text-center text-[12px] text-xai-mute">
              {t("searchingSessions")}
            </p>
          ) : searchResults.length === 0 ? (
            <div className="px-3 py-6 text-center">
              <p className="text-[12px] text-xai-mute">
                {t("noSearchResults", { query: term })}
              </p>
              <button
                type="button"
                onClick={clearSearch}
                className="mt-2 rounded-md px-2 py-1 text-[12px] font-medium text-cobalt underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
              >
                {t("clearSearch")}
              </button>
            </div>
          ) : (
            <section className="mb-3">
              <p className="xai-eyebrow mb-1.5 pl-3 text-[10px]">
                {t("searchResults", { count: searchResults.length })}
              </p>
              <div className="space-y-0.5">
                {searchResults.map((s) => (
                  <SessionRow
                    key={s.job_id}
                    session={s}
                    active={s.job_id === activeJobId}
                    streaming={s.job_id === streamingJobId}
                    onOpen={onOpen}
                    onDelete={onDelete}
                  />
                ))}
              </div>
            </section>
          )
        ) : sessions.length === 0 ? (
          <p className="px-3 py-6 text-center text-[12px] text-xai-mute">
            {t("noSessions")}
          </p>
        ) : (
          <>
            {today.length > 0 && (
              <SessionGroup
                label={t("groupToday")}
                sessions={today}
                activeJobId={activeJobId}
                streamingJobId={streamingJobId}
                onOpen={onOpen}
                onDelete={onDelete}
              />
            )}
            {visibleEarlier.length > 0 && (
              <SessionGroup
                label={t("groupEarlier")}
                sessions={visibleEarlier}
                activeJobId={activeJobId}
                streamingJobId={streamingJobId}
                onOpen={onOpen}
                onDelete={onDelete}
              />
            )}
            {!showEarlier && earlier.length > 3 && (
              <button
                type="button"
                onClick={() => setShowEarlier(true)}
                className="mt-1 w-full rounded-lg px-3 py-2 text-left text-[11px] text-xai-mute hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
              >
                {t("showEarlier", { count: earlier.length - 3 })}
              </button>
            )}
            {hasMore && (
              <button
                type="button"
                onClick={onLoadMore}
                className="w-full rounded-lg px-3 py-2 text-left text-[11px] text-xai-mute hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
              >
                {t("loadMore")}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

interface SessionGroupProps {
  label: string;
  sessions: ConversationSummary[];
  activeJobId: string;
  streamingJobId: string | null;
  onOpen: (jobId: string) => void;
  onDelete: (jobId: string) => void;
}

function SessionGroup({
  label,
  sessions,
  activeJobId,
  streamingJobId,
  onOpen,
  onDelete,
}: SessionGroupProps) {
  return (
    <section className="mb-3">
      <p className="xai-eyebrow mb-1.5 pl-3 text-[10px]">{label}</p>
      <div className="space-y-0.5">
        {sessions.map((s) => (
          <SessionRow
            key={s.job_id}
            session={s}
            active={s.job_id === activeJobId}
            streaming={s.job_id === streamingJobId}
            onOpen={onOpen}
            onDelete={onDelete}
          />
        ))}
      </div>
    </section>
  );
}
