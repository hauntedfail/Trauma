import { createServer, type Server, type ServerResponse } from "node:http";

import { expect, test, type Page } from "@playwright/test";

import {
  inspectE2eFixtureValues,
  materializeE2eFixture,
  mutateE2eFixtureState,
} from "./bun-fixture";

const READER_MEMORY_ID = "018f04a2-3c6f-7c88-9a8b-8c99a9b7f101";
const SECOND_READER_MEMORY_ID = "018f04a2-3c6f-7c88-9a8b-8c99a9b7f102";
const TOC_SCROLL_MEMORY_ID = "018f04a2-3c6f-7c88-9a8b-8c99a9b7f103";
const TODAY_FIXTURE_MEMORY_ID = "018f2d6d-7cbd-7a4c-8d32-9f0b5f0ef901";

async function openReaderLandmarkPanel(page: Page) {
  const rail = page.locator("[data-reader-landmark-rail]");
  await expect(rail).toBeVisible();
  const panel = rail.locator("[data-reader-landmark-panel]");
  if ((await panel.count()) === 0) {
    await rail.hover();
  }
  await expect(panel).toBeVisible();
  return panel;
}

async function openReaderTranslatePopover(page: Page) {
  const dialog = page.locator("#reader-translate-popover");
  if ((await dialog.count()) === 0) {
    await page.locator("[data-reader-translate-trigger]").click();
  }
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openReaderDetailsPopover(page: Page) {
  const dialog = page.locator("#reader-details-popover");
  if ((await dialog.count()) === 0) {
    await page.locator("[data-reader-details-trigger]").click();
  }
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openReaderPsychiatristSheet(page: Page) {
  const sheet = page.locator("#reader-psychiatrist-sheet");
  if ((await sheet.count()) === 0) {
    await page.keyboard.press("]");
  }
  await expect(sheet).toBeVisible();
  return sheet;
}

test.describe.configure({ mode: "serial" });

test("renders a fixture memory in reader mode", async ({ page }) => {
  await createReaderFixture();

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);

  await expect(page.locator("[data-reader-topbar]")).toContainText("Fixture Reader");
  await expect(page.getByRole("heading", { name: "Fixture Reader" })).toBeVisible();
  const landmarkPanel = await openReaderLandmarkPanel(page);
  const detailsLink = landmarkPanel.getByRole("link", {
    exact: true,
    name: "Details",
  });
  await expect(detailsLink).toBeVisible();
  await expect(page.locator("#details")).toBeVisible();
  await detailsLink.click();
  await expect(page).toHaveURL(new RegExp(`/memories/${READER_MEMORY_ID}#details$`));
  await expect(page.locator("[data-reader-content]").getByText("Curated markdown body")).toBeVisible();
  await expect(page.locator("mark[data-flashback-id='flashback-fixture']")).toContainText(
    "saved flashback",
  );

  await page.evaluate((memoryId) => {
    const link = document.createElement("a");
    link.href = `/memories/${memoryId}`;
    link.textContent = "Open second reader fixture";
    document.body.append(link);
  }, SECOND_READER_MEMORY_ID);
  await page.getByRole("link", { name: "Open second reader fixture" }).click();

  await expect(page).toHaveURL(new RegExp(`/memories/${SECOND_READER_MEMORY_ID}$`));
  await expect(page.getByRole("heading", { name: "Second Fixture Reader" })).toBeVisible();
  await expect(page.getByText("Second reader body")).toBeVisible();
  await expect(page.getByText("Curated markdown body")).toHaveCount(0);
});

test("uses remembered translation defaults and cancels the popover on dismissal", async ({
  page,
}) => {
  await createReaderFixture();
  await seedReaderTranslationDefaults();
  let translationStartCount = 0;
  let translationDefaultsRequestCount = 0;
  let releaseTranslationDefaults: () => void = () => undefined;
  const translationDefaultsGate = new Promise<void>((resolve) => {
    releaseTranslationDefaults = resolve;
  });
  await page.route("**/api/settings/codex-models", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        models: [
          {
            id: "frontier",
            model: "gpt-5.5",
            displayName: "GPT-5.5",
            description: "Frontier model",
            isDefault: true,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: ["low", "medium", "high"],
          },
          {
            id: "fast",
            model: "gpt-5.3",
            displayName: "GPT-5.3",
            description: "Fast model",
            isDefault: false,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: ["medium", "high"],
          },
        ],
      }),
    });
  });
  await page.route(
    `**/api/memories/${READER_MEMORY_ID}/translations`,
    async (route) => {
      translationStartCount += 1;
      await route.fulfill({
        contentType: "application/json",
        status: 200,
        body: JSON.stringify({
          status: "current",
          job_id: "job-current",
          memory_id: READER_MEMORY_ID,
          lang_code: "ja-JP",
          source_hash: "sha256:source",
          output_path: `memories/${READER_MEMORY_ID}/ja-JP/CONTENT.md`,
          reader_url: `/memories/${READER_MEMORY_ID}`,
        }),
      });
    },
  );
  await page.route("**/api/settings/translation-defaults", async (route) => {
    translationDefaultsRequestCount += 1;
    const body = route.request().postDataJSON() as {
      language: string;
      model: string | null;
      reasoning_effort: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | null;
    };
    await translationDefaultsGate;
    await route.fulfill({
      contentType: "application/json",
      status: 200,
      body: JSON.stringify({
        translationTargetLanguage: body.language,
        codexTranslationModel: body.model,
        codexTranslationReasoningEffort: body.reasoning_effort,
        openaiAuth: {
          status: "enabled",
          provider: "codex",
          message: "Codex ChatGPT sign-in is enabled.",
        },
      }),
    });
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const dialog = await openReaderTranslatePopover(page);
  const modelSelect = dialog.getByLabel("Model", { exact: true });
  const effortSelect = dialog.getByLabel("Reasoning effort", { exact: true });
  await expect(dialog).toBeVisible();
  await expect(modelSelect).toHaveValue("gpt-5.5");
  await expect(effortSelect).toHaveValue("high");

  await modelSelect.selectOption("gpt-5.3");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(translationStartCount).toBe(0);

  await openReaderTranslatePopover(page);
  await expect(dialog).toBeVisible();
  await expect(modelSelect).toHaveValue("gpt-5.5");
  await expect(effortSelect).toHaveValue("high");
  await modelSelect.selectOption("gpt-5.3");
  await effortSelect.selectOption("medium");
  const defaultsRequest = page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/settings/translation-defaults") &&
      request.method() === "PATCH",
  );
  const translationRequest = page.waitForRequest(
    (request) =>
      request.url().endsWith(`/api/memories/${READER_MEMORY_ID}/translations`) &&
      request.method() === "POST",
  );
  const translateButton = dialog.getByRole("button", { name: "Translate" });
  await translateButton.click();
  await expect.poll(() => translationDefaultsRequestCount).toBe(1);
  await expect(translateButton).toBeDisabled();
  await dialog.locator("form").evaluate((form) => {
    form.dispatchEvent(new SubmitEvent("submit", {
      bubbles: true,
      cancelable: true,
    }));
  });
  await page.waitForTimeout(50);
  expect(translationDefaultsRequestCount).toBe(1);
  releaseTranslationDefaults();
  const [settingsRequest, request] = await Promise.all([
    defaultsRequest,
    translationRequest,
  ]);
  expect(settingsRequest.postDataJSON()).toEqual({
    language: "ja-JP",
    model: "gpt-5.3",
    reasoning_effort: "medium",
  });
  expect(request.postDataJSON()).toEqual({
    lang_code: "ja-JP",
    model: "gpt-5.3",
    reasoning_effort: "medium",
  });
  await expect.poll(() => translationStartCount).toBe(1);
});

test("deletes a memory from reader actions and returns to browse", async ({
  page,
}) => {
  await createReaderFixture();

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await expect(page.getByRole("heading", { name: "Fixture Reader" })).toBeVisible();

  const deleteResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/memories/${READER_MEMORY_ID}`) &&
      response.request().method() === "DELETE",
  );
  const detailsPopover = await openReaderDetailsPopover(page);
  await detailsPopover
    .getByRole("button", { name: "Memory actions for Fixture Reader" })
    .click();
  await page.getByRole("menuitem", { name: "Delete memory" }).click();
  const confirmation = page.getByRole("dialog", {
    name: "Delete memory Fixture Reader confirmation",
  });
  await expect(confirmation).toContainText(
    'Delete memory "Fixture Reader"? This action cannot be undone.',
  );
  await confirmation.getByRole("button", { name: "Delete memory" }).click();

  expect((await deleteResponse).status()).toBe(204);
  await expect(page).toHaveURL(/\/memories$/);
  await expect(page.getByText("Failed to delete memory.")).toHaveCount(0);

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await expect(page.getByRole("heading", { name: "Memory was not found." }))
    .toBeVisible();
});

test("keeps linked reader flashback anchors readable in non-normal themes", async ({
  page,
}) => {
  await createReaderFixture();

  for (const theme of [
    { brightness: "sun", name: "warm-light", surface: "normal" },
    { brightness: "sun", name: "paper-warm-light", surface: "paper" },
    { brightness: "night", name: "paper-black-dark", surface: "paper" },
  ] as const) {
    await setReaderTheme(page, theme.brightness, theme.surface);
    await page.goto(`/memories/${READER_MEMORY_ID}#flashback-fixture`);
    await waitForReaderReady(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.name);

    const targetStyle = await page.locator("mark#flashback-fixture").evaluate((mark) => {
      const style = getComputedStyle(mark);
      const rootStyle = getComputedStyle(document.documentElement);

      return {
        backgroundColor: style.backgroundColor,
        boxShadow: style.boxShadow,
        color: style.color,
        expectedBackground: rootStyle.getPropertyValue("--anchor-flashback-bg").trim(),
        expectedInk: rootStyle.getPropertyValue("--anchor-flashback-ink").trim(),
        expectedRing: rootStyle.getPropertyValue("--anchor-flashback-ring").trim(),
      };
    });

    expect(targetStyle.expectedBackground, theme.name).not.toBe("");
    expect(targetStyle.expectedInk, theme.name).not.toBe("");
    expect(targetStyle.expectedRing, theme.name).not.toBe("");
    expect(targetStyle.boxShadow, theme.name).not.toBe("none");
    expect(targetStyle.expectedBackground, theme.name).not.toBe("#ffe2a8");
    expect(targetStyle.expectedInk, theme.name).not.toBe("#3d2b12");
    expect(targetStyle.backgroundColor, theme.name).not.toBe("rgb(255, 226, 168)");
    expect(targetStyle.color, theme.name).not.toBe("rgb(61, 43, 18)");
  }
});

test("keeps sun reader links bright in normal and paper themes", async ({
  page,
}) => {
  await createReaderFixture();

  for (const theme of [
    { brightness: "sun", name: "warm-light", surface: "normal" },
    { brightness: "sun", name: "paper-warm-light", surface: "paper" },
  ] as const) {
    await setReaderTheme(page, theme.brightness, theme.surface);
    await page.goto(`/memories/${READER_MEMORY_ID}`);
    await waitForReaderReady(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.name);

    const detailsPopover = await openReaderDetailsPopover(page);
    const sourceLinkColor = await detailsPopover
      .getByRole("link", {
        name:
          "https://example.com/articles/a-very-long-reader-source-path-without-breakable-segments",
      })
      .evaluate((link) => getComputedStyle(link).color);
    const proseLinkColor = await page
      .getByRole("link", { name: "Reference link" })
      .evaluate((link) => getComputedStyle(link).color);
    const linkToken = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--link").trim(),
    );

    expect(linkToken, theme.name).toBe("#9a334a");
    expect(sourceLinkColor, theme.name).toBe("rgb(154, 51, 74)");
    expect(proseLinkColor, theme.name).toBe("rgb(154, 51, 74)");
  }
});

test("keeps the psychiatrist panel accessible across phone and desktop layouts", async ({
  page,
}) => {
  await createReaderFixture();
  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);

  for (const viewport of [
    { height: 844, kind: "phone", width: 390 },
    { height: 900, kind: "phone", width: 700 },
    { height: 900, kind: "desktop", width: 1041 },
  ] as const) {
    await page.setViewportSize({
      height: viewport.height,
      width: viewport.width,
    });

    if (viewport.kind === "phone") {
      await expect(page.getByRole("navigation", { name: "Primary tabs" })).toBeVisible();
    } else {
      await expect(page.getByRole("navigation", { name: "Primary tabs" })).toBeHidden();
    }
  }

  await openReaderPsychiatristSheet(page);
  await expect(
    page.getByRole("textbox", { name: "Message Psychiatrist" }),
  ).toBeVisible();
});

test("closes the topmost reader popup before the Details popover on Escape", async ({
  page,
}) => {
  await createReaderFixture();
  await installPsychiatristMock(page);

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);

  const detailsTrigger = page.locator("[data-reader-details-trigger]");
  const detailsPopover = await openReaderDetailsPopover(page);
  await expect(detailsPopover).toBeVisible();

  const actionsTrigger = detailsPopover.getByRole("button", {
    name: "Memory actions for Fixture Reader",
  });
  await actionsTrigger.click();
  const menu = page.getByRole("menu", {
    name: "Memory actions for Fixture Reader",
  });
  await expect(menu).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(detailsPopover).toBeVisible();
  await expect(actionsTrigger).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(detailsPopover).toHaveCount(0);
  await expect(detailsTrigger).toBeFocused();
});

