import type { BotDeletePreview } from "@botsdk/client/bot/contract";
import { isLiveDemonstration } from "@botsdk/client/bot/demonstration";
import { and, asc, count, eq, inArray, ne, notExists } from "drizzle-orm";
import { z } from "zod";

import { deleteConversations } from "../../chat/delete-conversations";
import type { BotSdkContext, Transaction } from "../../plugin";
import { rpcError } from "../../rpc-error";
import { defineCoreJob } from "../../runner/internal";
import {
  bot,
  botRoomMember,
  botCheckIn,
  botDemonstration,
  botHelper,
  botReview,
  botRoutine,
  channelAccount,
  channelEmailAddress,
  computer,
  conversation,
  customRule,
  message,
} from "../../storage";
import {
  assignmentDeletionRecipients,
  canWork,
  wakeOnAssignments,
  cancelAssignmentsForDeletedBot,
} from "../assignments/assignment";
import { botDirectory, findBot, hintChanged, lockBotFiles, roomIdsOf } from "../conversation";
import { closeScreenIfUnclaimed, withScreenLease } from "../helpers";
import { deleteBotCheckIns, deleteBotRoutines } from "../routines";
import { declineBotApprovals } from "../safety";
import { awaySummaryKey, lockConversationSet } from "../triggers";
import { haltBot } from "./pause";
import { removeBotFromRooms } from "./room-members";

const pendingRulesOf = (botId: string) =>
  and(eq(customRule.proposedByBotId, botId), eq(customRule.state, "proposed"));

