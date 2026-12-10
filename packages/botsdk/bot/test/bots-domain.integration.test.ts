import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { recordChange, retainedChanges } from "../src/chat/change-log";
import { createMemoryPubSub, type PubSub } from "../src/chat/pubsub";
import { defineFeature } from "../src/feature";
import { bot } from "../src/storage";
import { exportUserData } from "../src/user-data";
import { uuidv7 } from "../src/lib/uuidv7";
import { saveCredentials } from "../src/models/internal";
import { botSdk, isTurnCall, stopBotRunners } from "@ai-chat/test-support/bot-turns";
import { createTestSdk } from "@ai-chat/test-support/deps";
import { createFakeAdapter, round, toolCall } from "@botsdk/testing/fake-adapter";
import { followSaved } from "@ai-chat/test-support/follow-send";
import { getTestDb } from "@ai-chat/test-support/test-database";
import { chatRpc } from "@ai-chat/test-support/sdk";
import { insertUser } from "@ai-chat/test-support/users";

const model = "openai:gpt-6-luna";

/** A user with an OpenAI key, so `model` is one of their Models, and their HTTP client. */
async function aUser(deps: ReturnType<typeof createTestSdk>) {
  const user = await insertUser();
  await saveCredentials(deps, user.id, {
    service: "openai",
    fields: { apiKey: "openai-test-key" },
    hint: "…-key",
    verified: true,
  });
  return { userId: user.id, client: chatRpc({ user, deps }) };
}

