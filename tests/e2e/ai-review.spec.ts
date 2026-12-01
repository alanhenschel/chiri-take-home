import { expect, test, type Page } from "@playwright/test";

/**
 * Review-phase coverage (Phase 6): accept/reject, accept all, stale cards,
 * discard guard, refinement, error handling, malformed bodies, view toggle and
 * insert on an empty document. /api/suggest is ALWAYS mocked: no tokens spent.
 *
 * Sample document block ids: b0 h1, b1 intro paragraph, b2 "Why it exists",
 * b3 "Our team..." paragraph, b4 "Try these", b5 list, b6 quote, b7 code.
 */

const INTRO = "This editor writes Markdown with you.";
const BODY = "Our team has been working very hard";

type MockReply = {
  status?: number;
  json?: unknown;
  /** Raw body (overrides json), e.g. to send something that is not JSON. */
  body?: string;
  delayMs?: number;
  /** Simulate a network failure / timeout at the transport level. */
  abort?: boolean;
};

/** Replies in order; the last reply repeats. Returns the captured request bodies. */
function mockSuggest(page: Page, replies: MockReply[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- captured JSON bodies are asserted loosely
  const seen: Array<Record<string, any>> = [];
  let i = 0;
  void page.route("**/api/suggest", async (route) => {
    seen.push(route.request().postDataJSON());
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r.delayMs) await new Promise((res) => setTimeout(res, r.delayMs));
    if (r.abort) return route.abort("timedout");
    await route.fulfill({
      status: r.status ?? 200,
      contentType: "application/json",
      body: r.body ?? JSON.stringify(r.json),
    });
  });
  return seen;
}

const edit = (blockId: string, markdown: string, op = "replace", reason = "Mock reason") => ({ blockId, op, markdown, reason });
const response = (...edits: ReturnType<typeof edit>[]) => ({ summary: "Mock summary", model: "mock", edits });

/** Two edits: intro (b1) and body paragraph (b3). */
const TWO_EDITS = response(edit("b1", "IntroNew"), edit("b3", "BodyNew"));

const editor = (page: Page) => page.locator(".ProseMirror");
const cards = (page: Page) => page.locator(".ai-card");
const card = (page: Page, text: string) => cards(page).filter({ hasText: text });
const panel = (page: Page) => page.getByRole("region", { name: "AI co-author" });

/** Cursor in the intro, Ctrl+K, "Whole document", submit. */
async function askWholeDocument(page: Page, instruction = "rewrite everything") {
  await page.locator(".ProseMirror p", { hasText: INTRO }).click();
  await page.keyboard.press("Control+k");
  await page.getByRole("button", { name: "Whole document" }).click();
  await page.getByLabel("Instruction for the AI").fill(instruction);
  await page.keyboard.press("Enter");
}

async function selectBodyAndQuickAction(page: Page, action = "Improve") {
  await page.locator(".ProseMirror p", { hasText: BODY }).click({ clickCount: 3 });
  await page.getByRole("button", { name: action }).click();
}

/** Focus returns to the page after a bubble click, so click into the block first. */
async function typeInBody(page: Page) {
  await page.locator(".ProseMirror p", { hasText: BODY }).click();
  await page.keyboard.type("!!");
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByText("Select text or press")).toBeVisible();
});

