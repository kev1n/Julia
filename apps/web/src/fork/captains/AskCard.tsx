import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";

export type AskAnswer = { readonly option: AskOption } | { readonly words: string };

/** The question with its line breaks, cut after some lines. In full it scrolls in its own box. */
function Question({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const measure = (element: HTMLParagraphElement | null) =>
    element === null
      ? undefined
      : observeResize(element, () => {
          if (!open) setCut(element.scrollHeight > element.clientHeight + 1);
        });
  return (
    <div className="flex flex-col items-start gap-1">
      <p
        ref={measure}
        // The full text scrolls, so the keyboard has to reach it.
        tabIndex={open ? 0 : undefined}
        className={cn(
          "w-full text-sm whitespace-pre-wrap wrap-anywhere",
          open
            ? "max-h-80 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            : "line-clamp-6",
        )}
        dir={textDirection(text)}
      >
        {text}
      </p>
      {cut || open ? (
        <InlineButton tone="muted" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="text-xs">{open ? <T>Show less</T> : <T>Show all</T>}</span>
        </InlineButton>
      ) : null}
    </div>
  );
}

function Details({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-start gap-1.5">
      <InlineButton tone="muted" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
        />
        <span className="text-xs">
          <T>Details</T>
        </span>
      </InlineButton>
      {open ? (
        <div
          tabIndex={0}
          className="max-h-64 w-full overflow-y-auto rounded-md bg-muted px-3 py-2 text-xs/5 whitespace-pre-wrap text-muted-foreground wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          dir={textDirection(text)}
        >
          {text}
        </div>
      ) : null}
    </div>
  );
}

function Options(props: {
  readonly options: ReadonlyArray<AskOption>;
  readonly disabled: boolean;
  readonly onPick: (option: AskOption) => void;
}) {
  // Options that explain themselves stand under each other, so that the explanations are read.
  const stacked = props.options.some((option) => option.description);
  return (
    <div
      className={cn(
        "gap-2",
        stacked
          ? "grid grid-cols-[fit-content(50%)_minmax(0,1fr)] items-center gap-x-3"
          : "flex flex-wrap",
      )}
    >
      {props.options.map((option) => (
        <div key={option.value} className={cn(stacked && "contents")}>
          <Button
            size="sm-multiline"
            variant={option.recommended ? "default" : "outline"}
            disabled={props.disabled}
            onClick={() => props.onPick(option)}
          >
            <span className="text-left" dir={textDirection(option.label)}>
              {option.label}
            </span>
          </Button>
          {option.description || option.recommended ? (
            <span
              className={cn(
                "min-w-0 text-xs/4.5 text-muted-foreground wrap-anywhere",
                stacked ? "col-start-2 line-clamp-2" : "ms-2",
              )}
              dir={textDirection(option.description ?? "")}
            >
              {option.recommended ? (
                <span className="font-medium text-foreground">
                  <T>Recommended</T>
                </span>
              ) : null}
              {option.recommended && option.description ? ". " : null}
              {option.description}
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/**
 * Fork: one thing that waits on the user, with everything needed to answer it in place. Each card
 * keeps its own words and its own sending state, so answering one leaves the others as they are.
 */
export function AskCard(props: {
  /** Who asks, where the heading above does not already say it. */
  readonly who: ReactNode;
  readonly age: ReactNode;
  readonly question: string;
  /** What it rests on, folded until asked for. */
  readonly details: string;
  readonly options: ReadonlyArray<AskOption>;
  readonly allowWords: boolean;
  /** Null where only the thread itself can answer. */
  readonly onAnswer: ((answer: AskAnswer) => Promise<boolean>) | null;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const { onAnswer } = props;
  const [words, setWords] = useState("");
  const [sending, setSending] = useState(false);
  const answer = async (given: AskAnswer) => {
    if (!onAnswer || sending) return;
    setSending(true);
    const sent = await onAnswer(given);
    // An answered ask leaves the list. A failed one stays with the words still in it.
    if (!sent) setSending(false);
  };
  const sendWords = () => {
    if (words.trim()) void answer({ words: words.trim() });
  };
  return (
    <article className="flex flex-col gap-2.5 py-4" data-testid="ask">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground">
          <div className="flex min-w-0 flex-1 items-baseline gap-1.5">{props.who}</div>
          <span className="shrink-0 tabular-nums">{props.age}</span>
        </div>
        <Question text={props.question} />
      </div>
      {props.details ? <Details text={props.details} /> : null}
      {props.children}
      {props.options.length > 0 && onAnswer ? (
        <Options
          options={props.options}
          disabled={sending}
          onPick={(option) => void answer({ option })}
        />
      ) : null}
      {props.allowWords && onAnswer ? (
        <form
          className="flex items-end gap-2 [&_textarea]:resize-none"
          onSubmit={(event) => {
            event.preventDefault();
            sendWords();
          }}
        >
          <Textarea
            size="sm"
            rows={1}
            dir="auto"
            aria-label={gt`Your answer`}
            placeholder={
              props.options.length > 0 ? gt`Or answer in your own words` : gt`Your answer`
            }
            value={words}
            disabled={sending}
            onChange={(event) => setWords(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              sendWords();
            }}
          />
          <Button
            type="submit"
            size="icon-sm"
            variant={words.trim() ? "default" : "outline"}
            aria-label={gt`Send answer`}
            disabled={sending || words.trim() === ""}
          >
            <ArrowUpIcon />
          </Button>
        </form>
      ) : null}
    </article>
  );
}
