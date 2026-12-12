import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  type ServerConfig,
  type ServerSettings,
} from "@t3tools/contracts";

import {
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  toggleSettingsEnvironment,
  uniformMobileSetting,
} from "./scopedServerSettings.ts";

function makeConfig(overrides: Partial<ServerSettings> = {}): ServerConfig {
  return {
    settings: { ...DEFAULT_SERVER_SETTINGS, ...overrides },
    providers: [],
    environment: {
      environmentId: EnvironmentId.make("env-a"),
      label: "Mac",
      serverVersion: "1.0.0",
      platform: { os: "darwin", arch: "arm64" },
      capabilities: {},
    },
  } as unknown as ServerConfig;
}

describe("scopedServerSettings", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");
  const proj1 = ProjectId.make("proj-1");

  it("plans project-scoped overrides and clears them back to environment defaults", () => {
    const envs = [
      {
        environmentId: envA,
        label: "Studio",
        serverConfig: makeConfig({
          branchNamingMode: "static",
          branchNamePrefix: "t3/",
          projectSettingsOverrides: {
            [proj1]: { branchNamePrefix: "feat/" },
          },
        }),
      },
    ];
    const targets = resolveMobileSettingsTargets(envs, [{ environmentId: envA, id: proj1 }]);
    expect(targets).toHaveLength(1);
    expect(targets[0]?.settings.branchNamePrefix).toBe("feat/");
    expect(targets[0]?.sources.branchNamePrefix).toBe("project");

    const patchWrites = planMobileScopedSettingsPatch(targets, true, {
      branchNameInstructions: "Use ticket IDs",
    });
    expect(patchWrites).toEqual([
      {
        environmentId: envA,
        patch: {
          projectSettingsOverrides: {
            [proj1]: { branchNamePrefix: "feat/", branchNameInstructions: "Use ticket IDs" },
          },
        },
      },
    ]);

    const clearWrites = planMobileScopedSettingsClear(targets, ["branchNamePrefix"]);
    expect(clearWrites).toEqual([
      {
        environmentId: envA,
        patch: {
          projectSettingsOverrides: {
            [proj1]: null,
          },
        },
      },
    ]);
  });

  it("detects mixed settings across environments", () => {
    const envs = [
      {
        environmentId: envA,
        label: "Mac",
        serverConfig: makeConfig({
          enableAgentBrowserAccess: true,
          autoResumeLimitedThreads: true,
        }),
      },
      {
        environmentId: envB,
        label: "Linux",
        serverConfig: makeConfig({
          enableAgentBrowserAccess: true,
          autoResumeLimitedThreads: false,
        }),
      },
    ];
    const targets = resolveMobileSettingsTargets(envs, null);
    expect(uniformMobileSetting(targets, "enableAgentBrowserAccess")).toBe(true);
    expect(uniformMobileSetting(targets, "autoResumeLimitedThreads")).toBeNull();
  });

  it("toggles environment filter", () => {
    const available = [{ environmentId: envA }, { environmentId: envB }];
    const toggled = toggleSettingsEnvironment(null, available, envA);
    expect(toggled ? [...toggled] : null).toEqual([envB]);
    expect(toggleSettingsEnvironment(toggled, available, envA)).toBeNull();
  });
});
