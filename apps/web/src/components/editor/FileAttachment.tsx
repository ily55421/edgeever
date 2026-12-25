import {
  FileAttachment as BaseFileAttachment,
  formatAttachmentMetadata,
  getAttachmentFilenameFromLabel,
  resolveAttachmentKind,
  resolveFileDisplayMode,
} from "@edgeever/shared";
import { useContext, useState } from "react";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { ChevronDown, ChevronUp, Download, ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AttachmentExternalLink } from "@/components/attachments/AttachmentExternalLink";
import { AttachmentFileIcon } from "@/components/attachments/AttachmentFileIcon";
import { AudioAttachmentPlayer } from "@/components/attachments/AudioAttachmentPlayer";
import { DocxAttachmentPreview } from "@/components/attachments/DocxAttachmentPreview";
import { COMPACT_ATTACHMENT_WIDTH_CLASS } from "@/components/attachments/attachment-layout";
import { isPreviewableDocx, MAX_INLINE_DOCX_BYTES } from "@/components/attachments/docx-preview-source";
import { HtmlAttachmentPreview } from "@/components/attachments/HtmlAttachmentPreview";
import { isPreviewableHtml, MAX_INLINE_HTML_BYTES } from "@/components/attachments/html-preview-source";
import { VideoAttachmentPlayer } from "@/components/attachments/VideoAttachmentPlayer";
import { ButtonTooltip } from "@/components/ui/button-tooltip";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAttachmentByteSize } from "@/hooks/useAttachmentByteSize";
import { isDesktopResourceRuntime, toApiResourceUrl, toDesktopResourceDownloadUrl } from "@/lib/desktop-resources";
import { cn } from "@/lib/utils";
import { AttachmentTranscriptContext } from "./AttachmentTranscriptContext";
import { AttachmentTranscriptInline } from "./AttachmentTranscriptInline";

