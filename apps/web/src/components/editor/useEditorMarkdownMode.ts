import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from "react";
import type { Editor } from "@tiptap/react";
import type { TiptapDoc } from "@edgeever/shared";
import {
  analyzeMarkdownModeContent,
  analyzeMarkdownModeLoss,
  createMarkdownModeSnapshot,
  isMarkdownModeEntryCurrent,
  selectMarkdownSourceForDocument,
  shouldKeepLiveMarkdownSource,
  type MarkdownModeEntryIdentity,
  type MarkdownModeLossAnalysis,
  type MarkdownModeSnapshot,
} from "./editor-mode-content";
import { getEditorScrollProgress, restoreEditorScrollProgress } from "./editor-mode-scroll";
import { markdownOffsetToRichPosition, richPositionToMarkdownOffset } from "./editor-mode-selection";
import type { MarkdownSourceEditorRef } from "./MarkdownSourceEditor";
import { isEditorReady } from "./editor-pane-helpers";

export const useEditorMarkdownMode = ({
  editor,
  editorScrollContainerRef,
  effectiveReadOnly,
  getMemoId,
  hydratingRef,
  onUnsafeRichTableEdit,
}: {
  editor: Editor | null;
  editorScrollContainerRef: RefObject<HTMLDivElement | null>;
  effectiveReadOnly: boolean;
  getMemoId: () => string | null | undefined;
  hydratingRef: MutableRefObject<boolean>;
  onUnsafeRichTableEdit: (unsafe: boolean) => void;
}) => {
  const [isMarkdownMode, setIsMarkdownMode] = useState(false);
  const [markdownModeLossConfirmation, setMarkdownModeLossConfirmation] = useState<MarkdownModeLossAnalysis | null>(null);
  const markdownEntryConfirmationRef = useRef<{
    identity: MarkdownModeEntryIdentity;
    markdownSource: string;
    selection: { from: number; to: number };
    scrollProgress: number;
  } | null>(null);
  const [markdownSource, setMarkdownSourceState] = useState("");
  const markdownSourceRef = useRef(markdownSource);
  markdownSourceRef.current = markdownSource;
  const markdownSourceEditorRef = useRef<MarkdownSourceEditorRef | null>(null);
  const markdownModeSnapshotRef = useRef<MarkdownModeSnapshot | null>(null);
  const pendingSourceSelectionRef = useRef<{ memoId: string; from: number; to: number } | null>(null);
  const pendingRichFocusMemoIdRef = useRef<string | null>(null);
  const getMemoIdRef = useRef(getMemoId);
  getMemoIdRef.current = getMemoId;

  // Schedule Tiptap's deferred focus after the rich EditorContent has mounted.
  useLayoutEffect(() => {
    if (isMarkdownMode) return;
    const memoId = pendingRichFocusMemoIdRef.current;
    pendingRichFocusMemoIdRef.current = null;
    if (memoId && getMemoIdRef.current() === memoId && isEditorReady(editor)) {
      editor.commands.focus(null, { scrollIntoView: false });
    }
  }, [editor, isMarkdownMode]);

  const setMarkdownSource = useCallback((next: string | ((current: string) => string)): boolean => {
    const value = typeof next === "function" ? next(markdownSourceRef.current) : next;
    const snapshot = markdownModeSnapshotRef.current;
    const unsafe = Boolean(snapshot?.hasRichOnlyTableCells) && analyzeMarkdownModeContent(
      snapshot,
      getMemoIdRef.current(),
      value,
    ).hasUnsafeRichTableEdit;
    onUnsafeRichTableEdit(unsafe);
    if (unsafe) return false;
    markdownSourceRef.current = value;
    setMarkdownSourceState(value);
    return true;
  }, [onUnsafeRichTableEdit]);

  const getMarkdownSource = useCallback(() => markdownSourceRef.current, []);

  const handleMarkdownSourceReady = useCallback(() => {
    const sourceEditor = markdownSourceEditorRef.current;
    if (!sourceEditor) return;
    const pending = pendingSourceSelectionRef.current;
    pendingSourceSelectionRef.current = null;
    if (pending && pending.memoId === getMemoIdRef.current()) {
      sourceEditor.setSelection(pending.from, pending.to);
    }
    sourceEditor.focus();
  }, []);

  const restoreScrollAfterModeChange = useCallback((targetMode: "markdown" | "rich", progress: number) => {
    const restore = (attempt: number) => {
      const target = targetMode === "markdown"
        ? markdownSourceEditorRef.current?.getScrollContainer() ?? null
        : editorScrollContainerRef.current;

      if (restoreEditorScrollProgress(target, progress) || attempt >= 2) {
        return;
      }

      window.requestAnimationFrame(() => restore(attempt + 1));
    };

    window.requestAnimationFrame(() => restore(0));
  }, [editorScrollContainerRef]);

  const applyMarkdownSourceToRichText = useCallback((scrollProgress: number) => {
    if (!isEditorReady(editor)) {
      return;
    }

    const currentMemoId = getMemoId();
    const resolved = analyzeMarkdownModeContent(
      markdownModeSnapshotRef.current,
      currentMemoId,
      markdownSourceRef.current,
    );
    if (resolved.hasUnsafeRichTableEdit) {
      onUnsafeRichTableEdit(true);
      return;
    }
    const content = resolved.contentJson;
    const sourceSelection = markdownSourceEditorRef.current?.getSelection();
    hydratingRef.current = true;
    editor.commands.setContent(content);
    const richFrom = sourceSelection
      ? markdownOffsetToRichPosition(editor.schema, editor.state.doc, markdownSourceRef.current, sourceSelection.from)
      : null;
    const richTo = sourceSelection?.to === sourceSelection?.from
      ? richFrom
      : sourceSelection
        ? markdownOffsetToRichPosition(editor.schema, editor.state.doc, markdownSourceRef.current, sourceSelection.to)
        : null;
    const hasMappedSelection = richFrom !== null && richTo !== null;
    if (hasMappedSelection) editor.commands.setTextSelection({ from: richFrom, to: richTo });
    markdownModeSnapshotRef.current = currentMemoId
      ? createMarkdownModeSnapshot(currentMemoId, content, markdownSourceRef.current)
      : null;
    pendingRichFocusMemoIdRef.current = currentMemoId ?? null;
    setIsMarkdownMode(false);
    if (!hasMappedSelection) restoreScrollAfterModeChange("rich", scrollProgress);
    window.setTimeout(() => {
      hydratingRef.current = false;
    }, 0);
  }, [editor, getMemoId, hydratingRef, onUnsafeRichTableEdit, restoreScrollAfterModeChange]);

  const enterMarkdownMode = useCallback(({
    identity,
    markdownSource: markdown,
    selection,
    scrollProgress,
  }: {
    identity: MarkdownModeEntryIdentity;
    markdownSource: string;
    selection: { from: number; to: number };
    scrollProgress: number;
  }) => {
    if (!isEditorReady(editor) || getMemoIdRef.current() !== identity.memoId) return;

    const sourceFrom = richPositionToMarkdownOffset(editor.state.doc, markdown, selection.from);
    const sourceTo = selection.to === selection.from
      ? sourceFrom
      : richPositionToMarkdownOffset(editor.state.doc, markdown, selection.to);
    pendingSourceSelectionRef.current = sourceFrom !== null && sourceTo !== null
      ? { memoId: identity.memoId, from: sourceFrom, to: sourceTo }
      : null;
    markdownModeSnapshotRef.current = createMarkdownModeSnapshot(
      identity.memoId,
      identity.contentJson,
      markdown,
    );
    setMarkdownSourceState(markdown);
    markdownSourceRef.current = markdown;
    onUnsafeRichTableEdit(false);
    setIsMarkdownMode(true);
    if (!pendingSourceSelectionRef.current) restoreScrollAfterModeChange("markdown", scrollProgress);
  }, [editor, onUnsafeRichTableEdit, restoreScrollAfterModeChange]);

  const handleMarkdownModeChange = useCallback(() => {
    if (effectiveReadOnly || !isEditorReady(editor)) {
      return;
    }

    const scrollProgress = getEditorScrollProgress(
      isMarkdownMode ? (markdownSourceEditorRef.current?.getScrollContainer() ?? null) : editorScrollContainerRef.current,
    );

    if (isMarkdownMode) {
      applyMarkdownSourceToRichText(scrollProgress);
      return;
    }

    const currentMemoId = getMemoId();
    if (!currentMemoId) {
      return;
    }
    const contentJson = editor.getJSON() as TiptapDoc;
    const serialized = createMarkdownModeSnapshot(currentMemoId, contentJson);
    const markdown = selectMarkdownSourceForDocument(
      markdownModeSnapshotRef.current,
      currentMemoId,
      contentJson,
      serialized.markdownSource,
    );
    const identity: MarkdownModeEntryIdentity = {
      memoId: currentMemoId,
      editor,
      document: editor.state.doc,
      contentJson,
    };
    const loss = analyzeMarkdownModeLoss(
      createMarkdownModeSnapshot(currentMemoId, contentJson, markdown),
      currentMemoId,
    );
    if (loss?.structures.length) {
      markdownEntryConfirmationRef.current = {
        identity,
        markdownSource: markdown,
        selection: { from: editor.state.selection.from, to: editor.state.selection.to },
        scrollProgress,
      };
      setMarkdownModeLossConfirmation(loss);
      return;
    }

    enterMarkdownMode({
      identity,
      markdownSource: markdown,
      selection: { from: editor.state.selection.from, to: editor.state.selection.to },
      scrollProgress,
    });
  }, [
    applyMarkdownSourceToRichText,
    editor,
    editorScrollContainerRef,
    effectiveReadOnly,
    enterMarkdownMode,
    getMemoId,
    isMarkdownMode,
  ]);

  const cancelMarkdownModeChange = useCallback(() => {
    markdownEntryConfirmationRef.current = null;
    setMarkdownModeLossConfirmation(null);
  }, []);

  const confirmMarkdownModeChange = useCallback(() => {
    const pending = markdownEntryConfirmationRef.current;
    cancelMarkdownModeChange();
    if (effectiveReadOnly || !isEditorReady(editor) || !pending) return;

    const currentIdentity: MarkdownModeEntryIdentity = {
      memoId: getMemoIdRef.current() ?? "",
      editor,
      document: editor.state.doc,
      contentJson: editor.getJSON() as TiptapDoc,
    };
    if (!isMarkdownModeEntryCurrent(pending.identity, currentIdentity)) return;

    enterMarkdownMode({
      identity: pending.identity,
      markdownSource: pending.markdownSource,
      selection: pending.selection,
      scrollProgress: pending.scrollProgress,
    });
  }, [cancelMarkdownModeChange, editor, effectiveReadOnly, enterMarkdownMode]);

  const resetMarkdownMode = useCallback(() => {
    markdownModeSnapshotRef.current = null;
    pendingSourceSelectionRef.current = null;
    pendingRichFocusMemoIdRef.current = null;
    markdownEntryConfirmationRef.current = null;
    setMarkdownModeLossConfirmation(null);
    setMarkdownSourceState("");
    markdownSourceRef.current = "";
    onUnsafeRichTableEdit(false);
    setIsMarkdownMode(false);
  }, [onUnsafeRichTableEdit]);

  const hydrateMarkdownSource = useCallback((
    memoId: string,
    content: TiptapDoc,
    markdown: string,
    options?: { force?: boolean },
  ) => {
    const pendingEntry = markdownEntryConfirmationRef.current;
    if (
      pendingEntry
      && (
        pendingEntry.identity.memoId !== memoId
        || JSON.stringify(pendingEntry.identity.contentJson) !== JSON.stringify(content)
      )
    ) cancelMarkdownModeChange();

    const keepLiveSource = !options?.force
      && isMarkdownMode
      && shouldKeepLiveMarkdownSource({
        snapshot: markdownModeSnapshotRef.current,
        memoId,
        liveMarkdownSource: markdownSourceRef.current,
        incomingMarkdown: markdown,
        incomingContent: content,
      });
    const nextSource = keepLiveSource ? markdownSourceRef.current : markdown;
    if (!keepLiveSource) {
      setMarkdownSourceState(markdown);
      markdownSourceRef.current = markdown;
    }
    onUnsafeRichTableEdit(false);
    markdownModeSnapshotRef.current = createMarkdownModeSnapshot(memoId, content, nextSource);
    return keepLiveSource;
  }, [cancelMarkdownModeChange, isMarkdownMode, onUnsafeRichTableEdit]);

  const clearMarkdownSnapshot = useCallback(() => {
    markdownModeSnapshotRef.current = null;
  }, []);

  return {
    applyMarkdownSourceToRichText,
    cancelMarkdownModeChange,
    clearMarkdownSnapshot,
    confirmMarkdownModeChange,
    handleMarkdownModeChange,
    handleMarkdownSourceReady,
    getMarkdownSource,
    hydrateMarkdownSource,
    isMarkdownMode,
    markdownModeLossConfirmation,
    markdownModeSnapshotRef,
    markdownSource,
    markdownSourceEditorRef,
    resetMarkdownMode,
    setIsMarkdownMode,
    setMarkdownSource,
  };
};
