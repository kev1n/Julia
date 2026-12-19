import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { forkConfiguredT3Home, isForkDesktopExecutable } from "./profile.ts";

describe("fork desktop identity", () => {
  it.each([
    "/Applications/Julia.app/Contents/MacOS/Julia",
    "/Users/alice/Downloads/Julia.app/Contents/MacOS/Julia",
  ])("preserves the fork profile and keychain mode for %s", (path) => {
    expect(isForkDesktopExecutable(path)).toBe(true);
  });

  it.each([
    "/Applications/T3 Code (Nightly).app/Contents/MacOS/T3 Code",
    "/Applications/Julia (Dev).app/Contents/MacOS/Julia",
    "/Applications/Electron.app/Contents/MacOS/Electron",
    "/usr/local/bin/node",
  ])("does not change official or development profile identity for %s", (path) => {
    expect(isForkDesktopExecutable(path)).toBe(false);
  });

  it("ignores an inherited T3CODE_HOME only in the fork app", () => {
    const inherited = Option.some("/Users/alice/.t3");
    expect(forkConfiguredT3Home(inherited, true)).toEqual(Option.none());
    expect(forkConfiguredT3Home(inherited, false)).toEqual(inherited);
  });
});