const FileAttachmentNodeView = ({ node, updateAttributes }: NodeViewProps) => {
  const { t } = useTranslation();
  const [viewerElement, setViewerElement] = useState<HTMLSpanElement | null>(null);
  const [docxExpanded, setDocxExpanded] = useState(false);
  const [htmlExpanded, setHtmlExpanded] = useState(false);
  const [htmlDialogOpen, setHtmlDialogOpen] = useState(false);
  const transcriptContext = useContext(AttachmentTranscriptContext);
  const activeTranscript = transcriptContext?.transcript?.target.element
    && viewerElement?.contains(transcriptContext.transcript.target.element)
    ? transcriptContext.transcript : null;
  const url = typeof node.attrs.url === "string" ? node.attrs.url : "";
  const label = typeof node.attrs.label === "string" ? node.attrs.label : "Attachment";
  const filename = typeof node.attrs.filename === "string" && node.attrs.filename
    ? node.attrs.filename
    : getAttachmentFilenameFromLabel(label);
  const mimeType = typeof node.attrs.mimeType === "string" ? node.attrs.mimeType : "";
  const resolvedUrl = isDesktopResourceRuntime() ? url : toApiResourceUrl(url);
  const downloadUrl = toDesktopResourceDownloadUrl(resolvedUrl, filename || label);
  const byteSize = useAttachmentByteSize(resolvedUrl, node.attrs.byteSize);
  const metadata = formatAttachmentMetadata(mimeType, filename || label, byteSize);
  const attachmentKind = resolveAttachmentKind(mimeType, filename || label);
  const isHtml = isPreviewableHtml(filename || label, url, mimeType);
  const isAudio = !isHtml && attachmentKind === "audio";
  const isVideo = !isHtml && attachmentKind === "video";
  const isDocx = !isHtml && isPreviewableDocx(filename || label, resolvedUrl);
  const docxPreviewAllowed = isDocx && (byteSize === null || byteSize <= MAX_INLINE_DOCX_BYTES);
  const htmlTooLarge = isHtml && byteSize !== null && byteSize > MAX_INLINE_HTML_BYTES;
  const videoExpanded = isVideo && resolveFileDisplayMode(node.attrs.displayMode) === "inline";
  const expandable = isVideo || docxPreviewAllowed || isHtml;
  const expanded = isVideo ? videoExpanded : isHtml ? htmlExpanded : docxExpanded;
  const setVideoExpanded = (expanded: boolean) => {
    updateAttributes({ displayMode: expanded ? "inline" : "compact" });
  };
  const toggleExpanded = () => {
    if (isVideo) setVideoExpanded(!videoExpanded);
    else if (isHtml) setHtmlExpanded(!htmlExpanded);
    else setDocxExpanded(!docxExpanded);
  };

  const identity = (
    <>
      <AttachmentFileIcon mimeType={mimeType} filename={filename || label} className="h-5 w-5 shrink-0" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-semibold text-slate-800">{label}</span>
        <span className="truncate text-xs font-medium text-slate-500">
          {htmlTooLarge ? `${metadata} · ${t("htmlViewer.previewTooLarge")}`
            : isDocx && !docxPreviewAllowed ? `${metadata} · ${t("wordViewer.previewTooLarge")}` : metadata}
        </span>
      </span>
    </>
  );

  return (
    <NodeViewWrapper
      as="span"
      className="edgeever-file-attachment-node"
      data-file-name={filename || label}
      data-file-url={url}
      contentEditable={false}
    >
      <span ref={setViewerElement} className={cn("edgeever-file-viewer flex min-h-12 flex-col overflow-hidden rounded-xl border border-slate-200 bg-card shadow-sm", COMPACT_ATTACHMENT_WIDTH_CLASS)}>
        <span data-edgeever-resource-toolbar className="flex min-h-12 items-center gap-2 px-3">
          {expandable ? (
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
              aria-expanded={expanded}
              onClick={toggleExpanded}
            >
              {identity}
            </button>
          ) : (
            <AttachmentExternalLink
              href={resolvedUrl}
              filename={filename || label}
              className="flex min-w-0 flex-1 items-center gap-2 text-left no-underline"
            >
              {identity}
            </AttachmentExternalLink>
          )}
          <ButtonTooltip title={t("editor.resourceActions.download")}>
            <a className="pdf-viewer-action" href={downloadUrl} download={filename || label} aria-label={t("editor.resourceActions.download")}>
              <Download aria-hidden="true" />
            </a>
          </ButtonTooltip>
          {isHtml ? (
            <ButtonTooltip title={t("htmlViewer.openPreview")}>
              <button
                type="button"
                className="pdf-viewer-action"
                aria-label={t("htmlViewer.openPreview")}
                aria-haspopup="dialog"
                onClick={() => setHtmlDialogOpen(true)}
              >
                <ExternalLink aria-hidden="true" />
              </button>
            </ButtonTooltip>
          ) : (
            <ButtonTooltip title={t(isDesktopResourceRuntime() ? "attachmentOpen.copyHint" : "pdfViewer.openExternal")}>
              <AttachmentExternalLink className="pdf-viewer-action" href={resolvedUrl} filename={filename || label} iconOnly aria-label={t("pdfViewer.openExternal")}>
                <ExternalLink aria-hidden="true" />
              </AttachmentExternalLink>
            </ButtonTooltip>
          )}
          {expandable ? (
            <ButtonTooltip title={expanded ? t("pdfViewer.collapse") : t("pdfViewer.expand")}>
              <button
                type="button"
                className="pdf-viewer-action"
                aria-label={expanded ? t("pdfViewer.collapse") : t("pdfViewer.expand")}
                aria-expanded={expanded}
                onClick={toggleExpanded}
              >
                {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
              </button>
            </ButtonTooltip>
          ) : null}
        </span>
        {isAudio && resolvedUrl ? (
          <span className="border-t border-slate-200 px-3 py-2">
            <AudioAttachmentPlayer
              key={resolvedUrl}
              src={resolvedUrl}
              label={t("audioPlayer.label", { filename: filename || label })}
              unavailableMessage={t("audioPlayer.unavailable")}
            />
          </span>
        ) : null}
        {isVideo && videoExpanded && resolvedUrl ? (
          <span className="border-t border-slate-200">
            <VideoAttachmentPlayer
              key={resolvedUrl}
              src={resolvedUrl}
              label={t("videoPlayer.label", { filename: filename || label })}
              unavailableMessage={t("videoPlayer.unavailable")}
            />
          </span>
        ) : null}
        {docxPreviewAllowed && docxExpanded && resolvedUrl ? (
          <span className="border-t border-slate-200">
            <DocxAttachmentPreview url={resolvedUrl} filename={filename || label} />
          </span>
        ) : null}
        {isHtml && htmlExpanded && resolvedUrl ? (
          <span className="border-t border-slate-200">
            <HtmlAttachmentPreview url={resolvedUrl} filename={filename || label} byteSize={byteSize} />
          </span>
        ) : null}
      </span>
      {isHtml ? (
        <Dialog open={htmlDialogOpen} onOpenChange={setHtmlDialogOpen}>
          <DialogContent
            className="flex h-[min(90vh,64rem)] w-[calc(100vw-2rem)] max-w-7xl flex-col gap-0 overflow-hidden p-0"
            aria-describedby={undefined}
          >
            <DialogHeader className="border-b border-slate-200 px-4 py-3 pr-14">
              <DialogTitle className="truncate leading-normal">{t("htmlViewer.previewLabel", { filename: filename || label })}</DialogTitle>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-auto">
              <HtmlAttachmentPreview url={resolvedUrl} filename={filename || label} byteSize={byteSize} className="h-full" />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      {activeTranscript && transcriptContext ? (
        <span className={cn("block", COMPACT_ATTACHMENT_WIDTH_CLASS)}>
          <AttachmentTranscriptInline {...transcriptContext} transcript={activeTranscript} />
        </span>
      ) : null}
    </NodeViewWrapper>
  );
};

export const FileAttachment = BaseFileAttachment.extend({
  addNodeView() {
    return ReactNodeViewRenderer(FileAttachmentNodeView);
  },
});
