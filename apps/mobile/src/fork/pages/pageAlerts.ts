/**
 * Fork: subscribes this phone to the alerts of the user's own web apps (FORK.md "Outside pages").
 * The service answers every subscription it takes with a test alert, so one is sent only when it
 * is new or has changed.
 */
import type { ForkPage } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const PushSubscription = Schema.Struct({
  endpoint: Schema.String,
  p256dh: Schema.String,
  auth: Schema.String,
});
export type PushSubscription = typeof PushSubscription.Type;
const encodeSubscription = Schema.encodeEffect(Schema.fromJsonString(PushSubscription));

class AlertsDeviceError extends Schema.TaggedError<AlertsDeviceError>()("AlertsDeviceError", {
  cause: Schema.Defect(),
}) {}

const ask = <A>(answer: () => Promise<A>) =>
  Effect.tryPromise({ try: answer, catch: (cause) => new AlertsDeviceError({ cause }) });

export interface AlertsDevice {
  readonly mayNotify: () => Promise<boolean>;
  readonly subscribe: (
    pageId: string,
    publicKey: string,
    show: string,
  ) => Promise<PushSubscription>;
  /** Notes that stay on the phone for as long as the app is installed. */
  readonly read: (key: string) => string | null;
  readonly write: (key: string, value: string) => void;
}

const Offer = Schema.Struct({ publicKey: Schema.String });

/** `tried` holds the addresses this run of the app has asked: a failure waits for the next start. */
export const subscribeToPageAlerts = Effect.fn("pageAlerts.subscribe")(function* (
  pages: ReadonlyArray<ForkPage>,
  device: AlertsDevice,
  tried: Set<string>,
) {
  const offered = pages.flatMap(({ alerts, id, url }) => {
    if (alerts === undefined) return [];
    const { href, origin } = new URL(alerts.subscribe, url);
    return tried.has(href) ? [] : [{ href, id, origin, show: alerts.show }];
  });
  if (offered.length === 0 || !(yield* ask(device.mayNotify))) return;
  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
  for (const { href, id, origin, show } of offered) {
    if (tried.has(href)) continue;
    tried.add(href);
    yield* Effect.gen(function* () {
      const { publicKey } = yield* (
        client
          // Otherwise Android may answer from its own cache.
          .get(href, { headers: { "cache-control": "no-cache" } })
          .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Offer)))
      );
      const subscription = yield* ask(() => device.subscribe(id, publicKey, show)).pipe(
        Effect.flatMap(encodeSubscription),
      );
      if (device.read(`sent:${href}`) === subscription) return;
      yield* HttpClientRequest.post(href, { headers: { origin } }).pipe(
        HttpClientRequest.bodyText(subscription, "application/json"),
        client.execute,
      );
      device.write(`sent:${href}`, subscription);
    }).pipe(
      Effect.timeout("30 seconds"),
      Effect.catchCause((cause) => Effect.logDebug("page alerts: not subscribed", cause)),
    );
  }
});
