import { expect, it } from "vite-plus/test";

import { apkToInstall } from "./newApp";

it("asks for an install only when the newest app has another native part", () => {
  const latest = { runtimeVersion: "b", apk: "https://mac.example/mobile/android/b/Julia-2.apk" };
  expect(apkToInstall(latest, "b")).toBeNull();
  expect(apkToInstall(latest, "a")).toBe(latest.apk);
});
