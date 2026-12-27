/**
 * Fork: what a client knows of the user's own ticket service (FORK.md "Tickets"): the names its
 * tickets go by, and how a mention of one resolves. A ticket belongs to the service, so any project
 * on the machine that is connected to it can read it, bound or not.
 */
import type { IssueRef, IssueTrackerConnectionList } from "@t3tools/contracts";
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
