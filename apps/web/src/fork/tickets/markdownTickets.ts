import {
  connectedTickets,
  ticketLinksInProse,
  ticketUrlOfCode,
  type Tickets,
} from "@t3tools/client-runtime/ticket-links";
import type { IssueTrackerConnectionList } from "@t3tools/contracts";
import type { Element, ElementContent } from "hast";

import type { MarkdownExtensions } from "../../markdown/wordsHast";

const extended = new WeakMap<Tickets, WeakMap<MarkdownExtensions, MarkdownExtensions>>();

/** Fork: the extensions with the machine's tickets; one object per pair, since renderers cache by it. */
export function withTickets(
  extensions: MarkdownExtensions,
  trackers: IssueTrackerConnectionList | undefined,
): MarkdownExtensions {
  const tickets = connectedTickets(trackers);
  if (tickets === null || extensions.inert || extensions.preview) return extensions;
  let byExtensions = extended.get(tickets);
  if (!byExtensions) extended.set(tickets, (byExtensions = new WeakMap()));
  let combined = byExtensions.get(extensions);
  if (!combined) byExtensions.set(extensions, (combined = { ...extensions, tickets }));
  return combined;
}

/** Kind `mention`: a short name in the text that copies as it is written, without a site's icon. */
export const ticketAutolinks = (tickets: Tickets) => (text: string) =>
  ticketLinksInProse(text, tickets).map((link) => ({
    ...link,
    label: link.text,
    kind: "mention" as const,
  }));

/** Inline code that is a key and nothing else, as a link. */
export function linkTicketCode(code: Element, tickets: Tickets): ElementContent {
  const [only, ...rest] = code.children;
  const url =
    only?.type === "text" && rest.length === 0 ? ticketUrlOfCode(only.value, tickets) : null;
  return url === null
    ? code
    : {
        type: "element",
        tagName: "a",
        properties: { href: url, dataPullRequestAutolink: "mention" },
        children: [code],
      };
}
