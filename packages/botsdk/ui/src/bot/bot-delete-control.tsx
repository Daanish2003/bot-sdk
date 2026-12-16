import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { Bot, BotDeletePreview } from "@botsdk/client/bot/contract";
import { useChatAdapter, useI18n } from "@botsdk/react/provider";
import { serverErrorText } from "@botsdk/react/rpc-error";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";

const countLabels = {
  conversations: "bots.deleteConversations",
  messages: "bots.deleteMessages",
  helpers: "bots.deleteHelpers",
  approvals: "bots.deleteApprovals",
  routines: "bots.deleteRoutines",
  checkIns: "bots.deleteCheckIns",
  channelAccounts: "bots.deleteChannelAccounts",
  emailAddresses: "bots.deleteEmailAddresses",
  ruleProposals: "bots.deleteRuleProposals",
  assignments: "bots.deleteAssignments",
} as const satisfies Record<keyof Omit<BotDeletePreview, "rooms">, string>;

export function BotDeleteControl({
  bot,
  onDeleted,
}: {
  bot: Bot;
  onDeleted?: () => void | Promise<void>;
}) {
  const { orpc } = useChatAdapter();
  const i18n = useI18n();
  const { t } = i18n;
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const preview = useQuery(
    orpc.bots.deletePreview.queryOptions({ input: { botId: bot.id }, enabled: open }),
  );
  const { rooms = [], ...counts } = preview.data ?? {};
  const deletion = useMutation(
    orpc.bots.delete.mutationOptions({
      onError: () => {
        setTyped("");
        void preview.refetch();
      },
      onSuccess: async () => {
        const list = orpc.bots.list.queryKey();
        queryClient.setQueryData(list, (bots) => bots?.filter(({ id }) => id !== bot.id));
        setOpen(false);
        setTyped("");
        await onDeleted?.();
        void queryClient.invalidateQueries({ queryKey: list });
        void queryClient.invalidateQueries({ queryKey: orpc.rooms.key() });
        void queryClient.invalidateQueries({
          queryKey: orpc.bots.get.queryOptions({ input: { botId: bot.id } }).queryKey,
        });
      },
    }),
  );

  const changeOpen = (next: boolean) => {
    if (deletion.isPending) return;
    setOpen(next);
    if (!next) {
      setTyped("");
      deletion.reset();
    }
  };
  const canDelete =
    preview.isSuccess && !preview.isFetching && typed === bot.name && !deletion.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canDelete) deletion.mutate({ botId: bot.id, name: typed, expectedRooms: rooms });
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger render={<Button variant="destructive" className="mt-auto self-start" />}>
        {t("bots.deleteBot")}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("bots.deleteTitle", { name: bot.name })}</DialogTitle>
          <DialogDescription>{t("bots.deleteIntro")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3 text-sm">
          {preview.data && (
            <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-muted-foreground">
              {Object.entries(counts).map(([key, count]) => (
                <li key={key}>{t(countLabels[key as keyof typeof countLabels], { count })}</li>
              ))}
            </ul>
          )}
          {preview.isPending && <p role="status">{t("bots.deleteLoading")}</p>}
          {preview.isError && (
            <p role="alert" className="text-destructive">
              {serverErrorText(i18n, preview.error)}
            </p>
          )}
          {rooms.length > 0 && (
            <div>
              <p>{t("bots.deleteRooms")}</p>
              <ul className="list-disc break-words pl-5">
                {rooms.map(({ conversationId, name }) => (
                  <li key={conversationId}>{name}</li>
                ))}
              </ul>
            </div>
          )}
          <p>{t("bots.deleteProfile")}</p>
          <p>{t("bots.deleteFiles")}</p>
          <Input
            aria-label={t("bots.deleteNameLabel", { name: bot.name })}
            placeholder={t("bots.deleteNameLabel", { name: bot.name })}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            readOnly={deletion.isPending}
            autoComplete="off"
          />
          {deletion.isError && (
            <p role="alert" className="text-destructive">
              {serverErrorText(i18n, deletion.error)}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deletion.isPending}
              onClick={() => changeOpen(false)}
            >
              {t("bots.cancel")}
            </Button>
            <Button type="submit" variant="destructive" disabled={!canDelete}>
              {t("bots.deleteConfirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
