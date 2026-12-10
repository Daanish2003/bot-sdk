import { and, eq, inArray, isNull, max, min, or, sql, type SQL } from "drizzle-orm";

import { bot, botTrigger, botTurn, conversation, message } from "../../storage";
import { uuidv7 } from "../../lib/uuidv7";
import type { BotSdkContext, Transaction } from "../../plugin";
import { hintChanged, recordBotChange } from "../conversation";
import { checkInOfKey, routineOfFireKey } from "./trigger-ids";

/** The runner job that runs one Turn (`botTurnJob` in `turn.ts`). */
export const botTurnJobName = "bot.turn";

/** The key of a Bot's away Summary job: one per Bot at a time. */
export const awaySummaryKey = (botId: string) => `summary-away:${botId}`;

/** Cancels the Bot's away Summary, queued or running, in `tx`: a Turn is starting. */
export async function cancelAwaySummary(
  deps: BotSdkContext,
  tx: Transaction,
  botId: string,
): Promise<void> {
  await deps.runner.cancelIn(tx, awaySummaryKey(botId));
}

/**
 * Batching quick Messages (#501): a Turn's job starts once `batchQuietMs` pass with no new Trigger,
 * and never later than `batchLongestMs` after the first Trigger it took. There is no cap. The
 * lecture leaves the heuristic open, so these are a recorded deviation: 500 ms is OpenClaw's queue
 * debounce default, and 2.5 s is OpenClaw's rule that a batch closes at 5 × the debounce. Hermes's
 * 0.35 s / 1.0 s was rejected as tuned for a fast phone typist, too tight for three deliberate
 * Messages (#497).
 */
export const batchQuietMs = 500;
export const batchLongestMs = 2_500;

/** A Trigger as the Router receives it: its row, before any Turn has taken or skipped it. */
export type ReceivedTrigger = Omit<
  typeof botTrigger.$inferInsert,
  "turnId" | "skippedAt" | "skipReason"
>;

/**
 * A Bot in one Conversation (spec #1055): the key of its Conversation queue and of its Turns there.
 * A Bot's 1:1 Conversation has only it.
 */
export type BotConversation = { botId: string; conversationId: string };

/**
 * The Conversation queue (#499) of a Bot in a Conversation: its Triggers there that no Turn has
 * taken yet and that were not skipped (spec #1007), in every Conversation when none is given (the
 * Tasks view). A skipped Trigger is never taken.
 */
export function waitingIn({
  botId,
  conversationId,
}: {
  botId: string;
  conversationId?: string;
}): SQL | undefined {
  return and(
    conversationId ? eq(botTrigger.conversationId, conversationId) : undefined,
    eq(botTrigger.botId, botId),
    isNull(botTrigger.turnId),
    isNull(botTrigger.skippedAt),
  );
}

/**
 * Takes the Conversation's row lock. Every transaction that starts or ends a Turn takes it first,
 * so a Conversation runs one Turn at a time (#499); the running-Turn index backs it up.
 */
export async function lockConversation(tx: Transaction, conversationId: string): Promise<void> {
  await tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(eq(conversation.id, conversationId))
    .for("update");
}

/**
 * Takes the row locks of Conversations `ids` in id order (spec #1055). A transaction that locks more
 * than one Conversation takes them this way, first, so two never wait on each other in a circle:
 * a Room Turn's end writes its Bot's 1:1 Conversation too (`endTurn`), and a pause locks the 1:1 and
 * every Room of the Bot.
 */
export async function lockConversationsInOrder(tx: Transaction, ids: string[]): Promise<void> {
  for (const id of [...new Set(ids)].sort()) await lockConversation(tx, id);
}

/** Thrown inside `lockConversationSet`'s savepoint to roll its locks back. */
class LockSetMoved extends Error {}

/** How many times `lockConversationSet` reads its set before it settles for the last one read. */
const lockSetTries = 3;

/**
 * Takes the row locks of the Conversations `read` names, in id order (`lockConversationsInOrder`),
 * and returns them. The set is read before its locks, so it is read again after them: when it
 * changed meanwhile (a member added to a Room, a Room joined), the locks are rolled back to a
 * savepoint and taken again from a new read, up to `lockSetTries` times. The last try locks what
 * moved after the rest, out of order, and reads again until the set holds still, rather than leave
 * any out; a deadlock that order risks is Postgres's to break, failing one of the two.
 */
