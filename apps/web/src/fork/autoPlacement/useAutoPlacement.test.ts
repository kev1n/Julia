import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { isAutoCandidate } from "./useAutoPlacement";

const instanceId = ProviderInstanceId.make("claudeAgent");
const projectId = ProjectId.make("project-1");

const provider = (overrides: Partial<Record<string, unknown>> = {}) =>
  ({
    instanceId,
    driver: "claudeAgent",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    availability: "available",
    ...overrides,
  }) as unknown as ServerProvider;

const candidate = (input: Partial<Parameters<typeof isAutoCandidate>[0]>) =>
  isAutoCandidate({
    environmentId: "studio-b",
    connected: true,
    serverConfig: { settings: DEFAULT_SERVER_SETTINGS },
    providers: [provider()],
    projectId,
    kind: "mac-mini",
    driver: "claudeAgent",
    ...input,
  });

describe("isAutoCandidate", () => {
  // Provider statuses no longer ride on the server config, so a machine whose
  // provider list has not arrived cannot take an Auto thread yet.
  it("needs a usable provider of the driver in the machine's own provider list", () => {
    expect(candidate({})).toBe(true);
    expect(candidate({ providers: undefined })).toBe(false);
    expect(candidate({ providers: [provider({ driver: "codex" })] })).toBe(false);
    expect(candidate({ providers: [provider({ auth: { status: "unauthenticated" } })] })).toBe(
      false,
    );
    expect(candidate({ connected: false })).toBe(false);
  });

  // A draft keeps its instance when Auto moves it, so another account there does not help.
  it("needs the selected provider instance on the machine", () => {
    expect(candidate({ instanceId })).toBe(true);
    expect(candidate({ instanceId: ProviderInstanceId.make("claude_other") })).toBe(false);
  });

  it("reads the machine's own Auto weight from its server settings", () => {
    const manualOnly = { ...DEFAULT_SERVER_SETTINGS, autoWeight: 0 };
    expect(candidate({ serverConfig: { settings: manualOnly } })).toBe(false);
    expect(candidate({ kind: "laptop" })).toBe(false);
    const laptopOn = { ...DEFAULT_SERVER_SETTINGS, autoWeight: 50 };
    expect(candidate({ kind: "laptop", serverConfig: { settings: laptopOn } })).toBe(true);
  });

  it("leaves out a machine whose provider is switched off for the destination project", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(candidate({ serverConfig: { settings } })).toBe(false);
    expect(candidate({ serverConfig: { settings }, projectId: ProjectId.make("project-2") })).toBe(
      true,
    );
  });
});
