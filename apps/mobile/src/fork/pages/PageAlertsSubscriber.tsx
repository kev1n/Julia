import { useAtomMount } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { foregroundReturnsAtom } from "../../state/threads";
import { type AlertsDevice, makePageAlerts } from "./pageAlerts";
import { pagesAtom } from "./pagesState";

interface NativePageAlerts extends Pick<AlertsDevice, "offer" | "subscribe"> {
  /** Notes that stay on the phone for as long as the app is installed. */
  read(key: string): string | null;
  write(key: string, value: string): void;
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativePageAlerts>("ForkPageAlerts")
    : null;

function deviceOf(module: NativePageAlerts): AlertsDevice {
  const configured = Constants.expoConfig?.scheme;
  return {
    scheme: (Array.isArray(configured) ? configured[0] : configured) ?? "t3code",
    offer: (address) => module.offer(address),
    subscribe: (...args) => module.subscribe(...args),
    mayNotify: async () => {
      if ((await Notifications.getPermissionsAsync()).granted) return true;
      if (module.read("asked") !== null) return false;
      module.write("asked", "yes");
      return (await Notifications.requestPermissionsAsync()).granted;
    },
  };
}

const checkPageAlerts = native && makePageAlerts(deviceOf(native));

const pageAlertsAtom = connectionAtomRuntime
  .atom((get) => {
    get(foregroundReturnsAtom);
    const { pages } = get(pagesAtom);
    const network = get(environmentCatalog.networkStatusValueAtom);
    if (checkPageAlerts === null) return Effect.void;
    // Detached: Android's permission question alone counts as a return to the front, and a
    // subscription cut off between its delivery and the note of it would be sent twice.
    return checkPageAlerts(pages, network).pipe(Effect.ignore, Effect.forkDetach);
  })
  .pipe(Atom.withLabel("mobile-page-alerts"));

/** Fork: keeps this phone subscribed to the pages' alerts; draws nothing. */
export function PageAlertsSubscriber() {
  useAtomMount(pageAlertsAtom);
  return null;
}