test.describe("reviewing cards", () => {
  test("reject one card, accept the other, then undo only the accept", async ({ page }) => {
    mockSuggest(page, [{ json: TWO_EDITS }]);
    await askWholeDocument(page);
    await expect(cards(page)).toHaveCount(2);
    await expect(panel(page)).toContainText("2 pending");

    await card(page, "IntroNew").getByRole("button", { name: "✗ Reject" }).click();
    await expect(cards(page)).toHaveCount(1);
    await expect(editor(page)).toContainText(INTRO); // reject never touches the document
    await expect(panel(page)).toContainText("1 pending");

    await card(page, "BodyNew").getByRole("button", { name: "✓ Accept" }).click();
    await expect(editor(page)).toContainText("BodyNew");
    await expect(editor(page)).not.toContainText(BODY);
    await expect(cards(page)).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0); // every card decided: session closes

    await expect(editor(page)).toBeFocused(); // focus must come back so undo works from the keyboard
    await page.keyboard.press("Control+z");
    await expect(editor(page)).toContainText(BODY);
    await expect(editor(page)).toContainText(INTRO);
    await expect(cards(page)).toHaveCount(0); // undo does not reopen a decided card
  });

  test("Accept all applies every card in one undo step", async ({ page }) => {
    mockSuggest(page, [{ json: TWO_EDITS }]);
    await askWholeDocument(page);
    await expect(cards(page)).toHaveCount(2);

    await page.getByRole("button", { name: "Accept all (⌘Enter)" }).click();
    await expect(editor(page)).toContainText("IntroNew");
    await expect(editor(page)).toContainText("BodyNew");
    await expect(panel(page)).toHaveCount(0);

    await editor(page).focus();
    await page.keyboard.press("Control+z");
    await expect(editor(page)).toContainText(INTRO);
    await expect(editor(page)).toContainText(BODY);
    await expect(editor(page)).not.toContainText("IntroNew");
  });

  test("Ctrl+Enter accepts all from the refine field", async ({ page }) => {
    mockSuggest(page, [{ json: TWO_EDITS }]);
    await askWholeDocument(page);
    await expect(cards(page)).toHaveCount(2);
    await page.getByLabel("Refine the suggestions").focus();
    await page.keyboard.press("Control+Enter");
    await expect(editor(page)).toContainText("IntroNew");
    await expect(editor(page)).toContainText("BodyNew");
  });

  test("Reject all (Esc) leaves the document untouched", async ({ page }) => {
    mockSuggest(page, [{ json: TWO_EDITS }]);
    await askWholeDocument(page);
    await expect(cards(page)).toHaveCount(2);
    await page.getByRole("button", { name: "Reject all (Esc)" }).click();
    await expect(cards(page)).toHaveCount(0);
    await expect(editor(page)).toContainText(INTRO);
    await expect(editor(page)).toContainText(BODY);
  });
});

