/**
 * Fork: keeps this phone subscribed to the alerts of the user's own web apps (FORK.md "Outside
 * pages"). The service greets a subscription with a test alert, so the native side sends one only
 * when it is new, has changed, or the service no longer has it.
 */
import type { NetworkStatus } from "@t3tools/client-runtime/connection";
import type { ForkPage } from "@t3tools/contracts/forkPages";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

/** The service may forget a phone, so a kept subscription is checked again. */
const CHECK_AGAIN_MS = 5 * 60_000;
const RETRY_MS = 60_000;

class AlertsDeviceError extends Schema.TaggedError<AlertsDeviceError>()("AlertsDeviceError", {
  cause: Schema.Defect(),
}) {}

const ask = <A>(answer: () => Promise<A>) =>
  Effect.tryPromise({ try: answer, catch: (cause) => new AlertsDeviceError({ cause }) });

export interface AlertsDevice {
  /** This app's own link scheme. */
  readonly scheme: string;
  readonly mayNotify: () => Promise<boolean>;
  /** What a service answers at its address, never by way of another one. */
  readonly offer: (address: string) => Promise<string>;
  /**
   * Resolves once the service at `address` has this phone. `phones` are those it says it has;
   * `link` opens an alert, whose text goes at its end.
   */
  readonly subscribe: (
    address: string,
    publicKey: string,
    phones: ReadonlyArray<string> | null,
    link: string,
  ) => Promise<unknown>;
}

const Offer = Schema.fromJsonString(
  Schema.Struct({
    publicKey: Schema.String,
    /** Hashes of the endpoints it sends to; an older service does not say. */
    phones: Schema.optional(Schema.Array(Schema.String)),
  }),
);

const isFinal = (error: { readonly _tag: string; readonly cause?: unknown }) =>
  error._tag === "AlertsDeviceError" &&
  (error.cause as { readonly code?: unknown } | null)?.code === "ERR_PAGE_ALERTS_FINAL";

/** The check to run at the start, at each return to the front, and when the connection changes. */
export function makePageAlerts(device: AlertsDevice) {
  /** When each address may be asked again, and whether the last try failed. */
  const next = new Map<string, { readonly at: number; readonly failed: boolean }>();
  const oneAtATime = Semaphore.makeUnsafe(1);
  let wasOffline = false;

  const check = Effect.fn("pageAlerts.check")(function* (page: ForkPage) {
    if (page.alerts === undefined) return;
    const { href } = new URL(page.alerts.subscribe, page.url);
    if ((next.get(href)?.at ?? 0) > (yield* Clock.currentTimeMillis)) return;
    // The whole address: by the time of a tap the page's id may mean another origin.
    const place = `${new URL(page.alerts.show, page.url).href}#`;
    const link = `${device.scheme}://pages/${encodeURIComponent(page.id)}?at=${encodeURIComponent(place)}`;
    const wait = yield* ask(() => device.offer(href)).pipe(
      Effect.flatMap(Schema.decodeEffect(Offer)),
      Effect.flatMap(({ phones, publicKey }) =>
        ask(() => device.subscribe(href, publicKey, phones ?? null, link)),
      ),
      Effect.timeout("45 seconds"),
      Effect.as(CHECK_AGAIN_MS),
      Effect.catch((error) =>
        Effect.logDebug("page alerts: not subscribed", error).pipe(
          Effect.as(isFinal(error) ? Infinity : RETRY_MS),
        ),
      ),
    );
    next.set(href, {
      at: (yield* Clock.currentTimeMillis) + wait,
      failed: wait === RETRY_MS,
    });
  });

  return Effect.fn("pageAlerts.checkAll")(function* (
    pages: ReadonlyArray<ForkPage>,
    network: NetworkStatus,
  ) {
    const returned = network === "online" && wasOffline;
    if (network !== "unknown") wasOffline = network === "offline";
    if (network === "offline" || !pages.some(({ alerts }) => alerts !== undefined)) return;
    if (!(yield* ask(device.mayNotify))) return;
    yield* oneAtATime.withPermits(1)(
      Effect.gen(function* () {
        if (returned) {
          for (const [href, { failed }] of next) if (failed) next.delete(href);
        }
        yield* Effect.forEach(pages, check, { discard: true });
      }),
    );
  });
}