describe("sdk.bots, called in-process with a userId (#895)", () => {
  it("rejects an update with no Bot settings", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Ada", model });

    await expect(deps.bots.update({ userId, botId })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(client.bots.update({ botId })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("rejects Instructions Postgres cannot store", async () => {
    const deps = createTestSdk();
    const { userId } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Ada", model });

    await expect(
      deps.bots.update({ userId, botId, instructions: "Use\u0000lists." }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("sets and clears Instructions through both SDK entry points", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    const { id: botId, instructions } = await deps.bots.create({ userId, name: "Ada", model });
    expect(instructions).toBeNull();

    const text = "a".repeat(8_000);
    expect(await deps.bots.update({ userId, botId, instructions: text })).toMatchObject({
      instructions: text,
    });
    expect((await client.bots.get({ botId })).bot.instructions).toBe(text);
    await expect(client.bots.update({ botId, instructions: text + "a" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      deps.bots.update({ userId, botId, instructions: text + "a" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const other = await aUser(deps);
    await expect(
      other.client.bots.update({ botId, instructions: "Overwrite" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await client.bots.update({ botId, instructions: "" })).toMatchObject({
      instructions: null,
    });
    expect((await deps.bots.get({ userId, botId })).bot.instructions).toBeNull();
  }, 30_000);

  it("keeps Instructions across a reset and includes them in the export", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Ada", model });
    const instructions = "Use dates with the month spelled out.";
    await client.bots.update({ botId, instructions });

    await deps.bots.reset({ userId, botId, name: "Ada" });

    expect((await client.bots.get({ botId })).bot.instructions).toBe(instructions);
    expect((await exportUserData(deps, userId)).bot).toMatchObject({
      bots: [{ id: botId, instructions }],
    });
  }, 30_000);

  it("creates, lists and gets a Bot as its HTTP twins do", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);

    const created = await deps.bots.create({ userId, name: "  Ada  ", model });

    expect(created).toMatchObject({ name: "Ada", model });
    expect(await deps.bots.list({ userId })).toEqual(await client.bots.list());
    expect(await deps.bots.get({ userId, botId: created.id })).toEqual(
      await client.bots.get({ botId: created.id }),
    );
  }, 30_000);

  it("sends a Message and uploads a file as their HTTP twins do", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Ada", model });
    const file = await deps.bots.upload({ userId, file: new File(["hello"], "note.txt") });
    const id = uuidv7();

    const saved = await deps.bots.send({ userId, botId, id, text: " Hi ", files: [file.id] });

    expect(saved).toMatchObject({ role: "user" });
    // A resend over HTTP with the same id saves nothing new and returns the same Message.
    expect(await client.bots.send({ botId, id, text: "Hi", files: [file.id] })).toEqual(saved);
    expect((await deps.bots.get({ userId, botId })).messages).toEqual([saved]);
    await deps.bots.stop({ userId, botId });
  }, 30_000);

  it("refuses another user's Bot on every method", async () => {
    const deps = createTestSdk();
    const owner = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId: owner.userId, name: "Ada", model });
    const { userId } = await aUser(deps);
    const messageId = uuidv7();
    const notFound = { code: "NOT_FOUND" };

    await expect(deps.bots.get({ userId, botId })).rejects.toMatchObject(notFound);
    await expect(deps.bots.send({ userId, botId, id: uuidv7(), text: "Hi" })).rejects.toMatchObject(
      notFound,
    );
    await expect(deps.bots.stop({ userId, botId })).rejects.toMatchObject(notFound);
    await expect(deps.bots.warm({ userId, botId })).rejects.toMatchObject(notFound);
    await expect(
      deps.bots.choose({ userId, botId, messageId, answer: { option: "Yes" } }),
    ).rejects.toMatchObject(notFound);
    await expect(deps.bots.react({ userId, botId, messageId, emoji: null })).rejects.toMatchObject(
      notFound,
    );
    expect(await deps.bots.list({ userId })).toEqual([]);
  }, 30_000);
});

describe("Instructions in a running Turn", () => {
  afterEach(stopBotRunners);

  it("keeps the starting Instructions when an edit arrives during the Turn", async () => {
    const say = (text: string, endTurn: boolean) =>
      round(toolCall({ name: "send_to_user", input: { text, endTurn } }));
    const fake = createFakeAdapter({
      manual: true,
      rounds: [say("Working", false), say("Done", true), say("Ready", true)],
    });
    const { deps } = await botSdk({ adapterFor: () => fake.adapter });
    const { userId } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Ada", model });
    const oldText = "Write brief replies.";
    const newText = "Write long replies.";
    await deps.bots.update({ userId, botId, instructions: oldText });

    const saved = await deps.bots.send({ userId, botId, id: uuidv7(), text: "Begin." });
    await expect.poll(() => fake.calls.filter(isTurnCall).length, { timeout: 10_000 }).toBe(1);
    await deps.bots.update({ userId, botId, instructions: newText });
    const released = fake.releaseAll();
    for await (const event of followSaved(getTestDb(), saved)) void event;
    const calls = fake.calls.filter(isTurnCall);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(JSON.stringify(call.messages)).toContain(oldText);
      expect(JSON.stringify(call.messages)).not.toContain(newText);
    }

    const next = await deps.bots.send({ userId, botId, id: uuidv7(), text: "Continue." });
    for await (const event of followSaved(getTestDb(), next)) void event;
    await released;
    expect(fake.calls.filter(isTurnCall).at(-1)?.messages.at(-1)?.content).toContain(newText);
  }, 30_000);
});

describe("renaming a Bot (#1438)", () => {
  afterEach(stopBotRunners);

  it("refuses names already in use, ignoring case and scoped to one user", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    const ada = await deps.bots.create({ userId, name: "Ada", model });
    const scout = await client.bots.create({ name: "Scout", model });
    const conflict = { code: "CONFLICT", data: { code: "error.botNameTaken" } };

    await expect(deps.bots.create({ userId, name: "aDa", model })).rejects.toMatchObject(conflict);
    await expect(client.bots.create({ name: "ADA", model })).rejects.toMatchObject(conflict);
    await expect(deps.bots.update({ userId, botId: scout.id, name: "aDA" })).rejects.toMatchObject(
      conflict,
    );
    await expect(client.bots.update({ botId: scout.id, name: "aDa" })).rejects.toMatchObject(
      conflict,
    );

    const other = await aUser(deps);
    await expect(other.client.bots.create({ name: "Ada", model })).resolves.toMatchObject({
      name: "Ada",
    });
    await expect(other.client.bots.update({ botId: ada.id, name: "Stolen" })).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
    await expect(deps.bots.update({ userId, botId: ada.id, name: " ADA " })).resolves.toEqual({
      ...ada,
      name: "ADA",
    });
  });

  it("uses the same case comparison as Room mentions", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    await deps.bots.create({ userId, name: "ΟΣ", model });
    const scout = await deps.bots.create({ userId, name: "Scout", model });

    await expect(client.bots.create({ name: "ος", model })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(client.bots.update({ botId: scout.id, name: "ος" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("announces a rename on the Bot's first Turn", async () => {
    const replies = createFakeAdapter({
      rounds: [round(toolCall({ name: "send_to_user", input: { text: "Hello", endTurn: true } }))],
    });
    const { deps } = await botSdk({ adapterFor: () => replies.adapter });
    const { userId, client } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Scout", model });
    await client.bots.update({ botId, name: "Guide" });

    const saved = await deps.bots.send({ userId, botId, id: uuidv7(), text: "Hi" });
    for await (const event of followSaved(getTestDb(), saved)) void event;

    const newest = replies.calls.filter(isTurnCall).at(-1)?.messages.at(-1)?.content;
    expect(newest).toContain("[What changed since your prompt was built]");
    expect(newest).toContain('Your name changed to "Guide"');
  }, 30_000);

  it.each([false, true])(
    "announces an aged-out rename (another rename during Prompt start: %s)",
    async (renameDuringPrompt) => {
      const replies = createFakeAdapter({
        rounds: [
          round(toolCall({ name: "send_to_user", input: { text: "Hello", endTurn: true } })),
        ],
      });
      let now = new Date();
      let rename: ((startedAt: Date) => Promise<unknown>) | undefined;
      const renameWhileBuildingPrompt = defineFeature({
        id: "rename-during-prompt",
        prompt: async ({ startedAt }) => {
          await rename?.(startedAt);
          return null;
        },
      });
      const { deps } = await botSdk({
        adapterFor: () => replies.adapter,
        clock: () => now,
        features: renameDuringPrompt ? [renameWhileBuildingPrompt] : [],
      });
      const { userId, client } = await aUser(deps);
      const { id: botId } = await deps.bots.create({ userId, name: "Scout", model });
      const { conversationId, lastSeq } = await deps.bots.get({ userId, botId });
      await client.bots.update({ botId, name: "Guide" });
      const renameSeq = lastSeq + 1;
      const db = getTestDb();

      await db.transaction(async (tx) => {
        for (let i = 0; i < retainedChanges; i++) {
          await recordChange(tx, conversationId, { kind: "bot", refId: botId, at: deps.clock() });
        }
      });

      expect(await client.conversations.changes({ conversationId, since: lastSeq })).toMatchObject({
        reload: true,
      });
      expect(
        await client.conversations.changes({ conversationId, since: renameSeq }),
      ).toMatchObject({
        reload: false,
        changes: Array.from({ length: retainedChanges }, (_, i) => ({ seq: renameSeq + i + 1 })),
      });

      rename = (startedAt) => {
        now = new Date(startedAt.getTime() + 1);
        return client.bots.update({ botId, name: "Navigator" });
      };
      const saved = await deps.bots.send({ userId, botId, id: uuidv7(), text: "Hi" });
      for await (const event of followSaved(db, saved)) void event;

      const newest = replies.calls.filter(isTurnCall).at(-1)?.messages.at(-1)?.content;
      expect(newest).toContain("[What changed since your prompt was built]");
      expect(newest).toContain('Your name changed to "Guide"');
    },
    30_000,
  );

  it("publishes the changed Bot in its thread and Room change logs", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    const lead = await deps.bots.create({ userId, name: "Lead", model });
    const scout = await deps.bots.create({ userId, name: "Scout", model });
    const thread = await client.bots.get({ botId: scout.id });
    const room = await deps.rooms.create({ userId, name: "Launch", botIds: [lead.id, scout.id] });
    const roomThread = await client.rooms.get({ conversationId: room.conversationId });

    await deps.bots.update({ userId, botId: scout.id, name: "Guide" });

    for (const { conversationId, lastSeq } of [
      thread,
      { ...roomThread, conversationId: room.conversationId },
    ]) {
      const changes = await client.conversations.changes({ conversationId, since: lastSeq });
      expect(changes).toMatchObject({
        reload: false,
        changes: [{ kind: "bot", refId: scout.id, data: { name: "Guide" } }],
      });
    }
  });

  it("keeps pre-existing duplicates readable and lets their owner rename them", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    const ada = await deps.bots.create({ userId, name: "Ada", model });
    const other = await deps.bots.create({ userId, name: "Scout", model });
    await getTestDb().update(bot).set({ name: "Ada" }).where(eq(bot.id, other.id));

    expect((await deps.bots.list({ userId })).map(({ name }) => name)).toEqual(["Ada", "Ada"]);
    await expect(client.bots.get({ botId: ada.id })).resolves.toMatchObject({
      bot: { name: "Ada" },
    });
    await expect(client.bots.update({ botId: other.id, name: "Scout" })).resolves.toMatchObject({
      id: other.id,
      name: "Scout",
    });
    await expect(deps.bots.get({ userId, botId: ada.id })).resolves.toMatchObject({
      bot: { name: "Ada" },
    });
  });

  it("serializes competing creates and renames for the same name", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    const scout = await deps.bots.create({ userId, name: "Scout", model });
    const creates = await Promise.allSettled([
      deps.bots.create({ userId, name: "Ada", model }),
      client.bots.create({ name: "ADA", model }),
    ]);
    expect(creates.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);

    const writes = await Promise.allSettled([
      deps.bots.update({ userId, botId: scout.id, name: "Guide" }),
      client.bots.create({ name: "guide", model }),
    ]);
    expect(writes.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const names = (await deps.bots.list({ userId })).map(({ name }) => name.toLowerCase());
    expect(names.filter((name) => name === "guide")).toHaveLength(1);
  });

  it("tells the Bot its new name on the next Turn and routes a Room mention using it", async () => {
    const replies = createFakeAdapter({
      rounds: Array.from({ length: 5 }, () =>
        round(toolCall({ name: "send_to_user", input: { text: "On it", endTurn: true } })),
      ),
    });
    const { deps } = await botSdk({ adapterFor: () => replies.adapter });
    const { userId, client } = await aUser(deps);
    const lead = await deps.bots.create({ userId, name: "Lead", model });
    const scout = await deps.bots.create({ userId, name: "Scout", model });
    const { conversationId } = await deps.rooms.create({
      userId,
      name: "Launch",
      botIds: [lead.id, scout.id],
    });
    const send = async (text: string) => {
      const saved = await deps.bots.send({ userId, botId: scout.id, id: uuidv7(), text });
      for await (const event of followSaved(getTestDb(), saved)) void event;
    };
    const sendRoom = (text: string) => deps.rooms.send({ userId, conversationId, text });
    const expectReplies = (count: number) =>
      expect
        .poll(
          async () => {
            const room = await client.rooms.get({ conversationId });
            return room.messages.filter(
              ({ role, authorBotId }) => role === "assistant" && authorBotId === scout.id,
            ).length;
          },
          { timeout: 10_000 },
        )
        .toBe(count);

    await send("Hello");
    await sendRoom("@Scout hello");
    await expectReplies(1);
    await deps.bots.update({ userId, botId: scout.id, name: "Guide" });
    await send("Again");
    const latestInput = () => replies.calls.filter(isTurnCall).at(-1)?.messages.at(-1)?.content;
    expect(latestInput()).toContain("[What changed since your prompt was built]");
    expect(latestInput()).toContain('Your name changed to "Guide"');
    await send("Once more");
    expect(latestInput()).not.toContain('Your name changed to "Guide"');

    await sendRoom("@Guide hello");
    await expectReplies(2);
    expect(latestInput()).toContain('Your name changed to "Guide"');
    const thread = await client.rooms.get({ conversationId });
    expect(thread.room.members).toContainEqual(
      expect.objectContaining({ botId: scout.id, name: "Guide", lead: false }),
    );
    expect(thread.messages).toContainEqual(expect.objectContaining({ text: "@Scout hello" }));
  }, 30_000);
});

describe("changing a Bot's Model (#1439)", () => {
  afterEach(stopBotRunners);

  const nextModel = "openai:gpt-6.1-sol";

  it.each(["SDK", "HTTP"])(
    "saves a name and Model together through %s",
    async (via) => {
      const deps = createTestSdk();
      const { userId, client } = await aUser(deps);
      const { id: botId } = await deps.bots.create({ userId, name: "Scout", model });
      await deps.bots.create({ userId, name: "Taken", model });
      const update = (name: string, model: string) =>
        via === "SDK"
          ? deps.bots.update({ userId, botId, name, model })
          : client.bots.update({ botId, name, model });

      await expect(update("Guide", "ollama:unreachable")).rejects.toMatchObject({
        code: "BAD_REQUEST",
        data: { code: "error.modelNotAvailable" },
      });
      await expect(update("Taken", nextModel)).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(client.bots.get({ botId })).resolves.toMatchObject({
        bot: { name: "Scout", model },
      });
      await expect(update("Guide", nextModel)).resolves.toMatchObject({
        name: "Guide",
        model: nextModel,
      });
      await expect(client.bots.get({ botId })).resolves.toMatchObject({
        bot: { name: "Guide", model: nextModel },
      });
    },
    30_000,
  );

  it("keeps the running Turn on its Model and uses the new Model on the next Turn", async () => {
    const reply = (text: string, endTurn: boolean) =>
      round(toolCall({ name: "send_to_user", input: { text, endTurn } }));
    const old = createFakeAdapter({
      rounds: [reply("First Step", false), reply("Second Step", true)],
      manual: true,
    });
    const next = createFakeAdapter({ rounds: [reply("Next Turn", true)] });
    const { deps } = await botSdk({
      adapterFor: (selected) => (selected === nextModel ? next.adapter : old.adapter),
    });
    const { userId, client } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Scout", model });
    const send = (text: string) => deps.bots.send({ userId, botId, id: uuidv7(), text });

    const started = await send("Hello");
    await expect.poll(() => old.calls.filter(isTurnCall).length, { timeout: 10_000 }).toBe(1);
    await expect(client.bots.update({ botId, model: nextModel })).resolves.toMatchObject({
      name: "Scout",
      model: nextModel,
    });
    await old.releaseAll();
    for await (const event of followSaved(getTestDb(), started)) void event;
    expect(old.calls.filter(isTurnCall)).toHaveLength(2);
    expect(next.calls.filter(isTurnCall)).toHaveLength(0);

    const saved = await send("Again");
    for await (const event of followSaved(getTestDb(), saved)) void event;
    expect(next.calls.filter(isTurnCall)).toHaveLength(1);
    expect((await client.bots.get({ botId })).messages.at(-1)?.text).toBe("Next Turn");
  }, 30_000);

  it("checks the new Model when settings are saved during a send", async () => {
    const { deps } = await botSdk();
    const { userId, client } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Scout", model });
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const resolveModelCall = deps.models.resolveModelCall;
    const resolution = vi
      .spyOn(deps.models, "resolveModelCall")
      .mockImplementation(async (userId, selected) => {
        if (selected === nextModel) return null;
        started.resolve();
        await resume.promise;
        return resolveModelCall(userId, selected);
      });

    try {
      const sending = deps.bots.send({ userId, botId, id: uuidv7(), text: "Hello" });
      const result = expect(sending).rejects.toMatchObject({
        code: "BAD_REQUEST",
        data: { code: "error.modelNotAvailable", params: { model: nextModel } },
      });
      await started.promise;
      try {
        await client.bots.update({ botId, model: nextModel });
      } finally {
        resume.resolve();
        await result;
      }
      expect((await client.bots.get({ botId })).messages).toEqual([]);
    } finally {
      resolution.mockRestore();
    }
  }, 30_000);
});

describe("sdk.conversations, called in-process with a userId (#895)", () => {
  afterEach(stopBotRunners);

  it("watch yields change hints while a Turn writes, and changes returns those changes, as the conversations.changes RPC does", async () => {
    const replies = createFakeAdapter({
      rounds: [round(toolCall({ name: "send_to_user", input: { text: "Hello", endTurn: true } }))],
    });
    const { deps } = await botSdk({ adapterFor: () => replies.adapter });
    const { userId, client } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Ada", model });
    const { conversationId, lastSeq } = await deps.bots.get({ userId, botId });
    const stop = new AbortController();
    const hints = await deps.conversations.watch({ userId, conversationId, signal: stop.signal });
    const seen: unknown[] = [];
    const reading = (async () => {
      for await (const hint of hints) seen.push(hint);
    })();

    const saved = await deps.bots.send({ userId, botId, id: uuidv7(), text: "Hi" });
    for await (const event of followSaved(getTestDb(), saved)) void event;

    await expect.poll(() => seen.length, { timeout: 10_000 }).toBeGreaterThan(0);
    stop.abort();
    await reading;
    expect(new Set(seen.map((hint) => JSON.stringify(hint)))).toEqual(
      new Set([JSON.stringify({ type: "changed" })]),
    );
    const changes = await deps.conversations.changes({ userId, conversationId, since: lastSeq });
    expect(changes).toEqual(await client.conversations.changes({ conversationId, since: lastSeq }));
    if (changes.reload) throw new Error("changes asked for a reload");
    expect(changes.changes.map((change) => change.kind)).toEqual(
      expect.arrayContaining(["message", "turn"]),
    );
  }, 30_000);

  it("refuses another user's Conversation", async () => {
    const deps = createTestSdk();
    const owner = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId: owner.userId, name: "Ada", model });
    const { conversationId } = await deps.bots.get({ userId: owner.userId, botId });
    const { userId } = await aUser(deps);

    await expect(deps.conversations.watch({ userId, conversationId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      deps.conversations.changes({ userId, conversationId, since: 0 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  }, 30_000);

  it("ends the subscription when an iteration that never started is returned", async () => {
    const pubsub = createMemoryPubSub();
    let subscribed = 0;
    const counting: PubSub = {
      publish: (channel, message) => pubsub.publish(channel, message),
      subscribe: async (channel, handler) => {
        const unsubscribe = await pubsub.subscribe(channel, handler);
        subscribed += 1;
        return async () => {
          subscribed -= 1;
          await unsubscribe();
        };
      },
    };
    const deps = createTestSdk({ pubsub: counting });
    const { userId } = await aUser(deps);
    const { id: botId } = await deps.bots.create({ userId, name: "Ada", model });
    const { conversationId } = await deps.bots.get({ userId, botId });

    const hints = await deps.conversations.watch({ userId, conversationId });
    expect(subscribed).toBe(1);
    await hints[Symbol.asyncIterator]().return?.();

    expect(subscribed).toBe(0);
  }, 30_000);
});

describe("domain methods' invalid input (#895)", () => {
  it("is refused BAD_REQUEST, as the procedures refuse it", async () => {
    const deps = createTestSdk();
    const { userId, client } = await aUser(deps);
    const badRequest = { code: "BAD_REQUEST", message: "Input validation failed" };

    await expect(deps.bots.create({ userId, name: "  ", model })).rejects.toMatchObject(badRequest);
    await expect(client.bots.create({ name: "  ", model })).rejects.toMatchObject(badRequest);
    await expect(
      deps.conversations.changes({ userId, conversationId: "not-a-uuid", since: 0 }),
    ).rejects.toMatchObject(badRequest);
  }, 30_000);
});
