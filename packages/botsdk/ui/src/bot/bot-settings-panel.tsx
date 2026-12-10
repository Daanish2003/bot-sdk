import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Bot } from "@botsdk/client/bot/contract";
import { useChatAdapter, useI18n } from "@botsdk/react/provider";
import { serverErrorText } from "@botsdk/react/rpc-error";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, XIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import { BotDeleteControl } from "./bot-delete-control";

export function BotSettingsPanel({
  bot,
  id,
  close,
  onDeleted,
}: {
  bot: Bot;
  id: string;
  close: () => void;
  onDeleted?: () => void | Promise<void>;
}) {
  const { orpc } = useChatAdapter();
  const i18n = useI18n();
  const { t } = i18n;
  const queryClient = useQueryClient();
  const nameId = useId();
  const generalId = useId();
  const [generalOpen, setGeneralOpen] = useState(true);
  const [draftName, setDraftName] = useState<string>();
  const name = draftName ?? bot.name;
  const update = useMutation(
    orpc.bots.update.mutationOptions({
      onSuccess: async () => {
        const thread = orpc.bots.get.queryOptions({ input: { botId: bot.id } }).queryKey;
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: thread }),
          queryClient.invalidateQueries({ queryKey: orpc.bots.list.queryKey() }),
          queryClient.invalidateQueries({ queryKey: orpc.rooms.key() }),
        ]);
        setDraftName(undefined);
      },
    }),
  );

  const canSave = name.trim() !== "" && name.trim() !== bot.name && !update.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSave) update.mutate({ botId: bot.id, name });
  };

  return (
    <aside
      id={id}
      aria-label={t("bots.settings")}
      className="flex w-full shrink-0 flex-col gap-3 overflow-y-auto bg-background p-4 md:w-96 md:border-l"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate font-semibold">{bot.name}</p>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("bots.closeSettings")}
          onClick={close}
          autoFocus
        >
          <XIcon />
        </Button>
      </div>
      <div className="rounded-lg border">
        <button
          type="button"
          className="flex w-full items-center justify-between gap-2 rounded-lg p-3 text-left text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={generalOpen}
          aria-controls={generalId}
          onClick={() => setGeneralOpen(!generalOpen)}
        >
          {t("bots.settingsGeneral")}
          <ChevronDownIcon aria-hidden className={generalOpen ? "size-4 rotate-180" : "size-4"} />
        </button>
        <div id={generalId} hidden={!generalOpen}>
          <form className="flex flex-col gap-2 px-3 pb-3" onSubmit={submit}>
            <label htmlFor={nameId} className="text-sm font-medium">
              {t("bots.name")}
            </label>
            <Input
              id={nameId}
              aria-describedby={`${nameId}-hint`}
              value={name}
              maxLength={100}
              onChange={(event) => setDraftName(event.target.value)}
              readOnly={update.isPending}
            />
            <p id={`${nameId}-hint`} className="text-sm text-muted-foreground">
              {t("bots.renameHint")}
            </p>
            {update.isError && (
              <p role="alert" className="text-sm text-destructive">
                {serverErrorText(i18n, update.error)}
              </p>
            )}
            <Button type="submit" className="self-end" disabled={!canSave}>
              {t("bots.save")}
            </Button>
          </form>
        </div>
      </div>
      <BotDeleteControl bot={bot} onDeleted={onDeleted} />
    </aside>
  );
}
