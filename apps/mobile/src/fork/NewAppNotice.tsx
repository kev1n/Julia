/**
 * Fork: the thread list's notice that a new version of Julia must be installed by hand. Checked
 * when the app starts and when it comes to the front; an unreachable server shows no notice.
 */
import { useAtom, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Atom from "effect/reactivity/Atom";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { T, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { Button } from "../components/ui/Button";
import { connectionAtomRuntime } from "../connection/runtime";
import { tryOpenExternalUrl } from "../lib/openExternalUrl";
import { foregroundReturnsAtom } from "../state/threads";
import { apkToInstall, LatestApp } from "./newApp";

const apkToInstallAtom = connectionAtomRuntime
  .atom((get) => {
    get(foregroundReturnsAtom);
    const updatesUrl = Constants.expoConfig?.updates?.url;
    // Only the fork build has its updates from the artifacts server, where the file lies beside them.
    if (!updatesUrl?.endsWith("/mobile/manifest")) return Effect.succeed(null);
    return HttpClient.get(updatesUrl.replace(/manifest$/, "latest.json"), {
      // Otherwise Android answers from its own cache, for days once the file is old.
      headers: { "cache-control": "no-cache" },
    }).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(LatestApp)),
      Effect.map((latest) => apkToInstall(latest, Updates.runtimeVersion)),
    );
  })
  .pipe(Atom.keepAlive, Atom.withLabel("mobile-apk-to-install"));
const dismissedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-new-app-notice-dismissed"),
);

export function NewAppNotice() {
  const gt = useGT();
  const result = useAtomValue(apkToInstallAtom);
  const [dismissed, setDismissed] = useAtom(dismissedAtom);
  const apk = result._tag === "Success" ? result.value : null;
  if (apk === null || dismissed) return null;
  return (
    <View className="bg-header px-4 pb-3">
      <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-3">
        <Text accessibilityLiveRegion="polite" className="min-w-0 flex-1 text-sm text-foreground">
          <T>A new version of Julia is ready.</T>
        </Text>
        <Button
          label={gt`Install`}
          tone="primary"
          size="compact"
          onPress={() => void tryOpenExternalUrl(apk)}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Dismiss message`}
          onPress={() => setDismissed(true)}
          hitSlop={10}
          className="min-h-6 min-w-6 items-center justify-center active:opacity-60"
        >
          <SymbolView name="xmark" size={14} tintColorClassName="accent-icon-muted" />
        </Pressable>
      </View>
    </View>
  );
}
