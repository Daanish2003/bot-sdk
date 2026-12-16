import {
  createBotInput,
  updateBotInput,
  botInput,
  botThreadInput,
  botStopInput,
  sendInput,
  uploadInput,
  chooseInput,
  reactInput,
  resetBotInput,
  deleteBotInput,
} from "@botsdk/client/bot/contract";

import { lastSeqOf, recordChange } from "../chat/change-log";
import type { BotSdkContext } from "../plugin";
import { parseInput, rpcError, type WithUser } from "../rpc-error";
import {
  botMessages,
  botMessagePage,
  botRenameChange,
  createBot,
  findBot,
  hintChanged,
  latestTurnStatus,
  listBots,
  recordBotChange,
  roomIdsOf,
  updateBot,
  uploadBotFile,
  userTurnStatus,
} from "./conversation";
import { turnProvenance } from "./safety";
import { botSummaries, botWarmings, warmBot } from "./context";
import { botTasks } from "./tasks";
import {
  deleteBot,
  pauseBot,
  previewBotDelete,
  resetBot,
  resumeBot,
  sendToBot,
  stopBot,
} from "./turn";
import { answerChoice, lockConversationSet, reactToMessage } from "./triggers";

/*
 * The `bots` namespace's domain methods (spec #873): what a Host calls in-process, with the user's
 * id and no request. Each takes one object with `userId`, and its input schema is the contract's
 * (`shared/contract.ts`), so an in-process call is held to the rules an HTTP call is.
 */

