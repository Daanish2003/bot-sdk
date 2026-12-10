import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Bot } from "@botsdk/client/bot/contract";
import { useChatAdapter, useI18n } from "@botsdk/react/provider";
import { serverErrorText } from "@botsdk/react/rpc-error";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, XIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import { ModelPicker } from "../models/shell/model-picker";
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
  const [draftModel, setDraftModel] = useState<string>();
  const name = draftName ?? bot.name;
  const model = draftModel ?? bot.model;
  const models = useQuery(orpc.models.list.queryOptions());
  const modelUnavailable =
    models.data?.models.some((available) => available.id === model) === false;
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
        setDraftModel(undefined);
      },
    }),
  );

  const nameChanged = name.trim() !== bot.name;
  const modelChanged = model !== bot.model;
  const canSave = name.trim() !== "" && (nameChanged || modelChanged) && !update.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSave) {
      update.mutate({
        botId: bot.id,
        ...(nameChanged && { name }),
        ...(modelChanged && { model }),
      });
    }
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
            <div className="flex min-w-0 flex-col items-start gap-1">
              <p className="text-sm font-medium">{t("shell.model")}</p>
              <ModelPicker
                value={model}
                models={models.data?.models ?? []}
                onSelect={setDraftModel}
                invalid={modelUnavailable}
                disabled={!models.data || update.isPending}
              />
              {models.isPending && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("bots.loadingModels")}
                </p>
              )}
              {models.isError && (
                <div className="flex flex-wrap items-center gap-2">
                  <p role="alert" className="text-sm text-destructive">
                    {serverErrorText(i18n, models.error)}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void models.refetch()}
                  >
                    {t("bots.retryModels")}
                  </Button>
                </div>
              )}
              {modelUnavailable && (
                <p className="text-sm text-muted-foreground">
                  {t("error.modelNotAvailable", { model })}
                </p>
              )}
            </div>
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
