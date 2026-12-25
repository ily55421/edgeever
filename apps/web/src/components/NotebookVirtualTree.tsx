import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ComponentProps, type RefObject } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { NotebookTreeItem } from "./NotebookTreeItem";
import { flattenVisibleNotebookTree, getNotebookFocusIndex, type NotebookFocusDirection } from "@/lib/notebook-tree-virtual";
import type { NotebookNode } from "@/lib/utils";

type Props = Omit<ComponentProps<typeof NotebookTreeItem>, "node" | "depth" | "inheritedPublic" | "onNavigate"> & {
  nodes: NotebookNode[];
  scrollRef: RefObject<HTMLDivElement | null>;
  lastPointerSelectedIdRef: RefObject<string | null>;
  wiki?: boolean;
};

const NOTEBOOK_ROW_HEIGHT = 36;

export const NotebookVirtualTree = memo(function NotebookVirtualTree({
  nodes,
  scrollRef,
  lastPointerSelectedIdRef,
  wiki = false,
  ...itemProps
}: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const [, forceRender] = useReducer((value: number) => value + 1, 0);
  const rows = useMemo(
    () => flattenVisibleNotebookTree(nodes, itemProps.collapsedNotebookIds, itemProps.sharedNotebookIds),
    [nodes, itemProps.collapsedNotebookIds, itemProps.sharedNotebookIds],
  );
  const rowIndexById = useMemo(() => new Map(rows.map((row, index) => [row.node.id, index])), [rows]);
  const getItemKey = useCallback((index: number) => rows[index].node.id, [rows]);
  const activeIndex = activeId ? rowIndexById.get(activeId) : undefined;
  const rangeExtractor = useCallback((range: Parameters<typeof defaultRangeExtractor>[0]) => {
    const indexes = defaultRangeExtractor(range);
    // 菜单、拖拽或键盘焦点所在行在滚出视口时仍保持挂载。
    if (activeIndex !== undefined && !indexes.includes(activeIndex)) indexes.push(activeIndex);
    return indexes.sort((first, second) => first - second);
  }, [activeIndex]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => NOTEBOOK_ROW_HEIGHT,
    getItemKey,
    overscan: 6,
    scrollMargin,
    rangeExtractor,
  });
  const updateScrollMargin = useCallback(() => {
    const root = rootRef.current;
    const scroll = scrollRef.current;
    if (root && scroll) {
      setScrollMargin(root.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop);
    }
  }, [scrollRef]);
  // 分区展开、筛选或侧栏尺寸变化都会影响当前列表在滚动容器中的起始偏移。
  useLayoutEffect(updateScrollMargin, [rows, updateScrollMargin]);
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    // 分区展开时滚动容器与虚拟树同批挂载，子组件布局 effect 可能早于父级 ref 赋值；
    // 虚拟化器挂载时未绑定滚动元素的情况下，这里补一次重渲染。
    if (!virtualizer.scrollElement) forceRender();
    const resizeObserver = new ResizeObserver(updateScrollMargin);
    const observeChildren = () => {
      resizeObserver.disconnect();
      resizeObserver.observe(scroll);
      for (const child of scroll.children) resizeObserver.observe(child);
      updateScrollMargin();
    };
    const mutationObserver = new MutationObserver(observeChildren);
    mutationObserver.observe(scroll, { childList: true });
    observeChildren();
    return () => {
      mutationObserver.disconnect();
      resizeObserver.disconnect();
    };
  }, [scrollRef, updateScrollMargin, virtualizer]);

  const scrollToRow = useCallback((index: number) => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const start = scrollMargin + index * NOTEBOOK_ROW_HEIGHT;
    const end = start + NOTEBOOK_ROW_HEIGHT;
    // 按本行位置定位，避免把其他分区的高度算入目标滚动位置。
    if (start < scroll.scrollTop) {
      virtualizer.scrollToOffset(start);
    } else if (end > scroll.scrollTop + scroll.clientHeight) {
      virtualizer.scrollToOffset(end - scroll.clientHeight);
    }
  }, [scrollMargin, scrollRef, virtualizer]);

  const onNavigate = useCallback((id: string, direction: NotebookFocusDirection) => {
    const index = getNotebookFocusIndex(rowIndexById.get(id) ?? -1, rows.length, direction);
    if (index < 0) return;
    const nextId = rows[index].node.id;
    setActiveId(nextId);
    setPendingFocusId(nextId);
    scrollToRow(index);
  }, [rowIndexById, rows, scrollToRow]);

  useLayoutEffect(() => {
    if (!pendingFocusId) return;
    const button = rootRef.current?.querySelector<HTMLButtonElement>(
      `[data-notebook-id="${CSS.escape(pendingFocusId)}"] [data-notebook-tree-button]`,
    );
    if (button) {
      button.focus({ preventScroll: true });
      setPendingFocusId(null);
    }
  });

  useEffect(() => {
    const id = itemProps.selectedNotebookId;
    if (!id) return;
    const index = rowIndexById.get(id);
    if (index === undefined) return;
    if (lastPointerSelectedIdRef.current === id) {
      lastPointerSelectedIdRef.current = null;
      return;
    }
    scrollToRow(index);
  }, [itemProps.selectedNotebookId, lastPointerSelectedIdRef, rowIndexById, scrollToRow]);

  const captureActiveRow = (event: React.SyntheticEvent<HTMLDivElement>) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-notebook-id]")?.dataset.notebookId;
    if (id) setActiveId(id);
  };

  return (
    <div
      ref={rootRef}
      className="relative mb-4"
      data-notebook-tree
      data-wiki-tree={wiki || undefined}
      data-visible-notebook-count={rows.length}
      style={{ height: virtualizer.getTotalSize() }}
      onFocusCapture={captureActiveRow}
      onPointerDownCapture={captureActiveRow}
      onContextMenuCapture={captureActiveRow}
    >
      {virtualizer.getVirtualItems().map((item) => {
        const row = rows[item.index];
        return (
          <div
            key={item.key}
            className="absolute left-0 top-0 w-full pb-0.5 focus-within:z-20"
            style={{ transform: `translateY(${item.start - scrollMargin}px)`, zIndex: row.node.id === activeId ? 10 : undefined }}
          >
            <NotebookTreeItem {...itemProps} {...row} onNavigate={onNavigate} />
          </div>
        );
      })}
    </div>
  );
});
