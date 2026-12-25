// 固定标签复用现有笔记同步，不改变笔记的课程归属。
export const SUMMARY_ANALYSIS_TAG = "summary-analysis";

export const isSummaryAnalysis = (tags: readonly string[]) => tags.includes(SUMMARY_ANALYSIS_TAG);

export const setSummaryAnalysisLinked = (tags: readonly string[], linked: boolean): string[] => {
  const next = tags.filter((tag) => tag !== SUMMARY_ANALYSIS_TAG);
  return linked ? [...next, SUMMARY_ANALYSIS_TAG] : next;
};
