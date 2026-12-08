import { Button } from "@/components/ui/button";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { CrownIcon, EllipsisIcon, UsersIcon } from "lucide-react";
import { Fragment, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { hopLimit } from "@botsdk/client/bot/mentions";
import { dateFormat } from "@botsdk/react/intl";
import { useI18n } from "@botsdk/react/provider";
import { useBotReviews } from "@botsdk/react/bot/reviews";
import { useRoom, useRoomChoices } from "@botsdk/react/bot/rooms";
import { serverErrorText } from "@botsdk/react/rpc-error";
import { BackToBots } from "./back-to-bots";
import { BotAvatar } from "./bot-avatar";
import { ChoiceCard } from "./choice-card";
import { Message } from "./message";
import { RoomComposer } from "./room-composer";
import { RoomMembers } from "./room-members";
import { ReviewRequest } from "./review-request";
import { OneBotWarning, RoomSettingsDialog } from "./room-settings";
import { useThreadFollow } from "./thread-follow";
import { ThreadAnnouncement } from "./thread-announcement";

/**
 * A Room (spec #1055): one column of Messages, each with its author's avatar and name ("deleted
 * Bot" once that Bot is gone), its members in the header with their status, and a composer that
 * sends to the Room: to the members it @mentions, or to the lead.
 */
export function RoomConversation({ conversationId }: { conversationId: string }) {
  return <RoomConversationView key={conversationId} conversationId={conversationId} />;
}

type RoomDraft = { text: string; failed: { id: string; text: string }[] };
const emptyDraft: RoomDraft = { text: "", failed: [] };
type Composer = { draft: RoomDraft; listeners: Set<() => void> };
const composers = new WeakMap<QueryClient, Map<string, Composer>>();

/** A Room keeps its draft when the user leaves its route and returns in the same session. */
function useRoomDraft(conversationId: string) {
  const queryClient = useQueryClient();
  let rooms = composers.get(queryClient);
  if (!rooms) composers.set(queryClient, (rooms = new Map()));
  let entry = rooms.get(conversationId);
  if (!entry) rooms.set(conversationId, (entry = { draft: emptyDraft, listeners: new Set() }));
  const room = entry;
  const composer = useSyncExternalStore(
    (listener) => {
      room.listeners.add(listener);
      return () => room.listeners.delete(listener);
    },
    () => room.draft,
    () => emptyDraft,
  );
  const updateComposer = (update: (draft: RoomDraft) => RoomDraft) => {
    room.draft = update(room.draft);
    room.listeners.forEach((listener) => listener());
  };
  return { composer, updateComposer };
}

function RoomConversationView({ conversationId }: { conversationId: string }) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const { composer, updateComposer } = useRoomDraft(conversationId);
  const {
    room,
    messages,
    error,
    send,
    sending,
    working,
    stop,
    older,
    loadEarlier,
    loadingEarlier,
  } = useRoom(conversationId);
  const choices = useRoomChoices(conversationId);
  const setDraft = (text: string) => updateComposer((current) => ({ ...current, text }));
  const [managing, setManaging] = useState(false);
  const { beforePrepend, ...follow } = useThreadFollow(
    conversationId,
    messages.filter((message) => message.role === "user").at(-1)?.id,
  );

  if (error) {
    return (
      <p className="m-auto p-4 text-sm text-muted-foreground">
        {serverErrorText(i18n, error, "error.roomNotFound")}
      </p>
    );
  }
  if (!room) return null;
  const names = new Map(room.members.map((member) => [member.botId, member]));
  const nameOf = (botId: string) => names.get(botId)?.name ?? t("bots.deletedBot");

  const sendMessage = (text: string, retryId?: string) => {
    if (!text || sending || room.members.length < 2) return;
    if (retryId) {
      updateComposer((current) => ({
        ...current,
        failed: current.failed.filter(({ id }) => id !== retryId),
      }));
    } else {
      setDraft("");
    }
    void send(text).catch((refusal) => {
      const failed = { id: retryId ?? crypto.randomUUID(), text };
      updateComposer((current) =>
        current.text || retryId
          ? { ...current, failed: [...current.failed, failed] }
          : { ...current, text },
      );
      toast.error(serverErrorText(i18n, refusal));
    });
  };
  const time = dateFormat(locale, { hour: "numeric", minute: "2-digit" });

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b px-4 py-3">
        <BackToBots />
        <UsersIcon className="size-4 text-muted-foreground" />
        <h1 className="flex-1 truncate font-semibold">{room.name}</h1>
        <RoomMembers members={room.members} />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("bots.roomMenu")}
          onClick={() => setManaging(true)}
        >
          <EllipsisIcon />
        </Button>
      </header>
      {room.members.length < 2 && <OneBotWarning room={room} />}
      <RoomSettingsDialog room={room} open={managing} onOpenChange={setManaging} />
      <div
        data-room-thread
        {...follow}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-[max(1rem,calc((100%-48rem)/2))] py-4 *:shrink-0"
      >
        {older && (
          <div data-load-history className="self-center">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loadingEarlier}
              onClick={() =>
                void loadEarlier(beforePrepend).catch((error) =>
                  toast.error(serverErrorText(i18n, error)),
                )
              }
            >
              {t(loadingEarlier ? "bots.loadingEarlier" : "bots.loadEarlier")}
            </Button>
          </div>
        )}
        {messages.length === 0 && (
          <p className="m-auto px-3 text-center text-sm text-muted-foreground">
            {room.members.length < 2
              ? t("bots.noMessages")
              : t("bots.roomEmpty", {
                  lead: (room.members.find((member) => member.lead) ?? room.members[0])!.name,
                })}
          </p>
        )}
        {messages.map((message) => {
          if (message.role === "reset") return null;
          const author = message.authorBotId ? names.get(message.authorBotId) : undefined;
          const user = message.role === "user";
          const name = user ? t("bots.you") : (author?.name ?? t("bots.deletedBot"));
          const { handoff } = message;
          // A hop past the limit woke no one: the chain waits for the user (spec #1055).
          const stopped = handoff !== undefined && handoff.hops > hopLimit;
          return (
            <Fragment key={message.id}>
              <div data-room-message data-id={message.id} className="flex flex-col">
                <Message
                  id={message.id}
                  role={message.role}
                  text={message.text}
                  hideText={!message.text}
                  hoverTime={user ? message.createdAt : undefined}
                  header={
                    <div className="flex items-center gap-2">
                      {author ? (
                        <BotAvatar name={author.name} size={24} />
                      ) : (
                        <span
                          aria-hidden
                          className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
                        >
                          ?
                        </span>
                      )}
                      <p className="text-sm font-semibold">
                        <span data-author>{name}</span>
                        {author?.lead && (
                          <CrownIcon className="ml-1 inline size-3 text-amber-600" aria-hidden />
                        )}
                        <time
                          dateTime={message.createdAt.toISOString()}
                          className="ml-2 text-xs font-normal text-muted-foreground"
                        >
                          {time.format(message.createdAt)}
                        </time>
                      </p>
                    </div>
                  }
                >
                  {message.authorBotId && message.control?.kind === "choice" && (
                    <ChoiceCard
                      card={message.control}
                      onAnswer={(answer) =>
                        choices.answer(message.authorBotId!, message.id, answer)
                      }
                      acting={choices.acting.has(message.id)}
                    />
                  )}
                  {message.authorBotId && message.control?.kind === "review_approval" && (
                    <RoomReview
                      botId={message.authorBotId}
                      reviewId={message.control.reviewId}
                      working={working}
                    />
                  )}
                  {handoff && !stopped && (
                    <p data-relay className="mt-1 text-xs text-muted-foreground">
                      {t("bots.handoffRelay", {
                        to: handoff.to.map((botId) => `@${nameOf(botId)}`).join(", "),
                        hop: handoff.hops,
                        limit: hopLimit,
                      })}
                    </p>
                  )}
                </Message>
              </div>
              {stopped && (
                <div
                  role="separator"
                  className="border-y py-1 text-center text-xs text-muted-foreground"
                >
                  {t("bots.handoffStopped", {
                    from: name,
                    to: handoff.to.map(nameOf).join(", "),
                    limit: hopLimit,
                  })}
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
      {composer.failed.length > 0 && (
        <ul aria-label={t("bots.failedSends")} className="border-t px-4 py-2">
          {composer.failed.map((failed) => (
            <li key={failed.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm">{failed.text}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={sending || room.members.length < 2}
                onClick={() => sendMessage(failed.text, failed.id)}
              >
                {t("bots.retrySend")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ThreadAnnouncement messages={messages} />
      <RoomComposer
        members={room.members}
        draft={composer.text}
        setDraft={setDraft}
        onSend={() => sendMessage(composer.text.trim())}
        onStop={
          working
            ? () => void stop().catch((refusal) => toast.error(serverErrorText(i18n, refusal)))
            : undefined
        }
        disabled={sending || room.members.length < 2}
      />
    </section>
  );
}

/**
 * The Approval a Bot asked in the Room (spec #1055), under its Message: the Bot's review, answered
 * with the existing allow and deny routes. It shows once the Bot's reviews are read.
 */
function RoomReview({
  botId,
  reviewId,
  working,
}: {
  botId: string;
  reviewId: string;
  working: boolean;
}) {
  const { reviews, acting, allow, deny } = useBotReviews(botId, working);
  const review = reviews.find((found) => found.id === reviewId);
  if (!review) return null;
  return (
    <ReviewRequest review={review} onAllow={allow} onDeny={deny} acting={acting.has(review.id)} />
  );
}
