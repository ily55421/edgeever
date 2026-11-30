/** Preserve readable alt text while preventing a preview from loading any image URL. */
export const stripMarkdownPreviewImages = (html: string) => html.replace(
  /<img\b([^>]*)>/gi,
  (_image, attributes: string) => attributes.match(/\balt="([^"]*)"/i)?.[1] ?? "",
);
