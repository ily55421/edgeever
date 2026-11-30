import { expect, test } from "@playwright/test";
import type { TiptapDoc } from "@edgeever/shared";

const richOnlyTableContent: TiptapDoc = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Markdown loss preview regression" }] },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [{ type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Task" }] }] }],
        },
        {
          type: "tableRow",
          content: [{
            type: "tableCell",
            content: [{
              type: "taskList",
              content: [{
                type: "taskItem",
                attrs: { checked: false },
                content: [{ type: "paragraph", content: [{ type: "text", text: "Preserve rich task list" }] }],
              }],
            }],
          }],
        },
      ],
    },
  ],
};

test("lossy Markdown entry previews before switching and cancel preserves the document", async ({ page }) => {
  const notebooks = await (await page.request.get("/api/v1/notebooks")).json() as { notebooks: Array<{ id: string }> };
  const title = `Markdown loss preview ${Date.now()}`;
  const create = await page.request.post("/api/v1/memos", {
    data: {
      notebookId: notebooks.notebooks[0]?.id,
      title,
      contentMarkdown: "Markdown loss preview regression\n\n| Task |\n| --- |\n| - [ ] Preserve rich task list |",
      contentJson: richOnlyTableContent,
    },
  });
  expect(create.status()).toBe(201);
  const { memo: created } = await create.json() as { memo: { id: string; contentJson: TiptapDoc } };

  try {
    await page.goto("/");
    await page.getByRole("button", { name: "全部笔记", exact: true }).click();
    await page.getByPlaceholder("搜索笔记").fill(title);
    await page.locator(`[data-memo-id="${created.id}"]`).locator("button").first().click();

    const rich = page.locator(".ProseMirror[contenteditable='true']");
    await expect(rich).toContainText("Preserve rich task list");
    await page.keyboard.press("Control+/");

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const preview = dialog.getByTestId("markdown-loss-preview");
    await expect(preview).toBeVisible();
    await expect(preview.locator("[data-structure-type='tableCell']")).toBeVisible();
    await expect(preview).toContainText("Preserve rich task list");
    await expect(page.locator(".cm-content")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(rich).toBeVisible();
    const afterCancel = await (await page.request.get(`/api/v1/memos/${created.id}`, { timeout: 10_000 })).json() as { memo: { contentJson: TiptapDoc } };
    expect(afterCancel.memo.contentJson).toEqual(created.contentJson);

    await page.keyboard.press("Control+/");
    const secondDialog = page.getByRole("dialog");
    await expect(secondDialog.getByTestId("markdown-loss-preview")).toBeVisible();
    await secondDialog.getByRole("button", { name: "继续进入源码", exact: true }).click();
    await expect(page.locator(".cm-content")).toBeVisible();
    await expect(page.locator(".cm-content")).toContainText("Preserve rich task list");
    await page.keyboard.press("Control+/");
    await expect(rich).toBeVisible();
    await page.keyboard.press("Control+s");
    await expect(page.getByRole("status", { name: /^已同步/ })).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => {
      const response = await page.request.get(`/api/v1/memos/${created.id}`);
      const body = await response.json() as { memo: { contentJson: TiptapDoc } };
      return body.memo.contentJson;
    }, { timeout: 15_000 }).toEqual(created.contentJson);
  } finally {
    await page.request.delete(`/api/v1/memos/${created.id}`, { timeout: 5_000 }).catch(() => {});
    await page.request.delete(`/api/v1/memos/${created.id}?permanent=1`, { timeout: 5_000 }).catch(() => {});
  }
}, { timeout: 90_000 });