test("coalesces pending reader model catalogs and retries after malformed 2xx", async ({
  page,
}) => {
  await createReaderFixture();
  let catalogRequestCount = 0;
  let releaseFirstCatalogRequest: () => void = () => undefined;
  const firstCatalogRequestGate = new Promise<void>((resolve) => {
    releaseFirstCatalogRequest = resolve;
  });
  let releaseRetryCatalogRequest: () => void = () => undefined;
  const retryCatalogRequestGate = new Promise<void>((resolve) => {
    releaseRetryCatalogRequest = resolve;
  });
  await page.route("**/api/settings/codex-models", async (route) => {
    catalogRequestCount += 1;
    if (catalogRequestCount === 1) {
      await firstCatalogRequestGate;
      await route.fulfill({
        contentType: "application/json",
        status: 200,
        body: JSON.stringify({ models: null }),
      });
      return;
    }

    await retryCatalogRequestGate;
    await route.fulfill({
      contentType: "application/json",
      status: 200,
      body: JSON.stringify({
        models: [
          {
            id: "frontier",
            model: "gpt-5.5",
            displayName: "GPT-5.5",
            description: "Frontier model",
            isDefault: true,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: ["low", "medium", "high"],
          },
        ],
      }),
    });
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const dialog = page.locator("#reader-translate-popover");

  try {
    await openReaderTranslatePopover(page);
    await expect(dialog).toBeVisible();
    await expect.poll(() => catalogRequestCount).toBe(1);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await openReaderTranslatePopover(page);
    await expect(dialog).toBeVisible();
    await expect.poll(() => catalogRequestCount).toBe(1);

    releaseFirstCatalogRequest();
    const alert = dialog.getByRole("alert");
    const retry = alert.getByRole("button", { name: /^Retry/ });
    const model = dialog.getByLabel("Model", { exact: true });
    await expect(alert).toContainText(
      "Codex model catalog response was invalid.",
    );
    await expect(retry).toBeEnabled();
    await expect(retry).toHaveAccessibleName("Retry model catalog");

    await retry.click();
    await expect.poll(() => catalogRequestCount).toBe(2);
    await expect(retry).toBeDisabled();
    await expect(retry).toHaveAccessibleName("Retrying model catalog...");
    await retry.evaluate((button: HTMLButtonElement) => button.click());
    expect(catalogRequestCount).toBe(2);

    releaseRetryCatalogRequest();
    await expect(
      model.locator('option[value="gpt-5.5"]'),
    ).toHaveCount(1);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect(model).toBeFocused();
    expect(catalogRequestCount).toBe(2);
  } finally {
    releaseFirstCatalogRequest();
    releaseRetryCatalogRequest();
  }
});

test("does not submit the psychiatrist prompt while an IME composition is active", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page);

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  const prompt = page.getByRole("textbox", { name: "Message Psychiatrist" });
  await expect(prompt).toBeEnabled();
  await prompt.fill("変換中の質問");

  await prompt.dispatchEvent("keydown", {
    bubbles: true,
    isComposing: true,
    key: "Enter",
    keyCode: 13,
  });

  expect(mock.startedRequests).toEqual([]);
  await expect(prompt).toHaveValue("変換中の質問");

  await prompt.press("Enter");
  await expect.poll(() => mock.startedRequests).toHaveLength(1);
  expect(mock.startedRequests[0]?.message).toBe("変換中の質問");
});

test("keeps psychiatrist transcript scrolling sticky only near the bottom", async ({
  page,
}) => {
  await createReaderFixture();
  await installPsychiatristMock(page, {
    initialPairs: [completedPsychiatristPair("Historical answer. ".repeat(320))],
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  const transcript = page.locator("[data-psychiatrist-transcript]");
  await expect(transcript).toBeVisible();
  await expect.poll(() => transcript.evaluate((element) =>
    element.scrollHeight - element.clientHeight - element.scrollTop
  )).toBeLessThanOrEqual(1);

  const prompt = page.getByRole("textbox", { name: "Message Psychiatrist" });
  await prompt.fill("Append a new transcript pair.");
  await prompt.press("Enter");
  await expect(page.getByText("Partial answer from the memory")).toBeVisible();
  await expect.poll(() => transcript.evaluate((element) =>
    element.scrollHeight - element.clientHeight - element.scrollTop
  )).toBeLessThanOrEqual(1);

  await transcript.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await dispatchPsychiatristEvent(page, {
    data: {
      pair_id: "pair-e2e-running",
      text: " Manual-scroll delta.",
    },
    turnId: "turn-e2e-running",
    type: "psychiatrist.answer.delta",
  });
  await expect(page.getByText("Manual-scroll delta.", { exact: false })).toBeVisible();
  await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBe(0);

  await transcript.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await dispatchPsychiatristEvent(page, {
    data: {
      pair_id: "pair-e2e-running",
      text: ` ${"Bottom-following delta. ".repeat(80)}`,
    },
    turnId: "turn-e2e-running",
    type: "psychiatrist.answer.delta",
  });
  await expect.poll(() => transcript.evaluate((element) =>
    element.scrollHeight - element.clientHeight - element.scrollTop
  )).toBeLessThanOrEqual(1);
});

test("bounds a 1000-pair psychiatrist transcript while keeping pinned rows reachable", async ({
  page,
}) => {
  await createReaderFixture();
  const initialPairs = Array.from(
    { length: 1_000 },
    (_, index) => completedPsychiatristPairAt(index),
  );
  initialPairs[100] = {
    ...initialPairs[100]!,
    retry_action: "allow_web_sources",
    retry_mode: "regenerate",
    retry_turn_id: "turn-history-100-retry",
  };
  await installPsychiatristMock(page, { initialPairs });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);

  const transcript = page.locator("[data-psychiatrist-transcript]");
  const rows = transcript.locator("[data-psychiatrist-pair]");
  const range = transcript.locator("[data-psychiatrist-transcript-range]");
  const older = transcript.getByRole("button", { exact: true, name: "Older" });
  const newer = transcript.getByRole("button", { exact: true, name: "Newer" });

  await expect(range).toHaveText(
    "Showing 977–1000 of 1000; 1 pinned pair also shown: " +
      "pair 101 (web-source retry).",
  );
  await expect(range).toHaveAttribute("aria-live", "polite");
  await expect(rows).toHaveCount(25);
  expect(await rows.count()).toBeLessThanOrEqual(26);
  await expect(page.getByText("Historical answer 999.", { exact: true })).toBeVisible();
  await expect(page.getByText("Historical answer 100.", { exact: true })).toBeVisible();
  await expect(older).toHaveAttribute("aria-controls", "psychiatrist-transcript");
  await expect(newer).toBeDisabled();

  await older.click();
  await expect(range).toHaveText(
    "Showing 953–976 of 1000; 1 pinned pair also shown: " +
      "pair 101 (web-source retry).",
  );
  await expect(rows).toHaveCount(25);
  await expect(page.getByText("Historical answer 975.", { exact: true })).toBeVisible();
  await expect(page.getByText("Historical answer 999.", { exact: true })).toHaveCount(0);
  await expect(newer).toBeEnabled();

  await newer.click();
  await expect(range).toHaveText(
    "Showing 977–1000 of 1000; 1 pinned pair also shown: " +
      "pair 101 (web-source retry).",
  );
  await expect(rows).toHaveCount(25);

  const prompt = page.getByRole("textbox", { name: "Message Psychiatrist" });
  await prompt.fill("Keep the active answer reachable on an older page.");
  await prompt.press("Enter");
  await expect(page.getByText("Partial answer from the memory", { exact: false }))
    .toBeVisible();
  await expect(range).toHaveText("Showing 978–1001 of 1001.");
  await expect(rows).toHaveCount(24);

  await older.click();
  await expect(range).toHaveText(
    "Showing 954–977 of 1001; 1 pinned pair also shown: pair 1001 (active).",
  );
  await expect(page.getByText("Partial answer from the memory", { exact: false }))
    .toBeVisible();
  await expect(rows).toHaveCount(25);
  expect(await rows.count()).toBeLessThanOrEqual(26);
  await expect(older).toBeFocused();
  await transcript.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });

  await dispatchPsychiatristEvent(page, {
    data: {
      pair_id: "pair-e2e-running",
      text: " Window-pinned delta.",
    },
    turnId: "turn-e2e-running",
    type: "psychiatrist.answer.delta",
  });

  await expect(page.getByText("Window-pinned delta.", { exact: false })).toBeVisible();
  await expect(older).toBeFocused();
  await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await rows.count()).toBeLessThanOrEqual(26);
});

test("projects only public Psychiatrist citations as links for persisted and SSE answers", async ({
  page,
}) => {
  await createReaderFixture();
  const persistedPair = completedPsychiatristPair("Persisted cited answer.");
  persistedPair.assistant_response!.source_citations = [
    {
      source_id: "source-persisted-safe",
      title: "Persisted safe source",
      url: "https://example.com/persisted",
    },
    {
      source_id: "source-persisted-unsafe",
      title: "Persisted unsafe source",
      url: "javascript:alert(1)",
    },
  ];
  await installPsychiatristMock(page, { initialPairs: [persistedPair] });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);

  await expect(page.getByRole("link", { name: "Persisted safe source" }))
    .toHaveAttribute("href", "https://example.com/persisted");
  await expect(page.getByText("Persisted unsafe source", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Persisted unsafe source" })).toHaveCount(0);

  const prompt = page.getByRole("textbox", { name: "Message Psychiatrist" });
  await prompt.fill("Answer with streamed citations.");
  await prompt.press("Enter");
  await expect(page.getByText("Partial answer from the memory", { exact: false }))
    .toBeVisible();
  await dispatchPsychiatristEvent(page, {
    data: {
      pair_id: "pair-e2e-running",
      source_citations: [
        {
          future_field: true,
          source_id: "source-stream-safe",
          title: "Streamed safe source",
          url: "http://example.com/streamed",
        },
        {
          source_id: "source-stream-unsafe",
          title: "Streamed unsafe source",
          url: "http://127.0.0.1/private",
        },
      ],
      text: "Streamed cited answer.",
    },
    turnId: "turn-e2e-running",
    type: "psychiatrist.answer.completed",
  });

  await expect(page.getByRole("link", { name: "Streamed safe source" }))
    .toHaveAttribute("href", "http://example.com/streamed");
  await expect(page.getByText("Streamed unsafe source", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Streamed unsafe source" })).toHaveCount(0);
});

test("keeps visible Psychiatrist process rows bounded and useful", async ({ page }) => {
  await createReaderFixture();
  await installPsychiatristMock(page);

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  const prompt = page.getByRole("textbox", { name: "Message Psychiatrist" });
  await prompt.fill("Show bounded progress.");
  await prompt.press("Enter");
  await expect(page.getByText("Reading stored context", { exact: true })).toBeVisible();

  for (let index = 0; index < 8; index += 1) {
    await dispatchPsychiatristEvent(page, {
      data: { pair_id: "pair-e2e-running", text: `  Phase   ${index}  ` },
      turnId: "turn-e2e-running",
      type: "psychiatrist.process.delta",
    });
  }
  for (const text of ["Phase 7", "   ", "credential token /private/secret"]) {
    await dispatchPsychiatristEvent(page, {
      data: { pair_id: "pair-e2e-running", text },
      turnId: "turn-e2e-running",
      type: "psychiatrist.process.delta",
    });
  }

  const runningPair = page.locator('[data-psychiatrist-pair="pair-e2e-running"]');
  await expect(runningPair.locator("[data-psychiatrist-process]")).toHaveCount(8);
  await expect(runningPair.getByText("Reading stored context", { exact: true })).toBeVisible();
  await expect(runningPair.getByText("Phase 0", { exact: true })).toHaveCount(0);
  for (let index = 1; index < 8; index += 1) {
    await expect(runningPair.getByText(`Phase ${index}`, { exact: true })).toBeVisible();
  }
  await expect(page.getByText("Partial answer from the memory", { exact: false }))
    .toBeVisible();
});

test("hands loading Psychiatrist focus from Close to the enabled prompt", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, { deferThreadRequests: [1] });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await expect.poll(() => mock.releaseThread !== undefined).toBe(true);
  await expect(page.getByRole("button", { exact: true, name: "Close" })).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" })).toBeDisabled();

  mock.releaseThread?.();
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" })).toBeEnabled();
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" })).toBeFocused();
});

test("does not steal focus moved by the user during Psychiatrist loading", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, { deferThreadRequests: [1] });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const trigger = page.locator("[data-reader-details-trigger]");
  await openReaderPsychiatristSheet(page);
  await expect.poll(() => mock.releaseThread !== undefined).toBe(true);
  await expect(page.getByRole("button", { exact: true, name: "Close" })).toBeFocused();
  await trigger.focus();

  mock.releaseThread?.();
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" })).toBeEnabled();
  await expect(trigger).toBeFocused();
});

