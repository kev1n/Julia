/**
 * Fork: updates over the air reach only an app with the same native part (its runtime version).
 * `latest.json`, written by `fork/scripts/build-mobile.sh publish`, names the newest app.
 */
import * as Schema from "effect/Schema";

export const LatestApp = Schema.Struct({ runtimeVersion: Schema.String, apk: Schema.String });

/** The address of the app to install by hand, or null while updates still reach this one. */
export function apkToInstall(
  latest: typeof LatestApp.Type,
  runtimeVersion: string | null,
): string | null {
  return latest.runtimeVersion === runtimeVersion ? null : latest.apk;
}
