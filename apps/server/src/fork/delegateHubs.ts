/** The usage hubs whose readings can release delegated starts held after a usage limit. */
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import { instanceHubs } from "@t3tools/shared/usageLimits";

/** How often a hub is read while a delegate waits: upstream's own pace for background reads. */
export const HELD_HUB_READ_INTERVAL = "5 minutes";

/**
 * The hubs that serve an instance's turns: the one its settings link (a proxy on this machine
 * forwards to a hub at another address), else those at its endpoint. `reported` is the provider
 * list with links applied (`withLinkedUsage`).
 */
export function turnHubs(
  provider: ServerProvider,
  reported: ReadonlyArray<ServerProvider>,
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
): ReadonlyArray<UsageLimitSourceSnapshot> {
  const linked = reported.find((candidate) => candidate.instanceId === provider.instanceId)
    ?.usageLimits?.pool?.sourceId;
  return linked
    ? sources.filter((source) => source.id === linked)
    : instanceHubs(provider, sources);
}
