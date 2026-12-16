import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { bot as botTable, botTurn, conversation } from "../../src/storage";
import type { BotExport } from "../../src/bot/conversation";
import { deleteUserData, exportUserData } from "../../src/user-data";
import { saveCredentials } from "../../src/models/internal";
import { uuidv7 } from "../../src/lib/uuidv7";
import { insertMessage } from "@ai-chat/test-support/conversations";
import { createTestSdk } from "@ai-chat/test-support/deps";
import { chatRpc } from "@ai-chat/test-support/sdk";
import { getTestDb } from "@ai-chat/test-support/test-database";
import { insertUser, type TestUser } from "@ai-chat/test-support/users";

const model = "openai:gpt-6-luna";

/** A user with an OpenAI key, so `model` is one of their Models, and their client over a Bot-enabled SDK. */
async function signedIn(deps = createTestSdk()) {
  const user = await insertUser();
  await withOpenAiKey(user, deps);
  return { user, deps, client: chatRpc({ user, deps }) };
}

async function withOpenAiKey(user: TestUser, deps: ReturnType<typeof createTestSdk>) {
  await saveCredentials(deps, user.id, {
    service: "openai",
    fields: { apiKey: "openai-test-key" },
    hint: "…-key",
    verified: true,
  });
}

async function conversationOf(botId: string) {
  const [row] = await getTestDb()
    .select({ conversation })
    .from(botTable)
    .innerJoin(conversation, eq(conversation.id, botTable.conversationId))
    .where(eq(botTable.id, botId));
  return row?.conversation;
}

