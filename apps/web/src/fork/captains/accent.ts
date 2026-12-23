/**
 * Fork: the colour of what the user should look at, the one the spinner and an unread chat tab have.
 * A theme's `primary` may be black or white, which would not tell an ask from other text.
 */
export const ACCENT_TEXT = "text-[var(--app-theme-accent,var(--primary))]";

export const ACCENT_FILL =
  "bg-[var(--app-theme-accent,var(--primary))] text-[var(--app-theme-accent-foreground,var(--primary-foreground))]";

/** The same fill for a message bubble that upstream draws from the message tokens. */
export const ACCENT_MESSAGE =
  "[--contrast-message-foreground:var(--app-theme-accent-foreground,var(--primary-foreground))] [--message-surface:var(--app-theme-accent,var(--primary))]";
