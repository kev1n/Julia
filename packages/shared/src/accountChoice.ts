/**
 * Fork: which account takes over at a usage limit (`chooseAutoAccount`). Skip accounts under
 * 5% in any window, then most left in the tightest window, then most session, then most weekly
 * left. Accounts without usage rank after; ties keep the caller's order. An instance linked to
 * a usage limit source (`withLinkedUsage`) stands as the best of that source's accounts.
 */
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import { type UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";

/** Percent left in a window. A window whose reset time has passed is full again. */
function windowRemainingPercent(window: ServerProviderUsageWindow, now: number): number {
  const resetsAt = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
  if (Number.isFinite(resetsAt) && resetsAt <= now) return 100;
  return Math.max(0, Math.min(100, 100 - window.usedPercent));
}

/** A window with less than this percent left counts as used up: too little for a turn. */
const LIMITED_BELOW_PERCENT = 5;

interface AccountStanding {
  /** Percent left in the session window; null when the account reports none. */
  readonly sessionLeft: number | null;
  /** Percent left in the tightest weekly window; null when the account reports none. */
  readonly weeklyLeft: number | null;
  /** Percent left in the account's tightest window of any kind; null when it reports none. */
  readonly tightestLeft: number | null;
  /** Some reported window has under `LIMITED_BELOW_PERCENT` left. */
  readonly limited: boolean;
}

const UNKNOWN_STANDING: AccountStanding = {
  sessionLeft: null,
  weeklyLeft: null,
  tightestLeft: null,
  limited: false,
};

const PLAN_WINDOWS = new Set(["five_hour", "seven_day", "primary", "secondary"]);
/** Spending beyond the plan: no limit for an account that has its plan windows (`usageLimits.ts`). */
const EXTRA_SPENDING = new Set(["monthly_spend", "individual"]);

/** The windows that count for a model: the account-wide ones and those of its own family. */
function windowsForModel(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  model: string | undefined,
): ReadonlyArray<ServerProviderUsageWindow> {
  const hasPlan = windows.some(({ id }) => PLAN_WINDOWS.has(id));
  return windows.filter((window) => {
    if (hasPlan && EXTRA_SPENDING.has(window.id)) return false;
    if (model === undefined) return true;
    // Older Claude snapshots predate modelScope. Never count their scoped
    // weekly bucket as a global quota while those snapshots are being refreshed.
    const scope =
      window.modelScope ??
      (window.id.startsWith("seven_day_")
        ? `claude-${window.id.slice(10).replaceAll("_", "-")}`
        : undefined);
    return scope === undefined || model === scope || model.startsWith(`${scope}-`);
  });
}

export function accountStanding(
  limits: ServerProviderUsageLimits | undefined,
  now: number,
  model?: string,
): AccountStanding {
  if (limits?.pool) return poolStanding(limits, limits.pool.accounts, now, model);
  const windows = windowsForModel(limits?.windows ?? [], model);
  const session = windows.find((window) => window.kind === "session");
  const tightest = (kind?: ServerProviderUsageWindow["kind"]) => {
    const left = windows
      .filter((window) => kind === undefined || window.kind === kind)
      .map((window) => windowRemainingPercent(window, now));
    return left.length > 0 ? Math.min(...left) : null;
  };
  const tightestLeft = tightest();
  return {
    sessionLeft: session ? windowRemainingPercent(session, now) : null,
    weeklyLeft: tightest("weekly"),
    tightestLeft,
    limited: tightestLeft !== null && tightestLeft < LIMITED_BELOW_PERCENT,
  };
}

type PoolAccounts = NonNullable<ServerProviderUsageLimits["pool"]>["accounts"];

/**
 * A linked instance stands as the source's best complete account (never a sum, average or
 * per-window maximum: accounts at 90/10 and 10/90 each have 10% left). An unreadable source is
 * unknown; a readable source with no account for the driver, or only used-up ones, is limited.
 */
function poolStanding(
  limits: ServerProviderUsageLimits,
  accounts: PoolAccounts,
  now: number,
  model: string | undefined,
): AccountStanding {
  if (limits.unavailable) return UNKNOWN_STANDING;
  const first = accounts[0];
  if (first === undefined) return { ...UNKNOWN_STANDING, limited: true };
  const limitsOf = (account: typeof first) => ({
    ...account,
    checkedAt: account.checkedAt ?? limits.checkedAt,
  });
  const best = chooseAutoAccount(accounts, limitsOf, now, model);
  return best ? best.standing : accountStanding(limitsOf(first), now, model);
}

/**
 * Once every account behind a linked instance is used up, the window whose reset brings the first
 * one back. An account is back when the last of its used-up windows resets.
 */
export function usedUpPoolWindow(
  accounts: PoolAccounts,
  now: number,
  model: string | undefined,
): ServerProviderUsageWindow | undefined {
  const resetTime = (window: ServerProviderUsageWindow) =>
    window.resetsAt === undefined ? Infinity : Date.parse(window.resetsAt);
  const blocking = accounts.map(
    ({ windows }) =>
      windowsForModel(windows, model)
        .filter((window) => windowRemainingPercent(window, now) < LIMITED_BELOW_PERCENT)
        .sort((left, right) => resetTime(right) - resetTime(left))[0],
  );
  if (!blocking.every((window) => window !== undefined)) return undefined;
  return blocking.sort((left, right) => resetTime(left) - resetTime(right))[0];
}

/**
 * Replaces the usage of every instance linked to a usage limit source with that source's
 * accounts for its driver. A linked instance never keeps its own login's usage: a source that
 * is missing, disabled or failed to read leaves it unknown.
 */
export function withLinkedUsage(
  providers: ReadonlyArray<ServerProvider>,
  instances: Readonly<
    Record<string, { readonly usageLimitSourceId?: UsageLimitSourceId | undefined }>
  >,
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
): ReadonlyArray<ServerProvider> {
  if (!providers.some((provider) => instances[provider.instanceId]?.usageLimitSourceId)) {
    return providers;
  }
  return providers.map((provider) => {
    const sourceId = instances[provider.instanceId]?.usageLimitSourceId;
    if (!sourceId) return provider;
    const source = sources.find((candidate) => candidate.id === sourceId);
    const error = source
      ? source.error
      : "The linked usage limit source is missing, disabled or not read yet.";
    const usageLimits: ServerProviderUsageLimits = {
      checkedAt: source?.checkedAt ?? provider.checkedAt,
      windows: [],
      ...(error ? { unavailable: { reason: "probeFailed" as const, message: error } } : {}),
      pool: {
        sourceId,
        accounts: error
          ? []
          : (source?.accounts ?? [])
              .filter((account) => account.driver === provider.driver)
              .map(({ id, usageLimits }) => ({
                id,
                checkedAt: usageLimits.checkedAt,
                windows: usageLimits.windows,
              })),
      },
    };
    return { ...provider, usageLimits };
  });
}

/** Descending, with unknown (null) after every known value. */
function compareLeft(left: number | null, right: number | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
}

interface AccountChoice<T> {
  readonly account: T;
  readonly standing: AccountStanding;
}

/** The account to use right now, or null when every account is limited (or there are none). */
export function chooseAutoAccount<T>(
  accounts: ReadonlyArray<T>,
  limitsOf: (account: T) => ServerProviderUsageLimits | undefined,
  now: number,
  model?: string,
): AccountChoice<T> | null {
  const ranked = accounts
    .map((account, index) => ({
      account,
      index,
      standing: accountStanding(limitsOf(account), now, model),
    }))
    .filter((entry) => !entry.standing.limited)
    .sort(
      (left, right) =>
        compareLeft(left.standing.tightestLeft, right.standing.tightestLeft) ||
        compareLeft(left.standing.sessionLeft, right.standing.sessionLeft) ||
        compareLeft(left.standing.weeklyLeft, right.standing.weeklyLeft) ||
        left.index - right.index,
    );
  const best = ranked[0];
  return best ? { account: best.account, standing: best.standing } : null;
}

/** One machine's usable instances of a driver, in the server's order. */
export function usableInstances(
  providers: ReadonlyArray<ServerProvider>,
  driver: string,
): ReadonlyArray<ServerProvider> {
  return providers.filter(
    (provider) =>
      provider.driver === driver &&
      provider.enabled &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      isProviderAvailable(provider),
  );
}

/** The instance of `driver` to use on one machine right now. */
export function chooseAutoInstance(
  providers: ReadonlyArray<ServerProvider>,
  driver: string,
  now: number,
  model?: string,
): AccountChoice<ServerProvider> | null {
  return chooseAutoAccount(
    usableInstances(providers, driver),
    (provider) => provider.usageLimits,
    now,
    model,
  );
}

/** A replacement must explicitly advertise the same model and selected options. */
export function providerSupportsSelection(
  provider: ServerProvider,
  selection: ModelSelection,
): boolean {
  const model = provider.models.find((model) => model.slug === selection.model);
  if (!model) return false;
  const seen = new Set<string>();
  return (selection.options ?? []).every((option) => {
    if (seen.has(option.id)) return false;
    seen.add(option.id);
    const descriptor = model.capabilities?.optionDescriptors?.find((item) => item.id === option.id);
    return descriptor?.type === "boolean"
      ? typeof option.value === "boolean"
      : descriptor?.type === "select" &&
          descriptor.options.some((item) => item.id === option.value);
  });
}
