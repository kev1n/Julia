import { useAtomValue } from "@effect/atom-react";
import {
  createTicketServiceAtoms,
  resolveTicketLink,
  type TicketService,
} from "@t3tools/client-runtime/ticket-links";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { IssueRef } from "@t3tools/contracts/issue";
import * as Atom from "effect/reactivity/Atom";

import { issueTrackerEnvironment } from "../../state/issueTrackers";
import { environmentSummaries } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";

const ticketServiceAtom = createTicketServiceAtoms({
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  projectsAtom: environmentProjects.projectsAtom,
  mentions: issueTrackerEnvironment.mentions,
});
const NONE = Atom.make<TicketService | null>(null);

/**
 * Fork: the tickets a text on this machine means, read where the service is connected (FORK.md
 * "Tickets"). Only a text that may name one asks.
 */
export const useTicketService = (environmentId: EnvironmentId | null, asks: boolean) =>
  useAtomValue(asks ? ticketServiceAtom(environmentId) : NONE);

/** Where a link to a ticket is read, or null for any other link. */
export function ticketTarget(
  url: string,
  service: TicketService | null,
  projects: ReadonlyArray<EnvironmentProject>,
): { readonly environmentId: EnvironmentId; readonly input: IssueRef } | null {
  if (service === null) return null;
  const { environmentId, trackers } = service;
  const target = resolveTicketLink({
    url,
    projects: projects.filter((project) => project.environmentId === environmentId),
    trackers,
    preferredProjectId: undefined,
  });
  return target && { environmentId, input: target.ref };
}
