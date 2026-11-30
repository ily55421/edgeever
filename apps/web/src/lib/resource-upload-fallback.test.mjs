import { expect, test } from "bun:test";
import { stageResourceUploadFallback } from "./resource-upload-fallback";

test("failed uploads with the same name stage their own bytes, not a previous attachment", async () => {
  const saved = [];
  const stage = async (memoId, file) => {
    saved.push({ memoId, name: file.name, bytes: await file.text() });
    return { id: `staged_${saved.length}` };
  };
  const first = await stageResourceUploadFallback("memo_1", new File(["first"], "pasted-image-1.png", { type: "image/png" }), true, new Error("cache failed"), stage);
  const second = await stageResourceUploadFallback("memo_1", new File(["other"], "pasted-image-1.png", { type: "image/png" }), true, new Error("upload failed"), stage);
  expect(saved.map(item => item.bytes)).toEqual(["first", "other"]);
  expect(first.url).not.toBe(second.url);
  expect(second).toEqual({ kind: "image", filename: "pasted-image-1.png", mimeType: "image/png", byteSize: 5, url: "edgeever-staged://staged_2" });
});

test("a response lost after upload still stages the supplied attachment without deleting anything", async () => {
  const file = new File(["new contents"], "report.txt");
  let received;
  const result = await stageResourceUploadFallback("memo_2", file, false, new Error("response lost"), async (memoId, value) => {
    received = { memoId, value };
    return { id: "new_file" };
  });
  expect(received).toEqual({ memoId: "memo_2", value: file });
  expect(result.kind).toBe("attachment");
  expect(result.url).toBe("edgeever-staged://new_file");
});

test("unavailable staging preserves the original upload error", async () => {
  const error = new Error("upload failed");
  await expect(stageResourceUploadFallback("memo_1", new File(["x"], "same.png"), true, error, async () => null)).rejects.toBe(error);
});

test("a staging write failure does not claim upload success", async () => {
  await expect(stageResourceUploadFallback("memo_1", new File(["x"], "same.png"), true, new Error("upload failed"), async () => { throw new Error("disk full"); })).rejects.toThrow("disk full");
});
