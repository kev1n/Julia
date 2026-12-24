import { TelemetryLockedError, type ServerTelemetryStatus } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as AnalyticsService from "../telemetry/AnalyticsService.ts";

const status: ServerTelemetryStatus = {
  effectiveTier: "off",
  configuredTier: "off",
  lockedBy: "environment",
  lockDetail: "this build",
};

/** Fork: product events are dropped where they are recorded, so none reach T3 Code's ingest. */
export const layer = Layer.succeed(
  AnalyticsService.AnalyticsService,
  AnalyticsService.AnalyticsService.of({
    status: Effect.succeed(status),
    statusChanges: Stream.make(status),
    record: Effect.fn("noAnalytics.record")(() => Effect.succeed(false)),
    recordError: Effect.fn("noAnalytics.recordError")(() => Effect.succeed(false)),
    setTier: Effect.fn("noAnalytics.setTier")(() =>
      Effect.fail(
        new TelemetryLockedError({
          lockedBy: "environment",
          lockDetail: "this build",
          effectiveTier: "off",
        }),
      ),
    ),
    flush: Effect.void,
    recordOwners: Effect.fn("noAnalytics.recordOwners")(() => Effect.void),
    watchOwners: Effect.fn("noAnalytics.watchOwners")(() => Effect.void),
  }),
);
