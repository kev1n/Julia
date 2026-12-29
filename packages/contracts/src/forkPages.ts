/** Fork: the user's own web apps, which a machine names and every client shows (FORK.md "Outside pages"). */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { KeybindingShortcut } from "./keybindings.ts";

/** A path on the page's own origin; one that could name another origin is refused. */
const PagePath = Schema.String.check(Schema.isPattern(/^\/(?!\/)[^?#\s\\]*$/));

export const ForkPage = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  /** A name a client has an icon for; any other gets the neutral one. */
  icon: Schema.optional(Schema.String),
  /** An http or https address; the server leaves out a page with any other. */
  url: Schema.String,
  /** Where the page's origin takes push subscriptions, and shows the text of one alert. */
  alerts: Schema.optional(Schema.Struct({ subscribe: PagePath, show: PagePath })),
  /** The folder on the page's origin whose pages a chat shows in place of their links. */
  cards: Schema.optional(PagePath),
  /** Where the page's origin hands out a direct message to send through the user's Discord app. */
  discordSend: Schema.optional(PagePath),
});
export type ForkPage = typeof ForkPage.Type;

export const ForkPages = Schema.Struct({
  pages: Schema.Array(ForkPage),
  /** Set when the machine's file could not be read, so an empty list does not look like none. */
  error: Schema.optional(Schema.String),
});
export type ForkPages = typeof ForkPages.Type;

/** The one link to another app that a page may open; the clients refuse every other scheme. */
export const isDiscordLink = (href: string): boolean => URL.parse(href)?.protocol === "discord:";

/** What the desktop's main process needs to know about the pages it shows. */
export const DesktopOutsidePages = Schema.Struct({
  /** Links between these stay in the window. */
  origins: Schema.Array(Schema.String),
  /** The folders of their cards; a card's link to anywhere else opens in the app around it. */
  cards: Schema.Array(Schema.String),
  /** The folders that a page's attempt to send through Discord is claimed from. */
  discordSends: Schema.Array(Schema.String),
  /** The user's machines: a page's link to a thread on one of them opens in the app. */
  environmentIds: Schema.Array(Schema.String),
  /** The user's keys for Back, which a page with the keyboard would keep to itself. */
  backShortcuts: Schema.Array(KeybindingShortcut),
});
export type DesktopOutsidePages = typeof DesktopOutsidePages.Type;
