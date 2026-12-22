import { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart3, KeyRound, Plus, Shield } from "lucide-react";
import { useLocation } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  IconChevronDown,
  IconDoc,
  IconLogout,
} from "@/components/shared/icons/XaiIcons";
import { usePathname, useRouter } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChangePasswordDialog } from "@/components/shared/ChangePasswordDialog";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger
} from "@/components/ui/sidebar";
import Logo from "@/components/shared/Logo";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { useAuthStore } from "@/store/useAuthStore";
import {
  listConversations,
  listJobs,
  deleteConversation,
  type ConversationSummary,
} from "@/lib/jobmatch";
import { onConversationsChanged, emitConversationsChanged } from "@/lib/conversationEvents";
import { SessionSidebar } from "@/components/session/SessionSidebar";

interface MenuItem {
  title: string;
  url?: string;
  href?: string;
  icon: any;
  items?: { title: string; href: string }[];
}

const DashboardLayout = ({ children }: { children: React.ReactNode }) => {
  const t = useTranslations("dashboard");
  const tc = useTranslations("conversation");
  const tAuth = useTranslations();
  const user = useAuthStore((state) => state.user);
  const displayName = user?.nickname || user?.username || "";
  // 负值（管理员默认 -1）即无限制；无限额度用独立整句，不套「剩余积分」前缀
  const quotaText =
    user && user.credits < 0
      ? tAuth("auth.quotaUnlimited")
      : `${tAuth("auth.quota")} · ${user?.credits ?? 0}`;
  // v3 导航：会话是唯一一级对象，岗位退为会话属性（见 DESIGN §1）。
  // 原「简历匹配 / 我的投递（岗位卡）」两项删除：前者=点会话即进入，
  // 后者=同一数据集的看板视图 ?view=board（旧 /jobs 路由重定向）。
  const secondaryItems: MenuItem[] = [
    {
      // 投递分析：时序聚合报表，不是对象列表，与会话列表不构成重复
      title: t("sidebar.analytics"),
      url: "/app/dashboard/analytics",
      icon: BarChart3,
    },
    {
      title: t("sidebar.resumes"),
      url: "/app/dashboard/resumes",
      icon: IconDoc,
    },
  ];

  const router = useRouter();
  const pathname = usePathname();
  const locale = useLocale();
  // 会话主键在 ?job=：订阅地址栏 search，侧栏高亮与列表刷新都随它联动
  // （此前只在渲染时读 window.location.search，直接导航不会触发重绘）。
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const activeJobId = useMemo(
    () => new URLSearchParams(searchStr).get("job") ?? "",
    [searchStr]
  );
  const [open, setOpen] = useState(true);
  const [collapsible, setCollapsible] = useState<"offcanvas" | "icon" | "none">(
    "icon"
  );
  const [passwordOpen, setPasswordOpen] = useState(false);
  // 会话列表数据源：GET /api/conversations（只返回有消息的 job）。
  // 看板用的岗位列表在 ?view=board 页内自行加载，侧栏不重复请求。
  const [sessions, setSessions] = useState<ConversationSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [streamingJobId, setStreamingJobId] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "board">(
    typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("view") === "board"
      ? "board"
      : "list"
  );

  const refreshSessions = useCallback(() => {
    void listConversations(30)
      .then((res) => {
        setSessions(res.items);
        setNextCursor(res.next_cursor);
      })
      .catch(() => {
        // 侧栏列表失败不阻断当前会话；保留已渲染内容
        // （对话页完成一轮或建档后也会广播事件触发重拉）
      });
  }, []);

  useEffect(() => {
    refreshSessions();
    // 同一会话内继续对话 / 新建会话后地址栏变化不足以覆盖全部场景：
    // 对话页完成一轮会广播 CONVERSATIONS_CHANGED_EVENT，订阅后即时刷新侧栏。
    return onConversationsChanged(refreshSessions);
  }, [pathname, searchStr, refreshSessions]);

  const loadMore = useCallback(() => {
    if (!nextCursor) return;
    void listConversations(30, nextCursor).then((res) => {
      setSessions((prev) => {
        const seen = new Set(prev.map((s) => s.job_id));
        return [...prev, ...res.items.filter((s) => !seen.has(s.job_id))];
      });
      setNextCursor(res.next_cursor);
    }).catch(() => {
      // 翻页失败保留当前页，用户可重试
    });
  }, [nextCursor]);

  const openSession = useCallback((jobId: string) => {
    setView("list");
    router.push(`/app/dashboard/match?job=${encodeURIComponent(jobId)}`);
  }, [router]);

  const newSession = useCallback(() => {
    setView("list");
    router.push("/app/dashboard/match");
  }, [router]);

  // 删除会话：仅清消息、岗位资产保留（后端 DELETE /api/conversations/{job_id}）。
  // 删除后广播事件刷新侧栏；若删的是当前打开会话，跳回无 job 的新会话页。
  const handleDeleteSession = useCallback(
    async (jobId: string) => {
      try {
        await deleteConversation(jobId);
        emitConversationsChanged();
        if (activeJobId === jobId) {
          setView("list");
          router.push("/app/dashboard/match");
        }
        toast.success(tc("deleteSessionSuccess"));
      } catch {
        toast.error(tc("deleteSessionError"));
      }
    },
    [activeJobId, router, tc]
  );

  const changeView = useCallback((next: "list" | "board") => {
    setView(next);
    router.push(next === "board"
      ? "/app/dashboard/match?view=board"
      : "/app/dashboard/match");
  }, [router]);

  const handleItemClick = (item: MenuItem) => {
    if (item.items) {

    } else {
      router.push(item.url || item.href || "/");
    }
  };

  const isItemActive = (item: MenuItem) => {
    if (item.items) {
      return item.items.some((subItem) => pathname === subItem.href);
    }
    return item.url === pathname || item.href === pathname;
  };

  const handleLogout = async () => {
    await useAuthStore.getState().logout();
    toast.success(tAuth("auth.logoutSuccess"));
    router.push("/login");
  };

  return (
    <div
      className="theme-xai flex h-screen w-full overflow-hidden"
      data-density="calm"
      style={{ "--sidebar-width": "228px" } as React.CSSProperties}
    >
      <SidebarProvider open={open} onOpenChange={setOpen}>
        <Sidebar
          collapsible={collapsible}
          className="border-r border-xai-hairline-soft bg-xai-canvas"
        >          <SidebarHeader className="h-[64px] flex-row items-center gap-2.5 border-b border-line px-5 py-0">
            <div
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5"
              onClick={() => router.push(`/${locale}`)}
            >
              <Logo
                className="shrink-0 transition-opacity hover:opacity-80"
                size={26}
              />
              {open && (
                <span className="truncate text-[15px] font-medium tracking-tight text-xai-text">
                  {t("sidebar.appName")}
                </span>
              )}
            </div>
            {open && (
              <SidebarTrigger className="size-7 shrink-0 text-xai-eyebrow transition-colors hover:text-xai-text" />
            )}
          </SidebarHeader>

          <SidebarContent className="px-4 py-6">
            {open ? (
              <SessionSidebar
                sessions={sessions}
                activeJobId={activeJobId}
                streamingJobId={streamingJobId}
                view={view}
                hasMore={Boolean(nextCursor)}
                onNew={newSession}
                onOpen={openSession}
                onViewChange={changeView}
                onLoadMore={loadMore}
                onDelete={handleDeleteSession}
                menuSlot={
                  <SidebarGroup className="mb-3 border-b border-xai-hairline-soft p-0 pb-3">
                    <SidebarGroupContent>
                      <SidebarMenu className="space-y-1.5">
                        {secondaryItems.map((item) => {
                          const active = isItemActive(item);
                          return (
                            <SidebarMenuItem key={item.title}>
                              <SidebarMenuButton
                                onClick={() => handleItemClick(item)}
                                isActive={active}
                                className={cn(
                                  "h-9 w-full rounded-lg px-3.5 text-[13px] transition-colors",
                                  active
                                    ? "bg-paper-2 font-medium text-ink"
                                    : "text-ink-3 hover:bg-paper-2 hover:text-ink"
                                )}
                              >
                                <item.icon size={16} className="shrink-0" />
                                <span className="truncate">{item.title}</span>
                              </SidebarMenuButton>
                            </SidebarMenuItem>
                          );
                        })}
                      </SidebarMenu>
                    </SidebarGroupContent>
                  </SidebarGroup>
                }
              />
            ) : (
              <SidebarMenu className="space-y-1.5">
                <SidebarMenuItem>
                  <SidebarMenuButton
                    onClick={newSession}
                    className="h-10 w-full justify-center"
                  >
                    <Plus size={18} aria-hidden />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            )}
          </SidebarContent>

          {/* 账号区：头像 + 昵称 + 额度，整行即账号菜单触发器。
              侧边栏折叠时只显示头像，菜单依旧可用（此前登出按钮在折叠时会被隐藏）。 */}
          <SidebarFooter className="border-t border-xai-hairline-soft p-0">
            <div className="flex h-[62px] items-center px-5">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-full text-left transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-xai-text"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-paper-2 text-[13px] font-semibold text-ink">
                      {displayName?.[0]?.toUpperCase() || "U"}
                    </span>
                    {open && (
                      <>
                        <span className="min-w-0 flex-1">
                          <span
                            className="block truncate text-[13px] font-medium text-xai-text-mid"
                            title={displayName}
                          >
                            {displayName}
                          </span>
                          <span className="block truncate text-[11px] text-xai-mute">
                            {quotaText}
                          </span>
                        </span>
                        <IconChevronDown
                          size={14}
                          className="shrink-0 rotate-180 text-xai-eyebrow"
                        />
                      </>
                    )}
                  </button>
                </DropdownMenuTrigger>
                {/* 菜单同样挂在 body 上，补 theme-xai 才能继承控制台的具名令牌 */}
                <DropdownMenuContent
                  side="top"
                  align="start"
                  className="theme-xai w-60 rounded-xl border border-line bg-ppcard p-1.5 shadow-lg"
                >
                  <div className="px-2.5 py-2">
                    <p
                      className="truncate text-[13px] font-medium text-xai-text-mid"
                      title={displayName}
                    >
                      {displayName}
                    </p>
                    <p className="truncate text-[11px] text-xai-mute">
                      {quotaText}
                    </p>
                  </div>
                  <DropdownMenuSeparator className="bg-xai-hairline-soft" />
                  {user?.role === "admin" && (
                    <DropdownMenuItem
                      onSelect={() => router.push("/app/dashboard/admin")}
                      className={cn(
                        "h-9 cursor-pointer gap-2.5 rounded-lg px-2.5 text-[13px] focus:bg-xai-surface-2 focus:text-xai-text",
                        pathname === "/app/dashboard/admin"
                          ? "bg-xai-surface-2 font-medium text-xai-text"
                          : "text-xai-text-mid"
                      )}
                    >
                      <Shield size={15} className="text-xai-mute" />
                      {t("sidebar.admin")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onSelect={() => setPasswordOpen(true)}
                    className="h-9 cursor-pointer gap-2.5 rounded-lg px-2.5 text-[13px] text-xai-text-mid focus:bg-xai-surface-2 focus:text-xai-text"
                  >
                    <KeyRound size={15} className="text-xai-mute" />
                    {tAuth("auth.changePassword")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      void handleLogout();
                    }}
                    className="h-9 cursor-pointer gap-2.5 rounded-lg px-2.5 text-[13px] text-xai-del focus:bg-xai-del-bg focus:text-xai-del"
                  >
                    <IconLogout size={15} />
                    {tAuth("auth.logout")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </SidebarFooter>
        </Sidebar>
        <main className="flex min-w-0 flex-1 flex-col bg-xai-canvas" data-density="calm">
          <div className="min-h-0 flex-1">{children}</div>
        </main>
      </SidebarProvider>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
    </div>
  );
};

export default DashboardLayout;