/** The `bots` namespace over the core context. */
export function botsApi(sdk: BotSdkContext) {
  async function requireAvailableModel(userId: string, model: string) {
    const { models } = await sdk.models.listAvailableModels(userId);
    if (!models.some((available) => available.id === model)) {
      throw rpcError(
        "BAD_REQUEST",
        "error.modelNotAvailable",
        `"${model}" is not an available Model`,
        {
          model,
        },
      );
    }
  }

  return {
    /**
     * Creates a Bot on one of the user's Models (`models.list`), with an empty Conversation. A Bot
     * doesn't greet: its Conversation starts with no Message.
     */
    create: async ({ userId, ...rest }: WithUser<typeof createBotInput>) => {
      const input = parseInput(createBotInput, rest);
      await requireAvailableModel(userId, input.model);
      return createBot(sdk.db, userId, input, sdk.clock());
    },

    /** Updates one of the user's Bots. Model and Instructions changes apply from the next Turn. */
    update: async ({ userId, ...rest }: WithUser<typeof updateBotInput>) => {
      const { botId, name, model, instructions } = parseInput(updateBotInput, rest);
      const found = await findBot(sdk.db, userId, botId);
      if (!found) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");
      if (model !== undefined) await requireAvailableModel(userId, model);
      const { conversationId } = found;
      const { updated, conversations } = await sdk.db.transaction(async (tx) => {
        // Take Conversation locks before changing the Bot row, as pause and reset do.
        const conversations = await lockConversationSet(tx, async (db) => [
          conversationId,
          ...(name === undefined && instructions === undefined ? [] : await roomIdsOf(db, botId)),
        ]);
        const { updated, renamed, changed } = await updateBot(tx, userId, botId, {
          name,
          model,
          instructions: instructions === "" ? null : instructions,
        });
        if (!changed) return { updated, conversations: [] };

        const at = sdk.clock();
        if (!renamed) {
          await recordBotChange(tx, { conversationId }, "bot", botId, at);
          return { updated, conversations: [conversationId] };
        }
        await recordChange(tx, conversationId, { kind: botRenameChange, refId: botId, at });
        for (const id of conversations) {
          if (id !== conversationId) {
            await recordBotChange(tx, { conversationId: id }, "bot", botId, at);
          }
        }
        return { updated, conversations };
      });
      await Promise.all(conversations.map((id) => hintChanged(sdk, id)));
      return updated;
    },

    /** The user's Bots, the newest activity first, with their last sent Message and Turn status. */
    list: async ({ userId }: { userId: string }) => listBots(sdk.db, userId),

    /**
     * One of the user's Bots with its 1:1's latest Turn's status and the status of the Turn that took the
     * user's last Message, its Conversation's id and Messages, its Turns' provenance, its Summaries
     * and its cache warmings, and `lastSeq`, the cursor to follow its thread with
     * `conversations.changes` from; another user's is not found.
     */
    get: async ({ userId, ...rest }: WithUser<typeof botThreadInput>) => {
      const { botId, page } = parseInput(botThreadInput, rest);
      const found = await findBot(sdk.db, userId, botId);
      if (!found) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");
      const { conversationId, ...bot } = found;
      // Read before the thread, so no change committed meanwhile falls behind the cursor.
      const lastSeq = await lastSeqOf(sdk.db, conversationId);
      const [window, turnStatus] = await Promise.all([
        page
          ? botMessagePage(sdk.db, conversationId, page)
          : botMessages(sdk.db, conversationId).then((messages) => ({
              messages,
              older: undefined,
            })),
        // The 1:1's Turn: the Bot's Room work shows in its Tasks view (spec #1055).
        latestTurnStatus(sdk.db, bot.id, conversationId),
      ]);
      const { messages, older } = window;
      const range = { from: older?.at, until: page?.before?.at };
      // Each Turn's Triggers and whether it sent anything, for the dividers of Routine runs.
      const [turns, userStatus, summaries, warmings] = await Promise.all([
        turnProvenance(sdk.db, userId, bot.id, conversationId, messages, range),
        userTurnStatus(sdk.db, messages),
        botSummaries(sdk.db, bot.id, conversationId, range),
        botWarmings(sdk, userId, bot.id, range),
      ]);
      return {
        bot: { ...bot, turnStatus, userTurnStatus: userStatus },
        conversationId,
        messages,
        turns,
        summaries,
        warmings,
        lastSeq,
        ...(page && { older }),
      };
    },

    /**
     * Sends the user's Message to their Bot and returns the saved user Message. The Turn that takes
     * it runs as a runner job; every tab follows it through `conversations.changes` (ADR 0026). A
     * send while a Turn runs waits in the Conversation queue for the next Turn. `id` is the
     * caller's uuidv7 for the Message: a resend with the same `id` saves nothing new and returns
     * the Message saved first. `files` are ids from `upload`: the Message carries them as its
     * `files` part, and the Turn that takes it copies them onto the Bot's Computer. With files, the
     * text may be empty.
     */
    send: async ({ userId, ...rest }: WithUser<typeof sendInput>) =>
      sendToBot(sdk, { userId, ...parseInput(sendInput, rest) }),

    /**
     * Stores a file the user will send their Bot, of any type up to 25 MB, and returns its id for
     * `send`'s `files`. One no Message sends is deleted after 24 hours. Rate-limited over HTTP
     * only, like attachments.
     */
    upload: async ({ userId, ...rest }: WithUser<typeof uploadInput>) =>
      uploadBotFile(sdk, userId, parseInput(uploadInput, rest).file),

    /**
     * Stops the user's Bot's running Turn: a queued one ends `stopped` at once, a running one as
     * its attempt aborts. The Messages already sent stay. Does nothing when no Turn is running.
     */
    stop: async ({ userId, ...rest }: WithUser<typeof botStopInput>) =>
      stopBot(sdk, userId, parseInput(botStopInput, rest)),

    /**
     * Pauses the user's Bot (spec #1007): its running Turn stops as with `stop`, its Helpers stop,
     * and every Trigger waiting in its Conversation queue is skipped. While paused, what comes due is
     * kept as skipped and wakes nothing, a Message is refused and so is an Approval's yes. Each
     * Routine keeps its own state. Idempotent; another user's Bot is not found.
     */
    pause: async ({ userId, ...rest }: WithUser<typeof botInput>) =>
      pauseBot(sdk, userId, parseInput(botInput, rest).botId),

    /**
     * Resumes the user's paused Bot (spec #1007). Nothing skipped meanwhile is replayed; its
     * Routines run from their next slot. Idempotent; another user's Bot is not found.
     */
    resume: async ({ userId, ...rest }: WithUser<typeof botInput>) =>
      resumeBot(sdk, userId, parseInput(botInput, rest).botId),

    /**
     * Resets the user's Bot (Bot reset, spec #1007), once `name` matches its name: it stops as a
     * pause stops it (what waits is skipped with reason `reset`), declines its pending Approvals,
     * deletes its Routines, Check-ins, Helpers and their transcripts, and appends the reset mark,
     * from which its Turns' history starts; then each enabled feature forgets it (Memory deletes
     * its files). It keeps its pause state and
     * everything else. A wrong name is refused; another user's Bot is not found.
     */
    reset: async ({ userId, ...rest }: WithUser<typeof resetBotInput>) =>
      resetBot(sdk, userId, parseInput(resetBotInput, rest)),

    /** Counts the records this Bot's deletion will remove. */
    deletePreview: async ({ userId, ...rest }: WithUser<typeof botInput>) =>
      previewBotDelete(sdk, userId, parseInput(botInput, rest).botId),

    /** Permanently deletes the user's Bot after checking its exact name. */
    delete: async ({ userId, ...rest }: WithUser<typeof deleteBotInput>) =>
      deleteBot(sdk, userId, parseInput(deleteBotInput, rest)),

    /**
     * One of the user's Bots' Tasks view (spec #1007): what it is doing (In progress), what is
     * waiting or repeating (Scheduled) and what ended in the last 7 days (Done), including the
     * Triggers skipped and why. Another user's Bot is not found.
     */
    tasks: async ({ userId, ...rest }: WithUser<typeof botInput>) => {
      const { botId } = parseInput(botInput, rest);
      const found = await findBot(sdk.db, userId, botId);
      if (!found) throw rpcError("NOT_FOUND", "error.botNotFound", "Bot not found");
      return botTasks(sdk.db, { botId, now: sdk.clock() });
    },

    /**
     * Warms the cache of the user's Bot (slide 32). It does nothing while a Turn runs, while the
     * cache is still warm, or for a Model with no warming call; `skipped` says which. Another
     * user's Bot is not found.
     */
    warm: async ({ userId, ...rest }: WithUser<typeof botInput>) =>
      warmBot(sdk, userId, parseInput(botInput, rest).botId),

    /**
     * Answers the choice a Bot asked in Message `messageId` (spec #761): an `option` or the free
     * text of `other`. It wakes the Bot with one Trigger, even if the Bot has moved on. The first
     * answer wins; a later one is refused as answered. Another user's Bot is not found.
     */
    choose: async ({ userId, ...rest }: WithUser<typeof chooseInput>) =>
      answerChoice(sdk, userId, parseInput(chooseInput, rest)),

    /**
     * Puts the user's emoji on a Bot reply, replacing their earlier one, or takes it off with a null
     * `emoji` (spec #761). A state change only: it wakes no Turn. Another user's Bot is not found.
     */
    react: async ({ userId, ...rest }: WithUser<typeof reactInput>) =>
      reactToMessage(sdk, userId, parseInput(reactInput, rest)),
  };
}

/** The `bots` namespace's domain methods. */
export type BotsApi = ReturnType<typeof botsApi>;
