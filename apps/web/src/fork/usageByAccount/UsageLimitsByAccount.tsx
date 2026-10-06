/**
 * Fork (Owner): Usage > Limits as one card per subscription account. Replaces
 * the rows of upstream's per-provider ledger (`UsageLimitLedger`) inside
 * `UsageLimitsSection`; the data and reset credits come from the same shared helpers.
 */
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { T, Var, useGT, useMessages } from "gt-react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { providerClients } from "../../components/settings/providerDriverMeta";
import { Badge } from "../../components/ui/badge";
import { ResetCredits, barColor } from "../../components/usage/UsageLimits";
import type { AccountCard, AccountCardWindow } from "./accountCards";

function formatClock(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function WindowRow({
  window,
  color,
  now,
}: {
  readonly window: AccountCardWindow;
  readonly color: string;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)_3.5rem] items-center gap-x-3 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)_3.5rem_11rem]">
      <span className="truncate text-xs text-muted-foreground">{window.label}</span>
      <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div
          className="h-full rounded-full"
          style={{ width: `${window.remainingPercent}%`, backgroundColor: color }}
        />
      </div>
      <span className="text-right text-sm font-semibold text-foreground tabular-nums">
        {window.remainingPercent}%
      </span>
      <span className="col-span-3 text-2xs text-muted-foreground tabular-nums sm:col-span-1">
        {window.resetsAt === null
          ? gt("no reset reported")
          : gt("resets in {duration} · {clock}", {
              duration: formatDuration(window.resetsAt - now, m),
              clock: formatClock(window.resetsAt),
            })}
      </span>
    </div>
  );
}

export function AccountCardView({ card, now }: { readonly card: AccountCard; readonly now: number }) {
  const { account } = card;
  const driverLabel = providerClients.get(account.driver)?.label ?? String(account.driver);
  const color = barColor(account.driver);
  const m = useMessages();
  const where = account.environments.map((environment) => environment.label).join(", ");
  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-border/60 p-4"
      aria-label={`${driverLabel} ${card.login}`}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ProviderInstanceIcon
          driverKind={account.driver}
          displayName={driverLabel}
          indicatorBackground="var(--background)"
          className="size-5"
          iconClassName="size-4 text-foreground/80"
        />
        <h2 className="text-sm font-medium text-foreground">
          {driverLabel} {card.login}
          {card.plan ? <span className="text-muted-foreground"> · {card.plan}</span> : null}
        </h2>
        {card.useNow ? (
          <Badge variant="success">
            <T>Use now</T>
          </Badge>
        ) : null}
        {card.resetsNextAt !== null ? (
          <Badge variant="info">
            <T>
              Resets next · <Var>{formatDuration(card.resetsNextAt - now, m)}</Var>
            </T>
          </Badge>
        ) : null}
        <span className="ms-auto truncate text-2xs text-muted-foreground">
          {where || account.sourceLabel || ""}
        </span>
      </header>
      <div className="flex flex-col gap-2">
        {card.windows.map((window) => (
          <WindowRow key={`${window.kind}:${window.id}`} window={window} color={color} now={now} />
        ))}
      </div>
      {account.redeem && account.limits.resetCredits ? (
        <ResetCredits
          environmentId={account.redeem.environmentId}
          input={account.redeem.input}
          credits={account.limits.resetCredits}
          now={now}
        />
      ) : null}
    </section>
  );
}
