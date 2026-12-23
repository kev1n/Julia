/** Fork: the user's own web apps, which a machine names and every client shows (FORK.md "Outside pages"). */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ForkPage = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  /** A name a client has an icon for; any other gets the neutral one. */
  icon: Schema.optional(Schema.String),
  /** An http or https address; the server leaves out a page with any other. */
  url: Schema.String,
  /** Whether it has a row of its own; the rest are under More. */
  pinned: Schema.optional(Schema.Boolean),
});
export type ForkPage = typeof ForkPage.Type;

export const ForkPages = Schema.Struct({
  pages: Schema.Array(ForkPage),
  /** Set when the machine's file could not be read, so an empty list does not look like none. */
  error: Schema.optional(Schema.String),
});
export type ForkPages = typeof ForkPages.Type;