test("does not steal focus when Psychiatrist loading resolves after close", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, { deferThreadRequests: [1] });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const returnTarget = page.locator("[data-reader-content]");
  await returnTarget.focus();
  await openReaderPsychiatristSheet(page);
  await expect.poll(() => mock.releaseThread !== undefined).toBe(true);
  await expect(page.getByRole("button", { exact: true, name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Psychiatrist" })).toHaveCount(0);
  await expect(returnTarget).toBeFocused();

  const threadResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/api/memories/${READER_MEMORY_ID}/psychiatrist/threads`)
  );
  mock.releaseThread?.();
  await threadResponse;
  await expect(page.getByRole("region", { name: "Psychiatrist" })).toHaveCount(0);
  await expect(returnTarget).toBeFocused();
});

test("closes a malformed terminal stream and reconciles once from the canonical thread", async ({
  page,
}) => {
  await createReaderFixture();
  const turnId = "turn-e2e-real-sse";
  const pairId = "pair-e2e-real-sse";
  const transport = await createControlledPsychiatristSseTransport({ pairId, turnId });
  try {
    await page.addInitScript(() => {
      const state = window as typeof window & {
        __psychiatristNativeEventSourceCloseCount?: number;
      };
      const NativeEventSource = window.EventSource;
      state.__psychiatristNativeEventSourceCloseCount = 0;
      class TrackedEventSource extends NativeEventSource {
        override close() {
          state.__psychiatristNativeEventSourceCloseCount =
            (state.__psychiatristNativeEventSourceCloseCount ?? 0) + 1;
          super.close();
        }
      }
      Object.defineProperty(window, "EventSource", {
        configurable: true,
        value: TrackedEventSource,
      });
    });
    const mock = await installPsychiatristMock(page, {
      eventUrlForTurn: () => transport.eventUrl,
      sendTurns: [{ pairId, turnId }],
      useFakeEventSource: false,
    });

    await page.goto(`/memories/${READER_MEMORY_ID}`);
    await waitForReaderReady(page);
    await openReaderPsychiatristSheet(page);
    await page.locator("#psychiatrist-prompt").fill("Exercise the real SSE transport.");
    await page.getByRole("button", { name: "Send" }).click();

    await expect.poll(() => transport.requestedUrls.length).toBe(1);
    const requestedUrl = new URL(transport.requestedUrls[0]!, transport.origin);
    expect(requestedUrl.pathname).toBe(
      `/api/memories/${READER_MEMORY_ID}/psychiatrist/threads/thread-e2e` +
        `/turns/${turnId}/events`,
    );
    expect(requestedUrl.searchParams.get("variant_kind")).toBe("source");
    await expect(page.getByText("Real SSE process update.")).toBeVisible();
    await expect(page.getByText("Real SSE partial answer.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();
    expect(transport.clientClosed()).toBe(false);

    mock.completeActiveTurn?.("Canonical answer after malformed terminal.");
    transport.sendMalformedTerminalAndClose();

    await expect.poll(() => mock.threadRequests).toBe(2);
    await expect(page.getByText("Canonical answer after malformed terminal."))
      .toBeVisible();
    await expect(page.getByRole("button", { exact: true, name: "Stop" })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Message Psychiatrist" }))
      .toBeEnabled();
    expect(mock.cancelRequests).toBe(0);
    expect(transport.requestedUrls).toHaveLength(1);
    await expect.poll(() => page.evaluate(() =>
      (window as typeof window & {
        __psychiatristNativeEventSourceCloseCount?: number;
      }).__psychiatristNativeEventSourceCloseCount ?? 0
    )).toBeGreaterThan(0);
  } finally {
    await transport.close();
  }
});

test("shows Retry when malformed-terminal canonical reconciliation fails", async ({
  page,
}) => {
  await createReaderFixture();
  const turnId = "turn-e2e-real-sse-failed-reload";
  const pairId = "pair-e2e-real-sse-failed-reload";
  const transport = await createControlledPsychiatristSseTransport({ pairId, turnId });
  try {
    const mock = await installPsychiatristMock(page, {
      eventUrlForTurn: () => transport.eventUrl,
      sendTurns: [{ pairId, turnId }],
      threadFailureRequests: [2],
      useFakeEventSource: false,
    });

    await page.goto(`/memories/${READER_MEMORY_ID}`);
    await waitForReaderReady(page);
    await openReaderPsychiatristSheet(page);
    await page.getByRole("textbox", { name: "Message Psychiatrist" })
      .fill("Reconcile a failed canonical reload.");
    await page.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => transport.requestedUrls.length).toBe(1);

    transport.sendMalformedTerminalAndClose();

    await expect.poll(() => mock.threadRequests).toBe(2);
    await expect(page.getByRole("button", { name: "Retry thread load" })).toBeVisible();
    expect(mock.cancelRequests).toBe(0);
    expect(transport.requestedUrls).toHaveLength(1);
  } finally {
    await transport.close();
  }
});

test("caps malformed-terminal canonical reconciliation at one automatic reload per turn", async ({
  page,
}) => {
  await createReaderFixture();
  const turnId = "turn-e2e-real-sse-budget";
  const pairId = "pair-e2e-real-sse-budget";
  const transport = await createControlledPsychiatristSseTransport({ pairId, turnId });
  try {
    const mock = await installPsychiatristMock(page, {
      eventUrlForTurn: () => transport.eventUrl,
      sendTurns: [{ pairId, turnId }],
      useFakeEventSource: false,
    });

    await page.goto(`/memories/${READER_MEMORY_ID}`);
    await waitForReaderReady(page);
    await openReaderPsychiatristSheet(page);
    await page.getByRole("textbox", { name: "Message Psychiatrist" })
      .fill("Bound malformed terminal recovery.");
    await page.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => transport.requestedUrls.length).toBe(1);

    transport.sendMalformedTerminalAndClose();
    await expect.poll(() => mock.threadRequests).toBe(2);
    await expect.poll(() => transport.requestedUrls.length).toBe(2);

    transport.sendMalformedTerminalAndClose();
    await expect(page.getByRole("button", { name: "Retry thread load" })).toBeVisible();
    expect(mock.threadRequests).toBe(2);
    expect(mock.cancelRequests).toBe(0);
    expect(transport.requestedUrls).toHaveLength(2);
  } finally {
    await transport.close();
  }
});

test("keeps a running psychiatrist turn alive across navigation, reload, and explicit Stop", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page);

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await installFakeEventSource(page);
  await openReaderPsychiatristSheet(page);
  await expect(page.getByRole("region", { name: "Psychiatrist" })).toBeVisible();

  await page.locator("#psychiatrist-prompt").fill("What does this memory say?");
  await page.getByRole("button", { name: "Send" }).click();

  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(page.getByText("Reading stored context")).toBeVisible();
  await expect(page.getByText("Partial answer from the memory")).toBeVisible();
  expect(mock.cancelRequests).toBe(0);
  expect(mock.startedRequests).toEqual([
    {
      message: "What does this memory say?",
      web_source_permission: "deny",
    },
  ]);

  await page.goto("/memories");
  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await installFakeEventSource(page);
  await openReaderPsychiatristSheet(page);
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(page.getByText("Partial answer from the memory")).toBeVisible();
  expect(mock.cancelRequests).toBe(0);

  await page.reload();
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(page.getByText("Partial answer from the memory")).toBeVisible();
  const eventSourceUrls = await page.evaluate(() =>
    ((window as unknown as { __psychiatristEventSourceUrls?: string[] })
      .__psychiatristEventSourceUrls ?? [])
  );
  expect(eventSourceUrls.some((url) => url.includes("turn-e2e-running"))).toBe(true);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText("Partial answer from the memory")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  expect(mock.cancelRequests).toBe(1);
});

test("reloads the canonical psychiatrist thread when completion wins the Stop race", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, {
    cancelResults: ["completed"],
    deferNextCancel: true,
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Finish while Stop races.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Partial answer from the memory")).toBeVisible();

  const stopClick = page.getByRole("button", { name: "Stop" }).click();

  await expect.poll(() => mock.releaseCancel !== undefined).toBe(true);
  await expect(page.getByRole("button", { name: "Stopping…" })).toBeDisabled();
  await expect(page.getByRole("button", { exact: true, name: "Stop" })).toHaveCount(0);
  mock.releaseCancel?.();
  await stopClick;

  await expect(page.getByText("Canonical answer completed before cancellation."))
    .toBeVisible();
  await expect(page.getByText("Partial answer from the memory")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" }))
    .toBeEnabled();
  expect(mock.threadRequests).toBeGreaterThan(1);
});

test("keeps a terminal psychiatrist turn final when its pending Stop request later fails", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, {
    deferNextCancel: true,
    rejectNextCancel: true,
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Finish before Stop returns.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();

  const stopClick = page.getByRole("button", { name: "Stop" }).click();
  await expect.poll(() => mock.releaseCancel !== undefined).toBe(true);
  await dispatchPsychiatristEvent(page, {
    data: {
      pair_id: "pair-e2e-running",
      source_citations: [],
      text: "Terminal answer won the Stop race.",
    },
    turnId: "turn-e2e-running",
    type: "psychiatrist.answer.completed",
  });
  mock.releaseCancel?.();
  await stopClick;

  await expect(page.getByText("Terminal answer won the Stop race.")).toBeVisible();
  await expect(page.getByRole("button", { exact: true, name: "Stop" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" }))
    .toBeEnabled();
});

test("adopts a canonical successor after a successful canceled response", async ({
  page,
}) => {
  await createReaderFixture();
  await installPsychiatristMock(page, {
    activeTurnAfterCancel: {
      pairId: "pair-e2e-successor",
      turnId: "turn-e2e-successor",
    },
    cancelResults: ["canceled"],
    sendTurns: [{ pairId: "pair-e2e-old", turnId: "turn-e2e-old" }],
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Cancel only the old turn.");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { exact: true, name: "Stop" }).click();

  await expect(page.getByRole("button", { exact: true, name: "Stop" })).toBeEnabled();
  await expect.poll(async () => page.evaluate(() =>
    ((window as unknown as { __psychiatristEventSourceUrls?: string[] })
      .__psychiatristEventSourceUrls ?? [])
      .some((url) => url.includes("turn-e2e-successor"))
  )).toBe(true);
});

test("becomes idle when a rejected cancel response persisted cancellation", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, {
    canonicalizeRejectedCancel: true,
    rejectNextCancel: true,
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("The server may cancel despite the response.");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { exact: true, name: "Stop" }).click();

  await expect(page.getByRole("button", { exact: true, name: "Stop" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  await expect.poll(() => mock.threadRequests).toBeGreaterThan(1);
});

test("restores the exact old active turn after an ambiguous cancel failure", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, {
    rejectNextCancel: true,
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Keep running if canonical state says so.");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { exact: true, name: "Stop" }).click();

  await expect.poll(() => mock.threadRequests).toBeGreaterThan(1);
  await expect(page.getByRole("button", { exact: true, name: "Stop" })).toBeEnabled();
  await expect(page.getByRole("alert").filter({
    hasText: "Psychiatrist could not finish. Retry when ready.",
  })).toBeVisible();
});

test("keeps canceled Stop non-repeatable until failed reconciliation is retried", async ({
  page,
}) => {
  await createReaderFixture();
  await installPsychiatristMock(page, {
    cancelResults: ["canceled"],
    threadFailureRequests: [2],
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Retry canonical reconciliation.");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { exact: true, name: "Stop" }).click();

  await expect(page.getByRole("button", { exact: true, name: "Stop" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stopping…" })).toBeDisabled();
  await page.getByRole("button", { name: "Retry thread load" }).click();
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" }))
    .toBeEnabled();
});

test("adopts a different canonical active turn after the stopped turn completed", async ({
  page,
}) => {
  await createReaderFixture();
  await installPsychiatristMock(page, {
    activeTurnAfterCancel: {
      pairId: "pair-e2e-running",
      turnId: "turn-e2e-canonical-active",
    },
    cancelResults: ["completed"],
    sendTurns: [{ pairId: "pair-e2e-old", turnId: "turn-e2e-old" }],
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Stop the old turn only.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();
  await page.getByRole("button", { name: "Stop" }).click();

  await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();
  await expect.poll(async () => page.evaluate(() =>
    ((window as unknown as { __psychiatristEventSourceUrls?: string[] })
      .__psychiatristEventSourceUrls ?? [])
      .some((url) => url.includes("turn-e2e-canonical-active"))
  )).toBe(true);
});

test("clears stopping when Stop reload resumes a different idle thread", async ({
  page,
}) => {
  await createReaderFixture();
  await installPsychiatristMock(page, {
    cancelResults: ["completed"],
    sendTurns: [{ pairId: "pair-e2e-old", turnId: "turn-e2e-old" }],
    threadIdAfterCancel: "thread-e2e-next",
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Finish on the old thread.");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { exact: true, name: "Stop" }).click();

  await expect(page.getByRole("button", { name: "Stopping…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" }))
    .toBeEnabled();
});

test("adopts a successor active turn from a different Stop-reload thread", async ({
  page,
}) => {
  await createReaderFixture();
  await installPsychiatristMock(page, {
    activeTurnAfterCancel: {
      pairId: "pair-e2e-successor",
      turnId: "turn-e2e-successor",
    },
    cancelResults: ["completed"],
    sendTurns: [{ pairId: "pair-e2e-old", turnId: "turn-e2e-old" }],
    threadIdAfterCancel: "thread-e2e-next",
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Adopt the successor thread turn.");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { exact: true, name: "Stop" }).click();

  await expect(page.getByRole("button", { exact: true, name: "Stop" })).toBeEnabled();
  await expect.poll(async () => page.evaluate(() =>
    ((window as unknown as { __psychiatristEventSourceUrls?: string[] })
      .__psychiatristEventSourceUrls ?? [])
      .some((url) =>
        url.includes("/threads/thread-e2e-next/") &&
        url.includes("turn-e2e-successor")
      )
  )).toBe(true);
});

test("does not carry a historical web-source retry into a successor active turn", async ({
  page,
}) => {
  await createReaderFixture();
  const historicalRetryPair = {
    ...completedPsychiatristPair("Historical answer requiring sources."),
    pair_id: "pair-e2e-historical",
    retry_action: "allow_web_sources" as const,
    retry_mode: "regenerate" as const,
    retry_turn_id: "turn-e2e-historical-retry",
    turn_id: "turn-e2e-historical",
  };
  const mock = await installPsychiatristMock(page, {
    activeTurnAfterCancel: {
      pairId: "pair-e2e-successor",
      turnId: "turn-e2e-successor",
    },
    cancelResults: ["completed"],
    initialPairs: [historicalRetryPair],
    sendTurns: [{ pairId: "pair-e2e-old", turnId: "turn-e2e-old" }],
    threadIdAfterCancel: "thread-e2e-next",
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Run the successor without stale approval UI.");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { exact: true, name: "Stop" }).click();

  await expect.poll(() => mock.threadRequests).toBeGreaterThan(1);
  await expect(page.getByRole("button", {
    name: "Allow web sources for this turn",
  })).toHaveCount(0);
  await expect(page.getByRole("alert").filter({
    hasText: "Allow web search/source lookup for this answer to continue.",
  })).toHaveCount(0);
  await expect(page.getByRole("button", { exact: true, name: "Stop" })).toBeEnabled();
});

test("keeps Stop unavailable while a psychiatrist turn is starting", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, { deferNextSend: true });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Wait for identifiers.");
  const sendClick = page.getByRole("button", { name: "Send" }).click();

  await expect(page.getByRole("button", { name: "Starting…" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await expect.poll(() => mock.releaseSend !== undefined).toBe(true);
  mock.releaseSend?.();
  await sendClick;
  await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();
});

test("keeps psychiatrist actions disabled until thread loading succeeds and can retry", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, {
    deferThreadRequests: [2],
    threadFailures: 1,
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);

  const close = page.getByRole("button", { exact: true, name: "Close" });
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" }))
    .toBeDisabled();
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Retry thread load" })).toBeVisible();
  await expect(page.getByRole("alert"))
    .toContainText("Start the Codex app-server, then retry Psychiatrist.");
  await expect(close).toBeFocused();
  await close.press("Tab");
  await expect(page.getByRole("button", { name: "Retry thread load" })).toBeFocused();

  await page.getByRole("button", { name: "Retry thread load" }).click();

  await expect.poll(() => mock.releaseThread !== undefined).toBe(true);
  await expect(close).toBeFocused();
  mock.releaseThread?.();
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" }))
    .toBeEnabled();
  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" }))
    .toBeFocused();
  await expect(page.getByRole("button", { name: "Retry thread load" })).toHaveCount(0);
});

test("does not steal Psychiatrist retry focus moved by the user", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, {
    deferThreadRequests: [2],
    threadFailures: 1,
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const trigger = page.locator("[data-reader-details-trigger]");
  await openReaderPsychiatristSheet(page);
  await page.getByRole("button", { name: "Retry thread load" }).click();

  await expect.poll(() => mock.releaseThread !== undefined).toBe(true);
  await expect(page.getByRole("button", { exact: true, name: "Close" })).toBeFocused();
  await trigger.focus();
  mock.releaseThread?.();

  await expect(page.getByRole("textbox", { name: "Message Psychiatrist" }))
    .toBeEnabled();
  await expect(trigger).toBeFocused();
});

test("native-disables every Regenerate action while a psychiatrist turn is busy", async ({
  page,
}) => {
  await createReaderFixture();
  const secondPair = {
    ...completedPsychiatristPair("Second completed answer."),
    pair_id: "pair-e2e-second",
    turn_id: "turn-e2e-second",
  };
  const mock = await installPsychiatristMock(page, {
    deferNextRegenerate: true,
    initialPairs: [
      completedPsychiatristPair("First completed answer."),
      secondPair,
    ],
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  const regenerateButtons = page.getByRole("button", { name: "Regenerate" });
  await expect(regenerateButtons).toHaveCount(2);
  const regenerateClick = regenerateButtons.first().click();

  await expect.poll(() => mock.releaseRegenerate !== undefined).toBe(true);
  await expect(regenerateButtons.nth(0)).toBeDisabled();
  await expect(regenerateButtons.nth(1)).toBeDisabled();
  mock.releaseRegenerate?.();
  await regenerateClick;
});

test("keeps a newer psychiatrist turn running when the stopped stream delivers a late terminal event", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, {
    sendTurns: [
      { pairId: "pair-e2e-old", turnId: "turn-e2e-old" },
      { pairId: "pair-e2e-new", turnId: "turn-e2e-new" },
    ],
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);

  await page.locator("#psychiatrist-prompt").fill("Start the old turn.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();

  await page.locator("#psychiatrist-prompt").fill("Start the newer turn.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();

  await dispatchPsychiatristEvent(page, {
    data: {
      code: "turn_canceled",
      pair_id: "pair-e2e-old",
      status: "canceled",
    },
    turnId: "turn-e2e-old",
    type: "psychiatrist.turn.canceled",
  });

  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  expect(mock.cancelRequests).toBe(1);
});

test("does not connect a deferred psychiatrist turn after the reader unmounts", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page);
  await page.addInitScript((responseBody) => {
    const originalFetch = window.fetch.bind(window);
    Object.defineProperty(window, "fetch", {
      configurable: true,
      value: (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (
          url.endsWith(
            "/api/memories/018f04a2-3c6f-7c88-9a8b-8c99a9b7f101" +
              "/psychiatrist/threads/thread-e2e/messages",
          ) &&
          init?.method === "POST"
        ) {
          const state = window as unknown as {
            __deferredPsychiatristSendPending?: boolean;
            __releaseDeferredPsychiatristSend?: () => void;
          };
          state.__deferredPsychiatristSendPending = true;
          return new Promise<Response>((resolve) => {
            state.__releaseDeferredPsychiatristSend = () => resolve(new Response(
              JSON.stringify(responseBody),
              {
                headers: { "content-type": "application/json" },
                status: 202,
              },
            ));
          });
        }
        return originalFetch(input, init);
      },
    });
  }, startedResponse("pair-e2e-deferred", "turn-e2e-deferred"));

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Resolve this after navigation.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(async () => page.evaluate(() =>
    (window as unknown as { __deferredPsychiatristSendPending?: boolean })
      .__deferredPsychiatristSendPending ?? false
  )).toBe(true);

  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/memories";
    link.textContent = "Leave the reader";
    document.body.append(link);
  });
  await page.getByRole("link", { name: "Leave the reader" }).click();
  await expect(page).toHaveURL(/\/memories$/);
  await page.evaluate(() => {
    const state = window as unknown as {
      __releaseDeferredPsychiatristSend?: () => void;
    };
    if (state.__releaseDeferredPsychiatristSend === undefined) {
      throw new Error("Deferred Psychiatrist send resolver is unavailable");
    }
    state.__releaseDeferredPsychiatristSend();
  });
  await page.evaluate(() => new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  }));

  await expect.poll(async () => page.evaluate(() =>
    ((window as unknown as { __psychiatristEventSourceUrls?: string[] })
      .__psychiatristEventSourceUrls ?? [])
      .filter((url) => url.includes("turn-e2e-deferred")).length
  )).toBe(0);
  expect(mock.cancelRequests).toBe(0);
});

test("regenerates a psychiatrist answer in the same pair and preserves it after failed retry", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page, {
    initialPairs: [completedPsychiatristPair("Original answer from stored context.")],
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await installFakeEventSource(page);
  await openReaderPsychiatristSheet(page);
  await expect(page.getByText("Original answer from stored context.")).toBeVisible();
  await expect.poll(() => mock.threadRequests).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Regenerate" }).click();
  await expect(page.getByText("Regenerated answer from the same pair.")).toBeVisible();
  await expect(page.getByText("Original answer from stored context.")).toHaveCount(0);
  expect(mock.regenerateRequests).toEqual([
    {
      pairId: "pair-e2e",
      web_source_permission: "deny",
    },
  ]);
  expect(mock.pairRevisionEvidence).toEqual({
    pair_id: "pair-e2e",
    response_path: "pairs/pair-e2e/RESPONSE.md",
    thread_id: "thread-e2e",
  });

  mock.failNextRegenerate = true;
  await expect(page.getByRole("button", { name: "Regenerate" })).toBeVisible();
  await page.getByRole("button", { name: "Regenerate" }).click();
  await expect(page.getByRole("alert").filter({
    hasText: "Psychiatrist could not finish. Retry when ready.",
  }))
    .toBeVisible();

  mock.stopNextRegenerate = true;
  await expect(page.getByRole("button", { name: "Regenerate" })).toBeVisible();
  await page.getByRole("button", { name: "Regenerate" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText("Regenerated answer from the same pair.")).toBeVisible();
  expect(mock.stoppedRegenerateEvidence).toEqual({
    pair_id: "pair-e2e",
    response_path: "pairs/pair-e2e/RESPONSE.md",
    thread_id: "thread-e2e",
  });

  await page.reload();
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await expect(page.getByText("Regenerated answer from the same pair.")).toBeVisible();
  expect(mock.regenerateRequests.map((request) => request.pairId)).toEqual([
    "pair-e2e",
    "pair-e2e",
    "pair-e2e",
  ]);
});

test("requires per-turn psychiatrist web-source approval before recording source policy", async ({
  page,
}) => {
  await createReaderFixture();
  const mock = await installPsychiatristMock(page);

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  await page.locator("#psychiatrist-prompt").fill("Use current web sources for this memory.");
  await page.getByRole("button", { name: "Send" }).click();

  await expect(page.getByRole("alert").filter({
    hasText: "Allow web search/source lookup for this answer to continue.",
  }))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Allow web sources for this turn" }))
    .toBeVisible();
  expect(mock.networkEnabledBeforeApproval).toBe(false);

  await page.getByRole("button", { name: "Allow web sources for this turn" }).click();
  await expect(page.getByText("Approved answer with cited source.")).toBeVisible();
  expect(mock.approvedWebSourceEvidence).toEqual({
    source_citations: [
      {
        source_id: "source-e2e",
        title: "Example source",
        url: "https://example.com/source",
      },
    ],
    web_source_policy: {
      allowed: true,
      reason: "user_approved_for_turn",
    },
  });
});

test("retains persisted web-source approval after an ambiguous Regenerate failure", async ({
  page,
}) => {
  await createReaderFixture();
  const retryPair = {
    ...completedPsychiatristPair("Answer awaiting approved sources."),
    retry_action: "allow_web_sources" as const,
    retry_mode: "regenerate" as const,
    retry_turn_id: "turn-e2e-retry",
  };
  const mock = await installPsychiatristMock(page, {
    initialPairs: [retryPair],
    threadFailureRequests: [2],
  });
  mock.failNextRegenerate = true;

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await openReaderPsychiatristSheet(page);
  const approval = page.getByRole("button", {
    name: "Allow web sources for this turn",
  });
  await expect(approval).toBeVisible();

  await approval.click();

  await expect(approval).toBeVisible();
  await expect(approval).toBeDisabled();
  await page.getByRole("button", { name: "Retry thread load" }).click();
  await expect(approval).toBeEnabled();
  await approval.click();
  await expect(page.getByText("Regenerated answer from the same pair.")).toBeVisible();
  expect(mock.regenerateRequests).toEqual([
    { pairId: "pair-e2e", web_source_permission: "allow_for_this_turn" },
    { pairId: "pair-e2e", web_source_permission: "allow_for_this_turn" },
  ]);
  expect(mock.threadRequests).toBeGreaterThan(1);
});

interface PsychiatristMockState {
  approvedWebSourceEvidence?: {
    source_citations: Array<{
      source_id: string;
      title: string;
      url: string;
    }>;
    web_source_policy: {
      allowed: boolean;
      reason: string;
    };
  };
  cancelRequests: number;
  completeActiveTurn?: (content: string) => void;
  failNextRegenerate: boolean;
  networkEnabledBeforeApproval: boolean;
  pairRevisionEvidence?: {
    pair_id: string;
    response_path: string;
    thread_id: string;
  };
  regenerateRequests: Array<{
    pairId: string;
    web_source_permission: string;
  }>;
  releaseCancel?: () => void;
  releaseRegenerate?: () => void;
  releaseSend?: () => void;
  releaseThread?: () => void;
  startedRequests: Array<{
    message: string;
    web_source_permission: string;
  }>;
  stopNextRegenerate: boolean;
  stoppedRegenerateEvidence?: {
    pair_id: string;
    response_path: string;
    thread_id: string;
  };
  threadRequests: number;
}

interface PsychiatristPairFixture {
  assistant_response?: {
    completed_at: string;
    content: string;
    source_citations: Array<{
      source_id: string;
      title: string;
      url: string;
    }>;
  };
  pair_id: string;
  retry_action?: "allow_web_sources";
  retry_mode?: "first_answer" | "regenerate";
  retry_turn_id?: string;
  status: "pending" | "completed" | "failed" | "canceled" | "stale";
  turn_id: string;
  user_prompt: {
    content: string;
    created_at: string;
  };
}

async function installPsychiatristMock(
  page: Page,
  input: {
    activeTurnAfterCancel?: { pairId: string; turnId: string };
    cancelResults?: Array<"canceled" | "completed" | "failed">;
    canonicalizeRejectedCancel?: boolean;
    deferNextCancel?: boolean;
    deferNextRegenerate?: boolean;
    deferNextSend?: boolean;
    deferThreadRequests?: number[];
    eventUrlForTurn?: (turnId: string) => string;
    initialPairs?: PsychiatristPairFixture[];
    rejectNextCancel?: boolean;
    sendTurns?: Array<{ pairId: string; turnId: string }>;
    threadFailureRequests?: number[];
    threadFailures?: number;
    threadIdAfterCancel?: string;
    useFakeEventSource?: boolean;
  } = {},
): Promise<PsychiatristMockState> {
  if (input.useFakeEventSource !== false) {
    await page.addInitScript(installFakeEventSourceInBrowser, psychiatristEventFramesByTurn());
  }

  const state: PsychiatristMockState = {
    cancelRequests: 0,
    failNextRegenerate: false,
    networkEnabledBeforeApproval: false,
    regenerateRequests: [],
    stopNextRegenerate: false,
    startedRequests: [],
    threadRequests: 0,
  };
  let activeTurn: { pair_id: string; turn_id: string } | null = null;
  let acceptedSendCount = 0;
  let cancelCount = 0;
  let currentThreadId = "thread-e2e";
  let pairs = [...(input.initialPairs ?? [])];
  let remainingThreadFailures = input.threadFailures ?? 0;
  state.completeActiveTurn = (content: string) => {
    if (activeTurn === null) {
      throw new Error("No active Psychiatrist turn can be completed");
    }
    const completedTurn = activeTurn;
    pairs = pairs.map((pair) =>
      pair.pair_id === completedTurn.pair_id
        ? {
            ...pair,
            assistant_response: {
              completed_at: "2026-06-03T00:00:05.000Z",
              content,
              source_citations: [],
            },
            status: "completed",
          }
        : pair
    );
    activeTurn = null;
  };

  await page.route(`**/api/memories/${READER_MEMORY_ID}/psychiatrist/threads`, async (route) => {
    state.threadRequests += 1;
    if (
      input.deferThreadRequests?.includes(state.threadRequests) === true &&
      state.releaseThread === undefined
    ) {
      await new Promise<void>((resolve) => {
        state.releaseThread = resolve;
      });
    }
    const consumesRemainingFailure = remainingThreadFailures > 0;
    if (
      consumesRemainingFailure ||
      input.threadFailureRequests?.includes(state.threadRequests) === true
    ) {
      if (consumesRemainingFailure) {
        remainingThreadFailures -= 1;
      }
      await route.fulfill({
        contentType: "application/json",
        status: 503,
        body: JSON.stringify({
          action: "retry",
          code: "app_server_unavailable",
          message: "Psychiatrist thread loading failed.",
          status: "error",
        }),
      });
      return;
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        active_turn: activeTurn === null
          ? null
          : {
              event_url: input.eventUrlForTurn?.(activeTurn.turn_id) ??
                psychiatristEventUrl(activeTurn.turn_id, currentThreadId),
              pair_id: activeTurn.pair_id,
              status: "running",
              turn_id: activeTurn.turn_id,
            },
        content_hash: "sha256:e2e-reader",
        lang_code: null,
        memory_id: READER_MEMORY_ID,
        pairs,
        status: activeTurn === null ? "ready" : "running",
        thread_id: currentThreadId,
        variant_kind: "source",
      }),
    });
  });

  await page.route(
    `**/api/memories/${READER_MEMORY_ID}/psychiatrist/threads/thread-e2e/messages`,
    async (route) => {
    const body = route.request().postDataJSON() as {
      message: string;
      web_source_permission: string;
    };
    state.startedRequests.push({
      message: body.message,
      web_source_permission: body.web_source_permission,
    });

    if (
      body.message.includes("current web sources") &&
      body.web_source_permission !== "allow_for_this_turn"
    ) {
      await route.fulfill({
        contentType: "application/json",
        status: 409,
        body: JSON.stringify({
          action: "allow_web_sources",
          code: "network_permission_required",
          message: "Web sources require approval.",
          status: "error",
        }),
      });
      return;
    }

    if (body.web_source_permission === "allow_for_this_turn") {
      activeTurn = { pair_id: "pair-e2e-web", turn_id: "turn-e2e-web" };
      state.approvedWebSourceEvidence = {
        source_citations: [
          {
            source_id: "source-e2e",
            title: "Example source",
            url: "https://example.com/source",
          },
        ],
        web_source_policy: {
          allowed: true,
          reason: "user_approved_for_turn",
        },
      };
    } else {
      state.networkEnabledBeforeApproval ||= body.web_source_permission ===
        "allow_for_this_turn";
      const configuredTurn = input.sendTurns?.[acceptedSendCount];
      acceptedSendCount += 1;
      activeTurn = configuredTurn === undefined
        ? { pair_id: "pair-e2e-running", turn_id: "turn-e2e-running" }
        : { pair_id: configuredTurn.pairId, turn_id: configuredTurn.turnId };
    }

    pairs = [
      ...pairs,
      {
        pair_id: activeTurn.pair_id,
        status: "pending",
        turn_id: activeTurn.turn_id,
        user_prompt: {
          content: body.message,
          created_at: "2026-06-03T00:00:00.000Z",
        },
      },
    ];

    if (input.deferNextSend === true && state.releaseSend === undefined) {
      await new Promise<void>((resolve) => {
        state.releaseSend = resolve;
      });
    }

    await route.fulfill({
      contentType: "application/json",
      status: 202,
      body: JSON.stringify(startedResponse(
        activeTurn.pair_id,
        activeTurn.turn_id,
        input.eventUrlForTurn?.(activeTurn.turn_id),
      )),
    });
    },
  );

  await page.route("**/psychiatrist/threads/thread-e2e/pairs/*/regenerate", async (route) => {
    const pairId = route.request().url().match(/\/pairs\/([^/]+)\/regenerate/)?.[1] ??
      "";
    const body = route.request().postDataJSON() as {
      web_source_permission: string;
    };
    state.regenerateRequests.push({
      pairId,
      web_source_permission: body.web_source_permission,
    });

    if (state.failNextRegenerate) {
      state.failNextRegenerate = false;
      await route.fulfill({
        contentType: "application/json",
        status: 500,
        body: JSON.stringify({
          action: "retry",
          code: "timeout",
          message: "Regenerate timed out.",
          status: "error",
        }),
      });
      return;
    }

    activeTurn = {
      pair_id: pairId,
      turn_id: state.stopNextRegenerate
        ? "turn-e2e-regenerate-stopped"
        : "turn-e2e-regenerate",
    };
    if (state.stopNextRegenerate) {
      state.stopNextRegenerate = false;
      state.stoppedRegenerateEvidence = {
        pair_id: pairId,
        response_path: `pairs/${pairId}/RESPONSE.md`,
        thread_id: "thread-e2e",
      };
    }
    state.pairRevisionEvidence = {
      pair_id: pairId,
      response_path: `pairs/${pairId}/RESPONSE.md`,
      thread_id: "thread-e2e",
    };
    if (input.deferNextRegenerate === true && state.releaseRegenerate === undefined) {
      await new Promise<void>((resolve) => {
        state.releaseRegenerate = resolve;
      });
    }
    await route.fulfill({
      contentType: "application/json",
      status: 202,
      body: JSON.stringify(startedResponse(pairId, activeTurn.turn_id)),
    });
    if (activeTurn.turn_id === "turn-e2e-regenerate") {
      activeTurn = null;
      pairs = pairs.map((pair) =>
        pair.pair_id === pairId
          ? completedPsychiatristPair("Regenerated answer from the same pair.")
          : pair
      );
    }
  });

  await page.route("**/psychiatrist/threads/thread-e2e/turns/*/cancel", async (route) => {
    state.cancelRequests += 1;
    const turnId = route.request().url().match(/\/turns\/([^/]+)\/cancel/)?.[1] ?? "";
    const cancelStatus = input.cancelResults?.[cancelCount] ?? "canceled";
    cancelCount += 1;
    if (activeTurn?.turn_id === "turn-e2e-regenerate-stopped") {
      pairs = pairs.map((pair) =>
        pair.pair_id === "pair-e2e"
          ? completedPsychiatristPair("Regenerated answer from the same pair.")
          : pair
      );
    }
    if (cancelStatus === "completed" && activeTurn !== null) {
      const completedPairId = activeTurn.pair_id;
      pairs = pairs.map((pair) =>
        pair.pair_id === completedPairId
          ? {
              ...pair,
              assistant_response: {
                completed_at: "2026-06-03T00:00:03.000Z",
                content: "Canonical answer completed before cancellation.",
                source_citations: [],
              },
              status: "completed",
            }
          : pair
      );
    }
    if (cancelStatus === "failed" && activeTurn !== null) {
      const failedPairId = activeTurn.pair_id;
      pairs = pairs.map((pair) =>
        pair.pair_id === failedPairId ? { ...pair, status: "failed" } : pair
      );
    }
    if (input.deferNextCancel === true && state.releaseCancel === undefined) {
      await new Promise<void>((resolve) => {
        state.releaseCancel = resolve;
      });
    }
    if (input.rejectNextCancel === true && input.canonicalizeRejectedCancel !== true) {
      await route.fulfill({
        contentType: "application/json",
        status: 500,
        body: JSON.stringify({
          action: "retry",
          code: "timeout",
          message: "Cancel timed out after the turn became terminal.",
          status: "error",
        }),
      });
      return;
    }
    if (cancelStatus === "canceled" && activeTurn !== null) {
      const canceledTurnId = activeTurn.turn_id;
      pairs = pairs.map((pair) =>
        pair.turn_id === canceledTurnId ? { ...pair, status: "canceled" } : pair
      );
    }
    activeTurn = input.activeTurnAfterCancel === undefined
      ? null
      : {
          pair_id: input.activeTurnAfterCancel.pairId,
          turn_id: input.activeTurnAfterCancel.turnId,
        };
    currentThreadId = input.threadIdAfterCancel ?? currentThreadId;
    if (
      activeTurn !== null &&
      !pairs.some((pair) => pair.pair_id === activeTurn?.pair_id)
    ) {
      pairs = [
        ...pairs,
        {
          pair_id: activeTurn.pair_id,
          status: "pending",
          turn_id: activeTurn.turn_id,
          user_prompt: {
            content: "Canonical successor turn.",
            created_at: "2026-06-03T00:00:04.000Z",
          },
        },
      ];
    }
    if (input.rejectNextCancel === true) {
      await route.fulfill({
        contentType: "application/json",
        status: 500,
        body: JSON.stringify({
          action: "retry",
          code: "timeout",
          message: "Cancel timed out after the turn became terminal.",
          status: "error",
        }),
      });
      return;
    }
    await route.fulfill({
      contentType: "application/json",
      status: cancelStatus === "canceled" ? 202 : 200,
      body: JSON.stringify({
        status: cancelStatus,
        turn_id: turnId,
      }),
    });
  });

  return state;
}

async function installFakeEventSource(page: Page) {
  await page.evaluate(installFakeEventSourceInBrowser, psychiatristEventFramesByTurn());
}

async function dispatchPsychiatristEvent(
  page: Page,
  input: {
    data: Record<string, unknown>;
    turnId: string;
    type: string;
  },
) {
  await page.evaluate((event) => {
    const dispatch = (window as unknown as {
      __dispatchPsychiatristEvent?: (
        turnId: string,
        type: string,
        data: Record<string, unknown>,
      ) => void;
    }).__dispatchPsychiatristEvent;
    if (dispatch === undefined) {
      throw new Error("Psychiatrist EventSource dispatcher is unavailable");
    }
    dispatch(event.turnId, event.type, event.data);
  }, input);
}

function installFakeEventSourceInBrowser(framesByTurn: Record<string, PsychiatristSseFrame[]>) {
    const eventData = (type: string, turnId: string, eventId: string, data: Record<string, unknown>) =>
      JSON.stringify({
        data,
        eventId,
        memoryId: "018f04a2-3c6f-7c88-9a8b-8c99a9b7f101",
        threadId: "thread-e2e",
        timestamp: Date.parse("2026-06-03T00:00:00.000Z"),
        turnId,
        type,
      });
    const eventsFor = (url: string): Array<[string, string]> => {
      const turnId = url.match(/\/turns\/([^/]+)\/events/)?.[1] ?? "default";
      const frames = framesByTurn[turnId] ?? framesByTurn.default ?? [];
      return frames.map((frame) => [
        frame.type,
        eventData(frame.type, turnId, frame.eventId, frame.data),
      ]);
    };
    const instances: FakeEventSource[] = [];
    class FakeEventSource extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 2;
      readyState = FakeEventSource.CONNECTING;
      url: string;

      constructor(url: string) {
        super();
        this.url = url;
        const global = window as unknown as { __psychiatristEventSourceUrls?: string[] };
        global.__psychiatristEventSourceUrls = [
          ...(global.__psychiatristEventSourceUrls ?? []),
          url,
        ];
        instances.push(this);
        setTimeout(() => this.connect(), 0);
      }

      close() {
        this.readyState = FakeEventSource.CLOSED;
      }

      private connect() {
        if (this.readyState === FakeEventSource.CLOSED) {
          return;
        }
        this.readyState = FakeEventSource.OPEN;
        for (const [type, data] of eventsFor(this.url)) {
          if (this.readyState === FakeEventSource.CLOSED) {
            return;
          }
          this.dispatchEvent(new MessageEvent(type, { data }));
        }
      }
    }

    Object.defineProperty(window, "EventSource", {
      configurable: true,
      value: FakeEventSource,
    });
    Object.defineProperty(window, "__dispatchPsychiatristEvent", {
      configurable: true,
      value: (turnId: string, type: string, data: Record<string, unknown>) => {
        const serialized = eventData(type, turnId, "late", data);
        for (const instance of instances) {
          if (instance.url.includes(`/turns/${turnId}/events`)) {
            instance.dispatchEvent(new MessageEvent(type, { data: serialized }));
          }
        }
      },
    });
}

function completedPsychiatristPair(content: string): PsychiatristPairFixture {
  return {
    assistant_response: {
      completed_at: "2026-06-03T00:00:00.000Z",
      content,
      source_citations: [],
    },
    pair_id: "pair-e2e",
    status: "completed",
    turn_id: "turn-e2e-completed",
    user_prompt: {
      content: "What does this memory say?",
      created_at: "2026-06-03T00:00:00.000Z",
    },
  };
}

function completedPsychiatristPairAt(index: number): PsychiatristPairFixture {
  return {
    ...completedPsychiatristPair(`Historical answer ${index}.`),
    pair_id: `pair-history-${index}`,
    turn_id: `turn-history-${index}`,
    user_prompt: {
      content: `Historical question ${index}?`,
      created_at: "2026-06-03T00:00:00.000Z",
    },
  };
}

function startedResponse(pairId: string, turnId: string, eventUrl?: string) {
  const resolvedEventUrl = eventUrl ?? psychiatristEventUrl(turnId);
  return {
    event_url: resolvedEventUrl,
    pair_id: pairId,
    replay_url: resolvedEventUrl,
    status: "started",
    thread_id: "thread-e2e",
    turn_id: turnId,
  };
}

function psychiatristEventUrl(turnId: string, threadId = "thread-e2e"): string {
  return `/api/memories/${READER_MEMORY_ID}/psychiatrist/threads/${threadId}` +
    `/turns/${turnId}/events?variant_kind=source`;
}

interface PsychiatristSseFrame {
  data: Record<string, unknown>;
  eventId: string;
  type: string;
}

function psychiatristEventFramesByTurn(): Record<string, PsychiatristSseFrame[]> {
  return {
    default: [
      {
        data: {
          pair_id: "pair-e2e-running",
          status: "running",
          user_prompt: "What does this memory say?",
        },
        eventId: "000",
        type: "psychiatrist.turn.started",
      },
      {
        data: {
          pair_id: "pair-e2e-running",
          text: "Reading stored context",
        },
        eventId: "001",
        type: "psychiatrist.process.delta",
      },
      {
        data: {
          pair_id: "pair-e2e-running",
          text: "Partial answer from the memory",
        },
        eventId: "002",
        type: "psychiatrist.answer.delta",
      },
    ],
    "turn-e2e-regenerate": [
      {
        data: { pair_id: "pair-e2e", status: "running" },
        eventId: "001",
        type: "psychiatrist.regenerate.started",
      },
      {
        data: {
          pair_id: "pair-e2e",
          text: "Regenerated answer from the same pair.",
        },
        eventId: "002",
        type: "psychiatrist.answer.delta",
      },
      {
        data: {
          pair_id: "pair-e2e",
          text: "Regenerated answer from the same pair.",
        },
        eventId: "003",
        type: "psychiatrist.regenerate.completed",
      },
    ],
    "turn-e2e-regenerate-stopped": [
      {
        data: { pair_id: "pair-e2e", status: "running" },
        eventId: "001",
        type: "psychiatrist.regenerate.started",
      },
    ],
    "turn-e2e-web": [
      {
        data: {
          pair_id: "pair-e2e-web",
          status: "running",
          user_prompt: "Use current web sources for this memory.",
        },
        eventId: "000",
        type: "psychiatrist.turn.started",
      },
      {
        data: {
          pair_id: "pair-e2e-web",
          text: "Approved answer with cited source.",
        },
        eventId: "001",
        type: "psychiatrist.answer.delta",
      },
      {
        data: {
          pair_id: "pair-e2e-web",
          text: "Approved answer with cited source.",
        },
        eventId: "002",
        type: "psychiatrist.answer.completed",
      },
    ],
  };
}

interface ControlledPsychiatristSseTransport {
  clientClosed: () => boolean;
  close: () => Promise<void>;
  eventUrl: string;
  origin: string;
  requestedUrls: string[];
  sendMalformedTerminalAndClose: () => void;
}

async function createControlledPsychiatristSseTransport(input: {
  pairId: string;
  turnId: string;
}): Promise<ControlledPsychiatristSseTransport> {
  let activeResponse: ServerResponse | undefined;
  let clientClosed = false;
  const requestedUrls: string[] = [];
  const server: Server = createServer((request, response) => {
    clientClosed = false;
    requestedUrls.push(request.url ?? "");
    activeResponse = response;
    response.on("close", () => {
      clientClosed = true;
    });
    response.writeHead(200, {
      "access-control-allow-origin": "*",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "content-type": "text/event-stream",
    });
    response.flushHeaders();
    response.write(sseEvent(
      "psychiatrist.turn.started",
      input.turnId,
      "real-001",
      {
        pair_id: input.pairId,
        status: "running",
        user_prompt: "Exercise the real SSE transport.",
      },
    ));
    response.write(sseEvent(
      "psychiatrist.process.delta",
      input.turnId,
      "real-002",
      { pair_id: input.pairId, text: "Real SSE process update." },
    ));
    response.write(sseEvent(
      "psychiatrist.answer.delta",
      input.turnId,
      "real-003",
      { pair_id: input.pairId, text: "Real SSE partial answer." },
    ));
  });
  await new Promise<void>((resolve, reject) => {
    const handleError = (error: Error) => reject(error);
    server.once("error", handleError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", handleError);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Controlled Psychiatrist SSE server did not bind a TCP port.");
  }
  const origin = `http://127.0.0.1:${address.port}`;
  const eventPath = `/api/memories/${READER_MEMORY_ID}/psychiatrist/threads/thread-e2e` +
    `/turns/${input.turnId}/events?variant_kind=source`;
  return {
    clientClosed: () => clientClosed,
    close: async () => {
      activeResponse?.destroy();
      if (!server.listening) {
        return;
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        });
      });
    },
    eventUrl: origin + eventPath,
    origin,
    requestedUrls,
    sendMalformedTerminalAndClose: () => {
      if (activeResponse === undefined || clientClosed) {
        throw new Error("Controlled Psychiatrist SSE response is not open.");
      }
      activeResponse.write(sseEvent(
        "psychiatrist.answer.completed",
        input.turnId,
        "real-004",
        {
          pair_id: input.pairId,
          text: 42,
        },
      ));
      activeResponse.end();
    },
  };
}