export async function lockConversationSet(
  tx: Transaction,
  read: (db: Transaction) => Promise<string[]>,
): Promise<string[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await tx.transaction(async (savepoint) => {
        const held = await read(savepoint);
        await lockConversationsInOrder(savepoint, held);
        for (;;) {
          const now = await read(savepoint);
          const moved = now.filter((id) => !held.includes(id));
          if (moved.length === 0) return now;
          if (attempt < lockSetTries) throw new LockSetMoved();
          await lockConversationsInOrder(savepoint, moved);
          held.push(...moved);
        }
      });
    } catch (error) {
      if (!(error instanceof LockSetMoved)) throw error;
    }
  }
}

/** The ids of Bots `botIds`' 1:1 Conversations. */
export async function oneToOnesOf(tx: Transaction, botIds: string[]): Promise<string[]> {
  if (botIds.length === 0) return [];
  const rows = await tx.select({ id: bot.conversationId }).from(bot).where(inArray(bot.id, botIds));
  return rows.map((row) => row.id);
}

/** Whether `conversationId` is Bot `botId`'s 1:1 Conversation, not a Room. */
export async function isOneToOne(
  db: Transaction,
  { botId, conversationId }: BotConversation,
): Promise<boolean> {
  const [row] = await db
    .select({ id: bot.id })
    .from(bot)
    .where(and(eq(bot.id, botId), eq(bot.conversationId, conversationId)));
  return row !== undefined;
}

/**
 * Takes the row locks a transaction that starts or ends Bot `botId`'s Turn in `conversationId`
 * needs, in id order: that Conversation's and, for a Room Turn, the Bot's 1:1 Conversation's, whose
 * log has the Turn's `turn` changes too (`startTurn`, `endTurn`).
 */
export async function lockTurnConversations(
  tx: Transaction,
  { botId, conversationId }: BotConversation,
): Promise<void> {
  await lockConversationsInOrder(tx, [conversationId, ...(await oneToOnesOf(tx, [botId]))]);
}

/**
 * Whether Bot `botId` is paused (Bot pause, spec #1007). Read it under the Conversation's row lock,
 * which a pause and a resume take.
 */
export async function isPaused(tx: Transaction, botId: string): Promise<boolean> {
  const [row] = await tx.select({ pausedAt: bot.pausedAt }).from(bot).where(eq(bot.id, botId));
  return row !== undefined && row.pausedAt !== null;
}

/**
 * Hints Bot `botId`'s 1:1 thread that its Turn in Room `conversationId` started or ended, once that
 * has committed: its Tasks view lists the Bot's running Turn in any Conversation (spec #1055). A
 * Turn in the 1:1 itself is hinted there by its caller, so this does nothing for one.
 */
export async function hintBotThread(
  deps: BotSdkContext,
  { botId, conversationId }: BotConversation,
): Promise<void> {
  const [own] = await deps.db.select({ id: bot.conversationId }).from(bot).where(eq(bot.id, botId));
  if (own && own.id !== conversationId) await hintChanged(deps, own.id);
}

/**
 * Records the change a skipped Trigger makes, in `tx`, so open Tasks views refresh (spec #1007): a
 * Routine's run is its Routine's change, a Check-in's fire its Check-in's, and any other its Bot's.
 */
export async function recordSkipChange(
  tx: Transaction,
  owner: { conversationId: string; botId: string },
  trigger: { id: string; source: ReceivedTrigger["source"] },
  at: Date,
): Promise<void> {
  const routineId = trigger.source === "routine" ? routineOfFireKey(trigger.id) : undefined;
  const checkInId = trigger.source === "check_in" ? checkInOfKey(trigger.id) : undefined;
  if (routineId) await recordBotChange(tx, owner, "routine", routineId, at);
  else if (checkInId) await recordBotChange(tx, owner, "check_in", checkInId, at);
  else await recordBotChange(tx, owner, "bot", owner.botId, at);
}

/**
 * Skips every Trigger waiting in the Bot's Conversation queue with `reason` (spec #1007), in `tx`,
 * which holds the Conversation's row lock: no Turn takes them, and the Tasks view lists them as
 * skipped.
 */
export async function skipWaiting(
  tx: Transaction,
  owner: BotConversation,
  reason: "cancelled" | "paused" | "reset",
  at: Date,
): Promise<void> {
  await tx.update(botTrigger).set({ skippedAt: at, skipReason: reason }).where(waitingIn(owner));
}

/**
 * Hands every Trigger waiting in the Bot's Conversation queue to Turn `turnId`, which a Stop is ending,
 * in `tx`, which holds the Conversation's row lock: the Turn it ends finds the line empty, and nothing
 * follows it. The Turn's input doesn't hold them, so a Trigger with no Message reaches the Bot's next
 * Turn instead (`newestInput`), an Approval's answer included: the Stop keeps it from starting a Turn,
 * not from being read. That reads what came after the stopped Turn's start, so one that came once its
 * job was claimed but before its start is moved just past it.
 */
