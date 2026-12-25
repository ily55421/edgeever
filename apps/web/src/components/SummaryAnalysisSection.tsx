import { useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { BookOpenCheck, ChevronDown, ChevronRight, FileText, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getMemoDisplayTitle } from "@edgeever/shared";
import type { EdgeEverRepository } from "@/lib/repository";
import { getDesktopQueryNetworkMode } from "@/lib/network-status";
import { SUMMARY_ANALYSIS_TAG } from "@/lib/summary-analysis";
import { cn } from "@/lib/utils";
import { ButtonTooltip } from "@/components/ui/button-tooltip";

export const SummaryAnalysisSection = ({ repository, active, selectedMemoId, search, onSelect }: {
  repository: EdgeEverRepository;
  active: boolean;
  selectedMemoId: string | null;
  search: string;
  onSelect: (memoId?: string) => void;
}) => {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const open = expanded || Boolean(search);
  useEffect(() => { if (active) setExpanded(true); }, [active]);
  const query = useInfiniteQuery({
    queryKey: ["memos", "summary-analysis-sidebar", search],
    networkMode: getDesktopQueryNetworkMode(),
    enabled: open,
    queryFn: ({ pageParam }) => repository.listMemos({
      tag: SUMMARY_ANALYSIS_TAG,
      q: search,
      trash: false,
      sort: "updated-desc",
      filter: "all",
      limit: 50,
      includeTotal: false,
      cursor: pageParam,
      offset: pageParam ? Number(pageParam) : 0,
    }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const memos = [...new Map((query.data?.pages ?? []).flatMap((page) => page.memos).map((memo) => [memo.id, memo])).values()];

  return (
    <section className={cn("mt-2.5 flex min-h-0 flex-col border-t border-[var(--workspace-divider)]/75 pt-2.5", open ? "flex-1" : "shrink-0")} aria-label={t("summaryAnalysis.title")} data-summary-analysis-section>
      <div className={cn("flex shrink-0 items-center rounded-lg", active && "edgeever-workspace-selection")}>
        <button type="button" className="flex h-8 min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs font-medium text-slate-700 hover:bg-workspace-hover rounded-lg" aria-current={active ? "page" : undefined} onClick={() => { setExpanded(true); onSelect(); }}>
          <BookOpenCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t("summaryAnalysis.title")}</span>
        </button>
        <ButtonTooltip title={t(open ? "summaryAnalysis.collapse" : "summaryAnalysis.expand")}>
          <button type="button" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-workspace-hover" aria-label={t(open ? "summaryAnalysis.collapse" : "summaryAnalysis.expand")} aria-expanded={open} disabled={Boolean(search)} onClick={() => setExpanded((value) => !value)}>
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
        </ButtonTooltip>
      </div>
      {open && (
        <div className="mt-1 min-h-0 flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden pl-3">
          {query.isPending ? <p role="status" className="px-2 py-2 text-xs text-slate-500">{t("common.loading")}</p> : null}
          {memos.map((memo) => (
            <ButtonTooltip key={memo.id} title={getMemoDisplayTitle(memo.title, t("common.untitledMemo"))}>
              <button type="button" className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-slate-600 hover:bg-workspace-hover", active && selectedMemoId === memo.id && "edgeever-workspace-selection text-slate-950")} aria-current={active && selectedMemoId === memo.id ? "page" : undefined} onClick={() => onSelect(memo.id)}>
                <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{getMemoDisplayTitle(memo.title, t("common.untitledMemo"))}</span>
              </button>
            </ButtonTooltip>
          ))}
          {!query.isPending && !query.isError && memos.length === 0 ? <p role="status" className="px-2 py-2 text-[11px] leading-relaxed text-slate-400">{t(search ? "summaryAnalysis.noResults" : "summaryAnalysis.empty")}</p> : null}
          {query.isError ? <button type="button" className="px-2 py-2 text-xs text-rose-600" onClick={() => void query.refetch()}>{t("summaryAnalysis.retry")}</button> : null}
          {query.hasNextPage ? <button type="button" className="flex items-center gap-2 px-2 py-2 text-xs text-slate-500" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}{t("summaryAnalysis.loadMore")}</button> : null}
        </div>
      )}
    </section>
  );
};
