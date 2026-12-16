import { createDb } from "@ai-chat/db";
import { expect, test } from "@playwright/test";

import {
  assignedBotName,
  assignmentInstructions,
  assignmentTitle,
  assignMarker,
  botReply,
  fakeModel,
  fileReply,
  markdownMarker,
  sendMarker,
} from "./support/fake-ollama";
import { e2eDatabaseUrl } from "./database";
import { appWebHost } from "./host";
import { createBot, signInAsSeededUserWithModel } from "./helpers";

test("a Bot replies in a bubble, then stays quiet and shows Seen ✓", async ({ page }) => {
  await signInAsSeededUserWithModel(page);
  await page.goto("/bots");
  await page.getByRole("button", { name: "New Bot" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Scout");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/bots\/[\w-]+$/);
  await expect(page.getByRole("heading", { name: "Scout" })).toBeVisible();

  const bubbles = page.locator("[data-bot-message]");
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill(`${sendMarker} Say hello`);
  await composer.press("Enter");

  await expect(bubbles.last()).toHaveText(botReply);
  await expect(bubbles.last()).toHaveAttribute("data-role", "assistant");
  await expect(page.getByRole("status", { name: "Typing" })).toBeHidden();
  await expect(page.getByText("Seen ✓")).toBeHidden();

  await composer.fill("ok");
  await composer.press("Enter");

  await expect(page.getByText("Seen ✓")).toBeVisible();
  await expect(bubbles).toHaveCount(3);
  await expect(bubbles.last()).toHaveText("ok");
  await expect(bubbles.last()).toHaveAttribute("data-role", "user");
});

test("a Bot's Markdown reads as a document, and the user's own text stays as typed", async ({
  page,
}) => {
  await signInAsSeededUserWithModel(page);
  await page.goto("/bots");
  await page.getByRole("button", { name: "New Bot" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Writer");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/bots\/[\w-]+$/);

  const composer = page.getByRole("textbox", { name: "Message" });
  const typed = `${sendMarker} ${markdownMarker} **as typed**`;
  await composer.fill(typed);
  await composer.press("Enter");

  const reply = page.locator("[data-bot-message][data-role=assistant]").last();
  await expect(reply.getByRole("heading", { name: "Release notes" })).toBeVisible();
  await expect(reply).not.toContainText("**");
  await expect(reply).not.toContainText("##");
  await expect(reply.getByRole("row")).toHaveCount(2);

  // The styles reach the page, so unstyled tags don't pass for formatting.
  const bold = await reply.locator("strong").evaluate((el) => getComputedStyle(el).fontWeight);
  expect(Number(bold)).toBeGreaterThanOrEqual(600);
  await expect(reply.locator("ul")).toHaveCSS("list-style-type", "disc");
  const size = (selector: string) =>
    reply.locator(selector).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(await size("h2")).toBeGreaterThan(await size("p >> nth=0"));

  await expect(reply.locator("pre.shiki")).toContainText("const answer: number = 42;");
  await expect(reply.locator("pre.shiki span").first()).toBeVisible();

  const link = reply.getByRole("link", { name: "the docs" });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("title", "https://example.com/docs");

  // Raw HTML shows as harmless text.
  await expect(reply).toContainText("<b>raw tag</b>");
  await expect(reply.locator("b")).toHaveCount(0);

  await expect(page.locator("[data-bot-message][data-role=user]").last()).toHaveText(typed);

  // The Bot's Message fills a centered column.
  const box = (await reply.boundingBox())!;
  const thread = (await page.locator("[data-bot-thread]").boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(768);
  expect(box.width).toBeGreaterThan(Math.min(600, thread.width - 64));
  expect(Math.abs(box.x - thread.x - (thread.width - box.width) / 2)).toBeLessThanOrEqual(8);
});

test("a user sends a Bot a file, and the Bot's reply uses it", async ({ page }) => {
  await signInAsSeededUserWithModel(page);
  await page.goto("/bots");
  await page.getByRole("button", { name: "New Bot" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Reader");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Reader" })).toBeVisible();

  await page.locator("[data-attach-input]").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("remember the milk"),
  });
  const chip = page.locator("[data-draft-files] [data-slot=attachment]");
  await expect(chip).toContainText("notes.txt");
  // Send waits for the upload, then the chip is gone and the file shows on the user's Message.
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill(`${sendMarker} Read this`);
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  await composer.press("Enter");

  await expect(chip).toHaveCount(0);
  await expect(page.locator("[data-files-card] [data-file]")).toContainText("notes.txt");
  const bubbles = page.locator("[data-bot-message]");
  await expect(bubbles.last()).toContainText(fileReply("notes.txt"), { timeout: 30_000 });
  await expect(bubbles.last()).toHaveAttribute("data-role", "assistant");
  // A user's attachments sit on the right of the column, sized to the files.
  const card = (await page.locator("[data-files-card]").boundingBox())!;
  const thread = (await page.locator("[data-bot-thread]").boundingBox())!;
  const columnEnd = thread.x + (thread.width + Math.min(thread.width, 768)) / 2;
  expect(card.x + card.width).toBeGreaterThan(columnEnd - 40);
  expect(card.width).toBeLessThan(576 + 1);
});

test("a long thread follows new Messages, stays put when scrolled up, and never squashes a card", async ({
  page,
}) => {
  await signInAsSeededUserWithModel(page);
  await page.goto("/bots");
  await page.getByRole("button", { name: "New Bot" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Longwinded");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Longwinded" })).toBeVisible();

  const thread = page.locator("[data-bot-thread]");
  const distanceFromEnd = () =>
    thread.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
  const composer = page.getByRole("textbox", { name: "Message" });
  const send = async (text: string) => {
    await composer.fill(text);
    await composer.press("Enter");
  };

  await send(`${sendMarker} ${"A very long line\n".repeat(80)}`);
  await expect(page.locator("[data-bot-message]").last()).toHaveText(botReply);
  await expect.poll(distanceFromEnd).toBeLessThan(2);

  // Opens at the newest Message.
  await page.reload();
  await expect(page.locator("[data-bot-message]").last()).toHaveText(botReply);
  await expect.poll(distanceFromEnd).toBeLessThan(2);

  // Nothing in the thread gives up height to fit: each child keeps its own.
  const shrinking = await thread.evaluate(
    (element) =>
      [...element.children].filter((child) => getComputedStyle(child).flexShrink !== "0").length,
  );
  expect(shrinking).toBe(0);

  // Scrolled up to read, a Bot's Message doesn't move the page, and the user's own send does.
  await thread.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
  });
  await send("ok");
  await expect.poll(distanceFromEnd).toBeLessThan(2);
});