test.describe("stale cards", () => {
  test("editing the target block makes the card stale; undo makes it pending again", async ({ page }) => {
    mockSuggest(page, [{ json: response(edit("b3", "BodyNew")) }]);
    await selectBodyAndQuickAction(page);
    await expect(card(page, "BodyNew")).toBeVisible();

    await typeInBody(page);
    const stale = cards(page).filter({ hasText: "This paragraph changed since the suggestion was made." });
    await expect(stale).toBeVisible();
    await expect(stale.getByRole("button", { name: "✓ Accept" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Accept all (⌘Enter)" })).toBeDisabled();

    await page.keyboard.press("Control+z");
    await expect(card(page, "BodyNew")).toBeVisible();
    await expect(card(page, "BodyNew").getByRole("button", { name: "✓ Accept" })).toBeEnabled();
  });

  test("a stale card can be dismissed and closes the session", async ({ page }) => {
    mockSuggest(page, [{ json: response(edit("b3", "BodyNew")) }]);
    await selectBodyAndQuickAction(page);
    await expect(cards(page)).toHaveCount(1);
    await typeInBody(page);
    await cards(page).getByRole("button", { name: "Dismiss" }).click();
    await expect(cards(page)).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
    await expect(editor(page)).toContainText("!!"); // the user's own edit stays
  });
});

test.describe("second request while suggestions are pending", () => {
  test("discard guard: declining keeps the old cards, accepting replaces them", async ({ page }) => {
    const seen = mockSuggest(page, [
      { json: response(edit("b3", "FirstV")) },
      { json: response(edit("b1", "SecondV")) },
    ]);
    await selectBodyAndQuickAction(page);
    await expect(card(page, "FirstV")).toBeVisible();

    // Non-empty selection + Ctrl+K opens a NEW request form even while reviewing.
    await page.locator(".ProseMirror p", { hasText: INTRO }).click({ clickCount: 3 });
    await page.keyboard.press("Control+k");
    await page.getByLabel("Instruction for the AI").fill("another idea");

    const messages: string[] = [];
    page.once("dialog", (d) => {
      messages.push(d.message());
      void d.dismiss();
    });
    await page.keyboard.press("Enter");
    await expect.poll(() => messages).toEqual(["Discard the current suggestions?"]);
    await expect(card(page, "FirstV")).toBeVisible();
    expect(seen).toHaveLength(1); // no request was sent
    await expect(page.getByLabel("Instruction for the AI")).toHaveValue("another idea"); // form stays open

    page.once("dialog", (d) => void d.accept());
    await page.keyboard.press("Enter");
    await expect(card(page, "SecondV")).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
    expect(seen).toHaveLength(2);
    await expect(editor(page)).toContainText(BODY); // nothing was applied
  });

  test("no confirm dialog when nothing is pending", async ({ page }) => {
    mockSuggest(page, [{ json: response(edit("b3", "FirstV")) }, { json: response(edit("b3", "AgainX")) }]);
    await selectBodyAndQuickAction(page);
    await card(page, "FirstV").getByRole("button", { name: "✗ Reject" }).click();
    await expect(cards(page)).toHaveCount(0);

    let dialogs = 0;
    page.on("dialog", (d) => {
      dialogs++;
      void d.dismiss();
    });
    await selectBodyAndQuickAction(page);
    await expect(card(page, "AgainX")).toBeVisible();
    expect(dialogs).toBe(0);
  });
});

test.describe("refinement", () => {
  test("refine replaces only pending cards; accepted ones stay and are not re-edited", async ({ page }) => {
    const seen = mockSuggest(page, [
      { json: TWO_EDITS },
      // The model (wrongly) edits b1 again: an accepted block must not get a new card.
      { json: response(edit("b1", "IgnoredX"), edit("b3", "RefinedBody")) },
    ]);
    await askWholeDocument(page);
    await expect(cards(page)).toHaveCount(2);

    await card(page, "IntroNew").getByRole("button", { name: "✓ Accept" }).click();
    await expect(editor(page)).toContainText("IntroNew");
    await expect(cards(page)).toHaveCount(1);

    await page.getByRole("button", { name: "Simpler" }).click();
    await expect(card(page, "RefinedBody")).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
    await expect(editor(page)).toContainText("IntroNew");
    await expect(editor(page)).not.toContainText("IgnoredX");
    await expect(panel(page)).toContainText("revision 2");

    // The refine request carries the history and marks the accepted block read-only.
    expect(seen[1].instruction).toBe("Simpler");
    expect(seen[1].history).toHaveLength(1);
    const b1 = seen[1].blocks.find((b: { id: string }) => b.id === "b1");
    expect(b1).toMatchObject({ markdown: "IntroNew", editable: false });
  });

  test("multiple refinements stack history (capped) and each replaces the previous cards", async ({ page }) => {
    const seen = mockSuggest(page, [
      { json: response(edit("b3", "v1")) },
      { json: response(edit("b3", "v2")) },
      { json: response(edit("b3", "v3")) },
      { json: response(edit("b3", "v4")) },
      { json: response(edit("b3", "v5")) },
    ]);
    await selectBodyAndQuickAction(page);
    await expect(card(page, "v1")).toBeVisible();
    for (const [n, chip] of ["Shorter", "More formal", "Add an example", "Simpler"].entries()) {
      await page.getByRole("button", { name: chip }).click();
      await expect(card(page, `v${n + 2}`)).toBeVisible();
      await expect(cards(page)).toHaveCount(1);
    }
    expect(seen.map((s) => s.history.length)).toEqual([0, 1, 2, 3, 3]); // MAX_HISTORY_TURNS = 3
  });

  test("revision label keeps counting past the history cap", async ({ page }) => {
    mockSuggest(page, [1, 2, 3, 4, 5].map((n) => ({ json: response(edit("b3", `v${n}`)) })));
    await selectBodyAndQuickAction(page);
    await expect(card(page, "v1")).toBeVisible();
    for (const [n, chip] of ["Shorter", "More formal", "Add an example", "Simpler"].entries()) {
      await page.getByRole("button", { name: chip }).click();
      await expect(card(page, `v${n + 2}`)).toBeVisible();
    }
    await expect(panel(page)).toContainText("revision 5");
  });

  test("failed refinement keeps the visible cards; Retry resends the refinement", async ({ page }) => {
    const seen = mockSuggest(page, [
      { json: response(edit("b3", "v1")) },
      { status: 500, json: { error: { code: "server_error", message: "Something went wrong." } } },
      { json: response(edit("b3", "v2")) },
    ]);
    await selectBodyAndQuickAction(page);
    await expect(card(page, "v1")).toBeVisible();
    await page.getByRole("button", { name: "Shorter" }).click();
    await expect(page.locator("section [role=alert]")).toContainText("Something went wrong.");
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(card(page, "v2")).toBeVisible();
    expect(seen[2].instruction).toBe("Shorter");
    expect(seen[2].history).toHaveLength(1);
  });

  test("cancelling a refinement keeps the previous cards", async ({ page }) => {
    mockSuggest(page, [{ json: response(edit("b3", "v1")) }, { json: response(edit("b3", "v2")), delayMs: 1200 }]);
    await selectBodyAndQuickAction(page);
    await expect(card(page, "v1")).toBeVisible();
    await page.getByRole("button", { name: "Shorter" }).click();
    await expect(page.getByText("Revising")).toBeVisible();
    await page.getByRole("button", { name: /Cancel/ }).click();
    await page.waitForTimeout(1500); // the late response must be ignored
    await expect(card(page, "v1")).toBeVisible();
    await expect(card(page, "v2")).toHaveCount(0);
  });
});

test.describe("errors and malformed responses", () => {
  const failures: Array<{ name: string; reply: MockReply; message: string | RegExp }> = [
    {
      name: "500 server error",
      reply: { status: 500, json: { error: { code: "server_error", message: "Something went wrong on our side." } } },
      message: "Something went wrong on our side.",
    },
    {
      name: "429 rate limited",
      reply: { status: 429, json: { error: { code: "rate_limited", message: "Too many requests. Wait a moment." } } },
      message: "Too many requests. Wait a moment.",
    },
    {
      name: "504 upstream timeout",
      reply: { status: 504, json: { error: { code: "timeout", message: "The AI took too long to respond." } } },
      message: "The AI took too long to respond.",
    },
    {
      name: "transport-level timeout (connection dropped)",
      reply: { abort: true },
      message: /Network error/,
    },
    {
      name: "error status with a non-JSON body (HTML error page)",
      reply: { status: 502, body: "<html>Bad gateway</html>" },
      message: "The AI request failed. Try again.",
    },
    {
      name: "200 with a non-JSON body",
      reply: { status: 200, body: "this is not json" },
      message: "The AI request failed. Try again.",
    },
    {
      name: "200 with an error envelope",
      reply: { status: 200, json: { error: { code: "ai_invalid_response", message: "The AI returned an unusable answer." } } },
      message: "The AI returned an unusable answer.",
    },
  ];

  for (const f of failures) {
    test(`${f.name}: readable message, document intact, Retry recovers`, async ({ page }) => {
      const seen = mockSuggest(page, [f.reply, { json: response(edit("b3", "Recovered.")) }]);
      await selectBodyAndQuickAction(page);
      const alert = page.locator("section [role=alert]");
      await expect(alert).toContainText(f.message);
      await expect(editor(page)).toContainText(BODY);
      await expect(cards(page)).toHaveCount(0);

      await page.getByRole("button", { name: "Retry" }).click();
      await expect(card(page, "Recovered.")).toBeVisible();
      expect(seen).toHaveLength(2);
      expect(seen[1].instruction).toBe(seen[0].instruction); // Retry resends the same request
    });
  }

  test("Dismiss closes the error bar", async ({ page }) => {
    mockSuggest(page, [{ status: 500, json: { error: { code: "server_error", message: "Boom." } } }]);
    await selectBodyAndQuickAction(page);
    await expect(page.locator("section [role=alert]")).toBeVisible();
    await page.getByRole("button", { name: /Dismiss/ }).click();
    await expect(panel(page)).toHaveCount(0);
  });

  test("200 with JSON that lacks `edits` does not crash the editor", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    mockSuggest(page, [{ json: { summary: "No edits field", model: "mock" } }, { json: response(edit("b3", "Recovered.")) }]);
    await selectBodyAndQuickAction(page);
    // Either an error message or "No changes suggested" is acceptable; an uncaught exception is not.
    await expect(panel(page)).toContainText(/No changes suggested|failed|error/i);
    expect(pageErrors).toEqual([]);
    await expect(editor(page)).toContainText(BODY);
  });

  test("edit that targets an unknown block is ignored", async ({ page }) => {
    mockSuggest(page, [{ json: response(edit("b99", "Ghost edit.")) }]);
    await selectBodyAndQuickAction(page);
    await expect(panel(page)).toContainText("No changes suggested");
    await expect(cards(page)).toHaveCount(0);
  });

  test("edit that targets a non-selected block is not shown as a card", async ({ page }) => {
    // Selection scope: only b3 is editable, but the model also returns b1.
    mockSuggest(page, [{ json: response(edit("b1", "Sneaky."), edit("b3", "Allowed.")) }]);
    await selectBodyAndQuickAction(page);
    await expect(card(page, "Allowed.")).toBeVisible();
    await expect(card(page, "Sneaky.")).toHaveCount(0);
  });

  test("an empty edits list shows 'No changes suggested' with the summary, and Dismiss closes it", async ({ page }) => {
    mockSuggest(page, [{ json: { summary: "Already concise.", model: "mock", edits: [] } }]);
    await selectBodyAndQuickAction(page);
    await expect(panel(page)).toContainText("No changes suggested. Already concise.");
    await expect(cards(page)).toHaveCount(0);
    await expect(editor(page)).toContainText(BODY);
    await panel(page).getByRole("button", { name: "Dismiss" }).click();
    await expect(panel(page)).toHaveCount(0);
  });

  test("a slow response shows the loading state, then the card", async ({ page }) => {
    mockSuggest(page, [{ json: response(edit("b3", "SlowFine")), delayMs: 1000 }]);
    await selectBodyAndQuickAction(page);
    await expect(page.getByText("Asking the AI")).toBeVisible();
    await expect(card(page, "SlowFine")).toBeVisible();
    await expect(page.getByText("Asking the AI")).toHaveCount(0);
  });
});

test.describe("view toggle", () => {
  test("switching to Markdown clears the session; the document is unchanged on return", async ({ page }) => {
    mockSuggest(page, [{ json: TWO_EDITS }]);
    await askWholeDocument(page);
    await expect(cards(page)).toHaveCount(2);

    await page.getByRole("tab", { name: "Markdown" }).click();
    const source = page.getByLabel("Markdown source");
    await expect(source).toBeVisible();
    await expect(source).toHaveValue(new RegExp(BODY));
    await expect(source).not.toHaveValue(/Body rewritten\./);

    await page.getByRole("tab", { name: "Editor" }).click();
    await expect(editor(page)).toContainText(BODY);
    await expect(cards(page)).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
  });

  test("switching away while a request is in flight drops its late response", async ({ page }) => {
    mockSuggest(page, [{ json: response(edit("b3", "LateX")), delayMs: 1000 }]);
    await selectBodyAndQuickAction(page);
    await expect(page.getByText("Asking the AI")).toBeVisible();
    await page.getByRole("tab", { name: "Markdown" }).click();
    await page.waitForTimeout(1400);
    await page.getByRole("tab", { name: "Editor" }).click();
    await expect(editor(page)).toContainText(BODY);
    await expect(cards(page)).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
  });

  test("Ctrl+K does nothing in the Markdown view", async ({ page }) => {
    await page.getByRole("tab", { name: "Markdown" }).click();
    await page.getByLabel("Markdown source").click();
    await page.keyboard.press("Control+k");
    await expect(page.getByLabel("Instruction for the AI")).toHaveCount(0);
  });
});

test.describe("insert on an empty line / empty document", () => {
  test("Ctrl+K on an empty document inserts at the start", async ({ page }) => {
    const seen = mockSuggest(page, [{ json: response(edit("start", "# Fresh start", "insert_after")) }]);
    await editor(page).click();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Backspace");
    await expect(editor(page)).not.toContainText("Welcome to your AI co-author");

    await page.keyboard.press("Control+k");
    await expect(page.getByLabel("Instruction for the AI")).toHaveAttribute("placeholder", /write here/);
    await page.getByLabel("Instruction for the AI").fill("write a title");
    await page.keyboard.press("Enter");
    await expect(cards(page)).toHaveCount(1);
    expect(seen[0]).toMatchObject({ mode: "insert", insertAfter: "start" });

    await page.getByRole("button", { name: "✓ Accept" }).click();
    await expect(page.locator(".ProseMirror h1")).toHaveText("Fresh start");
  });

  test("Ctrl+K on an empty line in the middle inserts after the previous block, and Esc closes the form", async ({ page }) => {
    const seen = mockSuggest(page, [{ json: response(edit("b2", "Inserted paragraph.", "insert_after")) }]);
    await page.locator(".ProseMirror h2", { hasText: "Why it exists" }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");

    await page.keyboard.press("Control+k");
    await expect(page.getByLabel("Instruction for the AI")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    expect(seen).toHaveLength(0); // Esc sends nothing

    await page.keyboard.press("Control+k");
    await page.getByLabel("Instruction for the AI").fill("add a line");
    await page.keyboard.press("Enter");
    await expect(card(page, "Inserted paragraph.")).toBeVisible();
    expect(seen[0]).toMatchObject({ mode: "insert", insertAfter: "b2" });

    await page.getByRole("button", { name: "✓ Accept" }).click();
    const inserted = page.locator(".ProseMirror p", { hasText: "Inserted paragraph." });
    await expect(inserted).toBeVisible();
    // It lands right after the heading, before the "Our team..." paragraph.
    const order = await editor(page).locator("> *").allTextContents();
    expect(order.findIndex((t) => t.includes("Inserted paragraph."))).toBe(order.findIndex((t) => t.includes("Why it exists")) + 1);
  });

  test("blank instruction cannot be submitted", async ({ page }) => {
    const seen = mockSuggest(page, [{ json: response(edit("b3", "x")) }]);
    await page.locator(".ProseMirror p", { hasText: BODY }).click({ clickCount: 3 });
    await page.keyboard.press("Control+k");
    await page.getByLabel("Instruction for the AI").fill("   ");
    await expect(page.getByRole("button", { name: "Ask AI", exact: true }).last()).toBeDisabled();
    await page.keyboard.press("Enter");
    expect(seen).toHaveLength(0);
  });
});
