import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./NotebookPane.tsx", import.meta.url), "utf8");

test("keeps proactive AI out of primary navigation", () => {
  const primaryNav = source.split('aria-label={t("notebookPane.entries")}>')[1]?.split("</nav>")[0];
  expect(primaryNav).toContain('label={t("notebookPane.allMemos")}');
  expect(primaryNav).toContain('__EDGEEVER_DEVELOPMENT_PROFILE__ === "local"');
  expect(primaryNav).toContain('t("demo.resetButton")');
  expect(primaryNav).not.toContain('label={t("companion.navTitle")}');
  expect(primaryNav).not.toContain("onClick={onOpenCompanion}");
});

test("keeps the desktop create-note control compact with one neutral outline", () => {
  const css = readFileSync(new URL("../styles/globals.css", import.meta.url), "utf8");

  expect(source).toContain('rounded-xl border border-slate-200/90');
  expect(source).toContain('className="group flex h-10 max-w-[calc(100%-2.25rem)]');
  expect(source).toContain('className="group relative flex h-10 min-w-9 flex-1');
  expect(source).toContain('before:inset-y-2');
  expect(source).toContain('data-[state=open]:bg-workspace-selection data-[state=open]:text-slate-950');
  expect(source).toContain('t("diagram.moreTypes")');
  expect(source).toContain('group-data-[state=open]:rotate-180');
  expect(source).toContain("edgeever-create-memo-split__more-label");
  expect(css).toContain(".edgeever-create-memo-split__more-label");
  expect(css).toContain("@container (max-width: 11.749rem)");
  expect(source).not.toContain('focus-visible:ring-inset focus-visible:ring-emerald-500');
  expect(source).not.toContain('title={t("notebookPane.newMemo")}');
});

test("keeps the desktop sync status bar and sidebar chrome compact and folds template creation into the more-types menu", () => {
  const syncBar = source.split("const SyncStatusBar")[1]?.split("export const NotebookPane")[0];

  expect(syncBar).toContain("h-6 border-transparent bg-transparent px-1.5 text-slate-500");
  expect(syncBar).toContain("flex items-center gap-1.5 rounded-md border transition-all duration-200");
  expect(syncBar).not.toContain("min-h-10");
  expect(syncBar).not.toContain("py-2");
  expect(syncBar).not.toContain("mb-3");
  expect(source).toContain('className="px-3 pt-1"');
  expect(source).toContain('className="hidden shrink-0 px-3 pb-1.5 pt-1 lg:block"');
  expect(source).toContain('className="group flex h-10 max-w-[calc(100%-2.25rem)]');
  expect(source).toContain('className="mb-1 space-y-1"');
  expect(source).not.toContain("mb-1 hidden h-8 w-full items-center justify-start gap-2");
  expect(source).not.toContain("mb-3 hidden h-8 w-full");
  expect(source).not.toContain('className="mb-3 space-y-1"');
  expect(source).not.toContain("mb-2 hidden h-8 w-full");
  expect(source).not.toContain('className="mb-2 space-y-1"');
});

test("lists diagram note types, template, and import entries in the create menu without diagram beta badges", () => {
  const createTypeMenu = source.split("const CreateMemoTypeItems")[1]?.split("const getSyncStatusLabel")[0];
  const diagramSection = createTypeMenu?.split('onCreateMemo("infographic")')[0];
  const workspace = readFileSync(new URL("./WorkspaceApp.tsx", import.meta.url), "utf8");

  expect(createTypeMenu).toContain('onCreateMemo()');
  expect(createTypeMenu).toContain('onCreateMemo("mind-map")');
  expect(createTypeMenu).toContain('onCreateMemo("flowchart")');
  expect(createTypeMenu).toContain('onCreateMemo("architecture")');
  expect(createTypeMenu).toContain('onCreateMemo("table")');
  expect(createTypeMenu).toContain('t("templates.useTemplate")');
  expect(createTypeMenu).toContain('t("noteImport.importNotes")');
  expect(createTypeMenu).toContain("onSelect={onOpenImport}");
  expect(workspace).toContain("onOpenImport={() => noteImport.open(");
  expect(diagramSection).not.toContain("DiagramBetaBadge");
  expect(diagramSection).not.toContain("Beta");
  expect(createTypeMenu).toContain("Beta");
});

