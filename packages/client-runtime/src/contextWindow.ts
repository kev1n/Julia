import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { mSource, msg, type M } from "gt-i18n";

import type { ThreadStructure } from "./state/models.ts";
import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
  type ContextWindowSnapshot,
} from "./state/contextWindow.ts";

export {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
  type ContextWindowSnapshot,
};

const formats = new Map<string, Intl.NumberFormat>();

function formatFraction(value: number, locale: string | undefined): string {
  const key = locale ?? "";
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
    formats.set(key, format);
  }
  return format.format(value);
}

// Callers pass `useFormattingLocale()` so the React Compiler re-formats on a language switch.
export function formatContextWindowTokens(
  value: number | null,
  locale?: string | undefined,
): string {
  if (value === null || !Number.isFinite(value)) {
    return "0";
  }
  if (value < 1_000) {
    return `${Math.round(value)}`;
  }
  if (value < 10_000) {
    return `${formatFraction(Math.round(value / 100) / 10, locale)}k`;
  }
  // Anything from 999,500 rounds to 1000k, so it belongs to the next unit.
  if (value < 999_500) {
    return `${Math.round(value / 1_000)}k`;
  }
  return `${formatFraction(Math.round(value / 100_000) / 10, locale)}m`;
}

/** Readout precision: one decimal in every unit, so the composer's line moves as context grows. */
function formatContextWindowReadoutTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "0";
  }
  if (value < 1_000) {
    return `${Math.round(value)}`;
  }
  // Anything from 999,950 rounds to 1000.0k, so it belongs to the next unit.
  if (value < 999_950) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

type ThreadContextWindowProjection = Pick<
  ThreadStructure,
  | "thread"
  | "providerThreads"
  | "providerTurns"
  | "visibleTurnItems"
  | "attempts"
  | "runs"
  | "contextTransfers"
>;

/** The newest live usage report from the current native session and model, if any. */
export function deriveThreadLiveTokenUsage(
  projection: ThreadContextWindowProjection | null | undefined,
): OrchestrationV2ProviderTurnTokenUsage | null {
  if (!projection) return null;
  const activeId = projection.thread.activeProviderThreadId;
  const providerThread =
    activeId === null
      ? undefined
      : projection.providerThreads.find((thread) => thread.id === activeId);
  return latestProviderTurnTokenUsage(
    keptProviderTurns(projection).filter((turn) => {
      if (activeId === null || turn.providerThreadId !== activeId || turn.tokenUsage === undefined)
        return false;
      const attempt = projection.attempts.find((attempt) => attempt.id === turn.runAttemptId);
      if (
        !attempt ||
        attempt.nativeThreadId !== providerThread?.nativeThreadRef?.nativeId ||
        attempt.rootNodeId !== turn.nodeId
      )
        return false;
      const run = projection.runs.find((run) => run.id === attempt.runId);
      const selection = providerThread?.nativeMetadata?.modelSelection;
      return (
        !selection || (run !== undefined && modelSelectionsEqual(selection, run.modelSelection))
      );
    }),
    // A fresh fork reports its source's usage until its own first turn does.
    projection,
    providerThread,
  );
}

/** Keeps live reports scoped to the current native session and model. */
export function deriveThreadContextWindowSnapshot(
  projection: ThreadContextWindowProjection | null | undefined,
): ContextWindowSnapshot | null {
  if (!projection) return null;
  const activeId = projection.thread.activeProviderThreadId;
  const providerThread =
    activeId === null
      ? undefined
      : projection.providerThreads.find((thread) => thread.id === activeId);
  const liveUsage = deriveThreadLiveTokenUsage(projection);
  return deriveLatestContextWindowSnapshot(
    liveUsage || providerThread?.contextUsage || activeId === null
      ? []
      : projection.visibleTurnItems.filter(({ item }) => item.providerThreadId === activeId),
    liveUsage,
    providerThread,
  );
}

export function formatContextWindowReadout(
  usage: ContextWindowSnapshot | null,
  resolve: M = mSource,
): string {
  if (!usage) return resolve(msg`Context unavailable`);
  const used = formatContextWindowReadoutTokens(usage.usedTokens);
  if (usage.maxTokens == null || usage.usedPercentage === null) {
    return resolve(msg`Context ${{ used }} tokens`);
  }
  const percentage = usage.usedPercentage.toFixed(1).replace(/\.0$/, "");
  const max = formatContextWindowReadoutTokens(usage.maxTokens);
  return resolve(msg`Context ${{ used }}/${{ max }} · ${{ percentage }}%`);
}
