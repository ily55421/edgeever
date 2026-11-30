import { useTranslation } from "react-i18next";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { NoteResourceReferences, ResourceInspection } from "@/lib/resource-integrity";

export const ResourceIntegrityDialog = ({ report, checking, error, canLocalize, onClose, onCheck, onLocalize }: {
  report: { references: NoteResourceReferences; inspection: ResourceInspection } | null;
  checking: boolean;
  error: boolean;
  canLocalize: boolean;
  onClose: () => void;
  onCheck: () => void;
  onLocalize: () => void;
}) => {
  const { t } = useTranslation();
  const counts = new Map<string, number>();
  report?.inspection.results.forEach(result => counts.set(result.status, (counts.get(result.status) ?? 0) + 1));
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("editor.resourceIntegrity.title")}</DialogTitle>
          <DialogDescription>{t("editor.resourceIntegrity.scope")}</DialogDescription>
        </DialogHeader>
        {checking ? <p role="status" className="flex items-center gap-2 text-sm text-slate-600"><LoaderCircle className="h-4 w-4 animate-spin" />{t("editor.resourceIntegrity.checking")}</p> : null}
        {error ? <p role="alert" className="text-sm text-rose-700">{t("editor.resourceIntegrity.failed")}</p> : null}
        {report ? (
          <div className="space-y-3 text-sm text-slate-700" role="status" aria-live="polite">
            <p>{t("editor.resourceIntegrity.checked", { count: report.inspection.checkedCount })}</p>
            <dl className="space-y-1">
              {[...counts].map(([status, count]) => <div key={status} className="flex justify-between gap-3"><dt>{t(`editor.resourceIntegrity.status.${status}`)}</dt><dd className="tabular-nums">{count}</dd></div>)}
              <div className="flex justify-between gap-3"><dt>{t("editor.resourceIntegrity.remote")}</dt><dd className="tabular-nums">{report.references.remoteImages}</dd></div>
              <div className="flex justify-between gap-3"><dt>{t("editor.resourceIntegrity.embedded")}</dt><dd className="tabular-nums">{report.references.embeddedImages}</dd></div>
              <div className="flex justify-between gap-3"><dt>{t("editor.resourceIntegrity.unknown")}</dt><dd className="tabular-nums">{report.references.unknownImages}</dd></div>
            </dl>
            <p className="text-xs leading-relaxed text-slate-500">{t("editor.resourceIntegrity.limitations")}</p>
          </div>
        ) : null}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>{t("common.close")}</Button>
          <Button variant="outline" onClick={onCheck} disabled={checking}>{t("editor.resourceIntegrity.recheck")}</Button>
          {canLocalize && Boolean(report?.references.remoteImages) ? <Button onClick={onLocalize} disabled={checking}>{t("editor.localizeImages")}</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
