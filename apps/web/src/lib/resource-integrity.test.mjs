import { expect, test } from "bun:test";
import { collectNoteResourceReferences, inspectNoteResources } from "./resource-integrity";

const image = src => ({ type: "image", attrs: { src } });
const doc = (...content) => ({ type: "doc", content });

test("checks only local references and does not mistake another instance for local data", () => {
  const references = collectNoteResourceReferences(doc(
    image("edgeever-resource://resource/res_1"),
    image("/api/v1/resources/res_1/blob"),
    image("edgeever-staged://staged_1"),
    image("https://other.example/api/v1/resources/res_2/blob"),
    image("https://image.example/a.png"),
    image("data:image/png;base64,YQ=="),
    image("blob:unavailable"),
    { type: "paragraph", content: [{ type: "text", text: "https://not-an-image.example", marks: [{ type: "link", attrs: { href: "/api/v1/resources/file_1/blob" } }] }] },
  ), "https://my.example");
  expect(references.local).toEqual([{ id: "res_1", kind: "resource" }, { id: "staged_1", kind: "staged" }, { id: "file_1", kind: "resource" }]);
  expect(references.remoteImages).toBe(2);
  expect(references.embeddedImages).toBe(1);
  expect(references.unknownImages).toBe(1);
});

test("invalid IDs and percent escapes are never passed to native inspection", () => {
  const references = collectNoteResourceReferences(doc(image("edgeever-resource://resource/%2e%2e%2fsecret"), image("edgeever-resource://resource/%")));
  expect(references.local).toHaveLength(0);
  expect(references.unknownImages).toBe(2);
});

test("batches explicit IDs without listing resources or rescanning earlier pages", async () => {
  const references = { local: Array.from({ length: 600 }, (_, index) => ({ id: `r_${index}`, kind: "resource" })), remoteImages: 0, embeddedImages: 0, unknownImages: 0 };
  const calls = [];
  const result = await inspectNoteResources(references, async batch => {
    calls.push(batch);
    return { checkedCount: batch.length, results: batch.map(item => ({ ...item, status: "not-cached" })) };
  }, () => true);
  expect(calls.map(batch => batch.length)).toEqual([256, 256, 88]);
  expect(result.checkedCount).toBe(600);
  expect(new Set(calls.flat().map(item => item.id)).size).toBe(600);
});

test("discarded inspection results cannot update a new note or instance", async () => {
  let current = true;
  let calls = 0;
  const result = await inspectNoteResources({ local: [{ id: "r_1", kind: "resource" }], remoteImages: 0, embeddedImages: 0, unknownImages: 0 }, async batch => {
    calls++;
    current = false;
    return { checkedCount: 1, results: batch.map(item => ({ ...item, status: "verified" })) };
  }, () => current);
  expect(calls).toBe(1);
  expect(result).toBeNull();
});
