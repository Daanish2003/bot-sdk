import { createDb } from "@ai-chat/db";
import { expect, test, type Page } from "@playwright/test";
import { e2eDatabaseUrl } from "./database";
import { createBot, signInAsSeededUserWithModel } from "./helpers";

async function createRoom(page: Page, name: string) {
  await page.getByRole("button", { name: "New Room" }).click();
  await page.getByRole("textbox", { name: "Room name" }).fill(name);
  await page.getByRole("button", { name: "Scout" }).click();
  await page.getByRole("button", { name: "Writer" }).click();
  await page.getByRole("button", { name: "Create Room" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await signInAsSeededUserWithModel(page);
  await createBot(page, "Scout");
  await createBot(page, "Writer");
});

test("switching Rooms keeps drafts in their own conversations", async ({ page }) => {
  await createRoom(page, "Design");
  await createRoom(page, "Launch");
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill("Launch draft");
  await page.getByRole("link", { name: /Design/ }).click();
  await expect(page.getByRole("heading", { name: "Design" })).toBeVisible();
  await expect(composer).toBeEmpty();
  await composer.fill("Design draft");
  await page.getByRole("link", { name: /Launch/ }).click();
  await expect(composer).toHaveValue("Launch draft");
});

test("retrying a Room send after the response is lost keeps a single message", async ({ page }) => {
  await createRoom(page, "Launch");
  const text = "A Room message";
  const composer = page.getByRole("textbox", { name: "Message" });
  const endpoint = "**/api/chat/rpc/rooms/send";
  await page.route(
    endpoint,
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await composer.fill(text);
  await composer.press("Enter");
  await expect(composer).toHaveValue(text);
  const [retry] = await Promise.all([page.waitForResponse(endpoint), composer.press("Enter")]);
  expect(retry.ok()).toBe(true);

  await page.reload();
  await expect(
    page.locator('[data-room-message] [data-role="user"]').filter({ hasText: text }),
  ).toHaveCount(1);
});

test("a large Room opens at recent history and keeps the reader in place when loading earlier messages", async ({
  page,
}) => {
  await createRoom(page, "Launch");
  const connection = createDb({ DATABASE_URL: e2eDatabaseUrl() }).$client;
  try {
    await connection.query(
      `insert into botsdk.message (id, conversation_id, role, status, parts, created_at)
       select gen_random_uuid(), $1, 'user', 'complete',
         jsonb_build_object('schemaVersion', 1, 'parts',
           jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'History ' || n))),
         now() - interval '1 day' + n * interval '1 second'
       from generate_series(1, 55) as n`,
      [page.url().split("/").at(-1)],
    );
  } finally {
    await connection.end();
  }
  await page.reload();
  const messages = page.locator("[data-room-message]");
  await expect(messages).toHaveCount(50);
  await expect(messages.first()).toContainText("History 6");
  const load = page.getByRole("button", { name: "Load earlier messages" });
  await load.scrollIntoViewIfNeeded();
  const anchor = messages.first();
  const position = (await anchor.boundingBox())!.y;
  await load.click();
  await expect(messages).toHaveCount(55);
  await expect(messages.first()).toContainText("History 1");
  await expect
    .poll(async () => Math.abs((await messages.nth(5).boundingBox())!.y - position))
    .toBeLessThan(3);
});