function sseEvent(
  type: string,
  turnId: string,
  eventId: string,
  data: Record<string, unknown>,
): string {
  return [
    `event: ${type}`,
    `id: ${eventId}`,
    `data: ${JSON.stringify({
      data,
      eventId,
      memoryId: READER_MEMORY_ID,
      threadId: "thread-e2e",
      timestamp: Date.parse("2026-06-03T00:00:00.000Z"),
      turnId,
      type,
    })}`,
    "",
    "",
  ].join("\n");
}

test("toggles selected reader text as a persisted flashback", async ({ page }) => {
  await createReaderFixture();
  const selectedText = "Curated markdown body";

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);

  const createResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/flashbacks") &&
      response.request().method() === "POST",
  );
  await selectReaderText(page, selectedText);
  await page.getByRole("button", { name: "Flashback selection" }).click();
  await expect(
    page.locator("mark[data-flashback-id]", { hasText: selectedText }),
  ).toBeVisible();
  const created = await createResponse;
  expect(created.status(), await created.text()).toBe(200);

  await page.reload();
  await waitForReaderReady(page);
  await expect(
    page.locator("mark[data-flashback-id]", { hasText: selectedText }),
  ).toBeVisible();

  const removeResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/flashbacks") &&
      response.request().method() === "POST",
  );
  await selectReaderText(page, selectedText);
  await page.getByRole("button", { name: "Flashback selection" }).click();
  await expect(
    page.locator("mark[data-flashback-id]", { hasText: selectedText }),
  ).toHaveCount(0);
  const removed = await removeResponse;
  expect(removed.status(), await removed.text()).toBe(200);

  await page.reload();
  await waitForReaderReady(page);
  await expect(
    page.locator("mark[data-flashback-id]", { hasText: selectedText }),
  ).toHaveCount(0);
  await expect(page.locator("[data-reader-content]").getByText(selectedText)).toBeVisible();
});

