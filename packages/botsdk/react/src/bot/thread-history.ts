import type { ThreadCursor } from "@botsdk/client/bot/contract";
import type { BotMessage } from "@botsdk/client/bot/turn";
import { useEffect, useRef, useState } from "react";
import { inOrder } from "./bot-sync";

type Page = { messages: BotMessage[]; older?: ThreadCursor | null };

function windowStart(page: Page) {
  return Math.max(
    0,
    page.messages.findIndex(({ id }) => id === page.older?.id),
  );
}

export function useThreadHistory<P extends Page>(
  threadId: string,
  head: P | undefined,
  read: (before: ThreadCursor) => Promise<P>,
) {
  const [history, setHistory] = useState<{ threadId: string; pages: P[]; head?: P }>({
    threadId,
    pages: [],
  });
  const [loading, setLoading] = useState(false);
  const request = useRef(false);
  const pages = history.threadId === threadId ? history.pages : [];
  const older = pages.length > 0 ? pages.at(-1)?.older : head?.older;

  // Once someone opens history, keep Messages that roll out of the live page. A completely
  // disjoint head means the change log was missed, so start from the new head's cursor.
  useEffect(() => {
    if (!head) return;
    setHistory((current) => {
      if (current.threadId !== threadId) return { threadId, pages: [], head };
      if (current.head === head) return current;
      if (!current.head || current.pages.length === 0) return { ...current, head };
      const previous = current.head;
      const start = windowStart(head);
      const previousStart = windowStart(previous);
      // Live changes can update a Message outside the current window. Apply those changes
      // to loaded history without making unopened Messages appear between pages.
      const updates = new Map(
        head.messages.slice(0, start).map((message) => [message.id, message]),
      );
      const pages = updates.size
        ? current.pages.map((page) => ({
            ...page,
            messages: page.messages.map((message) => updates.get(message.id) ?? message),
          }))
        : current.pages;
      const first = head.messages[start];
      const oldest = previous.messages[previousStart];
      if (!first || !oldest || first.id === oldest.id || first.createdAt < oldest.createdAt)
        return { ...current, head, pages };
      const overlap = previous.messages.findIndex(
        (message, index) => index >= previousStart && message.id === first.id,
      );
      if (overlap === -1) return { threadId, pages: [], head };
      // Keep the page cursor at the oldest history page, which was explicitly opened.
      const carry = { ...previous, messages: previous.messages.slice(previousStart, overlap) };
      return { ...current, head, pages: [carry, ...pages] };
    });
  }, [head, threadId]);

  const loadEarlier = async (beforePrepend?: () => void) => {
    if (!head || !older || request.current) return;
    request.current = true;
    setLoading(true);
    // Pin the window whose cursor we are fetching. A live refetch may move it forward
    // before the earlier page arrives.
    setHistory((current) =>
      current.threadId === threadId && current.pages.length > 0
        ? current
        : {
            threadId,
            head,
            pages: [{ ...head, messages: head.messages.slice(windowStart(head)) }],
          },
    );
    try {
      const page = await read(older);
      beforePrepend?.();
      setHistory((current) =>
        current.threadId === threadId && current.pages.at(-1)?.older?.id === older.id
          ? { ...current, pages: [...current.pages, page] }
          : current,
      );
    } finally {
      request.current = false;
      setLoading(false);
    }
  };

  const visibleHead = head?.messages.slice(windowStart(head)) ?? [];
  const loaded = head ? [{ ...head, messages: visibleHead }, ...pages] : pages;
  const messages = pages.length
    ? inOrder(mergeById(loaded.map((page) => page.messages)))
    : visibleHead;
  return { messages, pages: loaded, older, loadEarlier, loadingEarlier: loading };
}

/** The newest page wins when the two sides of a boundary contain the same item. */
export function mergeById<T extends { id: string }>(pages: readonly T[][]): T[] {
  const items = new Map<string, T>();
  for (const page of [...pages].reverse()) {
    for (const item of page) items.set(item.id, item);
  }
  return [...items.values()];
}
