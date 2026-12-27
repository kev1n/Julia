import { useAtomMount } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { foregroundReturnsAtom } from "../../state/threads";
import { type AlertsDevice, type PushSubscription, subscribeToPageAlerts } from "./pageAlerts";
import { pagesAtom } from "./pagesState";

interface NativePageAlerts extends Pick<AlertsDevice, "read" | "write"> {
  subscribe(pageId: string, publicKey: string, link: string): Promise<PushSubscription>;
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativePageAlerts>("ForkPageAlerts")
    : null;

function deviceOf(module: NativePageAlerts): AlertsDevice {
  const configured = Constants.expoConfig?.scheme;
  const scheme = (Array.isArray(configured) ? configured[0] : configured) ?? "t3code";
  return {
    read: (key) => module.read(key),
    write: (key, value) => module.write(key, value),
    subscribe: (pageId, publicKey, show) =>
      module.subscribe(
        pageId,
        publicKey,
        `${scheme}://pages/${encodeURIComponent(pageId)}?at=${encodeURIComponent(`${show}#`)}`,
      ),
    mayNotify: async () => {
      if ((await Notifications.getPermissionsAsync()).granted) return true;
      if (module.read("asked") !== null) return false;
      module.write("asked", "yes");
      return (await Notifications.requestPermissionsAsync()).granted;
    },
  };
}

const device = native && deviceOf(native);
const tried = new Set<string>();

const pageAlertsAtom = connectionAtomRuntime
  .atom((get) => {
    get(foregroundReturnsAtom);
    const { pages } = get(pagesAtom);
    if (device === null) return Effect.void;
    // Detached: Android's permission question alone counts as a return to the front, and a
    // subscription cut off between its delivery and the note of it would be sent twice.
    return subscribeToPageAlerts(pages, device, tried).pipe(Effect.ignore, Effect.forkDetach);
  })
  .pipe(Atom.withLabel("mobile-page-alerts"));

/** Fork: keeps this phone subscribed to the pages' alerts; draws nothing. */
export function PageAlertsSubscriber() {
  useAtomMount(pageAlertsAtom);
  return null;
}
