/** Fork: the user's own tickets where a text names them (FORK.md "Tickets"). */
import { useAtomValue } from "@effect/atom-react";
import { NavigationRouteContext } from "@react-navigation/native";
import {
  mayNameTicket,
  ticketLinksInProse,
  ticketLinksInText,
  ticketUrlOfCode,
  type Tickets,
  type TicketService,
} from "@t3tools/client-runtime/ticket-links";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { createContext, Fragment, use, useMemo } from "react";
import { Text } from "react-native";

import { nativePullRequestMarkdown } from "../../features/pull-requests/pullRequestAutolinks";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useProjects } from "../../state/entities";
import { ticketServiceAtom } from "./ticketService";

export interface TicketPlace {
  readonly environmentId: EnvironmentId;
  readonly projectId?: string | undefined;
}

const NO_SERVICE = Atom.make<TicketService | null>(null);

/** Whose ticket service a text means, where the screen is not one machine's. */
export const TicketPlaceContext = createContext<TicketPlace | null>(null);

/** The tickets a text means, read only once it may name one. */
function useTickets(text: string): Tickets | null {
  const place = use(TicketPlaceContext);
  const params = use(NavigationRouteContext)?.params as
    | { readonly environmentId?: unknown }
    | undefined;
  const environmentId =
    place?.environmentId ??
    (typeof params?.environmentId === "string" ? (params.environmentId as EnvironmentId) : null);
  return (
    useAtomValue(mayNameTicket(text) ? ticketServiceAtom(environmentId) : NO_SERVICE)?.tickets ??
    null
  );
}

/** Opens a link from a text that stands in `TicketPlaceContext`, or on one machine's screen. */
export function useOpenLinkHere() {
  const place = use(TicketPlaceContext);
  const projects = useProjects();
  // A crew report names a machine only; the opener wants a project there too.
  const projectId =
    place &&
    (place.projectId ??
      projects.find((project) => project.environmentId === place.environmentId)?.id);
  return useOpenPullRequest(
    place && projectId ? { context: { environmentId: place.environmentId, projectId } } : undefined,
  );
}

/** The Markdown with each bare key as a link, since the native renderer takes only Markdown. */
export function useTicketMarkdown(markdown: string): string {
  const tickets = useTickets(markdown);
  return useMemo(
    () => (tickets === null ? markdown : markdownWithTickets(markdown, tickets)),
    [markdown, tickets],
  );
}

export const markdownWithTickets = (markdown: string, tickets: Tickets): string =>
  nativePullRequestMarkdown(
    markdown,
    (text) =>
      ticketLinksInProse(text, tickets).map((link) => ({
        ...link,
        label: link.text,
        kind: "mention" as const,
      })),
    false,
    (code) => ticketUrlOfCode(code, tickets),
  ).markdown;

/** Plain text with the tickets it names as links, inside a `Text`. */
export function TicketText({ text }: { readonly text: string }) {
  const tickets = useTickets(text);
  const openLink = useOpenLinkHere();
  if (tickets === null) return text;
  const links = ticketLinksInText(text, tickets);
  const endOf = (index: number) => {
    const link = links[index];
    return link ? link.index + link.text.length : 0;
  };
  return (
    <>
      {links.map((link, index) => (
        <Fragment key={link.index}>
          {text.slice(endOf(index - 1), link.index)}
          {/* Plain, so it keeps the size and the colour of the text around it. */}
          <Text
            accessibilityRole="link"
            suppressHighlighting
            onPress={() => void openLink(link.url)}
            className="underline"
          >
            {link.text}
          </Text>
        </Fragment>
      ))}
      {text.slice(endOf(links.length - 1))}
    </>
  );
}