/** The Rooms in which this Bot is the last member. */
async function roomsToDelete(db: BotSdkContext["db"] | Transaction, botId: string) {
  const rows = await db
    .select({ conversationId: conversation.id, name: conversation.title })
    .from(botRoomMember)
    .innerJoin(conversation, eq(conversation.id, botRoomMember.conversationId))
    .where(
      and(
        eq(botRoomMember.botId, botId),
        notExists(
          db
            .select({ id: botRoomMember.botId })
            .from(botRoomMember)
            .where(
              and(
                eq(botRoomMember.conversationId, conversation.id),
                ne(botRoomMember.botId, botId),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(conversation.title), asc(conversation.id));
  return rows.map(({ conversationId, name }) => ({ conversationId, name: name ?? "" }));
}

/** Snapshot of what goes with the user's Bot. The delete checks the name again under lock. */
export async function previewBotDelete(
  { db }: BotSdkContext,
  userId: string,
  botId: string,
): Promise<BotDeletePreview> {
  const found = await findBot(db, userId, botId);
  if (!found) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");
  const [
    [messages],
    [helpers],
    [approvals],
    [routines],
    [checkIns],
    [channelAccounts],
    [emailAddresses],
    [ruleProposals],
    rooms,
  ] = await Promise.all([
    db.select({ n: count() }).from(message).where(eq(message.conversationId, found.conversationId)),
    db.select({ n: count() }).from(botHelper).where(eq(botHelper.botId, botId)),
    db
      .select({ n: count() })
      .from(botReview)
      .where(and(eq(botReview.botId, botId), inArray(botReview.state, ["waiting", "pending"]))),
    db.select({ n: count() }).from(botRoutine).where(eq(botRoutine.botId, botId)),
    db.select({ n: count() }).from(botCheckIn).where(eq(botCheckIn.botId, botId)),
    db.select({ n: count() }).from(channelAccount).where(eq(channelAccount.botId, botId)),
    db.select({ n: count() }).from(channelEmailAddress).where(eq(channelEmailAddress.botId, botId)),
    db.select({ n: count() }).from(customRule).where(pendingRulesOf(botId)),
    roomsToDelete(db, botId),
  ]);
  return {
    conversations: 1,
    messages: messages!.n,
    helpers: helpers!.n,
    approvals: approvals!.n,
    routines: routines!.n,
    checkIns: checkIns!.n,
    channelAccounts: channelAccounts!.n,
    emailAddresses: emailAddresses!.n,
    ruleProposals: ruleProposals!.n,
    rooms,
  };
}

/** Stop the Bot and remove its data under the same lock that guards its work. */
export async function deleteBot(
  deps: BotSdkContext,
  userId: string,
  {
    botId,
    name,
    expectedRooms,
  }: { botId: string; name: string; expectedRooms?: BotDeletePreview["rooms"] },
): Promise<void> {
  const found = await findBot(deps.db, userId, botId);
  if (!found) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");

  const conversationId = found.conversationId;
  const recipients = await assignmentDeletionRecipients(deps.db, botId);
  const modelAccess = new Map(
    await Promise.all(
      recipients.map(
        async ({ botId, model }) =>
          [botId, { model, canRun: await canWork(deps, { userId, model }) }] as const,
      ),
    ),
  );
  const { afterCommit, surviving, notified } = await deps.db.transaction(async (tx) => {
    await lockConversationSet(tx, async (db) => [
      conversationId,
      ...(await roomIdsOf(db, botId)),
      ...(await assignmentDeletionRecipients(db, botId)).map(
        ({ conversationId }) => conversationId,
      ),
    ]);
    const [current] = await tx
      .select({ name: bot.name })
      .from(bot)
      .where(eq(bot.id, botId))
      .for("update");
    if (!current) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");
    if (current.name !== name) {
      throw rpcError("BAD_REQUEST", "error.botDeleteName", "The name doesn't match the Bot's");
    }

    if (expectedRooms) {
      const rooms = await roomsToDelete(tx, botId);
      const expectedNames = new Map(
        expectedRooms.map(({ conversationId, name }) => [conversationId, name]),
      );
      if (
        rooms.length !== expectedRooms.length ||
        rooms.some(({ conversationId, name }) => expectedNames.get(conversationId) !== name)
      ) {
        throw rpcError(
          "CONFLICT",
          "error.botDeleteRoomsChanged",
          "The Rooms to delete have changed",
        );
      }
    }

    const now = deps.clock();
    const owner = { botId, conversationId };
    const screens = deps.computer ? await screensForDelete(tx, botId) : [];
    const rooms = await roomIdsOf(tx, botId);
    await haltBot(deps, tx, found, rooms, "reset", now);
    await deps.runner.cancelIn(tx, awaySummaryKey(botId));
    await declineBotApprovals(deps, tx, owner, now);
    await deleteBotRoutines(deps, tx, owner, now);
    await deleteBotCheckIns(deps, tx, owner, now);
    await tx.delete(customRule).where(pendingRulesOf(botId));

    const notified = await cancelAssignmentsForDeletedBot(
      deps,
      tx,
      { ...found, userId },
      modelAccess,
      now,
    );
    const { empty, surviving } = await removeBotFromRooms(tx, botId, rooms, now);
    const deleted = await deleteConversations(deps, tx, {
      userId,
      where: inArray(conversation.id, [conversationId, ...empty]),
      announce: true,
    });
    if (deps.computer) {
      await deps.runner.enqueueIn(tx, botDeleteComputerJobName, { botId, userId, screens });
    }
    return { afterCommit: deleted.afterCommit, surviving, notified };
  });
  deps.runner.wake();
  await afterCommit();
  for (const id of surviving) await hintChanged(deps, id);
  for (const recipient of new Map(notified.map((row) => [row.botId, row])).values()) {
    await hintChanged(deps, recipient.conversationId);
    // The assigner or its Model may have changed while the deletion acquired its locks.
    if (modelAccess.get(recipient.botId)?.model !== recipient.model) {
      await wakeOnAssignments(deps, { ...recipient, userId });
    }
  }
}

/** Capture the slots before their rows disappear, including opens still finishing after Stop. */
async function screensForDelete(tx: Transaction, botId: string) {
  const helpers = await tx
    .select({ id: botHelper.id, screen: botHelper.screen, status: botHelper.status })
    .from(botHelper)
    .where(eq(botHelper.botId, botId));
  const demonstrations = await tx
    .select({
      id: botDemonstration.id,
      screen: botDemonstration.screen,
      state: botDemonstration.state,
    })
    .from(botDemonstration)
    .where(eq(botDemonstration.botId, botId));
  const screens = new Map<number, string | undefined>();
  for (const { id, screen, status } of helpers) {
    if (screen === null) continue;
    if (status === "running" || status === "waiting") screens.set(screen, id);
    else if (!screens.has(screen)) screens.set(screen, undefined);
  }
  for (const { id, screen, state } of demonstrations) {
    if (isLiveDemonstration(state)) screens.set(screen, id);
    else if (!screens.has(screen)) screens.set(screen, undefined);
  }
  return [...screens].map(([screen, holderId]) => ({ screen, holderId }));
}

export const botDeleteComputerJobName = "bot.delete-computer-files";

export const botDeleteComputerJob = defineCoreJob({
  name: botDeleteComputerJobName,
  payload: z.object({
    botId: z.uuid(),
    userId: z.string(),
    screens: z.array(z.object({ screen: z.number().int(), holderId: z.uuid().optional() })),
  }),
  run: async ({ botId, userId, screens }, { deps, signal }) => {
    if (!deps.computer) return;
    // A Bot that never used a Computer has no files. Don't create a sandbox just to clean it up.
    const [existing] = await deps.db
      .select({ userId: computer.userId })
      .from(computer)
      .where(eq(computer.userId, userId));
    if (!existing) return;
    for (const { screen, holderId } of screens) {
      if (holderId) await closeScreenIfUnclaimed(deps, { id: holderId, userId, screen });
      else await withScreenLease(deps, userId, screen, async () => {});
    }
    const handle = deps.computer.forUser(userId);
    await deps.db.transaction(async (tx) => {
      await lockBotFiles(tx, botId);
      // Both paths are scoped to the UUID validated by the job's payload schema.
      const result = await handle.run(
        `rm -rf -- ${botDirectory(botId)} /home/user/.chrome-profiles/${botId}`,
        { signal },
      );
      if ("timedOut" in result || result.exitCode !== 0) {
        throw new Error("Could not remove the deleted Bot's Computer files");
      }
    });
  },
});
