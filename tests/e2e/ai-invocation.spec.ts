import { expect, test, type Page } from "@playwright/test";

/** /api/suggest is always mocked: these tests never spend tokens. */

const PARAGRAPH = "Our team has been working very hard";

async function selectParagraph(page: Page) {
  await page.locator(".ProseMirror p", { hasText: PARAGRAPH }).click({ clickCount: 3 });
}

function mockSuggest(page: Page, bodies: Array<{ status?: number; json: unknown; delayMs?: number }>) {
  const seen: unknown[] = [];
  let i = 0;
  void page.route("**/api/suggest", async (route) => {
    seen.push(route.request().postDataJSON());
    const r = bodies[Math.min(i++, bodies.length - 1)];
    if (r.delayMs) await new Promise((res) => setTimeout(res, r.delayMs));
    await route.fulfill({ status: r.status ?? 200, contentType: "application/json", body: JSON.stringify(r.json) });
  });
  return seen;
}

const ok = (markdown: string, blockId = "b3") => ({
  summary: "Shortened",
  model: "mock",
  edits: [{ blockId, op: "replace", markdown, reason: "Removed filler" }],
});

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByText("Select text or press")).toBeVisible();
});

test("bubble quick action -> card -> accept -> undo", async ({ page }) => {
  mockSuggest(page, [{ json: ok("Our team works hard.") }]);
  await selectParagraph(page);
  await page.getByRole("button", { name: "Shorten" }).click();
  await expect(page.locator(".ai-card")).toBeVisible();
  await page.getByRole("button", { name: "✓ Accept" }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Our team works hard.");
  await expect(page.locator(".ProseMirror")).toBeFocused(); // focus returns to the editor after accepting
  await page.keyboard.press("Control+z");
  await expect(page.locator(".ProseMirror")).toContainText(PARAGRAPH);
});

test("Ctrl+K composer, refine replaces pending card, Esc rejects", async ({ page }) => {
  const seen = mockSuggest(page, [{ json: ok("Alpha") }, { json: ok("Beta") }]);
  await selectParagraph(page);
  await page.keyboard.press("Control+k");
  await page.getByLabel("Instruction for the AI").fill("tighten this");
  await page.keyboard.press("Enter");
  await expect(page.locator(".ai-card")).toContainText("Alpha");
  await page.getByRole("button", { name: "Shorter" }).click();
  await expect(page.locator(".ai-card")).toContainText("Beta");
  await expect(page.locator(".ai-card")).toHaveCount(1);
  expect((seen[1] as { history: unknown[] }).history).toHaveLength(1);
  await page.getByLabel("Refine the suggestions").focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ai-card")).toHaveCount(0);
  await expect(page.locator(".ProseMirror")).toContainText(PARAGRAPH);
});

test("error shows message and Retry works; cancel aborts", async ({ page }) => {
  mockSuggest(page, [
    { status: 502, json: { error: { code: "upstream_error", message: "The AI service failed." } } },
    { json: ok("Gamma") },
  ]);
  await selectParagraph(page);
  await page.getByRole("button", { name: "Improve" }).click();
  await expect(page.locator("section [role=alert]")).toContainText("The AI service failed.");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator(".ai-card")).toContainText("Gamma");
});

test("Cancel during loading drops the request and leaves the document", async ({ page }) => {
  mockSuggest(page, [{ json: ok("late"), delayMs: 1500 }]);
  await selectParagraph(page);
  await page.getByRole("button", { name: "Improve" }).click();
  await expect(page.getByText("Asking the AI")).toBeVisible();
  await page.getByRole("button", { name: /Cancel/ }).click();
  await page.waitForTimeout(1800);
  await expect(page.locator(".ai-card")).toHaveCount(0);
  await expect(page.locator(".ProseMirror")).toContainText(PARAGRAPH);
});

test("empty line + Ctrl+K inserts after previous block", async ({ page }) => {
  const seen = mockSuggest(page, [
    { json: { summary: "Added", model: "mock", edits: [{ blockId: "b2", op: "insert_after", markdown: "Inserted paragraph.", reason: "New" }] } },
  ]);
  await page.locator(".ProseMirror h2", { hasText: "Why it exists" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+k");
  await expect(page.getByLabel("Instruction for the AI")).toHaveAttribute("placeholder", /write here/);
  await page.getByLabel("Instruction for the AI").fill("add a line");
  await page.keyboard.press("Enter");
  await expect(page.locator(".ai-card")).toContainText("Inserted paragraph.");
  expect((seen[0] as { mode: string }).mode).toBe("insert");
  await page.getByRole("button", { name: "Accept all (⌘Enter)" }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Inserted paragraph.");
});
