import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { InlineButton } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { cn } from "../../lib/utils";
import { useThreadOutline, useThreadShell } from "../../state/entities";
import { textDirection } from "../../textDirection";

const NO_ASKS: ReadonlyArray<{ readonly kind: string; readonly text: string }> = [];

/** What the thread's agent keeps for the user, and what it asks; null while there is neither. */
export function useThreadNotes(ref: ScopedThreadRef | null) {
  const asks = useThreadShell(ref)?.triage?.needs ?? NO_ASKS;
  const notes = useThreadOutline(ref)?.projection.thread.notes ?? null;
  return notes === null && asks.length === 0 ? null : { asks, notes };
}

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Line({ text, threadRef }: { text: string; threadRef: ScopedThreadRef }) {
  return <ChatMarkdown text={text} cwd={undefined} threadRef={threadRef} className="text-sm" />;
}

/** The question itself stands out from what a yes does and what the agent would pick. */
function splitQuestion(text: string): readonly [string, string] {
  const end = text.indexOf("? ");
  return end === -1 ? [text, ""] : [text.slice(0, end + 1), text.slice(end + 2)];
}

function AskItem(props: {
  readonly number: number;
  readonly text: string;
  readonly more: string | undefined;
  readonly threadRef: ScopedThreadRef;
}) {
  const [open, setOpen] = useState(false);
  const [question, rest] = splitQuestion(props.text);
  return (
    <li className="grid grid-cols-[1.25rem_minmax(0,1fr)]">
      <span className="text-muted-foreground tabular-nums">{props.number}</span>
      <div className="flex min-w-0 flex-col items-start gap-1">
        <p className="wrap-anywhere" dir={textDirection(props.text)}>
          <span className="font-medium text-foreground">{question}</span>
          {rest ? <span className="text-muted-foreground"> {rest}</span> : null}
        </p>
        {props.more ? (
          <InlineButton tone="muted" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <T>Show less</T> : <T>Read more</T>}
          </InlineButton>
        ) : null}
        {open && props.more ? (
          <div className="w-full min-w-0 border-s border-border ps-3 pt-1">
            <Line text={props.more} threadRef={props.threadRef} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

/**
 * Fork: the notes under the thread's details, which its agent rewrites (FORK.md "Thread notes").
 * Answers are written in the chat's own message box.
 */
export function ThreadNotesCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly className?: string;
}) {
  const gt = useGT();
  const { threadRef } = props;
  const kept = useThreadNotes(threadRef);
  if (kept === null) return null;
  const { asks, notes } = kept;
  const moreOf = (text: string) => notes?.details.find(({ ask }) => ask === text)?.text;
  return (
    <section
      aria-label={gt`Notes`}
      data-testid="thread-notes"
      className={cn(
        "dropdown-glass isolate contain-paint grid grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl",
        props.className,
      )}
    >
      <ScrollArea scrollFade className="min-h-0">
        <div className="flex flex-col gap-4 p-4 text-sm leading-normal text-foreground/80">
          {notes?.about ? (
            <p className="font-medium text-foreground" dir={textDirection(notes.about)}>
              {notes.about}
            </p>
          ) : null}
          {asks.length > 0 ? (
            <Section title={<T>Needs you</T>}>
              <ol className="flex flex-col gap-3">
                {asks.map(({ text }, index) => (
                  <AskItem
                    // oxlint-disable-next-line react/no-array-index-key -- two asks may read alike
                    key={`${index}:${text}`}
                    number={index + 1}
                    text={text}
                    more={moreOf(text)}
                    threadRef={threadRef}
                  />
                ))}
              </ol>
            </Section>
          ) : null}
          {notes?.now ? (
            <Section title={<T context="thread notes: what is happening">Now</T>}>
              <Line text={notes.now} threadRef={threadRef} />
            </Section>
          ) : null}
          {(["next", "done"] as const).map((part) =>
            notes?.[part].length ? (
              <Section
                key={part}
                title={
                  part === "next" ? (
                    <T context="thread notes: what comes">Next</T>
                  ) : (
                    <T context="thread notes: what is finished">Done</T>
                  )
                }
              >
                <ul className="flex flex-col gap-1.5">
                  {notes[part].map((text, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- rewritten as a whole
                    <li key={index}>
                      <Line text={text} threadRef={threadRef} />
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null,
          )}
        </div>
      </ScrollArea>
    </section>
  );
}
