export const HTML_PREVIEW_SANDBOX = "allow-scripts";

export const HTML_PREVIEW_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export const HTML_PREVIEW_FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src blob:; img-src data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export const serializeHtmlPreviewScriptValue = (value: string): string => JSON.stringify(value)
  .replace(/</g, "\\u003c")
  .replace(/\u2028/g, "\\u2028")
  .replace(/\u2029/g, "\\u2029");

export const getHtmlPreviewFragment = (href: string | null): string | null => {
  if (href === null || /[\u0000-\u001f\u007f]/.test(href)) return null;
  const fragment = href.trim();
  return fragment.startsWith("#") ? fragment : null;
};

const cleanPreviewDocument = (root: Document | DocumentFragment) => {
  // 同时清理模板中的节点，避免脚本克隆模板时重新引入跳转或嵌套文档。
  root.querySelectorAll<HTMLTemplateElement>("template").forEach((template) => cleanPreviewDocument(template.content));
  root.querySelectorAll("base, meta[http-equiv], meta[charset], iframe, frame, frameset, object, embed, link, script[src]")
    .forEach((element) => element.remove());
  root.querySelectorAll("a, area").forEach((link) => {
    for (const attribute of ["href", "xlink:href"]) {
      const fragment = getHtmlPreviewFragment(link.getAttribute(attribute));
      if (fragment === null) link.removeAttribute(attribute);
      else link.setAttribute(attribute, fragment);
    }
    link.removeAttribute("target");
    link.removeAttribute("ping");
    link.removeAttribute("download");
  });
};

export const buildHtmlPreviewDocument = (source: string): string => {
  // DOMParser 生成独立的惰性文档；源节点永远不挂入应用的 DOM。
  const document = new DOMParser().parseFromString(source, "text/html");
  cleanPreviewDocument(document);
  document.documentElement.removeAttribute("manifest");

  const policy = document.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", HTML_PREVIEW_CSP);
  const charset = document.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  // 策略必须位于所有源样式、脚本与资源之前，不能追加在源 head 的末尾。
  document.head.insertBefore(charset, document.head.firstChild);
  document.head.insertBefore(policy, document.head.firstChild);

  return `<!doctype html>\n${document.documentElement.outerHTML}`;
};

export const buildHtmlPreviewFrameDocument = (source: string, label: string): string => {
  const html = serializeHtmlPreviewScriptValue(buildHtmlPreviewDocument(source));
  const title = serializeHtmlPreviewScriptValue(label);

  // 外框只执行固定脚本；源文档仅作为安全编码的数据交给不同源的 Blob 内框。
  // 外框的 frame-src 会在内框自身导航发起网络请求前限制目标地址。
  return `<!doctype html>
<html><head><meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_FRAME_CSP}"><meta charset="utf-8">
<style>html,body{width:100%;height:100%;margin:0;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>
</head><body><script>
(() => {
  const html = ${html};
  const label = ${title};
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "${HTML_PREVIEW_SANDBOX}");
  frame.referrerPolicy = "no-referrer";
  frame.title = label;
  frame.src = url;
  document.body.append(frame);
  // 页面真正离开时才释放，保留片段导航与往返缓存恢复所需的 Blob 地址。
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) URL.revokeObjectURL(url);
  });
})();
</script></body></html>`;
};
