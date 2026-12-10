import { and, eq, isNotNull, isNull, notExists, or, sql } from "drizzle-orm";
import { z } from "zod";

import { appendMessage } from "../../chat/message-tree";
import { bot, botRoomMember, botTrigger, botTurn, deleteBlobsBestEffort } from "../../storage";
import { enabledFeatures } from "../../feature";
import type { BotSdkContext, Transaction } from "../../plugin";
import { defineCoreJob } from "../../runner/internal";
import { rpcError } from "../../rpc-error";
import { findBot, hintChanged, recordBotChange, roomIdsOf } from "../conversation";
import { wakeOnAssignments } from "../assignments";
import { deleteBotHelpers, stopHelpers } from "../helpers";
import { deleteBotCheckIns, deleteBotRoutines } from "../routines";
import { declineBotApprovals, deliverAnswersAfterPause, reopenUnstartedCalls } from "../safety";
import { awaySummaryKey, lockConversationSet, runningTurnOf, skipWaiting } from "../triggers";
import { cancelTurn } from "./turn";

/**
 * Pauses the user's Bot (Bot pause, spec #1007): under the row lock of its Conversation and of each
 * Room it is in (spec #1055), it marks the Bot paused, skips every Trigger waiting in its
 * Conversation queues with reason `paused`, stops its running Turns the way Stop does and stops all
 * its Helpers. An allowed call that hasn't started is cancelled, and its Approval is pending again.
 * Each Routine keeps its own state. From then on the Router keeps each Trigger as skipped
 * (`receive`), so nothing wakes the Bot until it is resumed. Pausing a paused Bot changes nothing.
 * Another user's Bot is not found.
 */
export async function pauseBot(deps: BotSdkContext, userId: string, botId: string): Promise<void> {
  const found = await findBot(deps.db, userId, botId);
  if (!found) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");
  let rooms: string[] = [];
  const paused = await deps.db.transaction(async (tx) => {
    rooms = await lockConversations(tx, found.conversationId, botId);
    const now = deps.clock();
    const [row] = await tx
      .update(bot)
      .set({ pausedAt: now })
      .where(and(eq(bot.id, botId), isNull(bot.pausedAt)))
      .returning({ id: bot.id });
    if (!row) return false;
    await haltBot(deps, tx, found, rooms, "paused", now);
    // A yes whose call hasn't started is taken back: no work runs while paused.
    await reopenUnstartedCalls(deps, tx, { botId, conversationId: found.conversationId }, now);
    await recordChanges(tx, found, rooms, botId, now);
    return true;
  });
  if (!paused) return;
  deps.runner.wake();
  await hintChanged(deps, found.conversationId);
  for (const conversationId of rooms) await hintChanged(deps, conversationId);
}

/**
 * Takes the row lock of the Bot's Conversation and of each of its Rooms, in id order, so two controls
 * on one Bot never wait on each other in a circle. Call it first in a transaction. A Room joined
 * meanwhile is locked too (`lockConversationSet`), so no Turn or Trigger there is missed; it
 * returns the Rooms the Bot is in now.
 */
async function lockConversations(
  tx: Transaction,
  conversationId: string,
  botId: string,
): Promise<string[]> {
  const locked = await lockConversationSet(tx, async (db) => [
    conversationId,
    ...(await roomIdsOf(db, botId)),
  ]);
  return locked.filter((id) => id !== conversationId);
}

/** Records the Bot's change in its Conversation and in each of its `rooms`, so their members refresh. */
async function recordChanges(
  tx: Transaction,
  found: { conversationId: string },
  rooms: string[],
  botId: string,
  at: Date,
): Promise<void> {
  for (const conversationId of [found.conversationId, ...rooms]) {
    await recordBotChange(tx, { conversationId }, "bot", botId, at);
  }
}

