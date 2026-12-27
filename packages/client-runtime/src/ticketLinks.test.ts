import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind, type IssueTrackerConnectionList } from "@t3tools/contracts/issue";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { createTicketServiceAtoms } from "./ticketLinks.ts";

const [laptop, studio, away] = ["laptop", "studio", "away"].map((id) => EnvironmentId.make(id)) as [
  EnvironmentId,
  EnvironmentId,
  EnvironmentId,
];

const list = (account: string | null): IssueTrackerConnectionList => ({
  trackers: [
    {
      tracker: IssueTrackerKind.make("tickets"),
      displayName: "Tickets",
      host: "tickets",
      scopeNoun: "desk",
      credential: { label: "API token", helpUrl: null },
      connected: account !== null,
      account,
      detail: null,
      scopes: account === null ? [] : [{ key: "DESK", name: "Desk" }],
      ...(account === null
        ? {}
        : {
            mentions: { prefixes: ["ABC"], linkPrefixes: [] },
            fields: { address: "http://desk.test" },
          }),
    },
  ],
  bindings: {},
});

it("reads tickets on the text's own machine, else on one that has the service", () => {
  const registry = AtomRegistry.make();
  const connected = Atom.make<ReadonlyArray<EnvironmentId>>([studio, laptop]);
  const answers = {
    [laptop]: Atom.make<AsyncResult.AsyncResult<IssueTrackerConnectionList>>(AsyncResult.initial()),
    [studio]: Atom.make<AsyncResult.AsyncResult<IssueTrackerConnectionList>>(
      AsyncResult.success(list("ada")),
    ),
    [away]: Atom.make<AsyncResult.AsyncResult<IssueTrackerConnectionList>>(AsyncResult.initial()),
  };
  const serviceAtom = createTicketServiceAtoms({
    connectedEnvironmentIdsAtom: connected,
    projectsAtom: Atom.make(
      [laptop, studio, away].map((environmentId) => ({ environmentId, id: "p" })),
    ),
    mentions: ({ environmentId }) => answers[environmentId]!,
  });
  const machineFor = (environmentId: EnvironmentId | null) =>
    registry.get(serviceAtom(environmentId))?.environmentId ?? null;

  // The laptop has not said yet whether it has the service.
  expect(machineFor(laptop)).toBeNull();
  registry.set(answers[laptop]!, AsyncResult.success(list(null)));
  expect(machineFor(laptop)).toBe(studio);
  registry.set(answers[laptop]!, AsyncResult.success(list("ada")));
  expect(machineFor(laptop)).toBe(laptop);
  // One that is away would never answer, and is not waited for.
  expect(machineFor(away)).toBe(studio);
  registry.set(connected, [laptop]);
  expect(machineFor(away)).toBe(laptop);
  registry.set(answers[laptop]!, AsyncResult.success(list(null)));
  expect(machineFor(laptop)).toBeNull();
});