export async function handToStoppedTurn(
  tx: Transaction,
  owner: BotConversation,
  turnId: string,
): Promise<void> {
  await tx
    .update(botTrigger)
    .set({
      turnId,
      receivedAt: sql`greatest(${botTrigger.receivedAt}, (select ${botTurn.startedAt} + interval '1 millisecond' from ${botTurn} where ${botTurn.id} = ${turnId}))`,
    })
    .where(waitingIn(owner));
}

/**
 * The Router's way in (#499): queues the Trigger in its Conversation queue and, when no Turn is
 * running, starts one that takes it. While the running Turn's job hasn't started, the Trigger joins
 * that Turn and pushes back its job (#501). Returns `takenBy`, the Turn that took it, or, when the
 * Trigger waits for the Turn that follows the running one, `waitsFor`, that running Turn. While its
 * Bot is paused (spec #1007), the Trigger is kept as skipped with reason `paused` and starts no
 * Turn, so it returns neither. `started` says a new Turn took it: a Room Turn's start is a change
 * of its Bot's 1:1 thread too, which the caller hints (`hintBotThread`). It takes the locks
 * `lockTurnConversations` names; a caller that locks first takes them so, in one id order. Call
 * the runner's `wake()` once `tx` has committed.
 */
export async function receive(
  deps: BotSdkContext,
  tx: Transaction,
  trigger: ReceivedTrigger,
): Promise<{ takenBy?: string; waitsFor?: string; started?: boolean }> {
  const owner = { botId: trigger.botId, conversationId: trigger.conversationId };
  await lockTurnConversations(tx, owner);
  if (await isPaused(tx, owner.botId)) {
    const now = deps.clock();
    await tx.insert(botTrigger).values({ ...trigger, skippedAt: now, skipReason: "paused" });
    await recordSkipChange(tx, owner, trigger, now);
    return {};
  }
  await tx.insert(botTrigger).values(trigger);
  const running = await runningTurnOf(tx, owner);
  if (!running) {
    const takenBy = await startTurn(deps, tx, owner);
    return { takenBy, started: takenBy !== undefined };
  }
  const received = and(eq(botTrigger.id, trigger.id), eq(botTrigger.botId, owner.botId));
  // While the running Turn's job hasn't started (`replaceIfNotStarted`), it is replaced in this
  // transaction by one that also takes the Trigger, and the Turn is relinked to it.
  const runAfter = await batchClosesAt(deps, tx, or(eq(botTrigger.turnId, running), received));
  const jobId = await deps.runner.replaceIfNotStarted(
    tx,
    running,
    botTurnJobName,
    { turnId: running },
    { runAfter: new Date(runAfter) },
  );
  if (!jobId) return { waitsFor: running };
  wakeWhenDue(deps, runAfter);
  await tx.update(botTrigger).set({ turnId: running }).where(received);
  await tx.update(botTurn).set({ jobId }).where(eq(botTurn.id, running));
  return { takenBy: running };
}

/**
 * When the batch of `triggers` closes (#501), in ms: `batchQuietMs` after the newest, and no later
 * than `batchLongestMs` after the first.
 */
async function batchClosesAt(
  deps: BotSdkContext,
  tx: Transaction,
  triggers: SQL | undefined,
): Promise<number> {
  const [batch] = await tx
    .select({ first: min(botTrigger.receivedAt), newest: max(botTrigger.receivedAt) })
    .from(botTrigger)
    .where(triggers);
  const now = deps.clock().getTime();
  const first = batch?.first?.getTime() ?? now;
  const newest = batch?.newest?.getTime() ?? now;
  return Math.min(newest + batchQuietMs, first + batchLongestMs);
}

/**
 * The runner polls every few seconds, so it is woken when a Turn's job falls due at `runAfter`. By
 * then the transaction that queued it has long committed; if not, the next poll claims the job.
 */
function wakeWhenDue(deps: BotSdkContext, runAfter: number): void {
  const now = deps.clock().getTime();
  if (runAfter > now) setTimeout(() => deps.runner.wake(), runAfter - now).unref?.();
}

/**
 * Queues the job of Turn `turnId`, to run once the batch of `triggers` is closed (#501), and
 * returns the job's id.
 */
