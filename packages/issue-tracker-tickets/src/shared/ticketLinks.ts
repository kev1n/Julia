/**
 * What names a ticket of the user's own ticket service in a text: its address, a link from the app
 * the tickets came from, or a bare key. Shared by the server and every client, so all agree.
 */
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { parseUrl } from "@t3tools/shared/url";

export const TICKETS_KIND = IssueTrackerKind.make("tickets");
/** No real host: each server has its own address, saved beside the token. */
export const TICKETS_HOST = "tickets";

const KEY = "[A-Z][A-Z0-9]*-[1-9][0-9]*";
const WHOLE_KEY = new RegExp(`^${KEY}$`);
/** Not in a longer word, a path, an address, or a name joined with a dash or a dot. */
const BARE_KEY = new RegExp(
  `(?<![\\p{L}\\p{N}_/\\\\.@#=&-])${KEY}(?![\\p{L}\\p{N}_/\\\\@=-]|\\.[\\p{L}\\p{N}])`,
  "gu",
);
/** Whatever a sentence or Markdown puts after an address may follow the key. */
const LINK_ENDS_IN_KEY = new RegExp(`/${KEY}(?![A-Z0-9_-])`, "i");
const LINK = /https?:\/\/[^\s<>"'`]+/gi;

export interface TicketNames {
  /** The service's origin. */
  readonly address: string;
  readonly prefixes: ReadonlyArray<string>;
  readonly linkPrefixes: ReadonlyArray<string>;
}

/** The origin requests go to, or null for what is no http(s) address. */
export function ticketServiceOrigin(address: string): string | null {
  const url = parseUrl(address.trim());
  return url !== null && (url.protocol === "https:" || url.protocol === "http:")
    ? url.origin
    : null;
}

export function ticketKey(value: string): string | null {
  const key = value.trim().toUpperCase();
  return WHOLE_KEY.test(key) ? key : null;
}

export const ticketUrl = (address: string, key: string) =>
  `${ticketServiceOrigin(address) ?? address}/tickets/${key}`;

/** Whether `url` could be a ticket's, before the service was asked for its names. */
export const mayBeTicketUrl = (url: string) => LINK_ENDS_IN_KEY.test(url);

/** The key a link names: `<address>/tickets/<key>`, or one of the link prefixes and a key. */
export function ticketKeyOfUrl(
  value: string,
  { address, linkPrefixes }: Omit<TicketNames, "prefixes">,
): string | null {
  const url = parseUrl(value);
  const origin = ticketServiceOrigin(address);
  if (url === null) return null;
  const starts = [
    ...(origin === null ? [] : [`${origin}/tickets/`]),
    ...linkPrefixes.flatMap((prefix) => {
      const start = parseUrl(prefix);
      return start === null ? [] : [start.href];
    }),
  ];
  for (const start of starts) {
    if (!url.href.startsWith(start)) continue;
    const key = ticketKey(url.href.slice(start.length).split(/[/?#]/, 1)[0]!);
    if (key !== null) return key;
  }
  return null;
}

/** The key a text is, when it is nothing else and the service has its prefix. */
export function ticketKeyOfText(value: string, { prefixes }: Pick<TicketNames, "prefixes">) {
  return WHOLE_KEY.test(value) && prefixes.includes(value.slice(0, value.lastIndexOf("-")))
    ? value
    : null;
}

/** Whether a text has anything that could name a ticket; cheap, and true for `UTF-8` too. */
export function mayNameTicket(text: string): boolean {
  // `test` would leave where it stopped in the shared expression, and the next search starts there.
  return LINK_ENDS_IN_KEY.test(text) || text.search(BARE_KEY) !== -1;
}

export interface TicketMention {
  readonly index: number;
  readonly text: string;
  readonly key: string;
}

/** The bare keys in a run of prose. */
export function bareTicketKeys(
  text: string,
  names: Pick<TicketNames, "prefixes">,
): ReadonlyArray<TicketMention> {
  return [...text.matchAll(BARE_KEY)].flatMap(({ index, 0: key }) =>
    ticketKeyOfText(key, names) === null ? [] : [{ index, text: key, key }],
  );
}

/** Every mention in plain text that no Markdown parser reads: links and the bare keys around them. */
export function ticketMentions(text: string, names: TicketNames): ReadonlyArray<TicketMention> {
  const links = [...text.matchAll(LINK)].map(({ index, 0: matched }) => {
    // Punctuation after an address belongs to the sentence.
    const url = matched.replace(/[)\]}.,;:!?*]+$/, "");
    return { index, text: url, key: ticketKeyOfUrl(url, names) };
  });
  const bare = bareTicketKeys(text, names).filter(
    ({ index }) =>
      !links.some((link) => index >= link.index && index < link.index + link.text.length),
  );
  return [
    ...links.flatMap((link) => (link.key === null ? [] : [{ ...link, key: link.key }])),
    ...bare,
  ].sort((a, b) => a.index - b.index);
}
