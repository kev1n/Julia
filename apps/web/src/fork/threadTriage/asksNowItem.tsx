import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, part, plural, T } from "gt-react";
import { MessageCircleIcon } from "lucide-react";

import { type ThreadNowItem, useThreadNowDisclosure } from "../../components/chat/ThreadNow";
import { InlineButton } from "../../components/ui/button";
import type { MessageResolver } from "../../i18n/messages";
import { ThreadNotesCard } from "./ThreadNotesCard";

function ToggleNotes() {
  const { open, setOpen, panelId } = useThreadNowDisclosure();
  return (
    <InlineButton aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
      {open ? <T>Hide</T> : <T>Show</T>}
    </InlineButton>
  );
}

function NotesHere({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { open, panelId } = useThreadNowDisclosure();
  return open ? (
    <div id={panelId} className="pb-2">
      <ThreadNotesCard threadRef={threadRef} className="max-h-96" />
    </div>
  ) : null;
}

/** Fork: the way to the thread's asks while the notes that hold them are out of sight. */
export function asksNowItem(
  input: {
    readonly count: number;
    readonly threadRef: ScopedThreadRef | null;
    /** Opens the details the notes stand under; null in a pane without them, which opens them in place. */
    readonly onShow: (() => void) | null;
  },
  resolve: MessageResolver,
): ThreadNowItem | null {
  const { count, threadRef, onShow } = input;
  if (count === 0 || threadRef === null) return null;
  return {
    id: "asks",
    icon: <MessageCircleIcon className="text-info-foreground" />,
    title: resolve(
      msg`${plural(
        { count },
        { one: part`${{ count }} question for you`, other: part`${{ count }} questions for you` },
      )}`,
    ),
    actions: onShow ? (
      <InlineButton onClick={onShow}>
        <T>Show</T>
      </InlineButton>
    ) : (
      <ToggleNotes />
    ),
    details: onShow ? undefined : <NotesHere threadRef={threadRef} />,
  };
}