test("keeps a warning-committed flashback and revalidates its authoritative id", async ({
  page,
}) => {
  await createReaderFixture();
  const selectedText = "Curated markdown body";
  const warningMessage =
    "Flashback change was saved, but export durability could not be confirmed.";
  await page.route("**/api/flashbacks", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    const payload = route.request().postDataJSON() as {
      selection: {
        endOffset: number;
        prefix: string;
        startOffset: number;
        suffix: string;
        text: string;
      };
    };
    expect(payload.selection.text).toBe(selectedText);
    const canonicalSelection = {
      endOffset: "# Fixture Reader\n\n".length + selectedText.length,
      prefix: "",
      startOffset: "# Fixture Reader\n\n".length,
      suffix: " with saved flashback.",
      text: selectedText,
    };
    await mutateE2eFixtureState("flashback_warning_insert");
    await route.fulfill({
      contentType: "application/json",
      status: 200,
      body: JSON.stringify({
        result: {
          operation: "flashbacked",
          flashbacks: [{
            ...canonicalSelection,
            id: "flashback-warning-response",
            contentHash: null,
            createdAt: "2026-05-09T00:02:00.000Z",
          }],
          durability: {
            status: "unconfirmed",
            warning: {
              code: "flashback_export_durability_unconfirmed",
              message: warningMessage,
            },
          },
        },
      }),
    });
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await selectReaderText(page, selectedText);
  await page.getByRole("button", { name: "Flashback selection" }).click();

  await expect(page.getByRole("alert")).toContainText(warningMessage);
  await expect(page.locator("mark#flashback-warning-authoritative")).toContainText(
    selectedText,
  );
  await expect(page.locator("mark#flashback-warning-response")).toHaveCount(0);
  expect(await readE2eFlashbackIds()).toContain("flashback-warning-authoritative");
});

test("keeps a warning-committed unflashback removed after authoritative revalidation", async ({
  page,
}) => {
  await createReaderFixture();
  const selectedText = "saved flashback";
  const warningMessage =
    "Flashback change was saved, but export durability could not be confirmed.";
  await page.route("**/api/flashbacks", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    await mutateE2eFixtureState("flashback_warning_unflashback");
    await route.fulfill({
      contentType: "application/json",
      status: 200,
      body: JSON.stringify({
        result: {
          operation: "unflashbacked",
          flashbacks: [],
          durability: {
            status: "unconfirmed",
            warning: {
              code: "flashback_export_durability_unconfirmed",
              message: warningMessage,
            },
          },
        },
      }),
    });
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await selectReaderText(page, selectedText);
  await page.getByRole("button", { name: "Flashback selection" }).click();

  await expect(page.getByRole("alert")).toContainText(warningMessage);
  await expect(page.locator("mark#flashback-fixture")).toHaveCount(0);
  await expect(page.locator("mark#flashback-deep-authoritative")).toBeVisible();
  await expect(page.locator("mark#flashback-deep")).toHaveCount(0);
  expect(await readE2eFlashbackIds()).not.toContain("flashback-fixture");
});

test("creates a Moment from the Landmark Rail Outline table of contents button", async ({
  page,
}) => {
  await createReaderFixture();

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const landmarkPanel = await openReaderLandmarkPanel(page);

  const createResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/moments") &&
      response.request().method() === "POST",
  );
  await landmarkPanel
    .getByRole("navigation", { name: "Table of contents" })
    .getByRole("button", { name: "Moment Details" })
    .click();

  const response = await createResponse;
  expect(response.status(), await response.text()).toBe(201);
  await expect(
    landmarkPanel
      .getByRole("navigation", { name: "Table of contents" })
      .getByRole("button", { name: "Moment Details" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(await readMomentAnchors()).toContain("details");
});

test("toggles a Moment off from the Landmark Rail Outline table of contents button", async ({
  page,
}) => {
  await createReaderFixture();

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const landmarkPanel = await openReaderLandmarkPanel(page);

  const tocButton = landmarkPanel
    .getByRole("navigation", { name: "Table of contents" })
    .getByRole("button", { name: "Moment Details" });
  const createResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/moments") &&
      response.request().method() === "POST",
  );
  await tocButton.click();
  expect((await createResponse).status()).toBe(201);
  await expect(tocButton).toHaveAttribute("aria-pressed", "true");
  expect(await readMomentAnchors()).toContain("details");

  const deleteResponse = page.waitForResponse(
    (response) =>
      /\/api\/moments\/[^/]+$/.test(new URL(response.url()).pathname) &&
      response.request().method() === "DELETE",
    { timeout: 3_000 },
  );
  await tocButton.click();
  expect((await deleteResponse).status()).toBe(204);
  await expect(tocButton).toHaveAttribute("aria-pressed", "false");
  expect(await readMomentAnchors()).not.toContain("details");
});

test("preserves Landmark Rail Outline scroll state while toggling a Moment", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1440, height: 700 });

  await page.goto(`/memories/${TOC_SCROLL_MEMORY_ID}`);
  await waitForReaderReady(page);
  const landmarkPanel = await openReaderLandmarkPanel(page);

  const toc = landmarkPanel.getByRole("navigation", { name: "Table of contents" });
  const tocScroll = toc.locator("ol");

  const before = await page.evaluate(() => {
    const tocList = document.querySelector<HTMLElement>(
      '[data-reader-landmark-panel] nav[aria-label="Table of contents"] ol',
    );
    if (tocList === null) {
      throw new Error("Landmark rail TOC scroll container is missing");
    }
    tocList.scrollTop = Math.min(120, tocList.scrollHeight - tocList.clientHeight);
    return {
      toc: tocList.scrollTop,
    };
  });
  expect(before.toc).toBeGreaterThan(0);

  const createResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/moments") &&
      response.request().method() === "POST",
  );
  await toc
    .getByRole("button", { name: "Moment Section 20" })
    .evaluate((button: HTMLButtonElement) => button.click());
  expect((await createResponse).status()).toBe(201);
  await expect(
    toc.getByRole("button", { name: "Moment Section 20" }),
  ).toHaveAttribute("aria-pressed", "true");

  const afterToc = await tocScroll.evaluate((element) => element.scrollTop);
  expect(Math.abs(afterToc - before.toc)).toBeLessThanOrEqual(1);
});

