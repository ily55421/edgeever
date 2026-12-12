import { expect, request, test, type Response } from "@playwright/test";
import { markdownToDoc } from "../../packages/shared/src/content";

test("preserves an unsaved short-note draft and isolates undo after rapid switches", async ({ page, baseURL }) => {
  test.setTimeout(90_000);

  const marker = `editor-switching-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const shortTitle = `${marker} short`;
  const longTitle = `${marker} long`;
  const shortBody = `${marker} SHORT CONTENT`;
  const longBody = `${marker} LONG CONTENT`;
  const draft = `${marker} UNSAVED DRAFT`;
  const cleanupRequest = await request.newContext({
    baseURL,
    storageState: await page.context().storageState(),
    timeout: 10_000,
  });
  const createdIds: string[] = [];
  let releaseSaves: (() => void) | undefined;

  try {
    const notebooksResponse = await page.request.get("/api/v1/notebooks");
    expect(notebooksResponse.ok()).toBe(true);
    const notebooks = await notebooksResponse.json() as { notebooks: Array<{ id: string }> };
    const notebookId = notebooks.notebooks[0]?.id;
    expect(notebookId).toBeTruthy();

    const createMemo = async (title: string, contentMarkdown: string) => {
      const response = await page.request.post("/api/v1/memos", {
        data: { notebookId, title, contentMarkdown },
      });
      expect(response.status()).toBe(201);
      const { memo } = await response.json() as { memo: { id: string } };
      createdIds.push(memo.id);
      return memo;
    };

    const long = await createMemo(longTitle, [
      longBody,
      ...Array.from({ length: 40 }, (_, index) => [
        `## Section ${index + 1}`,
        `Section ${index + 1} body: ${"Long-note text for editor switching. ".repeat(12)}`,
      ].join("\n\n")),
      "| Column A | Column B |\n| --- | --- |\n| Long note | Table content |",
    ].join("\n\n"));
    const short = await createMemo(shortTitle, shortBody);

    await page.goto("/");
    await page.getByRole("button", { name: "全部笔记", exact: true }).click();
    await page.getByPlaceholder("搜索笔记").fill(marker);

    const longButton = page.locator(`[data-memo-id="${long.id}"]`).locator("button").first();
    const shortButton = page.locator(`[data-memo-id="${short.id}"]`).locator("button").first();
    const editor = page.locator(".ProseMirror[contenteditable='true']");
    const characterCount = page.getByRole("status", { name: /\d+ 字/ });

    // Await the first detail load before switching. Both notes must be cached
    // before checking DOM reuse: a cold load can remove EditorContent.
    await longButton.click();
    await expect(editor).toContainText(longBody);
    await expect(editor.locator("h2")).toHaveCount(40);
    await expect(editor.locator("table")).toBeVisible();
    await expect(characterCount).toHaveAttribute("aria-label", /\d/);
    const longCountLabel = (await characterCount.getAttribute("aria-label"))!;
    await shortButton.click();
    await expect(editor).toHaveText(shortBody);
    await expect(characterCount).not.toHaveAttribute("aria-label", longCountLabel);
    await expect(characterCount).toHaveAttribute("aria-label", /\d/);
    const shortCountLabel = (await characterCount.getAttribute("aria-label"))!;

    // This observes the browser DOM, without depending on a private editor instance.
    const domToken = `${marker}-dom`;
    await editor.evaluate((node, token) => {
      node.setAttribute("data-test-switch-token", token);
      const changes: Array<{ previous: string | null; current: string | null }> = [];
      const collect = (records: MutationRecord[]) => {
        for (const record of records) {
          // oldValue catches false -> true even when both changes are delivered
          // in one batch and the live attribute has already returned to true.
          changes.push({ previous: record.oldValue, current: node.getAttribute("contenteditable") });
        }
      };
      const observer = new MutationObserver(collect);
      observer.observe(node, {
        attributes: true,
        attributeFilter: ["contenteditable"],
        attributeOldValue: true,
      });
      Object.assign(node, {
        __stopWarmEditableObservation: () => {
          collect(observer.takeRecords());
          observer.disconnect();
          return changes;
        },
      });
    }, domToken);
    await longButton.click();
    await expect(editor).toContainText(longBody);
    await expect(characterCount).toHaveAttribute("aria-label", longCountLabel);
    await expect(editor).toHaveAttribute("data-test-switch-token", domToken);
    await shortButton.click();
    await expect(editor).toHaveText(shortBody);
    await expect(characterCount).toHaveAttribute("aria-label", shortCountLabel);
    await expect(editor).toHaveAttribute("data-test-switch-token", domToken);
    const warmEditableChanges = await editor.evaluate((node) => (node as HTMLElement & {
      __stopWarmEditableObservation: () => Array<{ previous: string | null; current: string | null }>;
    }).__stopWarmEditableObservation());
    // This observation covers only cached, writable notes. Cold detail loads
    // and genuinely read-only notes may legitimately lock their editor.
    expect(warmEditableChanges.filter(({ previous, current }) => previous === "false" || current === "false"),
      `warm switches must not lock the editor: ${JSON.stringify(warmEditableChanges)}`).toEqual([]);

    // Hold writes so this regression exercises a local draft even on a fast
    // server. Reads and navigation still use the real application endpoints.
    const saveGate = new Promise<void>((resolve) => { releaseSaves = resolve; });
    await page.route((url) => url.pathname === `/api/v1/memos/${short.id}`, async (route) => {
      if (["PATCH", "PUT", "POST"].includes(route.request().method())) {
        await saveGate;
      }
      await route.continue();
    });

    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText(` ${draft}`);
    // Deliberately do not wait for long-note rendering between these clicks.
    await longButton.click();
    await shortButton.click();

    await expect(editor).toContainText(shortBody);
    await expect(editor).toContainText(draft);
    await expect(editor).not.toContainText(longBody);
    await expect(editor.locator("h2, table")).toHaveCount(0);
    await expect.poll(() => page.locator("input, textarea").evaluateAll((nodes) => nodes
      .filter((node) => node.getClientRects().length > 0)
      .map((node) => (node as HTMLInputElement | HTMLTextAreaElement).value)))
      .toContain(shortTitle);

    const persisted = await cleanupRequest.get(`/api/v1/memos/${short.id}`);
    expect(persisted.ok()).toBe(true);
    expect(await persisted.text()).not.toContain(draft);

    // Undo immediately after restoring the draft may undo a short-note edit,
    // but must never restore any part of the long note.
    await editor.click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toContainText(shortBody);
    await expect(editor).not.toContainText(longBody);
    await expect(editor.locator("h2, table")).toHaveCount(0);

    const beforeProbe = await editor.innerText();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText(` ${marker} UNDO PROBE`);
    await expect(editor).toContainText(`${marker} UNDO PROBE`);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => editor.innerText()).toBe(beforeProbe);
    await expect(editor).not.toContainText(longBody);
  } finally {
    releaseSaves?.();
    // A standalone API context survives the page/test fixture timing out.
    // Closing the page also prevents a delayed autosave from racing deletion.
    try {
      await page.close();
    } finally {
      try {
        const cleanupResults = await Promise.allSettled(createdIds.map(async (id) => {
          try {
            const softDelete = await cleanupRequest.delete(`/api/v1/memos/${id}`);
            expect(softDelete.ok() || softDelete.status() === 404, `soft delete ${id}`).toBe(true);
          } finally {
            const permanentDelete = await cleanupRequest.delete(`/api/v1/memos/${id}?permanent=1`);
            expect(permanentDelete.ok() || permanentDelete.status() === 404, `permanent delete ${id}`).toBe(true);
          }
        }));
        for (const result of cleanupResults) {
          if (result.status === "rejected") throw result.reason;
        }
      } finally {
        await cleanupRequest.dispose();
      }
    }
  }
});

