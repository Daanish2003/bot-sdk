import type { BotMessage } from "@botsdk/client/bot/turn";
import { useI18n } from "@botsdk/react/provider";
import { useEffect, useRef, useState } from "react";

/** Announce new replies without announcing the history when a thread opens. */
export function ThreadAnnouncement({ messages }: { messages: BotMessage[] }) {
  const last = messages.at(-1);
  const latest = last?.role === "assistant" && last.text ? last : undefined;
  const { t } = useI18n();
  const seen = useRef(latest?.id);
  const [announcement, setAnnouncement] = useState<{ id: string; text: string }>();
  useEffect(() => {
    if (latest && latest.id !== seen.current) {
      seen.current = latest.id;
      setAnnouncement({ id: latest.id, text: latest.text });
    }
  }, [latest]);
  return (
    <div className="sr-only" role="status" aria-atomic="true">
      {announcement && (
        <span key={announcement.id} className="block">
          {t("bots.replyAnnouncement", { reply: announcement.text })}
        </span>
      )}
    </div>
  );
}
