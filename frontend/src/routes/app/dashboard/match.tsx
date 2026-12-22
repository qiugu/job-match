import { useEffect, useState } from "react";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import JobMatchPage from "@/app/app/dashboard/match/page";
import ConversationMatchPage from "@/components/conversation/ConversationMatchPage";
import { BoardView } from "@/components/session/BoardView";
import {
  listConversations,
  listJobs,
  type ConversationSummary,
  type JobSummary,
} from "@/lib/jobmatch";

/**
 * 2.0 入口开关（strangler）：默认只暴露对话式入口，1.x 表单页整体保留一个迭代。
 *
 * 回滚通道有两层，均无需代码回退：
 * 1. 运行时：localStorage.setItem("jdmatch.v2.conversation.enabled", "false")
 *    → 刷新即恢复旧表单页（供产品级验收指标劣化时快速回滚，见规划 §7.1）；
 * 2. 编译期：把 USE_CONVERSATION_UI 改为 false 并重新构建。
 */
const USE_CONVERSATION_UI = true;
export const CONVERSATION_FLAG_KEY = "jdmatch.v2.conversation.enabled";

function MatchEntry() {
  const [useConversation, setUseConversation] = useState(USE_CONVERSATION_UI);
  const { job, view } = Route.useSearch();
  const router = useRouter();
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [sessions, setSessions] = useState<ConversationSummary[]>([]);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(CONVERSATION_FLAG_KEY) === "false") {
        setUseConversation(false);
      }
    } catch {
      // 隐私模式下 localStorage 不可读：保持默认，不阻断渲染
    }
  }, []);

  // 看板视图：岗位全集来自 /api/jobs，会话摘要来自 /api/conversations。
  // 两者集合不同（删会话只删消息），看板要显示「无会话岗位」的新建入口。
  useEffect(() => {
    if (view !== "board") return;
    let cancelled = false;
    void Promise.all([listJobs(true), listConversations(100)]).then(
      ([jobRows, convRows]) => {
        if (cancelled) return;
        setJobs(jobRows);
        setSessions(convRows.items);
      }
    ).catch(() => {
      // 看板加载失败保留空态，不阻断其他页面
    });
    return () => { cancelled = true; };
  }, [view]);

  // 深链 ?job=<id>：会话成为路由主键，不需要 mode/run 补丁参数（DESIGN §1.5）。
  if (view === "board") {
    return (
      <BoardView
        jobs={jobs}
        sessions={sessions}
        onOpen={(jobId) =>
          void router.navigate({
            to: "/app/dashboard/match",
            search: { job: jobId, view: undefined },
          })
        }
      />
    );
  }

  // 旧页面必须保留导入与渲染分支，否则 strangler 回滚通道失效。
  return useConversation ? (
    <ConversationMatchPage initialJobId={job ?? "new"} />
  ) : (
    <JobMatchPage />
  );
}

export const Route = createFileRoute("/app/dashboard/match")({
  validateSearch: (search: Record<string, unknown>) => ({
    job: typeof search.job === "string" ? search.job : undefined,
    view: search.view === "board" ? ("board" as const) : undefined,
  }),
  component: MatchEntry,
});