/**
 * Resumes the user's paused Bot (spec #1007): the pause is cleared. What came due meanwhile is not
 * replayed, and its Routines run again from their next slot; its open Assignments wake it afresh
 * (spec #1166), as work others are waiting on has no slot to come back at, and so do the answers it
 * was given meanwhile (`deliverAnswersAfterPause`). Resuming a Bot that isn't paused changes nothing.
 * Another user's Bot is not found.
 */
export async function resumeBot(deps: BotSdkContext, userId: string, botId: string): Promise<void> {
  const found = await findBot(deps.db, userId, botId);
  if (!found) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");
  let rooms: string[] = [];
  let answered = false;
  const resumedAt = deps.clock();
  const resumed = await deps.db.transaction(async (tx) => {
    rooms = await lockConversations(tx, found.conversationId, botId);
    const [row] = await tx
      .update(bot)
      .set({ pausedAt: null })
      .where(and(eq(bot.id, botId), isNotNull(bot.pausedAt)))
      .returning({ id: bot.id });
    if (!row) return false;
    await recordChanges(tx, found, rooms, botId, deps.clock());
    answered = await deliverAnswersAfterPause(deps, tx, botId, [found.conversationId, ...rooms]);
    return true;
  });
  if (!resumed) return;
  if (answered) deps.runner.wake();
  await hintChanged(deps, found.conversationId);
  for (const conversationId of rooms) await hintChanged(deps, conversationId);
  await wakeOnAssignments(
    deps,
    {
      botId,
      conversationId: found.conversationId,
      userId,
      model: found.model,
    },
    resumedAt,
  );
}

/**
 * A Turn stopped before it took its input leaves its Triggers new; they are discarded, as if they
 * had still waited, with skip reason `reason`. A skipped Trigger has no Turn. Call it after
 * `cancelTurn` ended Turn `turnId`.
 */
export async function discardUnstarted(
  tx: Transaction,
  turnId: string,
  reason: "cancelled" | "paused" | "reset",
  now: Date,
): Promise<void> {
  await tx
    .update(botTrigger)
    .set({ turnId: null, skippedAt: now, skipReason: reason })
    .where(
      and(
        eq(botTrigger.turnId, turnId),
        notExists(
          tx
            .select({ id: botTurn.id })
            .from(botTurn)
            .where(
              and(
                eq(botTurn.id, turnId),
                or(isNotNull(botTurn.input), sql`jsonb_array_length(${botTurn.transcript}) > 0`),
              ),
            ),
        ),
      ),
    );
}

/**
 * Stops everything Bot `found` is doing (spec #1007), in `tx`, which holds the row lock of its
 * Conversation and of its `rooms` (spec #1055): in each, every Trigger waiting in its queue is
 * skipped with `reason` and its running Turn stops the way Stop stops it; all its Helpers stop.
 * Call the runner's `wake()` once `tx` has committed.
 */
export async function haltBot(
  deps: BotSdkContext,
  tx: Transaction,
  found: { id: string; conversationId: string },
  rooms: string[],
  reason: "paused" | "reset",
  now: Date,
): Promise<void> {
  for (const conversationId of [found.conversationId, ...rooms]) {
    // Skipped before the Stop, so the Turn it ends finds the line empty and none follows it.
    const owner = { botId: found.id, conversationId };
    await skipWaiting(tx, owner, reason, now);
    const running = await runningTurnOf(tx, owner);
    if (running && (await cancelTurn(deps, tx, running, "stop"))) {
      await discardUnstarted(tx, running, reason, now);
    }
  }
  await stopHelpers(deps, tx, found.id);
}