test("creates a Moment from a reader heading affordance button", async ({
  page,
}) => {
  await createReaderFixture();

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);

  const createResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/moments") &&
      response.request().method() === "POST",
  );
  await page
    .locator("[data-reader-content]")
    .getByRole("button", { name: "Moment Details" })
    .click();

  const response = await createResponse;
  expect(response.status(), await response.text()).toBe(201);
  expect(await readMomentAnchors()).toContain("details");
});

test("opens Moment rows at the reader section and deletes from the Moments menu", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1440, height: 700 });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const landmarkPanel = await openReaderLandmarkPanel(page);
  const createResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/moments") &&
      response.request().method() === "POST",
  );
  await landmarkPanel
    .getByRole("navigation", { name: "Table of contents" })
    .getByRole("button", { name: "Moment Details" })
    .click();
  expect((await createResponse).status()).toBe(201);
  expect(await readMomentAnchors()).toContain("details");

  await page.goto("/moments");
  await page.getByRole("link", { name: /Fixture Reader.*Details/s }).click();
  await expect(page).toHaveURL(new RegExp(`/memories/${READER_MEMORY_ID}#details$`));
  await expectReaderTargetNearTop(page, "#details");

  await page.goto("/moments");
  const deleteResponse = page.waitForResponse(
    (response) =>
      /\/api\/moments\/[^/]+$/.test(new URL(response.url()).pathname) &&
      response.request().method() === "DELETE",
  );
  await page.getByRole("button", { name: "Moment actions for Details" }).click();
  await page.getByRole("menuitem", { name: "Delete moment" }).click();
  const confirmation = page.getByRole("dialog", {
    name: "Delete moment Details confirmation",
  });
  await expect(confirmation).toContainText(
    'Delete moment "Details"? This action cannot be undone.',
  );
  await confirmation.getByRole("button", { name: "Delete moment" }).click();

  expect((await deleteResponse).status()).toBe(204);
  await expect(page.getByRole("heading", { name: "Details" })).toHaveCount(0);
  expect(await readMomentAnchors()).not.toContain("details");
});

