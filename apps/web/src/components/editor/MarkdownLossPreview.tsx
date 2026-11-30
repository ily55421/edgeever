import { useTranslation } from "react-i18next";
import { safeMarkdownPreview } from "@/lib/safe-markdown-preview";
import { stripMarkdownPreviewImages } from "./markdown-loss-preview";
import type { MarkdownModeLossStructure } from "./editor-mode-content";

type MarkdownLossPreviewProps = {
  markdown: string;
  structures: MarkdownModeLossStructure[];
};

/** Read-only, sanitized preview used before entering a lossy Markdown projection. */
export const MarkdownLossPreview = ({ markdown, structures }: MarkdownLossPreviewProps) => {
  const { t } = useTranslation();
  const html = stripMarkdownPreviewImages(safeMarkdownPreview(markdown));
  const fallbackTypeLabels: Record<string, string> = {
    doc: "Document structure",
    image: "Image layout",
    heading: "Heading structure",
    bulletList: "Bullet list structure",
    orderedList: "Numbered list structure",
    paragraph: "Paragraph formatting",
    table: "Table structure",
    tableCell: "Table cell content",
    tableHeader: "Table header",
    tableRow: "Table row",
    taskItem: "Task item formatting",
    taskList: "Task list formatting",
    text: "Text formatting",
  };

  return (
    <div className="space-y-3" data-testid="markdown-loss-preview">
      {structures.length > 0 && (
        <ul className="space-y-1 text-sm text-muted-foreground">
          {structures.map(({ type, changedCount, originalCount, markdownCount }) => {
            const fallback = fallbackTypeLabels[type]
              ?? t("editor.markdownLoss.types.other", { defaultValue: "Rich content structure" });
            const label = t(`editor.markdownLoss.types.${type}`, { defaultValue: fallback });
            return (
              <li key={type} data-structure-type={type}>
                {t("editor.markdownLoss.structure", {
                  type: label,
                  count: changedCount,
                  originalCount,
                  markdownCount,
                  defaultValue: "{{type}}: {{count}} ({{originalCount}} → {{markdownCount}})",
                })}
              </li>
            );
          })}
        </ul>
      )}
      <div className="max-h-72 overflow-y-auto rounded-md border bg-background p-3">
        <div
          className="ProseMirror prose prose-sm dark:prose-invert max-w-none"
          data-testid="markdown-loss-preview-content"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
};

export type { MarkdownLossPreviewProps };