async function enqueueTurnJob(
  deps: BotSdkContext,
  tx: Transaction,
  turnId: string,
  triggers: SQL | undefined,
): Promise<string> {
  const runAfter = await batchClosesAt(deps, tx, triggers);
  const jobId = await deps.runner.enqueueIn(
    tx,
    botTurnJobName,
    { turnId },
    { idempotencyKey: turnId, runAfter: new Date(runAfter) },
  );
  wakeWhenDue(deps, runAfter);
  return jobId;
}

/** The id of the Bot's running Turn in the Conversation, or `undefined` when none runs there. */
export async function runningTurnOf(
  tx: Transaction,
  { botId, conversationId }: BotConversation,
): Promise<string | undefined> {
  const [running] = await tx
    .select({ id: botTurn.id })
    .from(botTurn)
    .where(
      and(
        eq(botTurn.botId, botId),
        eq(botTurn.conversationId, conversationId),
        eq(botTurn.status, "running"),
      ),
    )
    .limit(1);
  return running?.id;
}

/**
 * Creates a Turn that takes every Trigger waiting in the Bot's Conversation queue, and queues its
 * job. In the Bot's 1:1 it cancels the Bot's away Summary, so the user's Turn is never delayed by one.
 * A Room Turn's start is in its Bot's 1:1 log too, as its end is (`endTurn`): its Tasks view lists
 * the running Room Turn. `tx` holds both locks (`lockTurnConversations`).
 */
export async function startTurn(
  deps: BotSdkContext,
  tx: Transaction,
  owner: BotConversation,
): Promise<string | undefined> {
  const { botId, conversationId } = owner;
  const waiting = waitingIn(owner);
  const [first] = await tx.select({ id: botTrigger.id }).from(botTrigger).where(waiting).limit(1);
  if (!first) return undefined;
  const [storedBot] = await tx
    .select({ conversationId: bot.conversationId, instructions: bot.instructions })
    .from(bot)
    .where(eq(bot.id, botId));
  const oneToOne = storedBot?.conversationId === conversationId;
  if (oneToOne) await cancelAwaySummary(deps, tx, botId);
  // Until its job starts and sets it (`turnStarted`), the Turn starts after every Message its
  // Triggers carry, even one stamped by a process whose clock runs ahead.
  const [newest] = await tx
    .select({ at: max(message.createdAt) })
    .from(botTrigger)
    .innerJoin(message, eq(message.id, botTrigger.messageId))
    .where(waiting);
  const startedAt = Math.max(deps.clock().getTime(), newest?.at?.getTime() ?? 0) + 1;
  const turnId = uuidv7();
  const jobId = await enqueueTurnJob(deps, tx, turnId, waiting);
  await tx.insert(botTurn).values({
    id: turnId,
    botId,
    conversationId,
    status: "running",
    startedAt: new Date(startedAt),
    instructions: storedBot?.instructions,
    jobId,
  });
  await tx.update(botTrigger).set({ turnId }).where(waiting);
  await recordBotChange(tx, { conversationId }, "turn", turnId, deps.clock());
  if (!oneToOne) await recordBotChange(tx, { botId }, "turn", turnId, deps.clock());
  return turnId;
}

/**
 * Starts Turn `turnId` (#501), in its job's first Checkpoint: sets its `startedAt` under the
 * Conversation's row lock. From then on Triggers wait for the next Turn, and the 5-minute limit
 * counts from it.
 */
export async function turnStarted(deps: BotSdkContext, tx: Transaction, turnId: string) {
  const [turn] = await tx
    .select({ botId: botTurn.botId, conversationId: botTurn.conversationId })
    .from(botTurn)
    .where(eq(botTurn.id, turnId));
  if (!turn) return;
  await lockConversation(tx, turn.conversationId);
  const messagesOf = (triggers: SQL | undefined) =>
    tx
      .select({ first: min(message.createdAt), newest: max(message.createdAt) })
      .from(botTrigger)
      .innerJoin(message, eq(message.id, botTrigger.messageId))
      .where(triggers);
  const [taken] = await messagesOf(eq(botTrigger.turnId, turnId));
  const [waiting] = await messagesOf(waitingIn(turn));
  // The Turn's input is the user Messages saved before it starts. It starts after every Message its
  // Triggers carry, even one stamped by a process whose clock runs ahead, and before any that came
  // once the job was claimed: those wait for the next Turn.
  const now = deps.clock().getTime();
  const startedAt = Math.max(
    (taken?.newest?.getTime() ?? 0) + 1,
    Math.min(now, waiting?.first?.getTime() ?? now),
  );
  await tx
    .update(botTurn)
    .set({ startedAt: new Date(startedAt) })
    .where(eq(botTurn.id, turnId));
  await recordBotChange(tx, { conversationId: turn.conversationId }, "turn", turnId, new Date(now));
}