test("moves keyboard focus to the next Moment after deleting a row", async ({
  page,
}) => {
  await createReaderFixture();
  await seedMomentDeleteFocusRows();
  await page.goto("/moments");

  const rows = page.locator("[data-collection-row]");
  await expect(rows).toHaveCount(2);
  const nextMomentLink = page.locator(
    '[data-collection-row="moment-focus-older"] [data-collection-primary-link]',
  );
  await expect(nextMomentLink).toBeVisible();
  const actions = rows.first().getByRole("button", {
    name: /^Moment actions for /,
  });
  await actions.click();
  const deleteItem = page.getByRole("menuitem", { name: "Delete moment" });
  await expect(deleteItem).toBeFocused();
  await deleteItem.press("Enter");
  const confirmation = page.getByRole("dialog", {
    name: /^Delete moment .* confirmation$/,
  });
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirmation.getByRole("button", { name: "Cancel" }).press("Tab");

  const deleteResponse = page.waitForResponse(
    (response) =>
      /\/api\/moments\/[^/]+$/.test(new URL(response.url()).pathname) &&
      response.request().method() === "DELETE",
  );
  await confirmation.getByRole("button", { name: "Delete moment" }).press("Enter");

  expect((await deleteResponse).status()).toBe(204);
  await expect(confirmation).toHaveCount(0);
  await expect(page.getByRole("menu", { name: /^Moment actions for / })).toHaveCount(0);
  await expect(nextMomentLink).toBeFocused();
});

test("moves keyboard focus to the next Flashback after deleting a row", async ({
  page,
}) => {
  await createReaderFixture();
  await page.goto("/flashbacks");

  const rows = page.locator("[data-collection-row]");
  await expect(rows).toHaveCount(2);
  const nextFlashbackLink = page.locator(
    '[data-collection-row="flashback-fixture"] [data-collection-primary-link]',
  );
  await expect(nextFlashbackLink).toBeVisible();
  const actions = rows.first().getByRole("button", {
    name: /^Flashback actions for /,
  });
  await expect(async () => {
    if (await actions.getAttribute("aria-expanded") !== "true") {
      await actions.evaluate((button: HTMLButtonElement) => button.click());
    }
    await expect(actions).toHaveAttribute("aria-expanded", "true", {
      timeout: 500,
    });
  }).toPass({ timeout: 5_000 });
  const deleteItem = page.getByRole("menuitem", { name: "Delete flashback" });
  await expect(deleteItem).toBeFocused();
  const deleteResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/flashbacks") &&
      response.request().method() === "POST",
  );
  await deleteItem.press("Enter");

  expect((await deleteResponse).status()).toBe(200);
  await expect(page.getByRole("menu", { name: /^Flashback actions for / }))
    .toHaveCount(0);
  await expect(nextFlashbackLink).toBeFocused();
});

test("opens Landmark Rail Marks Flashback shortcuts at the reader flashback mark", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1440, height: 700 });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const landmarkPanel = await openReaderLandmarkPanel(page);
  await landmarkPanel
    .getByRole("link", { name: /deep saved flashback/i })
    .click();

  await expect(page).toHaveURL(
    new RegExp(`/memories/${READER_MEMORY_ID}#flashback-deep$`),
  );
  await expectReaderTargetNearTop(page, "#flashback-deep");
});

test("creates a Moment from the keyboard-operable selection toolbar", async ({
  page,
}) => {
  await createReaderFixture();

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await selectReaderSection(page, "details");

  const toolbar = page.getByRole("toolbar", {
    name: "Reader text selection actions",
  });
  const flashbackButton = toolbar.getByRole("button", {
    name: "Flashback selection",
  });
  const momentButton = toolbar.getByRole("button", {
    name: "Moment selected section",
  });
  const askButton = toolbar.locator("[data-reader-selection-ask]");
  await expect(flashbackButton).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(momentButton).toBeFocused();
  await page.keyboard.press("Home");
  await expect(flashbackButton).toBeFocused();
  await page.keyboard.press("End");
  await expect(askButton).toBeFocused();

  const createResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/moments") &&
      response.request().method() === "POST",
  );
  await momentButton.click();

  const response = await createResponse;
  expect(response.status(), await response.text()).toBe(201);
  expect(await readMomentAnchors()).toContain("details");
});

test("keeps Space from scrolling before opening the selected-text toolbar on keyup", async ({
  page,
}) => {
  await createReaderFixture();

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  const readerContent = page.locator("[data-reader-content]");
  const selectedText =
    "Reader spacer paragraph 8 keeps lower anchors below the first viewport.";
  await readerContent.focus();
  await readerContent.getByText(selectedText, { exact: true }).scrollIntoViewIfNeeded();
  await setReaderTextSelection(page, selectedText, false);

  const initialScrollY = await page.evaluate(() => Math.round(window.scrollY));
  expect(initialScrollY).toBeGreaterThan(0);
  const toolbar = page.getByRole("toolbar", {
    name: "Reader text selection actions",
  });
  await expect(toolbar).toHaveCount(0);

  await page.keyboard.down(" ");
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(initialScrollY);
  await expect(toolbar).toHaveCount(0);

  await page.keyboard.up(" ");
  await expect(toolbar).toBeVisible();
  await expect(toolbar).toHaveCount(1);
});

test("shows reader toc scroll blur fades only for available scroll directions", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(`/memories/${TOC_SCROLL_MEMORY_ID}`);
  await waitForReaderReady(page);
  const landmarkPanel = await openReaderLandmarkPanel(page);

  const toc = landmarkPanel.getByRole("navigation", { name: "Table of contents" });
  await expect(toc).toBeVisible();

  const topFade = toc.locator(".trauma-toc-scroll-fade-top");
  const bottomFade = toc.locator(".trauma-toc-scroll-fade-bottom");
  await expect(topFade).toHaveCount(0);
  await expect(bottomFade).toBeVisible();

  const geometry = await toc.evaluate((nav) => {
    const bottomFadeElement = nav.querySelector(".trauma-toc-scroll-fade-bottom");
    const listElement = nav.querySelector("ol");

    if (
      !(bottomFadeElement instanceof HTMLElement) ||
      !(listElement instanceof HTMLElement)
    ) {
      throw new Error("TOC bottom fade or list element is missing");
    }

    const navRect = nav.getBoundingClientRect();
    const bottomFadeRect = bottomFadeElement.getBoundingClientRect();
    const bottomFadeStyle = getComputedStyle(bottomFadeElement);

    return {
      listClientHeight: listElement.clientHeight,
      listScrollHeight: listElement.scrollHeight,
      bottomFadeBottomGap: Number(
        (navRect.bottom - bottomFadeRect.bottom).toFixed(2),
      ),
      bottomFadeBackdropFilter: bottomFadeStyle.backdropFilter,
      bottomFadeBoxShadow: bottomFadeStyle.boxShadow,
    };
  });

  expect(geometry.listScrollHeight).toBeGreaterThan(geometry.listClientHeight);
  expect(Math.abs(geometry.bottomFadeBottomGap)).toBeLessThanOrEqual(1);
  expect(geometry.bottomFadeBackdropFilter).toContain("blur(");
  expect(geometry.bottomFadeBoxShadow).toBe("none");

  await toc.locator("ol").evaluate((list) => {
    list.scrollTop = Math.floor(list.scrollHeight / 2);
    list.dispatchEvent(new Event("scroll", { bubbles: true }));
  });

  await expect(topFade).toBeVisible();
  await expect(bottomFade).toBeVisible();

  const topFadeGeometry = await toc.evaluate((nav) => {
    const topFadeElement = nav.querySelector(".trauma-toc-scroll-fade-top");
    const listElement = nav.querySelector("ol");

    if (
      !(topFadeElement instanceof HTMLElement) ||
      !(listElement instanceof HTMLElement)
    ) {
      throw new Error("TOC top fade or list element is missing");
    }

    const topFadeRect = topFadeElement.getBoundingClientRect();
    const listRect = listElement.getBoundingClientRect();
    const topFadeStyle = getComputedStyle(topFadeElement);

    return {
      topFadeTopGap: Number((topFadeRect.top - listRect.top).toFixed(2)),
      topFadeMaskImage:
        topFadeStyle.getPropertyValue("mask-image") ||
        topFadeStyle.getPropertyValue("-webkit-mask-image"),
    };
  });

  expect(Math.abs(topFadeGeometry.topFadeTopGap)).toBeLessThanOrEqual(1);
  expect(topFadeGeometry.topFadeMaskImage).toContain("linear-gradient");

  await toc.locator("ol").evaluate((list) => {
    list.scrollTop = list.scrollHeight;
    list.dispatchEvent(new Event("scroll", { bubbles: true }));
  });

  await expect(topFade).toBeVisible();
  await expect(bottomFade).toHaveCount(0);
});

test("suspends reader heading layout reads while the right rail is hidden", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 800, height: 900 });
  await page.addInitScript(() => {
    const original = Element.prototype.getBoundingClientRect;
    (window as Window & { __readerHeadingRectReads?: number })
      .__readerHeadingRectReads = 0;
    Element.prototype.getBoundingClientRect = function () {
      if (this.hasAttribute("data-reader-section-anchor")) {
        const measuredWindow = window as Window & {
          __readerHeadingRectReads?: number;
        };
        measuredWindow.__readerHeadingRectReads =
          (measuredWindow.__readerHeadingRectReads ?? 0) + 1;
      }
      return original.call(this);
    };
  });

  await page.goto(`/memories/${TOC_SCROLL_MEMORY_ID}`);
  await waitForReaderReady(page);
  const resetMeasurementCount = () => page.evaluate(() => {
    (window as Window & { __readerHeadingRectReads?: number })
      .__readerHeadingRectReads = 0;
  });
  const readMeasurementCount = () => page.evaluate(() =>
    (window as Window & { __readerHeadingRectReads?: number })
      .__readerHeadingRectReads ?? 0
  );
  const settleAnimationFrames = () => page.evaluate(() =>
    new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    })
  );

  await settleAnimationFrames();
  await resetMeasurementCount();
  await page.evaluate(() => window.dispatchEvent(new Event("scroll")));
  await settleAnimationFrames();
  expect(await readMeasurementCount()).toBe(0);

  await resetMeasurementCount();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(readMeasurementCount).toBeGreaterThan(0);

  await page.setViewportSize({ width: 800, height: 900 });
  await settleAnimationFrames();
  await resetMeasurementCount();
  await page.evaluate(() => window.dispatchEvent(new Event("scroll")));
  await settleAnimationFrames();
  expect(await readMeasurementCount()).toBe(0);
});

test("keeps reader text column between 55ch and 75ch and stationary when Psychiatrist sheet toggles at 1280px and 1920px (AC 5)", async ({
  page,
}) => {
  await createReaderFixture();

  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(`/memories/${READER_MEMORY_ID}`);
    await waitForReaderReady(page);

    const measureGeometry = async () =>
      page.evaluate(() => {
        const column = document.querySelector<HTMLElement>("[data-reader-column]");
        if (!column) {
          throw new Error("Missing [data-reader-column]");
        }
        const rect = column.getBoundingClientRect();
        const probe = document.createElement("span");
        probe.textContent = "0".repeat(100);
        probe.style.position = "absolute";
        probe.style.visibility = "hidden";
        probe.style.whiteSpace = "nowrap";
        column.appendChild(probe);
        const chPx = probe.getBoundingClientRect().width / 100;
        probe.remove();
        return {
          width: Number(rect.width.toFixed(2)),
          left: Number(rect.left.toFixed(2)),
          chWidth: rect.width / chPx,
        };
      });

    const before = await measureGeometry();
    expect(before.chWidth, `${viewport.width}px min`).toBeGreaterThanOrEqual(55);
    expect(before.chWidth, `${viewport.width}px max`).toBeLessThanOrEqual(75);

    await openReaderPsychiatristSheet(page);
    const duringOpen = await measureGeometry();
    expect(Math.abs(duringOpen.width - before.width)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(duringOpen.left - before.left)).toBeLessThanOrEqual(0.5);

    await page.keyboard.press("Escape");
    await expect(page.locator("#reader-psychiatrist-sheet")).toHaveCount(0);
    const afterClose = await measureGeometry();
    expect(Math.abs(afterClose.width - before.width)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(afterClose.left - before.left)).toBeLessThanOrEqual(0.5);
  }
});

