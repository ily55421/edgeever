type StagedResourceWriter = (memoId: string, file: File) => Promise<{ id: string } | null>;

/** A filename is not resource identity, including after an upload response is lost. */
export const stageResourceUploadFallback = async (
  memoId: string,
  file: File,
  isImage: boolean,
  uploadError: unknown,
  stage: StagedResourceWriter,
) => {
  const staged = await stage(memoId, file);
  if (!staged) throw uploadError;
  return {
    kind: isImage ? "image" as const : "attachment" as const,
    filename: file.name,
    mimeType: file.type || null,
    byteSize: file.size,
    url: `edgeever-staged://${staged.id}`,
  };
};
