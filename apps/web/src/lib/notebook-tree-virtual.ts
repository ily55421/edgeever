import type { NotebookNode } from "./utils";

export type NotebookTreeRow = {
  node: NotebookNode;
  depth: number;
  inheritedPublic: boolean;
};

// 只展开可见分支；保留原节点的完整计数、子节点和分享继承信息。
export const flattenVisibleNotebookTree = (
  nodes: readonly NotebookNode[],
  collapsedIds: ReadonlySet<string>,
  sharedIds: ReadonlySet<string> = new Set(),
): NotebookTreeRow[] => {
  const rows: NotebookTreeRow[] = [];
  const stack = nodes.map((node) => ({ node, depth: 0, inheritedPublic: false })).reverse();
  while (stack.length > 0) {
    const row = stack.pop()!;
    rows.push(row);
    if (collapsedIds.has(row.node.id)) continue;
    const inheritedPublic = row.inheritedPublic || sharedIds.has(row.node.id);
    for (let index = row.node.children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: row.node.children[index], depth: row.depth + 1, inheritedPublic });
    }
  }
  return rows;
};

export type NotebookFocusDirection = "next" | "previous" | "first" | "last";

export const getNotebookFocusIndex = (index: number, count: number, direction: NotebookFocusDirection) => {
  if (index < 0 || count === 0) return -1;
  if (direction === "first") return 0;
  if (direction === "last") return count - 1;
  return Math.max(0, Math.min(count - 1, index + (direction === "next" ? 1 : -1)));
};
