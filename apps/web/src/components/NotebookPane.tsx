import { lazy, Suspense, type ReactNode, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import * as m from "motion/react-m";
import {
  ChevronLeft,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  Plus,
  LayoutGrid,
  LayoutList,
  LayoutTemplate,
  GitFork,
  Component,
  PieChart,
  Table2,
  BookPlus,
  BookOpen,
  BookOpenCheck,
  ArrowDownWideNarrow,
  Notebook as NotebookIcon,
  Tag,
  Paperclip,
  Trash2,
  CloudOff,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  CircleUserRound,
  Download,
  RotateCcw,
  FileText,
  Upload,
  Workflow,
  Search,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ClipboardCopyNotice } from "./ClipboardCopyNotice";
import { copyTextToClipboard } from "@/lib/clipboard";
import { NotebookVirtualTree } from "./NotebookVirtualTree";
import { SummaryAnalysisSection } from "./SummaryAnalysisSection";
import { SUMMARY_ANALYSIS_TAG } from "@/lib/summary-analysis";
import { api, getConfiguredDesktopApiBaseUrl } from "@/lib/api";
import { cn } from "@/lib/utils";
import { getDesktopQueryNetworkMode } from "@/lib/network-status";
import { useShowDescendantNotesPreference } from "@/lib/descendant-notes-preference";
import { BETA_BADGE_CLASSNAME } from "@/lib/workspace-ui";
import type { Notebook, NotebookSection, AuthUser, NoteCreateKind } from "@edgeever/shared";
import type { NotebookDropPosition, NotebookSortMode } from "@/lib/app-helpers";
import type { SyncQueueSummary } from "@/lib/sync-queue";
import {
  buildNotebookTree,
  filterNotebookTree,
  getNotebookSortOptions,
  getNotebookSortComparator,
  hasEdgeEverDragData,
  readNotebookSectionCollapsedPreference,
  readWikiSectionCollapsedPreference,
  readNotebookTreeCollapsedIdsPreference,
  readNotebookSortPreference,
  writeNotebookSectionCollapsedPreference,
  writeWikiSectionCollapsedPreference,
  writeNotebookTreeCollapsedIdsPreference,
  writeNotebookSortPreference,
} from "@/lib/app-helpers";
import type { EdgeEverRepository } from "@/lib/repository";
import type { EdgeEverPluginHost } from "@/lib/plugins/plugin-host";
import {
  selectionSettleMotion,
  statusSettleMotion,
} from "@/lib/motion";
import { BrandLogo } from "./BrandLogo";
import { ClientDownloadLinks } from "./ClientDownloadLinks";
import { DesktopUpdateNotice } from "./DesktopUpdateNotice";
import { useDeployedUpdateNotice } from "@/hooks/useDeployedUpdateNotice";
import { PluginToolbarMenu } from "./plugins/PluginToolbarMenu";
const DesktopSyncIssuesDialog = lazy(() => import("./DesktopSyncIssuesDialog").then((module) => ({ default: module.DesktopSyncIssuesDialog })));

const NOTEBOOK_SIDEBAR_ID = "edgeever-notebook-sidebar";
const NOTEBOOK_DRAG_SCROLL_EDGE_PX = 56;
const NOTEBOOK_DRAG_SCROLL_MAX_STEP_PX = 18;
const EMPTY_NOTEBOOKS: Notebook[] = [];
const EMPTY_COLLAPSED_IDS: ReadonlySet<string> = new Set();
const SidebarNavButton = ({
  active = false,
  tone = "default",
  icon,
  label,
  onClick,
}: {
  active?: boolean;
  tone?: "default" | "warning";
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) => (
  <button
    className={cn(
      "group relative flex h-8.5 w-full items-center gap-2.5 rounded-lg px-3 text-left text-xs font-medium leading-none transition-[background-color,color,box-shadow,transform] duration-150 active:scale-[0.99]",
      tone === "warning"
        ? "text-amber-700 hover:bg-amber-50/70 hover:text-amber-800"
        : active
          ? "edgeever-workspace-selection text-slate-950 font-semibold"
          : "text-slate-700 hover:bg-workspace-hover hover:text-slate-950"
    )}
    type="button"
    aria-current={active ? "page" : undefined}
    onClick={onClick}
  >
    {active && tone === "default" ? (
      <m.span
        {...selectionSettleMotion}
        aria-hidden="true"
        className="absolute left-1 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-emerald-500"
      />
    ) : null}
    <span
      className={cn(
        "flex h-4 w-4 shrink-0 items-center justify-center transition-colors duration-150",
        active && tone === "default" ? "text-emerald-600" : "text-slate-500 group-hover:text-slate-800"
      )}
    >
      {icon}
    </span>
    <span className="min-w-0 flex-1 truncate">{label}</span>
  </button>
);
const SidebarShortcutButton = ({
  active = false,
  tone = "default",
  icon,
  label,
  onClick,
  showTooltip = true,
}: {
  active?: boolean;
  tone?: "default" | "danger";
  icon: ReactNode;
  label: string;
  onClick: () => void;
  showTooltip?: boolean;
}) => {
  const button = (
    <button
      className={cn(
        "flex h-7.5 min-w-0 w-full items-center justify-center rounded-lg px-0 text-xs font-medium transition-[background-color,color,box-shadow,transform] duration-150 active:scale-[0.94]",
        active
          ? "edgeever-workspace-selection text-slate-950"
          : tone === "danger"
            ? "text-slate-500 hover:bg-rose-50/85 hover:text-rose-600 hover:shadow-xs"
            : "text-slate-600 hover:bg-card/90 hover:text-slate-950 hover:shadow-xs"
      )}
      type="button"
      aria-current={active ? "page" : undefined}
      aria-label={label}
      onClick={onClick}
    >
      <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center", active && "text-emerald-600")}>{icon}</span>
      <span className="sr-only">{label}</span>
    </button>
  );

  return showTooltip ? (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  ) : (
    button
  );
};

const SidebarTrashShortcut = ({
  active = false,
  onOpenTrash,
  onEmptyTrash,
}: {
  active?: boolean;
  onOpenTrash: () => void;
  onEmptyTrash: () => void;
}) => {
  const { t } = useTranslation();

  return (
    <div className="group relative min-w-0 [container-type:inline-size]">
      <SidebarShortcutButton active={active} tone="danger" icon={<Trash2 className="h-4 w-4" />} label={t("notebookPane.trash")} onClick={onOpenTrash} showTooltip={false} />
      <div className="pointer-events-none absolute right-0 top-full z-20 w-max pt-1 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
        <button
          className="relative flex h-8 items-center gap-1.5 rounded-lg border border-rose-200 bg-card px-2.5 text-xs font-medium text-rose-700 shadow-lg shadow-slate-900/10 transition-colors before:absolute before:-top-1 before:right-[calc(50cqw-4px)] before:h-2 before:w-2 before:rotate-45 before:border-l before:border-t before:border-rose-200 before:bg-card hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/70"
          type="button"
          onClick={onEmptyTrash}
        >
          <Trash2 className="h-3.5 w-3.5" />
          {t("notebookPane.emptyTrash")}
        </button>
      </div>
    </div>
  );
};
const SidebarSectionLabel = ({
  icon,
  label,
  collapsed = false,
  collapsible = false,
  onToggle,
  toggleLabel,
}: {
  icon: ReactNode;
  label: string;
  collapsed?: boolean;
  collapsible?: boolean;
  onToggle?: () => void;
  toggleLabel?: string;
}) => {
  const content = (
    <>
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center opacity-80">{icon}</span>
      <span className="flex min-w-0 items-center gap-1">
        <span className="truncate">{label}</span>
        {collapsible ? (
          <ChevronDown
            className={cn(
              "h-3 w-3 shrink-0 text-slate-400 transition-transform duration-150 ease-out",
              collapsed ? "-rotate-90" : "rotate-0",
            )}
            aria-hidden="true"
          />
        ) : null}
      </span>
    </>
  );
  const className = "flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-[11px] font-semibold uppercase leading-none tracking-[0.04em] text-slate-400";

  if (!collapsible || !onToggle || !toggleLabel) {
    return <div className={className}>{content}</div>;
  }

  return (
    <TooltipProvider delayDuration={0} skipDelayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            className={cn(
              className,
              "transition-colors hover:bg-workspace-hover hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70",
            )}
            type="button"
            data-notebook-section-toggle
            aria-expanded={!collapsed}
            aria-label={toggleLabel}
            onClick={onToggle}
          >
            {content}
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{toggleLabel}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};
const SidebarCollapseButton = ({
  collapsed,
  onToggle,
  className,
  tooltipSide = "bottom",
  shortcutLabel,
}: {
  collapsed: boolean;
  onToggle: () => void;
  className?: string;
  tooltipSide?: "top" | "right" | "bottom" | "left";
  shortcutLabel?: string;
}) => {
  const { t } = useTranslation();
  const label = t(collapsed ? "notebookPane.expandSidebar" : "notebookPane.collapseSidebar");
  const tooltipLabel = shortcutLabel ? `${label} (${shortcutLabel})` : label;

  return (
    <TooltipProvider delayDuration={0} skipDelayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={cn(
              "flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-slate-600 transition-[background-color,border-color,color,box-shadow,transform] duration-150 hover:border-[var(--workspace-divider)] hover:bg-card/85 hover:text-slate-950 hover:shadow-xs active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20",
              className
            )}
            aria-label={label}
            aria-expanded={!collapsed}
            aria-controls={NOTEBOOK_SIDEBAR_ID}
            onClick={onToggle}
          >
            {collapsed ? <ChevronsRight className="h-4 w-4" aria-hidden="true" /> : <ChevronsLeft className="h-4 w-4" aria-hidden="true" />}
          </button>
        </TooltipTrigger>
        <TooltipContent side={tooltipSide}>{tooltipLabel}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};

const SidebarRailButton = ({
  active = false,
  icon,
  label,
  notice = false,
  onClick,
  disabled = false,
}: {
  active?: boolean;
  icon: ReactNode;
  label: string;
  notice?: boolean;
  onClick: () => void;
  disabled?: boolean;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <button
        type="button"
        disabled={disabled}
        aria-current={active ? "page" : undefined}
        aria-label={label}
        onClick={onClick}
        className={cn(
          "relative flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 transition-[background-color,color,box-shadow,transform] duration-150 hover:bg-card/85 hover:text-slate-950 hover:shadow-xs active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 disabled:cursor-not-allowed disabled:opacity-50",
          active && "edgeever-workspace-selection text-slate-950"
        )}
      >
        {active ? (
          <m.span
            {...selectionSettleMotion}
            aria-hidden="true"
            className="absolute left-0.5 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-emerald-500"
          />
        ) : null}
        <span className={cn(active && "text-emerald-600")}>{icon}</span>
        {notice ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-500 ring-2 ring-[var(--workspace-sidebar)]" /> : null}
      </button>
    </TooltipTrigger>
    <TooltipContent side="right">{label}</TooltipContent>
  </Tooltip>
);

const CreateMemoTypeItems = ({
  onCreateMemo,
  onOpenTemplates,
  onOpenImport,
}: {
  onCreateMemo: (kind?: NoteCreateKind) => void;
  onOpenTemplates?: () => void;
  onOpenImport?: () => void;
}) => {
  const { t } = useTranslation();

  return (
    <>
      <DropdownMenuItem className="gap-2 text-xs leading-5" onSelect={() => onCreateMemo()}>
        <FileText className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("diagram.normalNote")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem className="gap-2 text-xs leading-5" onSelect={() => onCreateMemo("mind-map")}>
        <GitFork className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("diagram.mindMap")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem className="gap-2 text-xs leading-5" onSelect={() => onCreateMemo("flowchart")}>
        <Workflow className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("diagram.flowchart")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem className="gap-2 text-xs leading-5" onSelect={() => onCreateMemo("architecture")}>
        <Component className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("diagram.architecture")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem className="gap-2 text-xs leading-5" onSelect={() => onCreateMemo("infographic")}>
        <PieChart className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("infographic.name")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem className="gap-2 text-xs leading-5" onSelect={() => onCreateMemo("poster")}>
        <FileText className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("poster.name")}</span>
        <span className={BETA_BADGE_CLASSNAME}>Beta</span>
      </DropdownMenuItem>
      <DropdownMenuItem className="gap-2 text-xs leading-5" onSelect={() => onCreateMemo("table")}>
        <Table2 className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("structuredTable.name")}</span>
      </DropdownMenuItem>
      {(onOpenTemplates || onOpenImport) && (
        <>
          <DropdownMenuSeparator />
          {onOpenTemplates && (
            <DropdownMenuItem className="gap-2 text-xs leading-5" onSelect={onOpenTemplates}>
              <LayoutTemplate className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t("templates.useTemplate")}</span>
            </DropdownMenuItem>
          )}
          {onOpenImport && (
            <DropdownMenuItem className="gap-2 text-xs leading-5" onSelect={onOpenImport}>
              <Upload className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t("noteImport.importNotes")}</span>
            </DropdownMenuItem>
          )}
        </>
      )}
    </>
  );
};

const getSyncStatusLabel = (summary: SyncQueueSummary, isOnline: boolean, isSyncing: boolean, t: ReturnType<typeof useTranslation>["t"]) => {
  if (!isOnline) {
    return summary.total > 0 ? t("notebookPane.sync.offlineWithPending", { count: summary.total }) : t("notebookPane.sync.offline");
  }

  if (isSyncing || summary.syncing > 0) {
    return t("notebookPane.sync.syncing");
  }

  if (summary.conflict > 0) {
    return t("notebookPane.sync.conflicts", { count: summary.conflict });
  }

  if (summary.error > 0) {
    return t("notebookPane.sync.retry", { count: summary.error });
  }

  if (summary.pending > 0) {
    return t("notebookPane.sync.pending", { count: summary.pending });
  }

  return t("notebookPane.sync.synced");
};

const SyncStatusBar = ({
  summary,
  isOnline,
  isSyncing,
  onSyncNow,
  onDiscardConflicts,
  notebooks,
}: {
  summary: SyncQueueSummary;
  isOnline: boolean;
  isSyncing: boolean;
  onSyncNow: () => void;
  onDiscardConflicts: () => void;
  notebooks: Notebook[];
}) => {
  const { t } = useTranslation();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const hasQueuedWork = summary.total > 0;
  const isPassiveSynced = isOnline && summary.conflict === 0 && !hasQueuedWork && !isSyncing;
  const label = getSyncStatusLabel(summary, isOnline, isSyncing, t);
  const statusClassName = !isOnline
    ? "h-7 border-slate-200 bg-slate-50 px-2.5 text-slate-600"
    : summary.conflict > 0
      ? "h-7 border-amber-200 bg-amber-50 px-2.5 text-amber-800"
      : hasQueuedWork || isSyncing
        ? "h-7 border-slate-200 bg-slate-50 px-2.5 text-slate-700"
        : "h-6 border-transparent bg-transparent px-1.5 text-slate-500";

  return (
    <div
      className={cn("flex items-center gap-1.5 rounded-md border transition-all duration-200", statusClassName)}
      role="status"
      aria-live="polite"
    >
      <m.span
        key={label}
        className="flex h-3.5 w-3.5 shrink-0 items-center justify-center"
        aria-hidden="true"
        {...statusSettleMotion}
      >
        {!isOnline ? (
          <CloudOff className="h-3.5 w-3.5" />
        ) : summary.conflict > 0 ? (
          <AlertTriangle className="h-3.5 w-3.5" />
        ) : hasQueuedWork || isSyncing ? (
          <RefreshCw className={cn("h-3.5 w-3.5", isSyncing && "animate-spin")} />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
        )}
      </m.span>
      <button
        className={cn(
          "min-w-0 flex-1 truncate rounded-sm text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/15",
          isPassiveSynced && "hover:text-slate-800"
        )}
        type="button"
        onClick={() => setDetailsOpen(true)}
      >
        {label}
      </button>
      {summary.conflict > 0 && (
        <button
          className="shrink-0 rounded-md px-2 py-0.5 text-xs font-semibold leading-none text-amber-800 transition-colors hover:bg-card/70 disabled:opacity-50"
          type="button"
          disabled={!isOnline || isSyncing}
          onClick={onDiscardConflicts}
        >
          {t("notebookPane.sync.discardConflicts")}
        </button>
      )}
      {hasQueuedWork && (
        <TooltipProvider delayDuration={0}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-card/70 disabled:opacity-50 transition-colors"
                type="button"
                aria-label={t("notebookPane.syncNow")}
                disabled={!isOnline || isSyncing}
                onClick={onSyncNow}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{t("notebookPane.syncNow")}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      {detailsOpen && (
        <Suspense fallback={null}>
          <DesktopSyncIssuesDialog
            open={detailsOpen}
            onOpenChange={setDetailsOpen}
            notebooks={notebooks}
            onSyncNow={onSyncNow}
          />
        </Suspense>
      )}
    </div>
  );
};

export const NotebookPane = ({
  repository,
  user,
  view,
  selectedNotebookId,
  selectedTag,
  selectedMemoId,
  onSelectSummaryAnalysis,
  onSelect,
  onCreateNotebook,
  onRenameNotebook,
  onImportMarkdown,
  onEditNotebookAppearance,
  onDeleteNotebook,
  onMoveNotebook,
  onMoveMemos,
  onBackToList,
  onOpenTags,
  onOpenAssets,
  onOpenTemplates,
  onOpenImport,
  pluginHost,
  onOpenPluginManager,
  onOpenTrash,
  onEmptyTrash,
  onOpenSettings,
  onCreateMemo,
  canCreateMemo,
  isCreatingMemo,
  syncSummary,
  isOnline,
  isSyncingQueuedChanges,
  onSyncQueuedChanges,
  onDiscardConflicts,
  demoMode = false,
  onResetDemo,
  isResettingDemo = false,
  collapsed = false,
  onToggleCollapsed,
  collapseShortcutLabel,
}: {
  repository: EdgeEverRepository;
  user: AuthUser | null;
  view: string;
  selectedNotebookId: string | null;
  selectedTag: string | null;
  selectedMemoId: string | null;
  onSelectSummaryAnalysis: (memoId?: string) => void;
  onSelect: (notebookId: string) => void;
  onCreateNotebook: (parentId?: string | null, section?: NotebookSection) => void;
  onRenameNotebook: (notebook: Notebook) => void;
  onImportMarkdown: (notebookId: string) => void;
  onEditNotebookAppearance: (notebook: Notebook) => void;
  onDeleteNotebook: (notebook: Notebook) => void;
  onMoveNotebook: (notebookId: string, targetNotebookId: string, position: NotebookDropPosition) => void;
  onMoveMemos: (memoIds: string[], targetNotebookId: string) => void;
  onBackToList: () => void;
  onOpenTags: () => void;
  onOpenAssets: () => void;
  onOpenTemplates: () => void;
  onOpenImport?: () => void;
  pluginHost: EdgeEverPluginHost;
  onOpenPluginManager: () => void;
  onOpenTrash: () => void;
  onEmptyTrash: () => void;
  onOpenSettings: () => void;
  onCreateMemo: (kind?: NoteCreateKind) => void;
  canCreateMemo: boolean;
  isCreatingMemo: boolean;
  syncSummary: SyncQueueSummary;
  isOnline: boolean;
  isSyncingQueuedChanges: boolean;
  onSyncQueuedChanges: () => void;
  onDiscardConflicts: () => void;
  imageCompressionEnabled: boolean;
  onImageCompressionChange: (enabled: boolean) => void;
  authRequired: boolean;
  onLogout: () => void;
  isLoggingOut: boolean;
  demoMode?: boolean;
  onResetDemo?: () => void;
  isResettingDemo?: boolean;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  collapseShortcutLabel?: string;
}) => {
  const { t } = useTranslation();
  const showDescendantNotes = useShowDescendantNotesPreference();
  const { unseen: deployedUpdateUnseen } = useDeployedUpdateNotice();
  // Temporarily keep template actions out of the primary workspace navigation.
  const showTemplateEntry = true;
  const notebookScrollRef = useRef<HTMLDivElement | null>(null);
  const wikiScrollRef = useRef<HTMLDivElement | null>(null);
  const notebookDragScrollFrameRef = useRef<number | null>(null);
  const lastPointerSelectedIdRef = useRef<string | null>(null);
  const [notebookSortMode, setNotebookSortMode] = useState<NotebookSortMode>(readNotebookSortPreference);
  const [collapsedNotebookIds, setCollapsedNotebookIds] = useState<Set<string>>(readNotebookTreeCollapsedIdsPreference);
  const [notebookSectionCollapsed, setNotebookSectionCollapsed] = useState(readNotebookSectionCollapsedPreference);
  const [wikiSectionCollapsed, setWikiSectionCollapsed] = useState(readWikiSectionCollapsedPreference);
  const [notebookSearch, setNotebookSearch] = useState("");
  const searchQuery = useDeferredValue(notebookSearch.trim());
  const searchActive = searchQuery.length > 0;
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [searchCollapsed, setSearchCollapsed] = useState<{ query: string; ids: ReadonlySet<string> }>({ query: "", ids: EMPTY_COLLAPSED_IDS });
  const visibleCollapsedIds = searchActive
    ? searchCollapsed.query === searchQuery ? searchCollapsed.ids : EMPTY_COLLAPSED_IDS
    : collapsedNotebookIds;
  const notebooksCollapsed = !searchActive && notebookSectionCollapsed;
  const wikisCollapsed = !searchActive && wikiSectionCollapsed;

  useEffect(() => {
    if (notebookScrollRef.current) notebookScrollRef.current.scrollTop = 0;
    if (wikiScrollRef.current) wikiScrollRef.current.scrollTop = 0;
  }, [searchQuery]);

  const handleSelectNotebook = useCallback((notebookId: string) => {
    lastPointerSelectedIdRef.current = notebookId;
    onSelect(notebookId);
  }, [onSelect]);

  const [idCopyNotice, setIdCopyNotice] = useState<{ id: string; status: "copied" | "error" } | null>(null);

  const handleCopyNotebookId = useCallback(async (id: string) => {
    const copied = await copyTextToClipboard(id).catch(() => false);
    setIdCopyNotice({ id, status: copied ? "copied" : "error" });
  }, []);

  useEffect(() => {
    if (!idCopyNotice) return;
    const timer = window.setTimeout(() => setIdCopyNotice(null), idCopyNotice.status === "copied" ? 2200 : 3000);
    return () => window.clearTimeout(timer);
  }, [idCopyNotice]);

  const handleMoveNotebook = useCallback((notebookId: string, targetNotebookId: string, position: NotebookDropPosition) => {
    setNotebookSortMode("custom");
    onMoveNotebook(notebookId, targetNotebookId, position);
  }, [onMoveNotebook]);

  const stopNotebookDragAutoScroll = useCallback(() => {
    if (notebookDragScrollFrameRef.current === null) {
      return;
    }

    window.cancelAnimationFrame(notebookDragScrollFrameRef.current);
    notebookDragScrollFrameRef.current = null;
  }, []);

  useEffect(() => () => stopNotebookDragAutoScroll(), [stopNotebookDragAutoScroll]);


  const handleNotebookScrollDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!hasEdgeEverDragData(event.dataTransfer)) {
      stopNotebookDragAutoScroll();
      return;
    }

    // 笔记本与 WIKI 使用独立滚动区：从事件目标找到所属分组，避免误滚其他分组。
    const eventTarget = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    const scrollContainer =
      eventTarget?.closest<HTMLDivElement>("[data-notebook-section-scroll]") ?? notebookScrollRef.current;

    if (!scrollContainer) {
      return;
    }

    const rect = scrollContainer.getBoundingClientRect();
    const distanceToTop = event.clientY - rect.top;
    const distanceToBottom = rect.bottom - event.clientY;
    const topPressure = Math.max(0, NOTEBOOK_DRAG_SCROLL_EDGE_PX - distanceToTop);
    const bottomPressure = Math.max(0, NOTEBOOK_DRAG_SCROLL_EDGE_PX - distanceToBottom);
    const direction = bottomPressure > 0 ? 1 : topPressure > 0 ? -1 : 0;

    if (direction === 0) {
      stopNotebookDragAutoScroll();
      return;
    }

    event.preventDefault();

    const pressure = Math.max(topPressure, bottomPressure) / NOTEBOOK_DRAG_SCROLL_EDGE_PX;
    const scrollStep = Math.max(4, Math.ceil(pressure * NOTEBOOK_DRAG_SCROLL_MAX_STEP_PX)) * direction;
    const tick = () => {
      scrollContainer.scrollTop += scrollStep;
      notebookDragScrollFrameRef.current = window.requestAnimationFrame(tick);
    };

    if (notebookDragScrollFrameRef.current !== null) {
      return;
    }

    notebookDragScrollFrameRef.current = window.requestAnimationFrame(tick);
  }, [stopNotebookDragAutoScroll]);

  const notebooksQuery = useQuery({
    queryKey: ["notebooks"],
    queryFn: () => repository.listNotebooks(),
    networkMode: getDesktopQueryNetworkMode(),
  });

  const notebooks = notebooksQuery.data?.notebooks ?? EMPTY_NOTEBOOKS;
  const notebookSortOptions = useMemo(() => getNotebookSortOptions(t), [t]);
  const notebookSharesQuery = useQuery({
    queryKey: ["notebook-shares", getConfiguredDesktopApiBaseUrl(), user?.id],
    queryFn: () => api.listNotebookShares(),
    enabled: isOnline,
    retry: false,
    refetchOnMount: "always",
  });
  const sharedNotebookIds = useMemo(() => new Set(notebookSharesQuery.data?.shares.map(share => share.notebookId) ?? []), [notebookSharesQuery.data]);
  const notebookSectionItems = useMemo(
    () => notebooks.filter((notebook) => (notebook.section ?? "notebook") !== "wiki"),
    [notebooks]
  );
  const wikiSectionItems = useMemo(
    () => notebooks.filter((notebook) => notebook.section === "wiki"),
    [notebooks]
  );
  const comparator = useMemo(() => getNotebookSortComparator(notebookSortMode), [notebookSortMode]);
  const tree = useMemo(() => buildNotebookTree(notebookSectionItems, comparator), [notebookSectionItems, comparator]);
  const wikiTree = useMemo(() => buildNotebookTree(wikiSectionItems, comparator), [wikiSectionItems, comparator]);
  const filteredTree = useMemo(() => filterNotebookTree(tree, searchQuery), [tree, searchQuery]);
  const filteredWikiTree = useMemo(() => filterNotebookTree(wikiTree, searchQuery), [wikiTree, searchQuery]);
  const isLoading = notebooksQuery.isLoading;
  const activeNotebookSortLabel = notebookSortOptions.find((option) => option.value === notebookSortMode)?.label ?? t("options.notebookSort.nameAsc");

  useEffect(() => {
    writeNotebookSortPreference(notebookSortMode);
  }, [notebookSortMode]);

  useEffect(() => {
    writeNotebookTreeCollapsedIdsPreference(collapsedNotebookIds);
  }, [collapsedNotebookIds]);

  useEffect(() => {
    writeNotebookSectionCollapsedPreference(notebookSectionCollapsed);
  }, [notebookSectionCollapsed]);

  useEffect(() => {
    writeWikiSectionCollapsedPreference(wikiSectionCollapsed);
  }, [wikiSectionCollapsed]);

  const handleCreateRootNotebook = useCallback(() => {
    setNotebookSectionCollapsed(false);
    onCreateNotebook(null, "notebook");
  }, [onCreateNotebook]);

  const handleCreateRootWiki = useCallback(() => {
    setWikiSectionCollapsed(false);
    onCreateNotebook(null, "wiki");
  }, [onCreateNotebook]);

  const handleToggleNotebookSection = useCallback(() => {
    setNotebookSectionCollapsed((collapsed) => !collapsed);
  }, []);

  const handleToggleWikiSection = useCallback(() => {
    setWikiSectionCollapsed((collapsed) => !collapsed);
  }, []);
  const handleNotebookOpenChange = useCallback((notebookId: string, open: boolean) => {
    if (searchActive) {
      setSearchCollapsed((current) => {
        const ids = new Set(current.query === searchQuery ? current.ids : EMPTY_COLLAPSED_IDS);
        if (open) ids.delete(notebookId);
        else ids.add(notebookId);
        return { query: searchQuery, ids };
      });
      return;
    }
    setCollapsedNotebookIds((current) => {
      if (current.has(notebookId) === !open) {
        return current;
      }

      const next = new Set(current);
      if (open) {
        next.delete(notebookId);
      } else {
        next.add(notebookId);
      }
      return next;
    });
  }, [searchActive, searchQuery]);

  const handleExpandNotebookSiblings = useCallback((parentId: string | null) => {
    const siblingIds = notebooks.filter((notebook) => notebook.parentId === parentId).map((notebook) => notebook.id);
    if (searchActive) {
      setSearchCollapsed((current) => {
        const ids = new Set(current.query === searchQuery ? current.ids : EMPTY_COLLAPSED_IDS);
        for (const id of siblingIds) ids.delete(id);
        return { query: searchQuery, ids };
      });
    } else {
      setCollapsedNotebookIds((current) => {
        const next = new Set(current);
        for (const id of siblingIds) next.delete(id);
        return next;
      });
    }
  }, [notebooks, searchActive, searchQuery]);
  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden" data-notebook-sidebar-collapsed={collapsed ? "true" : "false"}>
      <div
        className={cn(
          "edgeever-workspace-sidebar-expanded flex min-h-0 flex-1 flex-col",
          collapsed && "edgeever-workspace-sidebar-expanded--collapsed",
        )}
        inert={collapsed}
        aria-hidden={collapsed}
      >
      <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-[calc(4rem+env(safe-area-inset-top))] shrink-0 items-end justify-between border-b border-slate-200 px-4 pb-3 pt-[env(safe-area-inset-top)] lg:hidden">
        <div>
          <div className="text-base font-semibold tracking-normal">{t("notebookPane.notebooks")}</div>
          <div className="text-xs text-slate-500">{user?.username ?? t("notebookPane.workspaceFallback")}</div>
        </div>
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" title={t("notebookPane.backToList")} aria-label={t("notebookPane.backToList")} onClick={onBackToList}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" title={t("notebookPane.newNotebook")} aria-label={t("notebookPane.newNotebook")} onClick={handleCreateRootNotebook}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>
      </header>

      <div className="hidden shrink-0 items-center justify-between gap-2 px-3.5 pt-3 pb-1 lg:flex">
        <div className="flex min-w-0 items-center gap-2.5">
          <BrandLogo size={24} className="rounded-lg shadow-[0_2px_6px_rgb(var(--brand-green-rgb)/0.25)]" />
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold tracking-tight text-slate-900">EdgeEver</div>
            <div className="truncate text-[10.5px] font-medium leading-tight text-slate-500">
              {user?.displayName || user?.username || t("notebookPane.workspaceFallback")}
            </div>
          </div>
        </div>
        <span
          aria-hidden="true"
          className={cn(
            "h-2 w-2 shrink-0 rounded-full transition-colors duration-200",
            !isOnline
              ? "bg-slate-400"
              : syncSummary.conflict > 0
                ? "bg-amber-500 shadow-[0_0_6px_rgb(var(--amber-500-rgb)/0.45)]"
                : isSyncingQueuedChanges || syncSummary.syncing > 0
                  ? "animate-pulse bg-emerald-500"
                  : "bg-emerald-500/80"
          )}
        />
      </div>

      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        <nav className="edgeever-nav-tray mx-3 mt-2 mb-1.5 grid shrink-0 grid-cols-2 gap-1 rounded-xl p-1 sm:grid-cols-3 lg:grid-cols-5" aria-label={t("notebookPane.secondaryEntries")}>
          <SidebarShortcutButton icon={<Tag className="h-4 w-4" />} label={t("mobileSheets.tags")} onClick={onOpenTags} />
          <SidebarShortcutButton icon={<Paperclip className="h-4 w-4" />} label={t("mobileSheets.assets")} onClick={onOpenAssets} />
          {showTemplateEntry && <SidebarShortcutButton icon={<LayoutTemplate className="h-4 w-4" />} label={t("nav.templates")} onClick={onOpenTemplates} />}
          <PluginToolbarMenu
            host={pluginHost}
            onManage={onOpenPluginManager}
            align="start"
            className="h-7.5 w-full rounded-lg px-0 text-slate-600 transition-[background-color,color,box-shadow,transform] duration-150 hover:bg-card/90 hover:text-slate-950 hover:shadow-xs active:scale-[0.94]"
          />
          <SidebarTrashShortcut active={view === "trash"} onOpenTrash={onOpenTrash} onEmptyTrash={onEmptyTrash} />
        </nav>
      </TooltipProvider>

      {window.edgeeverDesktop?.isAvailable && (
        <div className="px-3 pt-1">
          <SyncStatusBar
            summary={syncSummary}
            isOnline={isOnline}
            isSyncing={isSyncingQueuedChanges}
            onSyncNow={onSyncQueuedChanges}
            onDiscardConflicts={onDiscardConflicts}
            notebooks={notebooks}
          />
        </div>
      )}

      <div className="hidden shrink-0 px-3 pb-1.5 pt-1 lg:block">
        <div className="edgeever-create-memo-split flex overflow-hidden rounded-xl border border-slate-200/90 bg-card shadow-[0_4px_12px_rgba(15,23,42,0.05)] transition-shadow duration-200 hover:shadow-[0_6px_16px_rgba(15,23,42,0.08)]">
          <button
            className="group flex h-10 max-w-[calc(100%-2.25rem)] shrink-0 items-center gap-2 px-2 text-left transition-colors duration-150 hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            type="button"
            aria-label={t("notebookPane.newMemo")}
            onClick={() => onCreateMemo()}
            disabled={!canCreateMemo || isCreatingMemo}
          >
            <span className="edgeever-create-memo-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white shadow-[0_4px_10px_rgb(var(--brand-green-rgb)/0.22)] transition-transform duration-150 group-hover:scale-[1.03] group-focus-visible:ring-2 group-focus-visible:ring-slate-900/20 group-focus-visible:ring-offset-2">
              <Plus className="h-4 w-4" />
            </span>
            <span className="whitespace-nowrap text-xs font-semibold text-slate-950">{t("notebookPane.newMemo")}</span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className="group relative flex h-10 min-w-9 flex-1 items-center justify-center gap-0.5 px-1.5 text-xs font-medium text-slate-600 transition-colors before:absolute before:inset-y-2 before:left-0 before:w-px before:bg-[var(--workspace-divider)] hover:bg-workspace-hover hover:text-slate-950 focus-visible:bg-workspace-hover focus-visible:text-slate-950 focus-visible:outline-none data-[state=open]:bg-workspace-selection data-[state=open]:text-slate-950 disabled:cursor-not-allowed disabled:opacity-50"
                type="button"
                aria-label={t("diagram.createType")}
                disabled={!canCreateMemo || isCreatingMemo}
              >
                <span className="edgeever-create-memo-split__more-label min-w-0 truncate">{t("diagram.moreTypes")}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-data-[state=open]:rotate-180" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={8} className="w-60">
              <CreateMemoTypeItems
                onCreateMemo={onCreateMemo}
                onOpenTemplates={showTemplateEntry ? onOpenTemplates : undefined}
                onOpenImport={onOpenImport}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="shrink-0 px-3 pb-2 pt-1">
        <nav className="mb-1 space-y-1" aria-label={t("notebookPane.entries")}>
          <SidebarNavButton
            active={view === "notebook" && selectedNotebookId === null && selectedTag === null}
            icon={<LayoutList className="h-4 w-4" />}
            label={t("notebookPane.allMemos")}
            onClick={onBackToList}
          />
          {(demoMode || (import.meta.env.DEV && typeof __EDGEEVER_DEVELOPMENT_PROFILE__ !== "undefined" && __EDGEEVER_DEVELOPMENT_PROFILE__ === "local")) && onResetDemo && (
            <SidebarNavButton
              tone="warning"
              icon={<RotateCcw className={cn("h-4 w-4 text-amber-600", isResettingDemo && "animate-spin")} />}
              label={isResettingDemo ? t("demo.resetting") : t("demo.resetButton")}
              onClick={onResetDemo}
            />
          )}
        </nav>
        <div className="relative mt-1.5" role="search">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <Input
            ref={searchInputRef}
            value={notebookSearch}
            onChange={(event) => setNotebookSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setNotebookSearch("");
              }
            }}
            placeholder={`${t("mobileNotebookPicker.searchPlaceholder")} / ${t("notebookPane.wikis")}`}
            aria-label={`${t("mobileNotebookPicker.searchPlaceholder")} / ${t("notebookPane.wikis")}`}
            className="h-8 rounded-lg bg-card/60 pl-8 pr-8 text-xs"
          />
          {notebookSearch && (
            <TooltipProvider delayDuration={350}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button type="button" className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-md text-slate-500 hover:bg-workspace-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400" aria-label={t("mobileNotebookPicker.clearSearch")} onClick={() => {
                    setNotebookSearch("");
                    searchInputRef.current?.focus();
                  }}>
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t("mobileNotebookPicker.clearSearch")}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 pb-4" data-notebook-sections>
        <section
          className={cn("flex min-h-0 flex-col", notebooksCollapsed ? "shrink-0" : "flex-1")}
          data-notebook-section
        >
        <div className="group mb-1.5 flex shrink-0 items-center justify-between gap-2">
          <SidebarSectionLabel
            icon={<NotebookIcon className="h-3.5 w-3.5" />}
            label={t("notebookPane.notebooks")}
            collapsed={notebooksCollapsed}
            collapsible={!searchActive && !isLoading && tree.length > 0}
            onToggle={handleToggleNotebookSection}
            toggleLabel={t(notebookSectionCollapsed ? "notebookPane.expandNotebooks" : "notebookPane.collapseNotebooks")}
          />
          <div className="flex items-center gap-0.5 opacity-100 transition-opacity duration-200 lg:opacity-60 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100">
            <TooltipProvider delayDuration={0} skipDelayDuration={0}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    className="flex h-6 w-6 items-center justify-center rounded-md text-slate-500 transition-[background-color,color,transform] duration-150 hover:bg-card/85 hover:text-slate-900 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
                    type="button"
                    aria-label={t("notebookPane.newNotebook")}
                    onClick={handleCreateRootNotebook}
                  >
                    <BookPlus className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{t("notebookPane.newNotebook")}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <DropdownMenu>
              <TooltipProvider delayDuration={0} skipDelayDuration={0}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <button
                        className="flex h-6 w-6 items-center justify-center rounded-md text-slate-500 transition-[background-color,color,transform] duration-150 hover:bg-card/85 hover:text-slate-900 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
                        type="button"
                        aria-label={t("notebookPane.sortTitle", { label: activeNotebookSortLabel })}
                      >
                        <ArrowDownWideNarrow className="h-3.5 w-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {t("notebookPane.sortTitle", { label: activeNotebookSortLabel })}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <DropdownMenuContent align="end" className="w-36">
                {notebookSortOptions.map((option) => (
                  <DropdownMenuCheckboxItem
                    key={option.value}
                    checked={notebookSortMode === option.value}
                    onSelect={() => setNotebookSortMode(option.value)}
                  >
                    {option.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {notebooksCollapsed ? null : isLoading ? (
          <div
            ref={notebookScrollRef}
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
            data-notebook-section-scroll
            onDragEnd={stopNotebookDragAutoScroll}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                stopNotebookDragAutoScroll();
              }
            }}
            onDragOver={handleNotebookScrollDragOver}
            onDrop={stopNotebookDragAutoScroll}
          >
            <div className="mb-4 space-y-2 px-1 py-2" aria-label={t("notebookPane.loading")}>
              {[0, 1, 2, 3].map((item) => (
                <div key={item} className="flex h-8 items-center gap-2.5 rounded-lg px-2">
                  <span className="edgeever-skeleton-shimmer h-4 w-4 shrink-0 rounded-md" />
                  <span
                    className="edgeever-skeleton-shimmer h-3 rounded-full"
                    style={{ width: `${56 + ((item * 19) % 30)}%` }}
                  />
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div
            ref={notebookScrollRef}
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
            data-notebook-section-scroll
            onDragEnd={stopNotebookDragAutoScroll}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                stopNotebookDragAutoScroll();
              }
            }}
            onDragOver={handleNotebookScrollDragOver}
            onDrop={stopNotebookDragAutoScroll}
          >
          <TooltipProvider delayDuration={350} skipDelayDuration={100}>
                <NotebookVirtualTree
                  nodes={filteredTree}
                  scrollRef={notebookScrollRef}
                  lastPointerSelectedIdRef={lastPointerSelectedIdRef}
                  selectedNotebookId={selectedNotebookId}
                  onSelect={handleSelectNotebook}
                  onCreateNotebook={onCreateNotebook}
                  onCopyNotebookId={handleCopyNotebookId}
                  onRenameNotebook={onRenameNotebook}
                  onImportMarkdown={onImportMarkdown}
                  onEditNotebookAppearance={onEditNotebookAppearance}
                  onDeleteNotebook={onDeleteNotebook}
                  onMoveNotebook={handleMoveNotebook}
                  onMoveMemos={onMoveMemos}
                  onDragScroll={handleNotebookScrollDragOver}
                  collapsedNotebookIds={visibleCollapsedIds}
                  onOpenChange={handleNotebookOpenChange}
                  onExpandSiblings={handleExpandNotebookSiblings}
                  sharedNotebookIds={sharedNotebookIds}
                  showDescendantNotes={showDescendantNotes}
                />
          </TooltipProvider>
          </div>
        )}
        </section>

        <div className="my-2.5 h-px shrink-0 bg-[var(--workspace-divider)]/75" />

        <section
          className={cn("flex min-h-0 flex-col", wikisCollapsed ? "shrink-0" : "flex-1")}
          data-wiki-section
        >
        <div className="group mb-1.5 flex shrink-0 items-center justify-between gap-2" data-wiki-section-header>
          <SidebarSectionLabel
            icon={<BookOpen className="h-3.5 w-3.5" />}
            label={t("notebookPane.wikis")}
            collapsed={wikisCollapsed}
            collapsible={!searchActive && !isLoading && wikiTree.length > 0}
            onToggle={handleToggleWikiSection}
            toggleLabel={t(wikiSectionCollapsed ? "notebookPane.expandWikis" : "notebookPane.collapseWikis")}
          />
          <div className="flex items-center gap-0.5 opacity-100 transition-opacity duration-200 lg:opacity-60 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100">
            <TooltipProvider delayDuration={0} skipDelayDuration={0}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    className="flex h-6 w-6 items-center justify-center rounded-md text-slate-500 transition-[background-color,color,transform] duration-150 hover:bg-card/85 hover:text-slate-900 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
                    type="button"
                    aria-label={t("notebookPane.newWiki")}
                    onClick={handleCreateRootWiki}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{t("notebookPane.newWiki")}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>

        {wikisCollapsed ? null : isLoading ? null : filteredWikiTree.length === 0 ? (
          <div className="mb-4 shrink-0 px-2 py-1 text-[11px] text-slate-400">
            {searchActive ? null : t("notebookPane.wikiEmpty")}
          </div>
        ) : (
          <div
            ref={wikiScrollRef}
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
            data-notebook-section-scroll
            onDragEnd={stopNotebookDragAutoScroll}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                stopNotebookDragAutoScroll();
              }
            }}
            onDragOver={handleNotebookScrollDragOver}
            onDrop={stopNotebookDragAutoScroll}
          >
          <TooltipProvider delayDuration={350} skipDelayDuration={100}>
                <NotebookVirtualTree
                  wiki
                  nodes={filteredWikiTree}
                  scrollRef={wikiScrollRef}
                  lastPointerSelectedIdRef={lastPointerSelectedIdRef}
                  selectedNotebookId={selectedNotebookId}
                  onSelect={handleSelectNotebook}
                  onCreateNotebook={onCreateNotebook}
                  onCopyNotebookId={handleCopyNotebookId}
                  onRenameNotebook={onRenameNotebook}
                  onImportMarkdown={onImportMarkdown}
                  onEditNotebookAppearance={onEditNotebookAppearance}
                  onDeleteNotebook={onDeleteNotebook}
                  onMoveNotebook={handleMoveNotebook}
                  onMoveMemos={onMoveMemos}
                  onDragScroll={handleNotebookScrollDragOver}
                  collapsedNotebookIds={visibleCollapsedIds}
                  onOpenChange={handleNotebookOpenChange}
                  onExpandSiblings={handleExpandNotebookSiblings}
                  sharedNotebookIds={sharedNotebookIds}
                  showDescendantNotes={showDescendantNotes}
                />
          </TooltipProvider>
          </div>
        )}
        </section>
        {searchActive && !isLoading && filteredTree.length === 0 && filteredWikiTree.length === 0 && (
          <p role="status" className="shrink-0 px-2 py-4 text-xs text-slate-500 break-words">
            {t("mobileNotebookPicker.noSearchResult", { query: searchQuery })}
          </p>
        )}
        <SummaryAnalysisSection
          repository={repository}
          active={view === "notebook" && selectedTag === SUMMARY_ANALYSIS_TAG}
          selectedMemoId={selectedMemoId}
          search={searchQuery}
          onSelect={onSelectSummaryAnalysis}
        />

      </div>
      </div>
      </div>

      {collapsed && onToggleCollapsed ? (
        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
          <div
            className="edgeever-sidebar-rail-enter flex min-h-0 flex-1 flex-col items-center px-1.5 pt-3.5"
            data-notebook-sidebar-rail
          >
            <BrandLogo size={26} className="mb-3 rounded-lg shadow-[0_2px_6px_rgb(var(--brand-green-rgb)/0.25)]" />
            <div className="flex shrink-0 flex-col items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="edgeever-create-memo-icon flex h-8 w-8 items-center justify-center rounded-full text-white shadow-[0_3px_8px_rgb(var(--brand-green-rgb)/0.24)] transition-transform duration-150 hover:scale-[1.04] active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={t("notebookPane.newMemo")}
                    onClick={() => onCreateMemo()}
                    disabled={!canCreateMemo || isCreatingMemo}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">{t("notebookPane.newMemo")}</TooltipContent>
              </Tooltip>
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-[background-color,color,transform] duration-150 hover:bg-card/85 hover:text-slate-900 active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={t("diagram.createType")}
                        disabled={!canCreateMemo || isCreatingMemo}
                      >
                        <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="right">{t("diagram.createType")}</TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="start" side="right" sideOffset={8} className="w-60">
                  <CreateMemoTypeItems
                    onCreateMemo={onCreateMemo}
                    onOpenTemplates={showTemplateEntry ? onOpenTemplates : undefined}
                    onOpenImport={onOpenImport}
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <div className="my-2.5 h-px w-5 bg-[var(--workspace-divider)]" />

            <nav className="flex min-h-0 flex-1 flex-col items-center gap-1" aria-label={t("notebookPane.entries")}>
              <SidebarRailButton
                active={view === "notebook" && selectedNotebookId === null && selectedTag === null}
                icon={<LayoutList className="h-4 w-4" />}
                label={t("notebookPane.allMemos")}
                onClick={onBackToList}
              />
              <SidebarRailButton
                active={view === "notebook" && selectedNotebookId !== null && notebookSectionItems.some((item) => item.id === selectedNotebookId)}
                icon={<NotebookIcon className="h-4 w-4" />}
                label={t("notebookPane.notebooks")}
                onClick={onToggleCollapsed}
              />
              <SidebarRailButton
                active={view === "notebook" && selectedNotebookId !== null && wikiSectionItems.some((item) => item.id === selectedNotebookId)}
                icon={<BookOpen className="h-4 w-4" />}
                label={t("notebookPane.wikis")}
                onClick={onToggleCollapsed}
              />
              <SidebarRailButton
                active={view === "notebook" && selectedTag === SUMMARY_ANALYSIS_TAG}
                icon={<BookOpenCheck className="h-4 w-4" />}
                label={t("summaryAnalysis.title")}
                onClick={() => onSelectSummaryAnalysis()}
              />
              <div className="my-1 h-px w-5 bg-[var(--workspace-divider)]/80" />
              <SidebarRailButton icon={<Tag className="h-4 w-4" />} label={t("mobileSheets.tags")} onClick={onOpenTags} />
              <SidebarRailButton icon={<Paperclip className="h-4 w-4" />} label={t("mobileSheets.assets")} onClick={onOpenAssets} />
              {showTemplateEntry ? (
                <SidebarRailButton icon={<LayoutTemplate className="h-4 w-4" />} label={t("nav.templates")} onClick={onOpenTemplates} />
              ) : null}
              <PluginToolbarMenu
                host={pluginHost}
                onManage={onOpenPluginManager}
                align="start"
                side="right"
                tooltipSide="right"
                className="h-9 w-9 text-slate-600"
              />
              <div className="mt-auto flex flex-col items-center gap-1 border-t border-[var(--workspace-divider)] pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2">
                <SidebarRailButton
                  active={view === "trash"}
                  icon={<Trash2 className="h-4 w-4" />}
                  label={t("notebookPane.trash")}
                  onClick={onOpenTrash}
                />
                <SidebarRailButton
                  icon={<CircleUserRound className="h-4 w-4" />}
                  label={t("notebookPane.profile")}
                  notice={deployedUpdateUnseen}
                  onClick={onOpenSettings}
                />
                <SidebarCollapseButton collapsed onToggle={onToggleCollapsed} className="h-9 w-9" tooltipSide="right" shortcutLabel={collapseShortcutLabel} />
              </div>
            </nav>
          </div>
        </TooltipProvider>
      ) : (
      <footer className="edgeever-workspace-sidebar-footer edgeever-sidebar-footer-enter border-t border-[var(--workspace-divider)] px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2">
        <div className="space-y-1">
          {!window.edgeeverDesktop?.isAvailable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="flex h-8.5 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-xs font-medium leading-5 text-slate-700 transition-colors duration-200 hover:bg-workspace-hover hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 data-[state=open]:bg-workspace-hover data-[state=open]:text-slate-950"
                  type="button"
                  aria-label={t("pwa.sidebarDownloadsTitle") || "下载 EdgeEver 客户端与浏览器插件"}
                >
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center text-slate-500">
                    <Download className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{t("pwa.clientsAndExtensions")}</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="start"
                sideOffset={6}
                className="w-64 rounded-xl border border-slate-200 bg-card p-1.5 shadow-xl"
              >
                <ClientDownloadLinks />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <div className="flex items-center gap-1">
            <button
              onClick={onOpenSettings}
              className="group flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 text-left text-xs font-medium leading-5 text-slate-700 transition-[background-color,color,box-shadow,transform] duration-150 hover:bg-card/85 hover:text-slate-950 hover:shadow-xs active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
              type="button"
              aria-label={t("notebookPane.profile")}
            >
              <span className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--workspace-divider)] bg-card text-[11px] font-semibold text-slate-700 shadow-2xs transition-colors group-hover:border-emerald-500/40">
                {(user?.displayName || user?.username)?.slice(0, 1).toUpperCase() || <CircleUserRound className="h-3.5 w-3.5 text-slate-500" />}
                {deployedUpdateUnseen ? <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-[var(--workspace-sidebar)]" /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{t("notebookPane.profile")}</span>
            </button>
            <DesktopUpdateNotice />
            {onToggleCollapsed ? (
              <SidebarCollapseButton collapsed={collapsed} onToggle={onToggleCollapsed} className="hidden lg:inline-flex" shortcutLabel={collapseShortcutLabel} />
            ) : null}
          </div>
        </div>
      </footer>
      )}
      {idCopyNotice && (
        <ClipboardCopyNotice status={idCopyNotice.status}>
          {t(idCopyNotice.status === "copied" ? "notebookTree.idCopied" : "notebookTree.idCopyFailed", { id: idCopyNotice.id })}
        </ClipboardCopyNotice>
      )}
    </div>
  );
};
