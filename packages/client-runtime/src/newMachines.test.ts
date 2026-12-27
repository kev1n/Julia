import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { createNewMachineConnector } from "./newMachines.ts";

const [mini, pc, fresh] = ["mini", "pc", "fresh"].map((id) => EnvironmentId.make(id)) as [
  EnvironmentId,
  EnvironmentId,
  EnvironmentId,
];

/** An app with `mini` and `pc`, both connected, whose machines all link to each other. */
function app(links: EnvironmentId[]) {
  const saved = new Set([mini, pc]);
  const removed = new Set<EnvironmentId>();
  const state = { links, reachable: true, whileProbing: () => {} };
  const tries: string[] = [];
  const connector = createNewMachineConnector({
    connected: () => [...saved],
    linkedTo: async (via) =>
      state.links
        .filter((environmentId) => environmentId !== via)
        .map((environmentId) => ({ environmentId, label: environmentId })),
    isNew: async (id) => !saved.has(id) && !removed.has(id),
    connect: async (via, { environmentId }, isWanted) => {
      tries.push(`${environmentId} via ${via}`);
      if (!state.reachable) return "unreachable";
      state.whileProbing();
      if (!(await isWanted())) return "refused";
      saved.add(environmentId);
      return "connected";
    },
  });
  return { connector, saved, removed, state, tries };
}

it("adds a machine linked while the app was away, once, and not again after its removal", async () => {
  const { connector, saved, removed, state, tries } = app([mini, pc]);
  await connector.update();
  expect(tries).toEqual([]);

  state.links = [mini, pc, fresh];
  await connector.visit();
  expect(tries).toEqual(["fresh via mini"]);
  expect(saved.has(fresh)).toBe(true);

  saved.delete(fresh);
  removed.add(fresh);
  await connector.visit();
  expect(tries).toEqual(["fresh via mini"]);
});

it("does not pair a machine the user removed while a way to it was being found", async () => {
  const { connector, saved, removed, state } = app([mini, pc, fresh]);
  state.whileProbing = () => removed.add(fresh);
  await connector.update();
  expect(saved.has(fresh)).toBe(false);
});

it("tries a machine that is off once a visit", async () => {
  const { connector, saved, state, tries } = app([mini, pc, fresh]);
  state.reachable = false;
  await connector.update();
  expect(tries).toEqual(["fresh via mini"]);
  state.reachable = true;
  await connector.visit();
  expect(saved.has(fresh)).toBe(true);
});