test("refetches a cached note updated remotely while another note is open", async ({ page, baseURL }) => {
  test.setTimeout(60_000);

  const marker = `editor-switch-refetch-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const firstTitle = `${marker} first`;
  const originalBody = `${marker} ORIGINAL CONTENT`;
  const updatedBody = `${originalBody} ${marker} REMOTE UPDATE`;
  const otherBody = `${marker} OTHER CONTENT`;
  const remoteRequest = await request.newContext({
    baseURL,
    storageState: await page.context().storageState(),
    timeout: 10_000,
  });
  const createdIds: string[] = [];

  try {
    const notebooksResponse = await page.request.get("/api/v1/notebooks");
    expect(notebooksResponse.ok()).toBe(true);
    const notebooks = await notebooksResponse.json() as { notebooks: Array<{ id: string }> };
    const notebookId = notebooks.notebooks[0]?.id;
    expect(notebookId).toBeTruthy();

    const createMemo = async (title: string, contentMarkdown: string) => {
      const response = await page.request.post("/api/v1/memos", {
        data: { notebookId, title, contentMarkdown },
      });
      expect(response.status()).toBe(201);
      const { memo } = await response.json() as { memo: { id: string } };
      createdIds.push(memo.id);
      return memo;
    };
    const first = await createMemo(firstTitle, originalBody);
    const other = await createMemo(`${marker} other`, otherBody);

    await page.goto("/");
    await page.getByRole("button", { name: "全部笔记", exact: true }).click();
    await page.getByPlaceholder("搜索笔记").fill(marker);
    const firstButton = page.locator(`[data-memo-id="${first.id}"]`).locator("button").first();
    const otherButton = page.locator(`[data-memo-id="${other.id}"]`).locator("button").first();
    const editor = page.locator(".ProseMirror[contenteditable='true']");

    await firstButton.click();
    await expect(editor).toHaveText(originalBody);
    await otherButton.click();
    await expect(editor).toHaveText(otherBody);

    // Use the real edit-session/revision protocol in a separate API context.
    // Do not invalidate queries or dispatch client refresh events: switching
    // back must discover the remote change through the normal detail refetch.
    const sessionResponse = await remoteRequest.post(`/api/v1/memos/${first.id}/edit-sessions`);
    expect(sessionResponse.ok()).toBe(true);
    const { editSession } = await sessionResponse.json() as {
      editSession: { id: string; baseRevision: number; baseContentHash: string };
    };
    const update = await remoteRequest.patch(`/api/v1/memos/${first.id}`, {
      data: {
        expectedRevision: editSession.baseRevision,
        expectedContentHash: editSession.baseContentHash,
        editSessionId: editSession.id,
        contentMarkdown: updatedBody,
        contentJson: markdownToDoc(updatedBody),
      },
    });
    expect(update.ok(), await update.text()).toBe(true);
    const updated = await update.json() as { memo: { contentMarkdown: string } };
    expect(updated.memo.contentMarkdown).toBe(updatedBody);
    await expect(editor).toHaveText(otherBody);

    const refetch = page.waitForResponse((response) => response.request().method() === "GET"
      && new URL(response.url()).pathname === `/api/v1/memos/${first.id}`, { timeout: 10_000 });
    await firstButton.click();
    const detailResponse = await refetch;
    expect(detailResponse.ok()).toBe(true);
    const detail = await detailResponse.json() as { memo: { contentMarkdown: string } };
    expect(detail.memo.contentMarkdown).toBe(updatedBody);
    await expect(editor).toHaveText(updatedBody);
    await expect(editor).not.toContainText(otherBody);
    await expect.poll(() => page.locator("input, textarea").evaluateAll((nodes) => nodes
      .filter((node) => node.getClientRects().length > 0)
      .map((node) => (node as HTMLInputElement | HTMLTextAreaElement).value)))
      .toContain(firstTitle);
  } finally {
    try {
      await page.close();
    } finally {
      try {
        const cleanupResults = await Promise.allSettled(createdIds.map(async (id) => {
          try {
            const softDelete = await remoteRequest.delete(`/api/v1/memos/${id}`);
            expect(softDelete.ok() || softDelete.status() === 404, `soft delete ${id}`).toBe(true);
          } finally {
            const permanentDelete = await remoteRequest.delete(`/api/v1/memos/${id}?permanent=1`);
            expect(permanentDelete.ok() || permanentDelete.status() === 404, `permanent delete ${id}`).toBe(true);
          }
        }));
        for (const result of cleanupResults) {
          if (result.status === "rejected") throw result.reason;
        }
      } finally {
        await remoteRequest.dispose();
      }
    }
  }
});

test("animates note switches after the first load and respects reduced motion", async ({ page, baseURL }) => {
  test.setTimeout(60_000);

  const marker = `editor-switch-animation-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const cleanupRequest = await request.newContext({
    baseURL,
    storageState: await page.context().storageState(),
    timeout: 10_000,
  });
  const createdIds: string[] = [];

  try {
    page.on("pageerror", (error) => console.error(`[editor-switch-animation] ${error.stack ?? error.message}`));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      type AnimationRecord = {
        keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
        options: number | KeyframeAnimationOptions | undefined;
      };
      const records: AnimationRecord[] = [];
      Object.defineProperty(window, "__editorSwitchAnimations", { value: records });
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (this: Element, keyframes, options) {
        const duration = typeof options === "number" ? options : options?.duration;
        const opacity = Array.isArray(keyframes)
          ? keyframes.map((frame) => frame.opacity)
          : keyframes?.opacity;
        const opacityValues = (Array.isArray(opacity) ? opacity : [opacity]).map(Number);
        if (duration === 140 && opacityValues.includes(0.65)) {
          records.push({ keyframes, options });
        }
        return animate.call(this, keyframes, options);
      };
    });
    const animationCount = () => page.evaluate(() => (window as unknown as {
      __editorSwitchAnimations: unknown[];
    }).__editorSwitchAnimations.length);

    const notebooksResponse = await page.request.get("/api/v1/notebooks");
    expect(notebooksResponse.ok()).toBe(true);
    const notebooks = await notebooksResponse.json() as { notebooks: Array<{ id: string }> };
    const notebookId = notebooks.notebooks[0]?.id;
    expect(notebookId).toBeTruthy();

    for (const name of ["first", "second"]) {
      const response = await page.request.post("/api/v1/memos", {
        data: { notebookId, title: `${marker} ${name}`, contentMarkdown: `${marker} ${name} CONTENT` },
      });
      expect(response.status()).toBe(201);
      const { memo } = await response.json() as { memo: { id: string } };
      createdIds.push(memo.id);
    }

    await page.goto("/");
    await page.getByRole("button", { name: "全部笔记", exact: true }).click();
    await page.getByPlaceholder("搜索笔记").fill(marker);
    const firstButton = page.locator(`[data-memo-id="${createdIds[0]}"]`).locator("button").first();
    const secondButton = page.locator(`[data-memo-id="${createdIds[1]}"]`).locator("button").first();
    const editor = page.locator(".ProseMirror[contenteditable='true']");

    await firstButton.click();
    await expect(editor).toHaveText(`${marker} first CONTENT`);

    // Home/search can select a note before the explicit click above. Reload
    // after selecting a note to observe the actual first hydrated editor.
    await page.reload();
    await expect(editor).toBeVisible();
    expect(await animationCount()).toBe(0);
    await page.getByRole("button", { name: "全部笔记", exact: true }).click();
    await page.getByPlaceholder("搜索笔记").fill(marker);
    await firstButton.click();
    await expect(editor).toHaveText(`${marker} first CONTENT`);
    const initialCount = await animationCount();

    // Record animation calls rather than inspecting running animations: this
    // transition can finish before a browser assertion reaches the page.
    await secondButton.click();
    await expect(editor).toHaveText(`${marker} second CONTENT`);
    await expect.poll(animationCount).toBe(initialCount + 1);
    await firstButton.click();
    await expect(editor).toHaveText(`${marker} first CONTENT`);
    await expect.poll(animationCount).toBe(initialCount + 2);
    const recordedOpacities = await page.evaluate(() => {
      const records = (window as unknown as {
        __editorSwitchAnimations: Array<{ keyframes: Keyframe[] | PropertyIndexedKeyframes | null }>;
      }).__editorSwitchAnimations;
      return records.map(({ keyframes }) => {
        const opacity = Array.isArray(keyframes)
          ? keyframes.map((frame) => frame.opacity)
          : keyframes?.opacity;
        return (Array.isArray(opacity) ? opacity : [opacity]).map(Number);
      });
    });
    expect(recordedOpacities.slice(initialCount)).toEqual([[0.65, 1], [0.65, 1]]);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(() => page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches))
      .toBe(true);
    await secondButton.click();
    await expect(editor).toHaveText(`${marker} second CONTENT`);
    await firstButton.click();
    await expect(editor).toHaveText(`${marker} first CONTENT`);
    expect(await animationCount()).toBe(initialCount + 2);

    // Re-enable motion as a positive control after the reduced-motion switches.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await secondButton.click();
    await expect(editor).toHaveText(`${marker} second CONTENT`);
    await expect.poll(animationCount).toBe(initialCount + 3);
  } finally {
    try {
      await page.close();
    } finally {
      try {
        const cleanupResults = await Promise.allSettled(createdIds.map(async (id) => {
          try {
            const softDelete = await cleanupRequest.delete(`/api/v1/memos/${id}`);
            expect(softDelete.ok() || softDelete.status() === 404, `soft delete ${id}`).toBe(true);
          } finally {
            const permanentDelete = await cleanupRequest.delete(`/api/v1/memos/${id}?permanent=1`);
            expect(permanentDelete.ok() || permanentDelete.status() === 404, `permanent delete ${id}`).toBe(true);
          }
        }));
        for (const result of cleanupResults) {
          if (result.status === "rejected") throw result.reason;
        }
      } finally {
        await cleanupRequest.dispose();
      }
    }
  }
});
