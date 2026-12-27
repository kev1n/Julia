/** Fork: which machine reads the user's tickets (FORK.md "Tickets"). */
import { RegistryContext } from "@effect/atom-react";
import {
  createTicketServiceAtoms,
  mayBeTicketUrl,
  resolveTicketLink,
  ticketMachines,
} from "@t3tools/client-runtime/ticket-links";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { StackActions, useNavigation } from "@react-navigation/native";
import { use } from "react";

import { issueTrackerEnvironment } from "../../state/issueTrackers";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";

const { projectsAtom } = environmentProjects;

export const ticketServiceAtom = createTicketServiceAtoms({
  connectedEnvironmentIdsAtom,
  projectsAtom,
  mentions: issueTrackerEnvironment.mentions,
});

/** Finds what a link to a ticket names, on the machine it was read on or else on another. */
function useFindTicket() {
  const registry = use(RegistryContext);
  const read = useAtomQueryRunner(issueTrackerEnvironment.mentions, {
    reportFailure: false,
    reportDefect: false,
  });
  return async (
    url: string,
    from: { readonly environmentId: string | null; readonly projectId: string | undefined },
  ) => {
    if (!mayBeTicketUrl(url)) return null;
    const projects = registry.get(projectsAtom);
    const machines = ticketMachines(
      from.environmentId as EnvironmentId | null,
      registry.get(connectedEnvironmentIdsAtom),
      projects,
    );
    for (const environmentId of machines) {
      const trackers = await read({ environmentId, input: {} });
      if (trackers._tag !== "Success") continue;
      const found = resolveTicketLink({
        url,
        projects: projects.filter((project) => project.environmentId === environmentId),
        trackers: trackers.value,
        preferredProjectId: from.projectId,
      });
      if (found) return { environmentId, ref: found.ref, url: found.url };
    }
    return null;
  };
}

/** Opens a link to a ticket on the issue screen, and says whether it was one. */
export function useOpenTicket(options?: { readonly replace?: boolean | undefined }) {
  const navigation = useNavigation();
  const findTicket = useFindTicket();
  const replace = options?.replace;
  return async (
    url: string,
    from: Parameters<typeof findTicket>[1],
    /** False once something else was pressed, which then has the screen. */
    isWanted: () => boolean = () => true,
  ) => {
    const ticket = await findTicket(url, from);
    if (ticket === null) return false;
    if (!isWanted()) return true;
    const { projectId, tracker, host, scope, key } = ticket.ref;
    const params = {
      environmentId: ticket.environmentId,
      projectId,
      tracker,
      ...(host === undefined ? {} : { host }),
      scope,
      issueKey: key,
      url: ticket.url,
    };
    if (replace) navigation.dispatch(StackActions.replace("Issue", params));
    else navigation.dispatch(StackActions.push("Issue", params));
    return true;
  };
}
