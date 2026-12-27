/**
 * Fork: for whom a tracker is called (FORK.md "Tickets"). The user's own screens say so; whatever
 * says nothing counts as an agent nobody knows, so a forgotten path is refused what is private
 * instead of being served it as the user.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export type IssueCaller = "user" | { readonly agent: string; readonly thread: string };

export const UNKNOWN_AGENT: IssueCaller = { agent: "unknown", thread: "unknown" };

export const IssueTrackerCaller = Context.Reference<IssueCaller>(
  "@t3tools/source-control-core/server/IssueTrackerCaller",
  { defaultValue: () => UNKNOWN_AGENT },
);

const isEffect = (value: unknown): value is Effect.Effect<unknown> => Effect.isEffect(value);

/** The service with every call made for one caller, so no call site can forget to name it. */
export function calledFor<S extends object>(service: S, caller: Effect.Effect<IssueCaller>): S {
  const as = (value: unknown) =>
    isEffect(value) ? Effect.provideServiceEffect(value, IssueTrackerCaller, caller) : value;
  return Object.fromEntries(
    Object.entries(service).map(([name, member]) => [
      name,
      typeof member === "function" && !isEffect(member)
        ? (...input: ReadonlyArray<unknown>) => as(member(...input))
        : as(member),
    ]),
  ) as S;
}