test("a Bot assigns work to another, which shows collapsed in its Conversation and in its Tasks", async ({
  page,
}) => {
  await signInAsSeededUserWithModel(page);
  const newBot = async (name: string) => {
    await page.goto("/bots");
    await page.getByRole("button", { name: "New Bot" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(name);
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page).toHaveURL(/\/bots\/[\w-]+$/);
    await expect(page.getByRole("heading", { name })).toBeVisible();
    return page.url();
  };
  const writer = await newBot(assignedBotName);
  await newBot("Scout");

  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill(`${assignMarker} Get the post written.`);
  await composer.press("Enter");
  await expect(page.locator("[data-bot-message][data-role=assistant]").last()).toBeVisible();

  await page.goto(writer);
  const itemName = new RegExp(`^Assignment from .*${assignmentTitle}`);
  const item = page.getByRole("button", { name: itemName });
  await expect(item).toBeVisible();
  await expect(item).toContainText("Scout");
  await expect(page.getByText(assignmentInstructions)).toBeHidden();
  await item.click();
  await expect(page.getByText(assignmentInstructions)).toBeVisible();
  // Its log opens with it: the first row is the Bot that handed it over.
  await expect(page.getByRole("list", { name: "Log" }).getByRole("listitem").first()).toContainText(
    "by Scout",
  );

  await page.getByRole("button", { name: /^Tasks 1/ }).click();
  await expect(
    page.getByRole("tabpanel", { name: "In progress" }).getByRole("button", { name: itemName }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // The owner can cancel it, and the log says so.
  await page
    .getByRole("main")
    .getByRole("button", { name: `Cancel ${assignmentTitle}` })
    .click();
  await expect(page.locator("[data-assignment][data-status=cancelled]")).toBeVisible();
  // Not the last row: a model call still running when it was cancelled is charged after it.
  await expect(
    page.getByRole("list", { name: "Log" }).getByRole("listitem").filter({ hasText: "Cancelled" }),
  ).toContainText("by you");
});

test("/ lands on /bots", async ({ page }) => {
  await appWebHost.signIn(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/bots$/);
});

for (const width of [1440, 390]) {
  test(`a Bot's name and Model can be saved in General settings at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await signInAsSeededUserWithModel(page);
    await createBot(page, "Scout");
    const connection = createDb({ DATABASE_URL: e2eDatabaseUrl() }).$client;
    const retired = "ollama:retired-model";
    try {
      await connection.query("update botsdk.bot set model = $1 where id = $2", [
        retired,
        page.url().split("/").at(-1),
      ]);
    } finally {
      await connection.end();
    }
    await page.reload();
    const settings = page.getByRole("button", { name: "Bot settings" });
    await settings.click();

    const panel = page.getByRole("complementary", { name: "Bot settings" });
    const general = panel.getByRole("button", { name: "General" });
    const name = panel.getByRole("textbox", { name: "Name" });
    const model = panel.getByRole("button", { name: "Model", exact: true });
    const save = panel.getByRole("button", { name: "Save" });
    await expect(name).toHaveValue("Scout");
    await expect(model).toHaveText(retired);
    await expect(model).toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeDisabled();
    await expect(
      panel.getByText(/email address and Telegram bot name.*stay the same/i),
    ).toBeVisible();
    const bounds = await panel.boundingBox();
    expect(bounds?.width).toBe(width === 390 ? width : 384);
    if (width === 1440) await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();

    await general.click();
    await expect(name).toBeHidden();
    await general.click();
    await name.fill("Pathfinder");
    await save.click();
    await expect(panel.getByText("Pathfinder", { exact: true })).toBeVisible();
    await expect(model).toHaveText(retired);

    await name.fill("Guide");
    await model.click();
    const options = page.getByRole("group", { name: "Ollama" }).getByRole("button");
    await expect(options.filter({ hasText: retired })).toHaveCount(0);
    await options.filter({ hasText: fakeModel }).click();
    await expect(panel.getByText("Pathfinder", { exact: true })).toBeVisible();
    await expect(model).not.toHaveAttribute("aria-invalid", "true");
    await save.click();
    await expect(panel.getByText("Guide", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Close settings" }).click();
    await expect(panel).toBeHidden();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Guide", exact: true })).toBeVisible();
    await settings.click();
    await expect(model).toContainText(fakeModel);
  });
}

for (const width of [1440, 390]) {
  test(`Instructions are saved as a draft at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await signInAsSeededUserWithModel(page);
    await createBot(page, "Scout");
    const settings = page.getByRole("button", { name: "Bot settings" });
    const panel = page.getByRole("complementary", { name: "Bot settings" });
    const section = panel.getByRole("button", { name: "Instructions", exact: true });
    const field = panel.getByRole("textbox", { name: "Instructions", exact: true });
    const save = panel.getByRole("button", { name: "Save Instructions" });

    await settings.click();
    await expect(panel).toBeVisible();
    expect((await panel.boundingBox())?.width).toBe(width === 390 ? width : 384);
    await section.click();
    await expect(
      panel.getByText(/rules that must be enforced belong in Custom Rules/i),
    ).toBeVisible();
    await field.fill("Keep replies short.");
    await page.reload();
    await settings.click();
    await section.click();
    await expect(field).toHaveValue("");

    await field.fill("Use short paragraphs.");
    await save.click();
    await expect(field).toBeEditable();
    await expect(save).toBeDisabled();
    await page.reload();
    await settings.click();
    await section.click();
    await expect(field).toHaveValue("Use short paragraphs.");
  });
}

for (const width of [1440, 390]) {
  test(`a Bot can be deleted from settings at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await signInAsSeededUserWithModel(page);
    await createBot(page, "Disposable");
    const botUrl = page.url();
    await createBot(page, "Keeper");
    const keeperId = page.url().split("/").at(-1);
    await createBot(page, "Backup");
    for (const roomName of ["Shared Room", "Last Bot Room"]) {
      await page.goto("/bots");
      await page.getByRole("button", { name: "New Room" }).click();
      await page.getByRole("textbox", { name: "Room name" }).fill(roomName);
      await page.getByRole("button", { name: "Disposable", exact: true }).click();
      await page.getByRole("button", { name: "Keeper", exact: true }).click();
      await page.getByRole("button", { name: "Create Room" }).click();
      await expect(page.getByRole("heading", { name: roomName })).toBeVisible();
      const composer = page.getByRole("textbox", { name: "Message" });
      await composer.fill(`${sendMarker} Say hello`);
      await composer.press("Enter");
      await expect(page.locator("[data-room-message]").last()).toContainText(botReply);
    }
    const connection = createDb({ DATABASE_URL: e2eDatabaseUrl() }).$client;
    try {
      await connection.query(
        "delete from botsdk.bot_room_member where conversation_id = $1 and not lead",
        [page.url().split("/").at(-1)],
      );
      await connection.query(
        `insert into botsdk.bot_assignment
          (id, assigned_bot_id, assigner_bot_id, title, instructions, status, created_at, updated_at)
          values (gen_random_uuid(), $1, $2, 'Open work', 'Draft a reply.', 'open', now(), now())`,
        [botUrl.split("/").at(-1), keeperId],
      );
    } finally {
      await connection.end();
    }
    await page.goto(botUrl);
    await page.getByRole("button", { name: "Bot settings" }).click();
    const panel = page.getByRole("complementary", { name: "Bot settings" });
    expect((await panel.boundingBox())?.width).toBe(width === 390 ? width : 384);
    await panel.getByRole("button", { name: "Delete Bot…" }).click();

    const dialog = page.getByRole("dialog", { name: "Delete Disposable?" });
    await expect(dialog.getByText("1 conversation")).toBeVisible();
    await expect(dialog.getByText("2 messages", { exact: true })).toBeVisible();
    await expect(dialog.getByText("1 open Assignment will be cancelled")).toBeVisible();
    await expect(dialog.getByText("Last Bot Room", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Shared Room", { exact: true })).toHaveCount(0);
    await expect(dialog.getByText(/other Bots.*facts in its Profile/i)).toBeVisible();
    await expect(dialog.getByText(/files it made/i)).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Delete Bot", exact: true });
    const name = dialog.getByRole("textbox", { name: "Type Disposable to confirm" });
    await expect(confirm).toBeDisabled();
    await name.fill("disposable");
    await expect(confirm).toBeDisabled();
    await name.fill("Disposable");
    await confirm.click();

    await expect(page).toHaveURL(/\/bots$/);
    await expect(page.getByRole("link", { name: "Disposable" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Last Bot Room/ })).toHaveCount(0);
    await page.getByRole("link", { name: /Shared Room/ }).click();
    await expect(page.getByText("Deleted Bot", { exact: true })).toBeVisible();
    await expect(page.locator("[data-room-message]").last()).toContainText(botReply);
    await page.getByRole("button", { name: "Room menu" }).click();
    const roomSettings = page.getByRole("dialog", { name: "Room settings" });
    await expect(roomSettings.getByRole("button", { name: "Delete Room" })).toBeEnabled();
    await expect(roomSettings.getByRole("button", { name: "Add Backup" })).toBeEnabled();
    await page.goto(botUrl);
    // The Bot query retries before showing the error for a stale link.
    await expect(page.getByRole("main").getByText("Bot not found", { exact: true })).toBeVisible({
      timeout: 15_000,
    });
  });
}
