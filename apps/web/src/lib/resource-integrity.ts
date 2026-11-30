import type { TiptapDoc } from "@edgeever/shared";

export type ResourceReference = { id: string; kind: "resource" | "staged" };
export type ResourceInspectionStatus = "verified" | "size-verified" | "staged" | "not-cached" | "missing" | "size-mismatch" | "checksum-mismatch" | "unverifiable";
export type ResourceInspection = {
  checkedCount: number;
  results: Array<ResourceReference & { status: ResourceInspectionStatus; byteSize?: number }>;
};
export type NoteResourceReferences = {
  local: ResourceReference[];
  remoteImages: number;
  embeddedImages: number;
  unknownImages: number;
};

const safeId = (id: string) => id.length > 0 && id.length <= 160 && /^[A-Za-z0-9._~-]+$/.test(id) && id !== "." && id !== "..";

export const collectNoteResourceReferences = (doc: TiptapDoc, apiBaseUrl?: string): NoteResourceReferences => {
  const local = new Map<string, ResourceReference>();
  const remote = new Set<string>();
  const embedded = new Set<string>();
  const unknown = new Set<string>();
  const visitUrl = (value: string, image: boolean) => {
    try {
      const url = new URL(value, apiBaseUrl || "https://edgeever.invalid");
      let reference: ResourceReference | null = null;
      if (url.protocol === "edgeever-resource:" && url.hostname === "resource") {
        reference = { kind: "resource", id: decodeURIComponent(url.pathname.slice(1)) };
      } else if (url.protocol === "edgeever-staged:") {
        reference = { kind: "staged", id: decodeURIComponent(url.pathname.slice(1) || url.hostname) };
      } else {
        const match = /^\/api\/v1\/resources\/([^/]+)\/blob$/.exec(url.pathname);
        const localOrigin = new URL(apiBaseUrl || "https://edgeever.invalid").origin;
        if (match && url.origin === localOrigin) reference = { kind: "resource", id: decodeURIComponent(match[1]!) };
      }
      if (reference && safeId(reference.id)) {
        local.set(`${reference.kind}:${reference.id}`, reference);
      } else if (image) {
        if (/^https?:$/.test(url.protocol)) remote.add(value);
        else if (url.protocol === "data:") embedded.add(value);
        else unknown.add(value);
      }
    } catch { if (image) unknown.add(value); }
  };
  const visit = (value: unknown, image = false) => {
    if (Array.isArray(value)) { value.forEach(child => visit(child, image)); return; }
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    const isImage = image || node.type === "image";
    for (const [key, child] of Object.entries(node)) {
      if ((key === "src" || key === "href" || key === "url") && typeof child === "string") visitUrl(child, isImage && key !== "href");
      else if (key !== "text") visit(child, isImage && key === "attrs");
    }
  };
  visit(doc);
  return { local: [...local.values()], remoteImages: remote.size, embeddedImages: embedded.size, unknownImages: unknown.size };
};

export const inspectNoteResources = async (
  references: NoteResourceReferences,
  inspect: (references: ResourceReference[]) => Promise<ResourceInspection>,
  isCurrent: () => boolean,
): Promise<ResourceInspection | null> => {
  const results: ResourceInspection["results"] = [];
  for (let offset = 0; offset < references.local.length; offset += 256) {
    if (!isCurrent()) return null;
    const batch = await inspect(references.local.slice(offset, offset + 256));
    if (!isCurrent()) return null;
    results.push(...batch.results);
  }
  return { checkedCount: results.length, results };
};
