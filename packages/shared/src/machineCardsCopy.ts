/**
 * Fork: the text of the Usage > Machines cards (apps/web/src/fork/machines/machineCards.ts).
 * It lives here because the phone draws the same cards and cannot bundle gt-react.
 */
import { mSource, msg, type M } from "gt-i18n";

import { formatDuration } from "./usageLimitsCopy.ts";

interface MachineSummaryCard {
  readonly kind: "online" | "offline" | "loading";
  readonly lastSeenAt?: number | null;
  readonly cpu?: { readonly short: string } | null;
  readonly memory?: { readonly short: string };
  readonly disk?: { readonly short: string } | null;
}

/** `Offline · last seen 12m ago`, from the server's own snapshot time. */
export function offlineText(lastSeenAt: number | null, now: number, resolve: M = mSource): string {
  if (lastSeenAt === null) return resolve(msg`Offline · not seen since the app opened`);
  const ago = now - lastSeenAt;
  return ago < 60_000
    ? resolve(msg`Offline · last seen just now`)
    : resolve(msg`Offline · last seen ${{ duration: formatDuration(ago, resolve) }} ago`);
}

/**
 * The line under a machine's name, if it needs one: that it is offline, or else
 * `3d 4h behind the newest version`. An offline machine cannot update, so it shows only the first.
 */
export function machineNote(
  card: MachineSummaryCard,
  behindMs: number | null,
  now: number,
  resolve: M = mSource,
): string | null {
  if (card.kind === "offline") return offlineText(card.lastSeenAt ?? null, now, resolve);
  if (behindMs === null) return null;
  return resolve(msg`${{ duration: formatDuration(behindMs, resolve) }} behind the newest version`);
}

/**
 * One machine on one line, for the places a machine is picked (the composer's
 * machine menu, the phone's environment picker):
 * `CPU 8% · Mem 9.6/16 GB · Disk 107/245 GB`. A reading the server does not
 * report is `-`, as on the Machines cards.
 */
export function machineSummary(
  card: MachineSummaryCard,
  now: number,
  resolve: M = mSource,
): string {
  if (card.kind === "offline") return offlineText(card.lastSeenAt ?? null, now, resolve);
  if (card.kind === "loading") return resolve(msg`Reading host resources...`);
  return resolve(
    msg`CPU ${{ cpu: card.cpu?.short ?? "-" }} · Mem ${{ memory: card.memory?.short ?? "-" }} · Disk ${{ disk: card.disk?.short ?? "-" }}`,
  );
}