/**
 * Resets the user's Bot (Bot reset, spec #1007), once `name` is its name, in one transaction under
 * its Conversation's row lock, in order: it stops everything as a pause does, with skip reason
 * `reset`; declines its pending Approvals; deletes its Routines and Check-ins with their queued
 * fires; deletes its Helpers and their transcripts; and appends the reset mark, from which its
 * Turns' history and Prompt start begin; its open Assignments survive (spec #1166); in each Room it is in (spec #1055) no mark is posted, but its
 * member row gets a reset point, from which its input there begins. It keeps its pause state, Messages and Turns. Once that
 * commits, the Helpers' screenshots are deleted, best-effort, and each enabled feature forgets the
 * Bot (`resetBot`; Memory deletes its files) in `botResetJob`, queued in the same transaction. A
 * reset can't be undone. A wrong name is refused, checked against the Bot's row locked for update
 * so a rename can't race it; another user's Bot is not found.
 */
export async function resetBot(
  deps: BotSdkContext,
  userId: string,
  { botId, name }: { botId: string; name: string },
): Promise<void> {
  const found = await findBot(deps.db, userId, botId);
  if (!found) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");
  let rooms: string[] = [];
  const screenshots = await deps.db.transaction(async (tx) => {
    rooms = await lockConversations(tx, found.conversationId, botId);
    const [current] = await tx
      .select({ name: bot.name })
      .from(bot)
      .where(eq(bot.id, botId))
      .for("update");
    if (name !== current?.name) {
      throw rpcError("BAD_REQUEST", "error.botResetName", "The name doesn't match the Bot's");
    }
    const now = deps.clock();
    const owner = { botId, conversationId: found.conversationId };
    await haltBot(deps, tx, found, rooms, "reset", now);
    // The Stop may queue an away Summary of what came before; none is written.
    await deps.runner.cancelIn(tx, awaySummaryKey(botId));
    await declineBotApprovals(deps, tx, owner, now);
    await deleteBotRoutines(deps, tx, owner, now);
    await deleteBotCheckIns(deps, tx, owner, now);
    const keys = await deleteBotHelpers(tx, owner, now);
    await appendMessage(tx, found.conversationId, {
      role: "reset",
      parts: { schemaVersion: 1, parts: [] },
      status: "complete",
      createdAt: now,
    });
    await recordChanges(tx, found, rooms, botId, now);
    // A Room gets no mark: the user still sees everything there, and only this Bot's input after.
    await tx.update(botRoomMember).set({ resetAt: now }).where(eq(botRoomMember.botId, botId));
    // Runs only once the reset stands, and again after a failure or a crash.
    await deps.runner.enqueueIn(tx, botResetJobName, { botId, userId });
    return keys;
  });
  deps.runner.wake();
  await deleteBlobsBestEffort(deps, screenshots);
  await hintChanged(deps, found.conversationId);
  for (const conversationId of rooms) await hintChanged(deps, conversationId);
}

/** The runner job that has each enabled feature forget a reset Bot. */
export const botResetJobName = "bot.reset";

/**
 * What a Bot reset leaves to after its commit, enqueued in its transaction (`resetBot`): each
 * enabled feature's `resetBot`, once per feature (a recorded step), so a failure is retried with the
 * runner's backoff without repeating the features that are done; then, with the Bot's Memory gone,
 * its open Assignments wake it afresh (spec #1166). A job that fails for good is logged; the reset
 * stands, and the Bot's next Turn takes those Assignments.
 */
export const botResetJob = defineCoreJob({
  name: botResetJobName,
  payload: z.object({ botId: z.uuid(), userId: z.string() }),
  run: async ({ botId, userId }, ctx) => {
    for (const { feature, context } of enabledFeatures(ctx.deps)) {
      const forget = feature.resetBot;
      if (!forget) continue;
      await ctx.step(`forget:${feature.id}`, async () => {
        await forget(botId, userId, context);
        return null;
      });
    }
    const found = await findBot(ctx.deps.db, userId, botId);
    if (!found) return;
    await ctx.step("wake_assignments", async () => {
      await wakeOnAssignments(ctx.deps, {
        botId,
        conversationId: found.conversationId,
        userId,
        model: found.model,
      });
      return null;
    });
  },
  onFailed: ({ botId }, error, { deps }) => {
    deps.logger.error(`Features failed to forget Bot ${botId} on its reset`, error);
  },
});
