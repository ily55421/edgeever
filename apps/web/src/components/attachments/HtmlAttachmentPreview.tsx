import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { buildHtmlPreviewFrameDocument, HTML_PREVIEW_SANDBOX } from "./html-preview-document";
import { HtmlPreviewTooLargeError, loadHtmlPreviewBytes, MAX_INLINE_HTML_BYTES } from "./html-preview-source";

type PreviewState =
  | { status: "loading" }
  | { status: "ready"; html: string }
  | { status: "too-large" | "failed" };

type HtmlAttachmentPreviewProps = {
  url: string;
  filename: string;
  byteSize?: number | null;
  className?: string;
};

export const HtmlAttachmentPreview = ({ url, filename, byteSize, className }: HtmlAttachmentPreviewProps) => {
  const { t } = useTranslation();
  const previewLabel = t("htmlViewer.previewLabel", { filename });
  const [preview, setPreview] = useState<{ url: string; state: PreviewState }>({ url, state: { status: "loading" } });
  const tooLarge = byteSize !== null && byteSize !== undefined && byteSize > MAX_INLINE_HTML_BYTES;
  const state: PreviewState = tooLarge ? { status: "too-large" }
    : preview.url === url ? preview.state : { status: "loading" };

  useEffect(() => {
    if (tooLarge) return;
    const controller = new AbortController();
    let active = true;
    setPreview({ url, state: { status: "loading" } });

    void loadHtmlPreviewBytes(url, controller.signal)
      .then((bytes) => {
        if (!active) return;
        const html = buildHtmlPreviewFrameDocument(new TextDecoder().decode(bytes), previewLabel);
        if (active) setPreview({ url, state: { status: "ready", html } });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setPreview({ url, state: { status: error instanceof HtmlPreviewTooLargeError ? "too-large" : "failed" } });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [url, tooLarge, previewLabel]);

  if (state.status === "ready") {
    return (
      <iframe
        aria-label={previewLabel}
        title={previewLabel}
        sandbox={HTML_PREVIEW_SANDBOX}
        referrerPolicy="no-referrer"
        srcDoc={state.html}
        className={cn("block h-[min(72vh,52rem)] w-full border-0 bg-white", className)}
      />
    );
  }

  return (
    <span className="flex min-h-24 items-center justify-center gap-2 px-4 text-center text-sm text-slate-500" role="status">
      {state.status === "loading" ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : null}
      {t(state.status === "loading" ? "htmlViewer.loading" : state.status === "too-large" ? "htmlViewer.previewTooLarge" : "htmlViewer.unavailable")}
    </span>
  );
};
