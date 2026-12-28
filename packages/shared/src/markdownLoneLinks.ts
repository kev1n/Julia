/** Fork: the web addresses that stand alone in a paragraph of a Markdown text (FORK.md "Outside pages"). */
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse).freeze();

/** An address and nothing else, bare or in angle brackets; a bare one ends before punctuation. */
const LONE_LINK = /^(?:<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<>]*[^\s<>.,;:!?'"()[\]*_~]))$/i;

export type LoneLinkPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "link"; readonly url: string };

const blank = (text: string) => text.replace(/[^\n]/g, " ");

/**
 * Cuts a text at the addresses that `accepts` takes, or null where there is none. An address in a
 * list, a quote, code or HTML is no paragraph of the text itself. Each piece keeps the offsets it
 * has in the whole text, by blanks before it, and all of the text's link definitions.
 */
export function splitAtLoneLinks(
  text: string,
  accepts: (url: string) => boolean,
): ReadonlyArray<LoneLinkPart> | null {
  const { children } = parser.parse(text);
  // HTML may still be open around the paragraph, as in a fold.
  if (children.some(({ type }) => type === "html")) return null;
  const sourceOf = (node: (typeof children)[number]) =>
    text.slice(node.position?.start.offset, node.position?.end.offset);
  const definitions = children.filter(({ type }) => type === "definition").map(sourceOf);
  const parts: LoneLinkPart[] = [];
  let from = 0;
  const addText = (to: number) => {
    const piece = text.slice(from, to).trimEnd();
    if (piece.trim() === "") return;
    parts.push({
      kind: "text",
      text: [blank(text.slice(0, from)) + piece, ...definitions].join("\n\n"),
    });
  };
  for (const node of children) {
    if (node.type !== "paragraph" || node.position?.start.offset === undefined) continue;
    const [, bracketed, bare] = LONE_LINK.exec(sourceOf(node)) ?? [];
    const url = bracketed ?? bare;
    if (url === undefined || !accepts(url)) continue;
    addText(node.position.start.offset);
    parts.push({ kind: "link", url });
    from = node.position.end.offset ?? text.length;
  }
  if (from === 0) return null;
  addText(text.length);
  return parts;
}
