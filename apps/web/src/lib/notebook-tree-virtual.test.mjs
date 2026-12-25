import { describe, expect, test } from "bun:test";
import { buildNotebookTree } from "./utils.ts";
import { filterNotebookTree } from "./app-helpers.ts";
import { flattenVisibleNotebookTree, getNotebookFocusIndex } from "./notebook-tree-virtual.ts";

const notebook = (id, parentId = null, name = id) => ({
  id, parentId, name, slug: id, sortOrder: 0, memoCount: 2,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", lastMemoUpdatedAt: null,
});

describe("虚拟目录的可见行", () => {
  test("折叠后不遍历子项，保持计数和分享继承", () => {
    const tree = buildNotebookTree([notebook("root"), notebook("child", "root"), notebook("leaf", "child"), notebook("other")]);
    const rows = flattenVisibleNotebookTree(tree, new Set(["child"]), new Set(["root"]));
    expect(rows.map(({ node, depth, inheritedPublic }) => [node.id, depth, inheritedPublic])).toEqual([
      ["other", 0, false], ["root", 0, false], ["child", 1, true],
    ]);
    expect(rows[1].node.memoCount).toBe(6);
    expect(rows[2].node.directMemoCount).toBe(2);
    expect(rows[2].node.children[0].id).toBe("leaf");
    expect(flattenVisibleNotebookTree(tree, new Set(["root"])).map(({ node }) => node.id)).toEqual(["other", "root"]);
  });

  test("搜索保留祖先、匹配子树和原始计数，不改动折叠偏好", () => {
    const tree = buildNotebookTree([notebook("root", null, "课程"), notebook("child", "root", "MySQL"), notebook("leaf", "child", "索引"), notebook("other", "root", "网络")]);
    const collapsed = new Set(["root"]);
    const filtered = filterNotebookTree(tree, " mysql ");
    expect(flattenVisibleNotebookTree(filtered, new Set()).map(({ node }) => node.id)).toEqual(["root", "child", "leaf"]);
    expect(filtered[0].memoCount).toBe(8);
    expect(collapsed.has("root")).toBe(true);
    expect(filterNotebookTree(tree, " ")).toBe(tree);
    expect(filterNotebookTree(tree, "没有结果")).toEqual([]);
    expect(flattenVisibleNotebookTree(tree, collapsed).length).toBe(1);
  });

  test("万级目录只展开可见分支，深层可见树不依赖递归调用栈", () => {
    const notebooks = Array.from({ length: 1000 }, (_, index) => [notebook(`root-${index}`), ...Array.from({ length: 10 }, (_, child) => notebook(`child-${index}-${child}`, `root-${index}`))]).flat();
    const tree = buildNotebookTree(notebooks);
    expect(flattenVisibleNotebookTree(tree, new Set(tree.map((node) => node.id))).length).toBe(1000);
    expect(flattenVisibleNotebookTree(tree, new Set()).length).toBe(11000);
    let node = { ...notebook("leaf"), directMemoCount: 2, children: [] };
    for (let index = 0; index < 10000; index += 1) node = { ...notebook(`deep-${index}`), directMemoCount: 2, children: [node] };
    expect(flattenVisibleNotebookTree([node], new Set()).length).toBe(10001);
  });

  test("键盘导航按完整可见列表定位，包含视口外末尾和边界", () => {
    expect(getNotebookFocusIndex(0, 10000, "last")).toBe(9999);
    expect(getNotebookFocusIndex(9999, 10000, "first")).toBe(0);
    expect(getNotebookFocusIndex(20, 10000, "next")).toBe(21);
    expect(getNotebookFocusIndex(0, 10000, "previous")).toBe(0);
    expect(getNotebookFocusIndex(9999, 10000, "next")).toBe(9999);
    expect(getNotebookFocusIndex(-1, 0, "first")).toBe(-1);
  });
});
