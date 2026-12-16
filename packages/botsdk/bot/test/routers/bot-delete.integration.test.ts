import { and, eq, inArray, sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { createTestSdk, type TestDepsOverrides } from "@ai-chat/test-support/deps";
import { drainJobs } from "@ai-chat/test-support/jobs";
import { getTestDb } from "@ai-chat/test-support/test-database";
import { chatRpc } from "@ai-chat/test-support/sdk";
import { insertUser } from "@ai-chat/test-support/users";
import { createFakeAdapter, round, toolCall } from "@botsdk/testing/fake-adapter";
import { fakeComputerProvider } from "@botsdk/testing/fake-computer-provider";
import { botHelperJobName, helperJobKey } from "../../src/bot/helpers/helper";
import { routineFireJobName } from "../../src/bot/routines";
import { checkInFireJobName, checkInKey } from "../../src/bot/routines/check-in";
import { fireKey } from "../../src/bot/routines/routine";
import { approvalExpiryJobName, approvalExpiryKey } from "../../src/bot/safety/approval-expiry";
import { appendMessage } from "../../src/chat/message-tree";
import { controlParts } from "../../src/bot/conversation/store";
import { sentFileBlobKey } from "../../src/bot/conversation/files";
import { botDirectory, findBot, sharedDirectory } from "../../src/bot/conversation";
import { uuidv7 } from "../../src/lib/uuidv7";
import {
  botCheckIn,
  botHelper,
  botReview,
  botRoutine,
  botTurn,
  channelAccount,
  channelEmailAddress,
  customRule,
  job,
  usage,
} from "../../src/storage";
import { saveCredentials } from "../../src/models/internal";

const model = "openai:gpt-6-luna";

async function deletableBot(overrides: TestDepsOverrides = {}) {
  const fake = createFakeAdapter({ rounds: [] });
  const sdk = createTestSdk({ adapterFor: () => fake.adapter, ...overrides });
  const user = await insertUser();
  const { id: userId } = user;
  await saveCredentials(sdk, userId, {
    service: "openai",
    fields: { apiKey: "openai-test-key" },
    hint: "…-key",
    verified: true,
  });
  const bot = await sdk.bots.create({ userId, name: "Ada", model });
  return { sdk, userId, botId: bot.id, client: chatRpc({ user, deps: sdk }) };
}

it("checks the exact name and ownership in the SDK and over HTTP", async () => {
  const { sdk, userId, botId, client } = await deletableBot();
  const stranger = await insertUser();
  await expect(sdk.bots.delete({ userId: stranger.id, botId, name: "Ada" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(sdk.bots.delete({ userId, botId, name: "ada" })).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  await expect(client.bots.delete({ botId, name: "Ada " })).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  expect(await sdk.bots.list({ userId })).toMatchObject([{ id: botId }]);

  await client.bots.delete({ botId, name: "Ada" });

  await expect(sdk.bots.list({ userId })).resolves.toEqual([]);
  await expect(client.bots.get({ botId })).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("removes the Conversation and Bot data, cancels outstanding work and keeps spend", async () => {
  const { sdk, userId, botId, client } = await deletableBot({
    getQuota: async () => ({ budgetUsd: 1, window: "day" }),
  });
  const db = getTestDb();
  const now = sdk.clock();
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const { conversationId } = (await findBot(db, userId, botId))!;
  await sdk.bots.send({ userId, botId, id: uuidv7(), text: "Hello" });
  const [turn] = await db.select().from(botTurn).where(eq(botTurn.botId, botId));
  expect(turn?.status).toBe("running");
  const turnId = turn!.id;
  const routineId = uuidv7();
  const checkInId = uuidv7();
  const helperId = uuidv7();
  const reviewId = uuidv7();
  await db.insert(botRoutine).values({
    id: routineId,
    botId,
    name: "Daily brief",
    prompt: "Summarize.",
    schedule: { days: ["mon"], times: ["08:00"] },
    timeZone: "UTC",
    state: "active",
    createdByTurnId: turnId,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(botCheckIn).values({
    id: checkInId,
    botId,
    at: tomorrow,
    note: "Check progress",
    state: "pending",
    createdByTurnId: turnId,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(botHelper).values({
    id: helperId,
    botId,
    type: "general",
    task: "Summarize.",
    status: "running",
    startedByTurnId: turnId,
    startedAt: now,
  });
  await db.insert(botReview).values({
    id: reviewId,
    botId,
    turnId,
    toolCallId: uuidv7(),
    tool: "shell",
    input: { command: "ls" },
    summary: "List files",
    verdict: "block",
    reason: "Needs approval",
    state: "pending",
    expiresAt: tomorrow,
    createdAt: now,
  });
  const routineKey = fireKey(routineId, tomorrow);
  await sdk.runner.enqueue(
    routineFireJobName,
    { routineId, slot: tomorrow.toISOString() },
    { idempotencyKey: routineKey, runAfter: tomorrow },
  );
  await sdk.runner.enqueue(
    checkInFireJobName,
    { checkInId },
    { idempotencyKey: checkInKey(checkInId), runAfter: tomorrow },
  );
  await sdk.runner.enqueue(
    botHelperJobName,
    { helperId },
    { idempotencyKey: helperJobKey(helperId) },
  );
  await sdk.runner.enqueue(
    approvalExpiryJobName,
    { reviewId },
    { idempotencyKey: approvalExpiryKey(reviewId), runAfter: tomorrow },
  );
  await db.insert(channelAccount).values({
    id: uuidv7(),
    botId,
    platform: "telegram",
    platformBotId: "123",
    handle: "@ada_bot",
    encrypted: "test",
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  await db
    .insert(channelEmailAddress)
    .values({ botId, address: "ada@example.test", createdAt: now });
  await db.insert(customRule).values(
    (["proposed", "active"] as const).map((state) => ({
      id: uuidv7(),
      userId,
      text: `Rule ${state}`,
      mode: "ask" as const,
      state,
      proposedByBotId: botId,
      createdAt: now,
      updatedAt: now,
    })),
  );
  await db.insert(usage).values({
    id: uuidv7(),
    userId,
    sourceId: turnId,
    kind: "turn",
    model,
    inputTokens: 100,
    outputTokens: 10,
    costMicros: 100_000,
    estimated: false,
    createdAt: now,
  });
  const quota = await client.models.readQuota();
  expect(quota).toMatchObject({ usedPercent: 10 });

  const preview = await sdk.bots.deletePreview({ userId, botId });
  expect(preview).toEqual({
    conversations: 1,
    messages: 1,
    helpers: 1,
    approvals: 1,
    routines: 1,
    checkIns: 1,
    channelAccounts: 1,
    emailAddresses: 1,
    ruleProposals: 1,
    assignments: 0,
    rooms: [],
  });
  await expect(client.bots.deletePreview({ botId })).resolves.toEqual(preview);

  await sdk.bots.delete({ userId, botId, name: "Ada" });

  await expect(client.conversations.changes({ conversationId, since: 0 })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(client.bots.deletePreview({ botId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await db.select().from(channelAccount).where(eq(channelAccount.botId, botId))).toEqual([]);
  expect(
    await db.select().from(channelEmailAddress).where(eq(channelEmailAddress.botId, botId)),
  ).toEqual([]);
  expect(await db.select().from(customRule).where(eq(customRule.userId, userId))).toMatchObject([
    { state: "active", proposedByBotId: null },
  ]);
  const jobs = await db
    .select({ status: job.status })
    .from(job)
    .where(
      inArray(job.idempotencyKey, [
        turnId,
        helperJobKey(helperId),
        routineKey,
        checkInKey(checkInId),
        approvalExpiryKey(reviewId),
      ]),
    );
  expect(jobs).toEqual(Array.from({ length: 5 }, () => ({ status: "cancelled" })));
  expect(
    await db
      .select()
      .from(usage)
      .where(and(eq(usage.userId, userId), eq(usage.sourceId, turnId))),
  ).toHaveLength(1);
  await expect(client.models.readQuota()).resolves.toEqual(quota);
});

it("retries cleanup on a sleeping Computer after the Bot is already gone", async () => {
  let attempts = 0;
  const fake = fakeComputerProvider({
    onCommand: ({ command }) => {
      if (command.startsWith("rm -rf -- ")) {
        attempts++;
        if (attempts === 1) return { exitCode: 1, stdout: "", stderr: "Failed to delete" };
        for (const directory of command.slice("rm -rf -- ".length).split(" ")) {
          for (const path of fake.files.keys()) {
            if (path.startsWith(`${directory}/`)) fake.files.delete(path);
          }
        }
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });
  let now = new Date(Date.now() - 6 * 60 * 1000);
  const { sdk, userId, botId } = await deletableBot({
    computer: fake.provider,
    clock: () => now,
  });
  const handle = sdk.computer!.forUser(userId);
  const owned = [
    `${botDirectory(botId)}/notes.txt`,
    `/home/user/.chrome-profiles/${botId}/Cookies`,
  ];
  const shared = `${sharedDirectory}/keep.txt`;
  for (const path of [...owned, shared]) await handle.writeFile(path, "fixture");
  now = new Date(now.getTime() + 6 * 60 * 1000);
  await drainJobs({ deps: sdk, respectRunAfter: true, now });
  expect(fake.callsOf("pause")).toHaveLength(1);

  await sdk.bots.delete({ userId, botId, name: "Ada" });
  await expect(sdk.bots.list({ userId })).resolves.toEqual([]);
  expect(attempts).toBe(0);
  await drainJobs({ deps: sdk, respectRunAfter: true, now });
  expect(fake.callsOf("resume")).toHaveLength(1);
  expect(attempts).toBe(1);
  expect(owned.every((path) => fake.files.has(path))).toBe(true);
  await expect(sdk.bots.list({ userId })).resolves.toEqual([]);

  now = new Date(now.getTime() + 60_000);
  await drainJobs({ deps: sdk, respectRunAfter: true, now });
  expect(attempts).toBe(2);
  expect(owned.some((path) => fake.files.has(path))).toBe(false);
  expect(fake.files.has(shared)).toBe(true);
  await expect(sdk.bots.list({ userId })).resolves.toEqual([]);
});

it("removes the Bot's Profile after a Memory pass that was already writing", async () => {
  const fake = fakeComputerProvider({
    onCommand: ({ command }) => {
      if (command.startsWith("rm -rf -- ")) fake.files.delete(profile);
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });
  const { sdk, userId, botId } = await deletableBot({ computer: fake.provider });
  const profile = `${botDirectory(botId)}/memory/profile.md`;
  await sdk.computer!.forUser(userId).run("true");
  await sdk.bots.delete({ userId, botId, name: "Ada" });

  // A pass that passed its final existence check holds this lock across its Computer writes.
  const db = getTestDb();
  const lockKey = `memory-pass:${botId}`;
  const release = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const pass = db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
    held.resolve();
    await release.promise;
    fake.files.set(profile, new TextEncoder().encode("A fact saved by the in-flight pass"));
  });
  await held.promise;
  const cleanup = drainJobs({ deps: sdk, respectRunAfter: true });
  try {
    // Wait until cleanup is either blocked by the pass or has already issued the rm.
    await expect
      .poll(async () => {
        const waiting = await db.execute<{ waiting: boolean }>(sql`
        select exists (select 1 from pg_locks
          where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())
          and ((classid::bigint << 32) | objid::bigint) = hashtextextended(${lockKey}, 0)) as waiting
      `);
        return (
          waiting.rows[0]?.waiting ||
          fake.callsOf("run").some(({ command }) => command.startsWith("rm -rf -- "))
        );
      })
      .toBe(true);
  } finally {
    release.resolve();
    await Promise.all([pass, cleanup]);
  }
  expect(fake.files.has(profile)).toBe(false);
});

function deferredTool(name: string, args: unknown) {
  return round(toolCall({ name: "run_tool", input: { name, args } }));
}

it.each(["SDK", "HTTP"] as const)("deletes a Bot from its Rooms through %s", async (entry) => {
  const fake = createFakeAdapter({
    rounds: ["Original reply", "New lead reply"].map((text) =>
      round(toolCall({ name: "send_to_user", input: { text, endTurn: true } })),
    ),
  });
  const { sdk, userId, botId, client } = await deletableBot({ adapterFor: () => fake.adapter });
  const writer = await sdk.bots.create({ userId, name: "Writer", model });
  const scout = await sdk.bots.create({ userId, name: "Scout", model });
  const extra = await sdk.bots.create({ userId, name: "Extra", model });
  const room = await sdk.rooms.create({
    userId,
    name: "Survives",
    botIds: [botId, scout.id, extra.id],
  });
  const shrinks = await sdk.rooms.create({
    userId,
    name: "One remains",
    botIds: [botId, scout.id],
  });
  const solo = await sdk.rooms.create({ userId, name: "Last Bot", botIds: [botId, writer.id] });
  await sdk.rooms.send({ userId, conversationId: room.conversationId, text: "Hello" });
  await drainJobs({ deps: sdk });
  // Store a Room attachment as a Bot's file tool does.
  const file = { id: uuidv7(), name: "notes.txt", size: 1, mediaType: "text/plain" };
  await sdk.blobStore.put(sentFileBlobKey(file.id), new Uint8Array([65]), {
    contentType: file.mediaType,
  });
  await getTestDb().transaction((tx) =>
    appendMessage(tx, solo.conversationId, {
      authorBotId: botId,
      role: "assistant",
      status: "complete",
      createdAt: sdk.clock(),
      parts: controlParts("Notes", { kind: "files", files: [file] }),
    }),
  );
  expect(await sdk.blobStore.get(sentFileBlobKey(file.id))).not.toBeNull();

  const remove = (id: string, name: string) =>
    entry === "SDK"
      ? sdk.bots.delete({ userId, botId: id, name })
      : client.bots.delete({ botId: id, name });
  await remove(writer.id, "Writer");
  expect(
    (await client.rooms.get({ conversationId: solo.conversationId })).room.members,
  ).toMatchObject([{ botId, lead: true }]);
  expect(await sdk.blobStore.get(sentFileBlobKey(file.id))).not.toBeNull();

  const stale = { botId, name: "Ada", expectedRooms: [] };
  await expect(
    entry === "SDK" ? sdk.bots.delete({ userId, ...stale }) : client.bots.delete(stale),
  ).rejects.toMatchObject({ code: "CONFLICT", data: { code: "error.botDeleteRoomsChanged" } });
  const preview = await sdk.bots.deletePreview({ userId, botId });
  expect(preview).toMatchObject({
    messages: 1,
    rooms: [{ conversationId: solo.conversationId, name: "Last Bot" }],
  });
  await expect(client.bots.deletePreview({ botId })).resolves.toEqual(preview);
  const confirmed = { ...stale, expectedRooms: preview.rooms };
  if (entry === "SDK") await sdk.bots.delete({ userId, ...confirmed });
  else await client.bots.delete(confirmed);

  await expect(client.rooms.get({ conversationId: solo.conversationId })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(await sdk.blobStore.get(sentFileBlobKey(file.id))).toBeNull();
  const { conversationId } = room;
  expect((await client.rooms.get({ conversationId })).room.members).toMatchObject([
    { botId: scout.id, lead: true },
    { botId: extra.id, lead: false },
  ]);
  expect(
    (await client.rooms.get({ conversationId: shrinks.conversationId })).room.members,
  ).toMatchObject([{ botId: scout.id, lead: true }]);
  await client.rooms.addMember({ conversationId: shrinks.conversationId, botId: extra.id });
  await client.rooms.delete({ conversationId: shrinks.conversationId });
  await client.rooms.send({ conversationId, text: "Who leads now?" });
  await drainJobs({ deps: sdk });

  const { messages } = await sdk.rooms.get({ userId, conversationId });
  const original = messages.find(({ text }) => text === "Original reply");
  expect(original).toBeDefined();
  expect(original?.authorBotId).toBeUndefined();
  expect(messages.at(-1)).toMatchObject({ authorBotId: scout.id, text: "New lead reply" });
  await client.rooms.delete({ conversationId });
});

it.each(["SDK", "HTTP"] as const)(
  "cancels incoming Assignments and keeps outgoing work through %s",
  async (entry) => {
    const assign = (bot: string, title: string) =>
      deferredTool("assign_work", { bot, title, instructions: "Draft a reply." });
    const fake = createFakeAdapter({
      rounds: [
        assign("Writer", "Keep going"),
        round(),
        assign("Scout", "Parent work"),
        round(),
        assign("Ada", "Cancel me"),
        round(),
        (call) => {
          expect(JSON.stringify(call.messages)).toMatch(
            /Cancel me.{0,200}cancelled|cancelled.{0,200}Cancel me/i,
          );
          return assign("Relay", "Replacement work");
        },
        round(
          toolCall({
            name: "send_to_user",
            input: { text: "Cancellation received", endTurn: true },
          }),
        ),
        (call) =>
          deferredTool("finish_assignment", {
            id: /Assignment ([0-9a-f-]{36})/.exec(JSON.stringify(call.messages.slice(1)))![1],
            status: "done",
            outcome: "Drafted.",
          }),
        round(),
      ],
    });
    const { sdk, userId, botId, client } = await deletableBot({ adapterFor: () => fake.adapter });
    const writer = await sdk.bots.create({ userId, name: "Writer", model });
    const scout = await sdk.bots.create({ userId, name: "Scout", model });
    const relay = await sdk.bots.create({ userId, name: "Relay", model });
    const planner = await sdk.bots.create({ userId, name: "Planner", model });
    await sdk.bots.pause({ userId, botId: writer.id });
    await sdk.bots.pause({ userId, botId: relay.id });
    await sdk.bots.send({ userId, botId, id: uuidv7(), text: "Assign Writer some work." });
    await drainJobs({ deps: sdk });
    await sdk.bots.pause({ userId, botId });
    await client.bots.send({
      botId: planner.id,
      id: uuidv7(),
      text: "Ask Scout to plan the work.",
    });
    await drainJobs({ deps: sdk });
    const [parent] = await sdk.assignments.list({ userId, botId: scout.id });
    expect(parent).toMatchObject({ title: "Parent work", status: "blocked" });
    expect(await sdk.assignments.list({ userId, botId })).toMatchObject([
      { title: "Cancel me", status: "open", parent: { id: parent!.id } },
    ]);

    await expect(sdk.bots.deletePreview({ userId, botId })).resolves.toMatchObject({
      assignments: 1,
    });
    await expect(client.bots.deletePreview({ botId })).resolves.toMatchObject({ assignments: 1 });

    if (entry === "HTTP") await sdk.bots.pause({ userId, botId: scout.id });
    if (entry === "SDK") await sdk.bots.delete({ userId, botId, name: "Ada" });
    else await client.bots.delete({ botId, name: "Ada" });
    if (entry === "HTTP") await client.bots.resume({ botId: scout.id });
    await drainJobs({ deps: sdk });
    expect((await client.bots.get({ botId: scout.id })).messages.at(-1)).toMatchObject({
      text: "Cancellation received",
    });

    expect(await client.assignments.list({ botId: relay.id })).toMatchObject([
      { title: "Replacement work", status: "open", parent: { id: parent!.id } },
    ]);

    await client.bots.resume({ botId: writer.id });
    await drainJobs({ deps: sdk });
    expect(await sdk.assignments.list({ userId, botId: writer.id })).toMatchObject([
      { title: "Keep going", status: "done" },
    ]);
  },
);
