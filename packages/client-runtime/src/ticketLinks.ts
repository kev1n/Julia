/**
 * Fork: what a client knows of the user's own ticket service (FORK.md "Tickets"): the names its
 * tickets go by, and how a mention of one resolves. A ticket belongs to the service, so any project
 * on the machine that is connected to it can read it, bound or not.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { IssueRef, IssueTrackerConnectionList } from "@t3tools/contracts/issue";
import {
  bareTicketKeys,
  mayBeTicketUrl,
  mayNameTicket,
  TICKETS_HOST,
  TICKETS_KIND,
  ticketKeyOfText,
  ticketKeyOfUrl,
  ticketMentions,
  ticketUrl,
  type TicketNames,
} from "@t3tools/issue-tracker-tickets/shared/ticketLinks";

import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

export { mayBeTicketUrl, mayNameTicket };

export interface Tickets extends TicketNames {
  readonly scope: string;
}

// One object per set of names, so what is drawn with them outlasts each new reading.
const known = new Map<string, Tickets>();

/** The ticket service a machine is connected to, or null while it is not or does not answer. */
export function connectedTickets(trackers: IssueTrackerConnectionList | undefined): Tickets | null {
  const connection = trackers?.trackers.find(({ tracker }) => tracker === TICKETS_KIND);
  const address = connection?.fields?.["address"];
  const scope = connection?.scopes[0]?.key;
  if (!connection?.account || !connection.mentions || !address || !scope) return null;
  const tickets = { address, scope, ...connection.mentions };
  const key = JSON.stringify(tickets);
  const same = known.get(key);
  if (same) return same;
  known.set(key, tickets);
  return tickets;
}

/** Whether an issue has a page of its own on the web. A ticket's address is only its identity. */
export const hasWebPage = (tracker: string): boolean => tracker !== TICKETS_KIND;

export interface TicketLink {
  readonly index: number;
  readonly text: string;
  readonly url: string;
}

const linked =
  (tickets: Tickets) =>
  ({ index, text, key }: { index: number; text: string; key: string }): TicketLink => ({
    index,
    text,
    url: ticketUrl(tickets.address, key),
  });

/** The bare keys in prose whose links a Markdown parser finds. */
export const ticketLinksInProse = (text: string, tickets: Tickets) =>
  bareTicketKeys(text, tickets).map(linked(tickets));

/** Every mention in plain text, links included. */
export const ticketLinksInText = (text: string, tickets: Tickets) =>
  ticketMentions(text, tickets).map(linked(tickets));

/** Where inline code leads that is a key and nothing else. */
export function ticketUrlOfCode(code: string, tickets: Tickets): string | null {
  const key = ticketKeyOfText(code, tickets);
  return key === null ? null : ticketUrl(tickets.address, key);
}

export function resolveTicketLink<Project extends { readonly id: string }>(input: {
  readonly url: string;
  readonly projects: ReadonlyArray<Project>;
  readonly trackers: IssueTrackerConnectionList | undefined;
  readonly preferredProjectId: string | undefined;
}): { readonly project: Project; readonly ref: IssueRef; readonly url: string } | null {
  const { projects, trackers } = input;
  const tickets = connectedTickets(trackers);
  const key = tickets && ticketKeyOfUrl(input.url, tickets);
  if (!tickets || !key) return null;
  const bindings: Readonly<Record<string, { readonly tracker: string } | undefined>> =
    trackers?.bindings ?? {};
  const project =
    projects.find(({ id }) => id === input.preferredProjectId) ??
    projects.find(({ id }) => bindings[id]?.tracker === TICKETS_KIND) ??
    projects[0];
  if (project === undefined) return null;
  return {
    project,
    ref: {
      projectId: project.id as IssueRef["projectId"],
      tracker: TICKETS_KIND,
      host: TICKETS_HOST,
      scope: tickets.scope,
      key,
    },
    url: ticketUrl(tickets.address, key),
  };
}

/** A machine that reads tickets, for a text on any machine. */
export interface TicketService {
  readonly environmentId: EnvironmentId;
  readonly trackers: IssueTrackerConnectionList;
  readonly tickets: Tickets;
}

/**
 * The machines to ask, the one a text is on first. A machine without a project cannot read an issue
 * for anybody, and one that is away would never answer.
 */
export function ticketMachines(
  preferred: EnvironmentId | null,
  connected: ReadonlyArray<EnvironmentId>,
  projects: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
): ReadonlyArray<EnvironmentId> {
  const able = connected.filter((id) => projects.some((project) => project.environmentId === id));
  return [...able.filter((id) => id === preferred), ...able.filter((id) => id !== preferred)];
}

/** The ticket service nearest to a machine; every machine is connected to the same one. */
export function createTicketServiceAtoms<E>(input: {
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly projectsAtom: Atom.Atom<
    ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: string }>
  >;
  readonly mentions: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, never>;
  }) => Atom.Atom<AsyncResult.AsyncResult<IssueTrackerConnectionList, E>>;
}) {
  return Atom.family((preferred: EnvironmentId | null) =>
    Atom.make((get): TicketService | null => {
      const machines = ticketMachines(
        preferred,
        get(input.connectedEnvironmentIdsAtom),
        get(input.projectsAtom),
      );
      for (const environmentId of machines) {
        const read = get(input.mentions({ environmentId, input: {} }));
        const trackers = AsyncResult.getOrElse(read, () => undefined);
        // The next machine is asked only once this one has said that it has no service.
        if (trackers === undefined && read._tag !== "Failure") return null;
        const tickets = connectedTickets(trackers);
        if (trackers === undefined || tickets === null) continue;
        const before = Option.getOrNull(get.self<TicketService | null>());
        return before?.environmentId === environmentId &&
          before.tickets === tickets &&
          before.trackers === trackers
          ? before
          : { environmentId, trackers, tickets };
      }
      return null;
    }).pipe(Atom.withLabel("ticket-service")),
  );
}
