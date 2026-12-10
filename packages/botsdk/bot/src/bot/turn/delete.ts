import type { BotDeletePreview } from "@botsdk/client/bot/contract";
import { isLiveDemonstration } from "@botsdk/client/bot/demonstration";
import { and, count, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";

import { deleteConversations } from "../../chat/delete-conversations";
import type { BotSdkContext, Transaction } from "../../plugin";
import { rpcError } from "../../rpc-error";
import { defineCoreJob } from "../../runner/internal";
import {
  bot,
  botAssignment,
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
import { botDirectory, findBot, lockBotFiles, roomIdsOf } from "../conversation";
import { closeScreenIfUnclaimed, withScreenLease } from "../helpers";
import { deleteBotCheckIns, deleteBotRoutines } from "../routines";
import { declineBotApprovals } from "../safety";
import { awaySummaryKey, lockConversation } from "../triggers";
import { haltBot } from "./pause";

const pendingRulesOf = (botId: string) =>
  and(eq(customRule.proposedByBotId, botId), eq(customRule.state, "proposed"));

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
  };
}

/** Stop the Bot and remove its data under the same lock that guards its work. */
export async function deleteBot(
  deps: BotSdkContext,
  userId: string,
  { botId, name }: { botId: string; name: string },
): Promise<void> {
  const found = await findBot(deps.db, userId, botId);
  if (!found) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");

  const conversationId = found.conversationId;
  const { afterCommit } = await deps.db.transaction(async (tx) => {
    await lockConversation(tx, conversationId);
    const [current] = await tx
      .select({ name: bot.name })
      .from(bot)
      .where(eq(bot.id, botId))
      .for("update");
    if (!current) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");
    if (current.name !== name) {
      throw rpcError("BAD_REQUEST", "error.botDeleteName", "The name doesn't match the Bot's");
    }

    // Room and Assignment deletion require changes to other Bots' data (#1442).
    const [assignment] = await tx
      .select({ id: botAssignment.id })
      .from(botAssignment)
      .where(or(eq(botAssignment.assignedBotId, botId), eq(botAssignment.assignerBotId, botId)))
      .limit(1);
    if (assignment || (await roomIdsOf(tx, botId)).length) {
      throw rpcError("CONFLICT", "error.botDeleteDependencies", "The Bot has Rooms or Assignments");
    }

    const now = deps.clock();
    const owner = { botId, conversationId };
    const screens = deps.computer ? await screensForDelete(tx, botId) : [];
    await haltBot(deps, tx, found, [], "reset", now);
    await deps.runner.cancelIn(tx, awaySummaryKey(botId));
    await declineBotApprovals(deps, tx, owner, now);
    await deleteBotRoutines(deps, tx, owner, now);
    await deleteBotCheckIns(deps, tx, owner, now);
    await tx.delete(customRule).where(pendingRulesOf(botId));

    const deleted = await deleteConversations(deps, tx, {
      userId,
      where: eq(conversation.id, conversationId),
      announce: true,
    });
    if (deps.computer) {
      await deps.runner.enqueueIn(tx, botDeleteComputerJobName, { botId, userId, screens });
    }
    return deleted;
  });
  deps.runner.wake();
  await afterCommit();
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
