/** Fork: the user's own web apps, which a machine names and every client shows (FORK.md "Outside pages"). */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { KeybindingShortcut } from "./keybindings.ts";

export const ForkPage = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  /** A name a client has an icon for; any other gets the neutral one. */
  icon: Schema.optional(Schema.String),
  /** An http or https address; the server leaves out a page with any other. */
  url: Schema.String,
});
export type ForkPage = typeof ForkPage.Type;

export const ForkPages = Schema.Struct({
  pages: Schema.Array(ForkPage),
  /** Set when the machine's file could not be read, so an empty list does not look like none. */
  error: Schema.optional(Schema.String),
});
export type ForkPages = typeof ForkPages.Type;

/** What the desktop's main process needs to know about the pages it shows. */
export const DesktopOutsidePages = Schema.Struct({
  /** Links between these stay in the window. */
  origins: Schema.Array(Schema.String),
  /** The user's keys for Back, which a page with the keyboard would keep to itself. */
  backShortcuts: Schema.Array(KeybindingShortcut),
});
export type DesktopOutsidePages = typeof DesktopOutsidePages.Type;