test("persists last_position on section 4, restores silently on reload, and shows continue at 4/N in Today (AC 6)", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(`/memories/${TOC_SCROLL_MEMORY_ID}`);
  await waitForReaderReady(page);

  const positionSaved = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/memories/${TOC_SCROLL_MEMORY_ID}/position`) &&
      response.request().method() === "POST",
  );

  await page.locator("#section-4").scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const heading = document.getElementById("section-4");
    heading?.scrollIntoView({ behavior: "auto", block: "start" });
    window.dispatchEvent(new Event("scroll"));
  });

  const savedResponse = await positionSaved;
  expect(savedResponse.status()).toBe(200);
  const savedJson = (await savedResponse.json()) as {
    lastPosition: {
      variant: string;
      headingId: string | null;
      paragraphIndex: number;
      scrollRatio: number;
      updatedAt: string;
    };
  };
  expect(savedJson.lastPosition.headingId).toBe("section-4");
  expect(savedJson.lastPosition.paragraphIndex).toBe(3);

  await page.reload();
  await waitForReaderReady(page);
  await expect.poll(async () => {
    const box = await page.locator("#section-4").boundingBox();
    return box !== null && box.y >= -40 && box.y <= 300;
  }).toBe(true);

  // Verify the same persisted lastPosition renders "continue at 4/N" on the Today lane row.
  await materializeE2eFixture("browse_delete");
  const triageRes = await page.request.post(
    `/api/memories/${TODAY_FIXTURE_MEMORY_ID}/triage`,
    { data: { triage_state: "today" } },
  );
  expect(triageRes.status()).toBe(200);
  const posRes = await page.request.post(
    `/api/memories/${TODAY_FIXTURE_MEMORY_ID}/position`,
    { data: savedJson.lastPosition },
  );
  expect(posRes.status()).toBe(200);

  await page.goto("/memories");
  await expect(page.getByText(/continue at 4\/\d+/)).toBeVisible();
});

test("renders zero mid-text dialogs or alerts and fails silently on position persistence errors (AC 7)", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1280, height: 800 });

  let positionRequests = 0;
  await page.route(
    `**/api/memories/${TOC_SCROLL_MEMORY_ID}/position`,
    async (route) => {
      positionRequests += 1;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "transient persistence failure" }),
      });
    },
  );

  await page.goto(`/memories/${TOC_SCROLL_MEMORY_ID}`);
  await waitForReaderReady(page);

  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(page.locator('[role="alertdialog"]')).toHaveCount(0);
  await expect(page.locator('[role="alert"]')).toHaveCount(0);

  await page.evaluate(() => {
    const heading = document.getElementById("section-4");
    heading?.scrollIntoView({ behavior: "auto", block: "start" });
    window.dispatchEvent(new Event("scroll"));
  });

  await expect.poll(() => positionRequests, { timeout: 5_000 }).toBeGreaterThan(0);
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(page.locator('[role="alertdialog"]')).toHaveCount(0);
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
  await expect(page.locator("[data-reader-content]")).toBeVisible();
});

test("toggles Psychiatrist sheet with ] and closes with Esc returning focus", async ({
  page,
}) => {
  await createReaderFixture();
  await installPsychiatristMock(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);

  const readerContent = page.locator("[data-reader-content]");
  const sheet = page.locator("#reader-psychiatrist-sheet");
  await expect(sheet).toHaveCount(0);

  await readerContent.focus();
  await page.keyboard.press("]");
  await expect(sheet).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(readerContent).toBeFocused();

  await page.reload();
  await waitForReaderReady(page);
  await expect(sheet).toHaveCount(0);

  await page.keyboard.press("]");
  await expect(sheet).toBeVisible();
});

test("submits end-of-article triage actions and auto-marks read after 75% depth and 20s dwell", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.clock.install();

  let readStatusRequests: Array<{ memoryId: string; read: boolean }> = [];
  await page.route("**/api/memories/read-status", async (route) => {
    const body = route.request().postDataJSON() as {
      memoryId: string;
      read: boolean;
    };
    readStatusRequests.push(body);
    await route.continue();
  });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);

  const endFooter = page.locator("[data-reader-end-footer]");
  await endFooter.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    window.dispatchEvent(new Event("scroll"));
  });

  await page.clock.runFor(21_000);
  await expect
    .poll(() =>
      readStatusRequests.some(
        (req) => req.memoryId === READER_MEMORY_ID && req.read === true,
      ),
    )
    .toBe(true);

  const triageResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/memories/${READER_MEMORY_ID}/triage`) &&
      response.request().method() === "POST",
  );
  await endFooter.getByRole("button", { exact: true, name: "Library" }).click();
  expect((await triageResponse).status()).toBe(200);
  await expect(endFooter).toContainText("Saved to Library.");

  // Verify read status is reversible in the Details popover.
  const detailsPopover = await openReaderDetailsPopover(page);
  const readToggle = detailsPopover.getByRole("button", {
    name: "Mark memory unread",
  });
  await expect(readToggle).toBeVisible();
  await readToggle.click();
  await expect(
    detailsPopover.getByRole("button", { name: "Mark memory read" }),
  ).toBeVisible();
});

test("opens Psychiatrist from overflow popover and command palette without shifting the reader column and returns focus on close (AC 15)", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);
  await expect(
    page.locator('.trauma-shell-frame[data-shell-hydrated="true"]'),
  ).toBeVisible();

  const column = page.locator("[data-reader-column]");
  const beforeBox = await column.boundingBox();
  expect(beforeBox).not.toBeNull();

  const detailsTrigger = page.locator("[data-reader-details-trigger]");
  const detailsPopover = await openReaderDetailsPopover(page);
  const psychiatristAction = detailsPopover.getByRole("button", {
    exact: true,
    name: "Psychiatrist",
  });
  await expect(psychiatristAction).toBeVisible();
  await psychiatristAction.click();

  await expect(page.locator("#reader-details-popover")).toHaveCount(0);
  const sheet = page.locator("#reader-psychiatrist-sheet");
  await expect(sheet).toBeVisible();

  const openBox = await column.boundingBox();
  expect(openBox).not.toBeNull();
  expect(Math.abs(openBox!.x - beforeBox!.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(openBox!.width - beforeBox!.width)).toBeLessThanOrEqual(0.5);

  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(detailsTrigger).toBeFocused();

  const afterCloseBox = await column.boundingBox();
  expect(afterCloseBox).not.toBeNull();
  expect(Math.abs(afterCloseBox!.x - beforeBox!.x)).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(afterCloseBox!.width - beforeBox!.width),
  ).toBeLessThanOrEqual(0.5);

  // Open from the command palette on a reader route.
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  const combobox = palette.getByRole("combobox", {
    name: "Search memories or run a command",
  });
  await combobox.fill("Open Psychiatrist");
  const openPsychiatristOption = palette.getByRole("option", {
    name: /Open Psychiatrist/,
  });
  await expect(openPsychiatristOption).toBeVisible();
  await openPsychiatristOption.click();

  await expect(palette).toHaveCount(0);
  await expect(sheet).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  const readerContent = page.locator("[data-reader-content]");
  await expect(readerContent).toBeFocused();
  const activeIsBody = await page.evaluate(
    () => document.activeElement === document.body,
  );
  expect(activeIsBody).toBe(false);

  // Verify the ] shortcut still opens the sheet and returns focus on Escape.
  await page.keyboard.press("]");
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(readerContent).toBeFocused();
});

test("renders no Inspector control or tabbed side drawer and keeps rare metadata and actions in the overflow popover (AC 12)", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);

  await expect(page.locator("[data-reader-inspector-trigger]")).toHaveCount(0);
  await expect(page.locator("#reader-inspector-dialog")).toHaveCount(0);
  await expect(
    page.locator('[role="dialog"] [role="tablist"], aside [role="tablist"]'),
  ).toHaveCount(0);

  const inspectorControls = await page.evaluate(() => {
    const controls = document.querySelectorAll<HTMLElement>(
      'button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="tab"]',
    );
    return Array.from(controls)
      .map((el) => ({
        ariaLabel: el.getAttribute("aria-label")?.trim() ?? "",
        text: el.textContent?.trim() ?? "",
      }))
      .filter(
        ({ ariaLabel, text }) =>
          /\binspector\b/i.test(ariaLabel) || /\binspector\b/i.test(text),
      );
  });
  expect(inspectorControls).toEqual([]);

  const detailsPopover = await openReaderDetailsPopover(page);
  await expect(detailsPopover).toHaveAttribute("role", "dialog");
  await expect(detailsPopover.locator('[role="tablist"]')).toHaveCount(0);
  await expect(detailsPopover.getByText("Source URL", { exact: true })).toBeVisible();
  await expect(
    detailsPopover.getByRole("button", { exact: true, name: "Psychiatrist" }),
  ).toBeVisible();
  await expect(
    detailsPopover.getByRole("button", { name: /Mark memory (read|unread)/ }),
  ).toBeVisible();
  await expect(
    detailsPopover.getByRole("button", { name: "Memory actions for Fixture Reader" }),
  ).toBeVisible();
});

test("offers Simplify, Explain, and Ask on text selection and renders an in-situ margin note card with no chat surface open by default (AC 14)", async ({
  page,
}) => {
  await createReaderFixture();
  await page.setViewportSize({ width: 1280, height: 800 });

  const askRequests: Array<{ action?: string; selectedText?: string }> = [];
  const threadId = "thread-margin-ac14";
  const turnId = "turn-margin-ac14";
  const pairId = "pair-margin-ac14";
  const eventsUrl = `/api/memories/${READER_MEMORY_ID}/psychiatrist/events?threadId=${threadId}&turnId=${turnId}`;

  await page.route(
    `**/api/agent/v1/memories/${READER_MEMORY_ID}/ask`,
    async (route) => {
      const payload = route.request().postDataJSON() as {
        action?: string;
        selectedText?: string;
      };
      askRequests.push(payload);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          threadId,
          turnId,
          pairId,
          eventsUrl,
          groundedContext: {
            memoryId: READER_MEMORY_ID,
            title: "Fixture Reader",
            selectedText: payload.selectedText ?? null,
          },
        }),
      });
    },
  );

  await page.route(
    `**/api/memories/${READER_MEMORY_ID}/psychiatrist/events*`,
    async (route) => {
      const completedEvent = {
        type: "psychiatrist.answer.completed",
        eventId: "evt-margin-ac14-done",
        memoryId: READER_MEMORY_ID,
        threadId,
        turnId,
        timestamp: 1_700_000_000_000,
        data: {
          pair_id: pairId,
          text: "Plain-language summary of the curated markdown body.",
        },
      };
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: `event: psychiatrist.answer.completed\ndata: ${JSON.stringify(completedEvent)}\n\n`,
      });
    },
  );

  await page.goto(`/memories/${READER_MEMORY_ID}`);
  await waitForReaderReady(page);

  const psychiatristSheet = page.locator("#reader-psychiatrist-sheet");
  await expect(psychiatristSheet).toHaveCount(0);

  await selectReaderText(page, "Curated markdown body");

  const simplifyButton = page.locator("[data-reader-selection-simplify]");
  const explainButton = page.locator("[data-reader-selection-explain]");
  const askButton = page.locator("[data-reader-selection-ask]");
  await expect(simplifyButton).toBeVisible();
  await expect(simplifyButton).toHaveText("Simplify");
  await expect(explainButton).toBeVisible();
  await expect(explainButton).toHaveText("Explain");
  await expect(askButton).toBeVisible();
  await expect(askButton).toHaveText("Ask");

  await simplifyButton.click();

  const marginNote = page.locator("[data-reader-margin-note]");
  await expect(marginNote).toBeVisible();
  await expect(marginNote).toHaveAttribute("data-margin-note-action", "simplify");
  await expect(marginNote.locator("[data-margin-note-quote]")).toContainText(
    "Curated markdown body",
  );
  await expect(marginNote.locator("[data-margin-note-answer]")).toContainText(
    "Plain-language summary of the curated markdown body.",
  );
  await expect(psychiatristSheet).toHaveCount(0);
  expect(askRequests).toEqual([
    expect.objectContaining({
      action: "simplify",
      selectedText: "Curated markdown body",
    }),
  ]);

  await page.keyboard.press("Escape");
  await expect(marginNote).toHaveCount(0);
  await expect(psychiatristSheet).toHaveCount(0);
});

async function setReaderTheme(
  page: Page,
  brightness: "night" | "sun",
  surface: "normal" | "paper",
) {
  await page.goto("/memories");
  await page.evaluate(
    ({ brightness: nextBrightness, surface: nextSurface }) => {
      localStorage.setItem("trauma:brightness", nextBrightness);
      localStorage.setItem("trauma:surface", nextSurface);
    },
    { brightness, surface },
  );
}

async function createReaderFixture(): Promise<void> {
  await materializeE2eFixture("reader_base");
}

async function seedMomentDeleteFocusRows(): Promise<void> {
  await mutateE2eFixtureState("moment_delete_focus_rows");
}

async function seedReaderTranslationDefaults(): Promise<void> {
  await mutateE2eFixtureState("settings_translation_defaults");
}

async function readMomentAnchors(): Promise<string[]> {
  return inspectE2eFixtureValues("moment_anchors");
}

async function readE2eFlashbackIds(): Promise<string[]> {
  return inspectE2eFixtureValues("flashback_ids");
}

async function waitForReaderReady(page: Page) {
  await expect(page.locator("[data-reader-content]")).toHaveAttribute(
    "data-reader-ready",
    "true",
  );
}

async function selectReaderText(page: Page, text: string) {
  await setReaderTextSelection(page, text, true);
}

async function setReaderTextSelection(
  page: Page,
  text: string,
  notifyReader: boolean,
) {
  await waitForReaderReady(page);
  await page.locator("[data-reader-content]").evaluate((root, input) => {
    const { notifyReader, selectedText } = input;
    const findTextNode = (node: Node): Text | undefined => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current !== null) {
        if (current.nodeValue?.includes(selectedText)) {
          return current as Text;
        }

        current = walker.nextNode();
      }

      return undefined;
    };
    const textNode = findTextNode(root);
    if (textNode === undefined) {
      throw new Error(`Text not found: ${selectedText}`);
    }

    const startOffset = textNode.nodeValue?.indexOf(selectedText) ?? -1;
    if (startOffset < 0) {
      throw new Error(`Text node did not contain: ${selectedText}`);
    }

    const range = document.createRange();
    range.setStart(textNode, startOffset);
    range.setEnd(textNode, startOffset + selectedText.length);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    if (notifyReader) {
      root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }
  }, { notifyReader, selectedText: text });
}

async function selectReaderSection(page: Page, anchor: string) {
  await waitForReaderReady(page);
  await page.locator("[data-reader-content]").evaluate(async (root, sectionAnchor) => {
    const section = root.querySelector<HTMLElement>(
      `[data-reader-section-anchor="${sectionAnchor}"]`,
    );
    if (section === null) {
      throw new Error(`Section not found: ${sectionAnchor}`);
    }

    section.scrollIntoView({
      block: "center",
      inline: "nearest",
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });

    const range = document.createRange();
    range.selectNode(section);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  }, anchor);
}

async function expectReaderTargetNearTop(page: Page, selector: string) {
  await expect(page.locator(selector)).toBeVisible();
  await expect
    .poll(async () =>
      page.locator(selector).evaluate((target) =>
        Math.round(target.getBoundingClientRect().top),
      ),
    )
    .toBeLessThan(160);
}
