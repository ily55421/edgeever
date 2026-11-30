import { useCallback, useEffect, useRef, useState } from "react";
import type { TiptapDoc } from "@edgeever/shared";
import { collectNoteResourceReferences, inspectNoteResources, type NoteResourceReferences, type ResourceInspection } from "@/lib/resource-integrity";

export const useResourceIntegrity = ({ identity, getDocument, apiBaseUrl }: {
  identity: string;
  getDocument: () => TiptapDoc | null;
  apiBaseUrl?: string;
}) => {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(false);
  const [report, setReport] = useState<{ references: NoteResourceReferences; inspection: ResourceInspection } | null>(null);
  const [exportConfirmation, setExportConfirmation] = useState<{ identity: string; snapshot: string; proceed: () => void; format: "rendered" | "markdown" } | null>(null);
  const [exportChanged, setExportChanged] = useState(false);
  // React state updates are deferred; invalidate captured confirmation callbacks synchronously.
  const activeExportConfirmation = useRef<typeof exportConfirmation>(null);
  const generation = useRef(0);
  const cancelPendingExport = useRef<(() => void) | undefined>(undefined);
  const current = useRef({ identity, getDocument, apiBaseUrl });
  current.current = { identity, getDocument, apiBaseUrl };
  useEffect(() => {
    generation.current++;
    setOpen(false);
    setChecking(false);
    setError(false);
    setReport(null);
    setExportConfirmation(null);
    setExportChanged(false);
    return () => {
      generation.current++;
      activeExportConfirmation.current = null;
      cancelPendingExport.current?.();
      cancelPendingExport.current = undefined;
    };
  }, [identity]);

  const close = useCallback(() => {
    generation.current++;
    setOpen(false);
    setChecking(false);
    setReport(null);
  }, []);
  const check = useCallback(async () => {
    const request = ++generation.current;
    const target = current.current;
    const document = target.getDocument();
    if (!document) return;
    const snapshot = JSON.stringify(document);
    const isCurrent = () => request === generation.current && current.current.identity === target.identity;
    setOpen(true);
    setChecking(true);
    setError(false);
    setReport(null);
    try {
      const references = collectNoteResourceReferences(document, target.apiBaseUrl);
      const inspect = window.edgeeverDesktop?.inspectResources;
      if (!inspect && references.local.length) throw new Error("Resource inspection unavailable");
      const inspection = await inspectNoteResources(references, batch => inspect!(batch), isCurrent);
      if (!inspection || !isCurrent()) return;
      if (JSON.stringify(current.current.getDocument()) !== snapshot) throw new Error("The note changed during inspection");
      setReport({ references, inspection });
    } catch {
      if (isCurrent()) setError(true);
    } finally {
      if (isCurrent()) setChecking(false);
    }
  }, []);
  const confirmExport = useCallback((document: TiptapDoc, proceed: () => void, cancel?: () => void, format: "rendered" | "markdown" = "rendered") => {
    if (!window.edgeeverDesktop?.inspectResources) return false;
    const target = current.current;
    const references = collectNoteResourceReferences(document, target.apiBaseUrl);
    const hasUnportableLocalResources = references.local.some(item => format === "markdown" || item.kind === "staged");
    if (!references.remoteImages && !references.unknownImages && !hasUnportableLocalResources) return false;
    generation.current++;
    setOpen(false);
    setChecking(false);
    setReport(null);
    activeExportConfirmation.current = null;
    cancelPendingExport.current?.();
    cancelPendingExport.current = cancel;
    setExportChanged(false);
    const confirmation = { identity: target.identity, snapshot: JSON.stringify(document), proceed, format };
    activeExportConfirmation.current = confirmation;
    setExportConfirmation(confirmation);
    return true;
  }, []);
  const cancelExport = useCallback(() => {
    activeExportConfirmation.current = null;
    cancelPendingExport.current?.();
    cancelPendingExport.current = undefined;
    setExportConfirmation(null);
    setExportChanged(false);
  }, []);
  const proceedExport = () => {
    if (!exportConfirmation || activeExportConfirmation.current !== exportConfirmation) return;
    if (current.current.identity !== exportConfirmation.identity || JSON.stringify(current.current.getDocument()) !== exportConfirmation.snapshot) {
      setExportChanged(true);
      return;
    }
    activeExportConfirmation.current = null;
    cancelPendingExport.current = undefined;
    setExportConfirmation(null);
    exportConfirmation.proceed();
  };
  return { open, checking, error, report, check, close, confirmExport, exportConfirmation, exportChanged, cancelExport, proceedExport };
};