describe("bot.create", () => {
  it("makes a Bot with an empty Conversation of kind bot and no title", async () => {
    const { user, client } = await signedIn();

    const created = await client.bots.create({ name: "  Inbox Manager  ", model });

    expect(created).toMatchObject({ name: "Inbox Manager", model });
    const botConversation = await conversationOf(created.id);
    expect(botConversation).toMatchObject({
      userId: user.id,
      kind: "bot",
      title: null,
      activeLeafId: null,
    });
    await expect(client.bots.get({ botId: created.id })).resolves.toEqual({
      bot: { ...created, turnStatus: null, userTurnStatus: null },
      conversationId: botConversation!.id,
      messages: [],
      turns: [],
      summaries: [],
      warmings: [],
      lastSeq: 0,
    });
  });

  it("refuses a Model that isn't available to the user, and saves nothing", async () => {
    const { user, client } = await signedIn();

    await expect(
      client.bots.create({ name: "Ada", model: "anthropic:claude-sonnet-5-5" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const rows = await getTestDb()
      .select()
      .from(conversation)
      .where(eq(conversation.userId, user.id));
    expect(rows).toEqual([]);
  });

  it("refuses a blank name", async () => {
    const { client } = await signedIn();

    await expect(client.bots.create({ name: "   ", model })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});

describe("bot.list and bot.get", () => {
  it("lists only the caller's Bots, the newest first", async () => {
    const { client, deps } = await signedIn();
    const first = await client.bots.create({ name: "Ada", model });
    const second = await client.bots.create({ name: "Grace", model });
    const other = await signedIn(deps);
    await other.client.bots.create({ name: "Not mine", model });

    expect((await client.bots.list()).map((row) => row.id)).toEqual([second.id, first.id]);
  });

  it("gives another user not-found for a Bot that isn't theirs", async () => {
    const { client, deps } = await signedIn();
    const created = await client.bots.create({ name: "Ada", model });
    const other = await signedIn(deps);

    await expect(other.client.bots.get({ botId: created.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("the bot plugin's user data", () => {
  it("deletes the user's Bots and their Conversations, and leaves another user's", async () => {
    const { user, client, deps } = await signedIn();
    const created = await client.bots.create({ name: "Ada", model });
    const other = await signedIn(deps);
    const kept = await other.client.bots.create({ name: "Grace", model });

    await deleteUserData(deps, user.id);

    expect(await getTestDb().select().from(botTable).where(eq(botTable.userId, user.id))).toEqual(
      [],
    );
    expect(await conversationOf(created.id)).toBeUndefined();
    expect(
      await getTestDb().select().from(conversation).where(eq(conversation.userId, user.id)),
    ).toEqual([]);
    expect(await conversationOf(kept.id)).toMatchObject({ kind: "bot" });
  });

  it("exports the user's Bots with their Instructions and Messages", async () => {
    const { user, client, deps } = await signedIn();
    const created = await client.bots.create({ name: "Ada", model });
    const instructions = "Keep replies short.";
    await client.bots.update({ botId: created.id, instructions });
    const botConversation = await conversationOf(created.id);
    const sent = await insertMessage({
      conversationId: botConversation!.id,
      role: "assistant",
      text: "On it…",
      createdAt: new Date("2026-10-17T09:00:00.000Z"),
    });

    const exported = await exportUserData(deps, user.id);
    const { bots } = exported.bot as BotExport;

    expect(bots).toEqual([
      {
        id: created.id,
        name: "Ada",
        model,
        instructions,
        createdAt: created.createdAt,
        pausedAt: null,
        messages: [
          {
            id: sent.id,
            role: "assistant",
            text: "On it…",
            createdAt: new Date("2026-10-17T09:00:00.000Z"),
          },
        ],
      },
    ]);
  });
});

describe("a Bot's status from the server", () => {
  async function say(botId: string, role: "user" | "assistant", text: string, at: string) {
    const created = new Date(at);
    const row = await conversationOf(botId);
    await insertMessage({ conversationId: row!.id, role, text, createdAt: created });
    await getTestDb()
      .update(conversation)
      .set({ lastMessageAt: created })
      .where(eq(conversation.id, row!.id));
    return created;
  }
  /** A Turn row. */
  async function turn(botId: string, status: "running" | "complete" | "error", at: string) {
    const conversationId = (await conversationOf(botId))!.id;
    await getTestDb()
      .insert(botTurn)
      .values({ id: uuidv7(), botId, conversationId, status, startedAt: new Date(at) });
  }

  it("lists Bots by newest activity with the last Bot Message and the latest Turn's status", async () => {
    const { client } = await signedIn();
    const quiet = await client.bots.create({ name: "Quiet", model });
    const busy = await client.bots.create({ name: "Busy", model });
    const fresh = await client.bots.create({ name: "Fresh", model });
    await say(quiet.id, "assistant", "first", "2099-10-17T09:00:00Z");
    const sentAt = await say(quiet.id, "assistant", "last words", "2099-10-17T10:00:00Z");
    await say(quiet.id, "user", "ok", "2099-10-17T11:00:00Z");
    await turn(quiet.id, "error", "2099-10-17T09:30:00Z");
    await turn(quiet.id, "complete", "2099-10-17T11:00:01Z");
    await say(busy.id, "user", "hi", "2099-10-17T12:00:00Z");
    await turn(busy.id, "running", "2099-10-17T12:00:01Z");

    const listed = await client.bots.list();

    expect(listed.map((row) => row.id)).toEqual([busy.id, quiet.id, fresh.id]);
    expect(listed.map((row) => row.turnStatus)).toEqual(["running", "complete", null]);
    expect(listed.map((row) => row.lastMessage)).toEqual([
      null,
      { text: "last words", at: sentAt },
      null,
    ]);
  });

  it("previews a Bot's last sent Message as one clean line, keeping the Markdown stored", async () => {
    const { client } = await signedIn();
    const source = "```ts\nconst a = 1;\n```\n\n**That's** the [fix](https://a.example).\nMore.";
    const fixed = await client.bots.create({ name: "Ada", model });
    await say(fixed.id, "assistant", source, "2099-10-17T10:00:00Z");
    const coded = await client.bots.create({ name: "Grace", model });
    await say(coded.id, "assistant", "```\nconst a = 1;\n```", "2099-10-17T09:00:00Z");
    const tabled = await client.bots.create({ name: "Joan", model });
    await say(tabled.id, "assistant", "| a |\n|---|\n| 1 |", "2099-10-17T08:00:00Z");

    const listed = await client.bots.list();

    expect(listed.map((row) => row.lastMessage?.text)).toEqual([
      "That's the fix.",
      "Code",
      "Table",
    ]);
    const { messages } = await client.bots.get({ botId: fixed.id });
    expect(messages.map((entry) => entry.text)).toEqual([source]);
  });

  it("gives bot.get the latest Turn's status", async () => {
    const { client } = await signedIn();
    const created = await client.bots.create({ name: "Ada", model });
    await turn(created.id, "complete", "2026-10-17T09:00:00Z");
    await turn(created.id, "running", "2026-10-17T10:00:00Z");

    expect((await client.bots.get({ botId: created.id })).bot.turnStatus).toBe("running");
  });
});

describe("a Bot Message's stored parts", () => {
  it("reads each one by the Bot's schema: a malformed part costs only the control", async () => {
    const { client } = await signedIn();
    const created = await client.bots.create({ name: "Ada", model });
    const conversationId = (await conversationOf(created.id))!.id;
    const choice = { kind: "choice", options: ["Tea", "Coffee"], other: false };
    const at = "2099-10-17T09:00:00.000Z";
    const reactions = { user: { emoji: "👍", at } };
    const stored = (text: string, parts: unknown[], createdAt: string) =>
      insertMessage({
        conversationId,
        role: "assistant",
        text,
        createdAt: new Date(createdAt),
        parts: {
          schemaVersion: 1,
          parts: [{ type: "text", text }, ...parts],
          reactions,
          channel: "email",
        } as never,
      });
    await stored("Tea or coffee?", [{ type: "control", control: choice }], "2099-10-17T09:00:00Z");
    await stored(
      "Two cards",
      [
        { type: "control", control: choice },
        { type: "control", control: choice },
      ],
      "2099-10-17T09:01:00Z",
    );
    await stored(
      "An odd card",
      [{ type: "control", control: { kind: "nope" } }],
      "2099-10-17T09:02:00Z",
    );

    const { messages } = await client.bots.get({ botId: created.id });

    const read = { reactions: { user: { emoji: "👍", at: new Date(at) } }, channel: "email" };
    expect(messages.map(({ id: _id, createdAt: _at, ...rest }) => rest)).toEqual([
      { role: "assistant", text: "Tea or coffee?", control: choice, ...read },
      { role: "assistant", text: "Two cards", ...read },
      { role: "assistant", text: "An odd card", ...read },
    ]);
  });
});

it("can pause a Bot during linked credential refresh for a Model changed mid-send", async () => {
  const preparing = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<void>();
  const refreshing = Promise.withResolvers<void>();
  const refreshed = Promise.withResolvers<void>();
  let refreshOnSend = false;
  const deps = createTestSdk({
    linkedCredentials: async () => {
      if (refreshOnSend) {
        refreshing.resolve();
        await refreshed.promise;
      }
      return { apiKey: "linked-test-token" };
    },
  });
  const user = await insertUser();
  const client = chatRpc({ user, deps });
  const { id: botId } = await client.bots.create({ name: "Ada", model });
  const resolveModelCall = deps.models.resolveModelCall;
  vi.spyOn(deps.models, "resolveModelCall").mockImplementation(async (userId, id) => {
    const call = await resolveModelCall(userId, id);
    if (id === model) {
      preparing.resolve();
      await prepared.promise;
    }
    return call;
  });

  const sent = deps.bots
    .send({ userId: user.id, botId, id: uuidv7(), text: "Do not save while paused" })
    .catch((error: unknown) => error);
  let pausing: Promise<void> | undefined;
  try {
    await preparing.promise;
    await client.bots.update({ botId, model: "openai:gpt-6.1-sol" });
    refreshOnSend = true;
    prepared.resolve();
    await refreshing.promise;

    let paused = false;
    pausing = deps.bots.pause({ userId: user.id, botId }).then(() => {
      paused = true;
    });
    await expect.poll(() => paused).toBe(true);
  } finally {
    prepared.resolve();
    refreshed.resolve();
    await Promise.all([sent, pausing]);
  }
  expect(await sent).toMatchObject({ code: "CONFLICT", data: { code: "error.botPaused" } });
  expect((await client.bots.get({ botId })).messages).toEqual([]);
});