describe("NotebookPane sidebar collapse", () => {
  test("places a desktop-only collapse control in the footer and keeps an expand control when collapsed", () => {
    const expandedFooter = source.split('pwa.sidebarDownloadsTitle')[1]?.split(") : (")[0] ?? source;
    const profileRow = expandedFooter.split('aria-label={t("notebookPane.profile")}')[1]?.split("</div>")[0];

    expect(source).toContain("SidebarCollapseButton");
    expect(source).toContain('t(collapsed ? "notebookPane.expandSidebar" : "notebookPane.collapseSidebar")');
    expect(source).toContain("aria-controls={NOTEBOOK_SIDEBAR_ID}");
    expect(source).toContain('className="hidden lg:inline-flex"');
    expect(source).toContain('collapsed && "edgeever-workspace-sidebar-expanded--collapsed"');
    expect(source).toContain("inert={collapsed}");
    expect(source).toContain("aria-hidden={collapsed}");
    expect(source).toContain("<ChevronsLeft");
    expect(source).toContain("<ChevronsRight");
    expect(profileRow).toContain("<SidebarCollapseButton");
    expect(profileRow.indexOf('t("notebookPane.profile")')).toBeLessThan(profileRow.indexOf("<SidebarCollapseButton"));
  });

  test("renders an icon rail of primary destinations while the notebook tree is collapsed", () => {
    const rail = source.split('data-notebook-sidebar-rail')[1]?.split(") : (")[0];

    expect(rail).toContain('aria-label={t("notebookPane.newMemo")}');
    expect(rail).toContain("<LayoutGrid");
    expect(rail).toContain('label={t("notebookPane.allMemos")}');
    expect(rail).toContain('label={t("notebookPane.notebooks")}');
    expect(rail).toContain('label={t("mobileSheets.tags")}');
    expect(rail).toContain('label={t("notebookPane.trash")}');
    expect(rail).toContain("<SidebarCollapseButton collapsed");
    expect(rail).toContain('tooltipSide="right"');
  });

  test("wires the desktop workspace grid to a collapsed notebook column", () => {
    const workspace = readFileSync(new URL("./WorkspaceApp.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../styles/globals.css", import.meta.url), "utf8");

    expect(workspace).toContain("desktopNotebookSidebarCollapsed");
    expect(workspace).toContain("edgeever-workspace-grid--sidebar-collapsed");
    expect(workspace).toContain('id="edgeever-notebook-sidebar"');
    expect(workspace).toContain("collapsed={desktopNotebookSidebarCollapsed}");
    expect(css).toContain(".edgeever-workspace-grid--sidebar-collapsed");
    expect(css).toContain("var(--notebook-sidebar-width)");
    expect(css).toContain("--notebook-sidebar-width: 3.5rem;");
    expect(css).toContain("transition: grid-template-columns 240ms cubic-bezier(0.22, 1, 0.36, 1);");
    expect(css).toContain('.edgeever-workspace-grid[data-resizing="true"]');
    expect(css).toContain(".edgeever-workspace-sidebar-expanded--collapsed");
    expect(css).toContain(".edgeever-sidebar-rail-enter");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("NotebookPane tree expansion persistence", () => {
  test("stores collapsed branches outside individual tree items", () => {
    const treeItemSource = readFileSync(new URL("./NotebookTreeItem.tsx", import.meta.url), "utf8");

    expect(source).toContain("readNotebookTreeCollapsedIdsPreference");
    expect(source).toContain("writeNotebookTreeCollapsedIdsPreference(collapsedNotebookIds)");
    expect(source).toContain("collapsedNotebookIds={visibleCollapsedIds}");
    expect(treeItemSource).toContain("const open = !collapsedNotebookIds.has(node.id)");
    expect(treeItemSource).not.toContain("const [open, setOpen] = useState(true)");
    expect(treeItemSource).not.toContain("if (hasSelectedDescendant) {");
  });

  test("lets the notebooks heading collapse the list without touching each branch", () => {
    const catalogs = ["en-US", "zh-CN", "ja", "pl", "ru"].map((locale) =>
      readFileSync(new URL(`../../../../packages/shared/src/i18n/${locale}.ts`, import.meta.url), "utf8"),
    );

    expect(source).toContain("readNotebookSectionCollapsedPreference");
    expect(source).toContain("writeNotebookSectionCollapsedPreference(notebookSectionCollapsed)");
    expect(source).toContain("data-notebook-section-toggle");
    expect(source).toContain('t(notebookSectionCollapsed ? "notebookPane.expandNotebooks" : "notebookPane.collapseNotebooks")');
    expect(source).toContain("{notebooksCollapsed ? null : isLoading ? (");
    expect(source).toContain("setNotebookSectionCollapsed(false)");
    expect(source).toContain("collapsible={!searchActive && !isLoading && tree.length > 0}");

    for (const catalog of catalogs) {
      expect(catalog).toContain("collapseNotebooks:");
      expect(catalog).toContain("expandNotebooks:");
    }
  });
});

describe("NotebookPane client downloads", () => {
  const downloads = readFileSync(new URL("./ClientDownloadLinks.tsx", import.meta.url), "utf8");
  test("keeps sidebar downloads on the web and hides them in the desktop runtime", () => {
    expect(source).toContain("!window.edgeeverDesktop?.isAvailable && (");
    expect(source).toContain("<ClientDownloadLinks />");
  });

  test("labels Windows and Linux by package format instead of a preview badge", () => {

    expect(downloads).toContain(">AppImage</span>");
    expect(downloads).toContain(">EXE</span>");
    expect(downloads).toContain('t("pwa.sidebarLinuxAvailability")');
    expect(downloads).toContain('t("pwa.sidebarWindowsAvailability")');
    expect(downloads).toContain("<Tooltip>");
    expect(downloads).not.toContain("sidebarLinuxBadge");
    expect(downloads).not.toContain("sidebarWindowsBadge");
    expect(downloads).not.toContain('|| "Preview"');
    expect(downloads).not.toContain("bg-amber-50");
  });

  test("renders platform icons inline so desktop protocols do not break them", () => {
    expect(downloads).toContain("<BrandIcon path={APPLE_ICON_PATH}");
    expect(downloads).toContain("<BrandIcon path={WINDOWS_ICON_PATH}");
    expect(downloads).toContain('<BrandIcon path={LINUX_ICON_PATH} className="h-4 w-4"');
    expect(downloads).toContain("<GooglePlayIcon />");
    expect(downloads).toContain("<AppStoreIcon />");
    expect(downloads).toContain("<ChromeIcon />");
    expect(downloads).not.toContain('src="/icons/platforms/');
  });
});

describe("NotebookTreeItem inbox delete affordance", () => {
  test("explains why the starter Inbox notebook has no working delete action", () => {
    const treeItemSource = readFileSync(new URL("./NotebookTreeItem.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const catalogs = ["en-US", "zh-CN", "ja", "pl"].map((locale) =>
      readFileSync(new URL(`../../../../packages/shared/src/i18n/${locale}.ts`, import.meta.url), "utf8"),
    );

    expect(treeItemSource).toContain('const isInbox = node.slug === "inbox"');

    // 说明必须是始终可见的 inline 文本：原生 title 在 disabled 项上不可达（pointer-events-none，
    // 且键盘焦点会跳过 disabled 项）。
    expect(treeItemSource).not.toContain('title={t("notebookTree.inboxDeleteHint")}');
    expect(treeItemSource.split('t("notebookTree.inboxDeleteHint")').length - 1).toBe(2);

    // 浮层操作菜单统一拦截点击，右键菜单保留独立说明。
    expect(treeItemSource).toContain('<DropdownMenuContent align="end" className="w-44" onClick={(event) => event.stopPropagation()}>');
    expect(treeItemSource).toContain('<ContextMenuSeparator className="my-1 h-px bg-slate-100" />\n              <div');

    for (const catalog of catalogs) {
      expect(catalog).toContain("inboxDeleteHint:");
    }
  });
});

describe("SidebarTrashShortcut", () => {
  test("keeps the empty-trash action available while already in trash view", () => {
    const trashShortcut = source.split("const SidebarTrashShortcut")[1]?.split("const SidebarSectionLabel")[0];

    expect(trashShortcut).toBeDefined();
    expect(trashShortcut).toContain('t("notebookPane.emptyTrash")');
    expect(trashShortcut).not.toContain("{!active && (");
  });
});

describe("NotebookPane wiki section", () => {
  test("renders a dedicated wiki root section beside notebooks with independent collapse state", () => {
    expect(source).toContain("readWikiSectionCollapsedPreference");
    expect(source).toContain("writeWikiSectionCollapsedPreference(wikiSectionCollapsed)");
    expect(source).toContain('data-wiki-section-header');
    expect(readFileSync(new URL("./NotebookVirtualTree.tsx", import.meta.url), "utf8")).toContain('data-wiki-tree');
    expect(source).toContain('t("notebookPane.wikis")');
    expect(source).toContain('onCreateNotebook(null, "wiki")');
    expect(source).toContain('t(wikiSectionCollapsed ? "notebookPane.expandWikis" : "notebookPane.collapseWikis")');
  });
});

describe("NotebookPane pinned root sections", () => {
  test("keeps root section headers outside per-section scroll containers", () => {
    const summarySource = readFileSync(new URL("./SummaryAnalysisSection.tsx", import.meta.url), "utf8");

    expect(readFileSync(new URL("./NotebookVirtualTree.tsx", import.meta.url), "utf8")).toContain(
      "if (!virtualizer.scrollElement) forceRender();"
    );
    expect(source).toContain("data-notebook-sections");
    expect(source).toContain("data-notebook-section-scroll");
    expect(source.match(/scrollRef=\{notebookScrollRef\}/g)?.length).toBe(1);
    expect(source.match(/scrollRef=\{wikiScrollRef\}/g)?.length).toBe(1);
    expect(source).toContain("const wikiScrollRef = useRef<HTMLDivElement | null>(null);");
    expect(source).toContain("if (wikiScrollRef.current) wikiScrollRef.current.scrollTop = 0;");
    expect(source).toContain('closest<HTMLDivElement>("[data-notebook-section-scroll]")');
    expect(summarySource).toContain("flex min-h-0 flex-col");
    expect(summarySource).toContain("overflow-y-auto overflow-x-hidden pl-3");
  });
});
