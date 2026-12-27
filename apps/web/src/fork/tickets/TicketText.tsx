import { mayNameTicket, ticketLinksInText } from "@t3tools/client-runtime/ticket-links";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext, type MouseEvent, type ReactNode, use } from "react";

import { IssueLinkPreview } from "../../components/issue/IssueLinkPreview";
import { useOpenIssueLink } from "../../lib/openIssueLink";
import { PULL_REQUESTS_PANEL_REF } from "../../rightPanelStore";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { ticketTarget, useTicketService } from "./ticketService";

export interface TicketPlace {
  /** Whose ticket service a text means; null is this app's own machine. */
  readonly environmentId: EnvironmentId | null;
  /** The chat whose right panel a ticket opens in. Without one it opens on the Issues page. */
  readonly panel: ScopedThreadRef | null;
}

/** Fork: where a text stands that is no Markdown, for the tickets it names (FORK.md "Tickets"). */
export const TicketPlaceContext = createContext<TicketPlace>({ environmentId: null, panel: null });

function useTicketPlace(text: string) {
  const { environmentId, panel } = use(TicketPlaceContext);
  const primary = usePrimaryEnvironmentId();
  const service = useTicketService(environmentId ?? primary, mayNameTicket(text));
  // The panel of a list page leads to the Issues page.
  const openIssueLink = useOpenIssueLink(undefined, panel ?? PULL_REQUESTS_PANEL_REF);
  return {
    service,
    open: (event: MouseEvent<HTMLElement>, url: string) =>
      openIssueLink(event, url, service?.environmentId, service?.trackers),
  };
}

/** Opens a link to a ticket in this app, and says whether it did. */
export function useOpenTicketLink(url: string) {
  const { open } = useTicketPlace(url);
  return (event: MouseEvent<HTMLElement>) => open(event, url);
}

/** Plain text with the tickets it names as links. */
export function TicketText({ text }: { text: string }) {
  const { service, open } = useTicketPlace(text);
  const projects = useProjects();
  if (service === null) return text;
  const parts: ReactNode[] = [];
  let end = 0;
  for (const link of ticketLinksInText(text, service.tickets)) {
    const target = ticketTarget(link.url, service, projects);
    if (target === null) continue;
    parts.push(
      text.slice(end, link.index),
      <IssueLinkPreview
        key={link.index}
        originalUrl={link.url}
        target={target}
        link={
          <a
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => open(event, link.url)}
            className="underline decoration-current/40 underline-offset-2 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring"
          >
            {link.text}
          </a>
        }
      />,
    );
    end = link.index + link.text.length;
  }
  return [...parts, text.slice(end)];
}
