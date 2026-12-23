import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import { T, useGT } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { ComposerSurface } from "../../components/chat/ComposerSurface";
import { Button, InlineButton } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { ACCENT_FILL, ACCENT_TEXT } from "./accent";
import { CaptainPortrait } from "./CaptainPortrait";

export type AskAnswer = { readonly option: AskOption } | { readonly words: string };

/** Who speaks: a captain, or a thread or source without one, which has no face. */
export interface Speaker {
  readonly name: string;
  readonly face: string | null;
}

const COLUMN_CLASS = "mx-auto w-full max-w-(--chat-content-max-width)";

/** One text of a captain, as its own chat shows it. */
export function Said({ by, children }: { by: Speaker; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2.5 pe-12 sm:pe-24">
      <span
        className="col-start-2 mb-1 truncate ps-3.5 text-xs text-muted-foreground"
        dir={textDirection(by.name)}
      >
        {by.name}
      </span>
      {by.face === null ? null : (
        <CaptainPortrait
          face={by.face}
          className="col-start-1 row-start-2 size-8 self-end rounded-md"
        />
      )}
      <div className="col-start-2 row-start-2 w-fit max-w-full min-w-0 rounded-2xl bg-message px-3.5 py-2.5 text-sm">
        {children}
      </div>
    </div>
  );
}

/** A long answer is read from its start. */
const startAtTop = (element: HTMLElement | null) => element?.scrollIntoView({ block: "start" });

export function Words({ text }: { text: string }) {
  return (
    <p className="whitespace-pre-wrap wrap-anywhere" dir={textDirection(text)}>
      {text}
    </p>
  );
}

/** What the user answered. */
export function Replied({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className={cn("max-w-[75%] rounded-2xl px-3.5 py-2.5 text-sm", ACCENT_FILL)}>
        <Words text={text} />
      </div>
    </div>
  );
}

/**
 * Fork: one thing a captain waits for, as a chat: its text, the replies it offers and a message box.
 * A reply that is picked goes into the box with what it leads to, and leaves with Enter.
 */
export function AskChat(props: {
  readonly by: Speaker;
  readonly question: string;
  /** What it rests on, told when the user asks. */
  readonly more: string;
  readonly moreLink?: ReactNode;
  readonly options: ReadonlyArray<AskOption>;
  readonly allowWords: boolean;
  /** Null where only the thread itself can answer. */
  readonly onAnswer: ((answer: AskAnswer) => Promise<boolean>) | null;
  readonly onAnswered: (answer: string) => void;
  readonly onSkip: () => void;
  /** The user is at it, so no other question may take its place. */
  readonly onTouch: () => void;
  /** What was asked and answered before it. */
  readonly earlier: ReactNode;
  /** Another way to answer or to read on, beside "Not now". */
  readonly aside?: ReactNode;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const { by, onAnswer, options } = props;
  const [told, setTold] = useState(false);
  const [picked, setPicked] = useState<AskOption | null>(null);
  const [words, setWords] = useState("");
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const text = words.trim();
  const send = async () => {
    if (!onAnswer || sending || text === "") return;
    setSending(true);
    // A failed answer stays in the box.
    if (await onAnswer(picked ? { option: picked } : { words: text })) props.onAnswered(text);
    else setSending(false);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="ask">
      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto px-5">
        <div className={cn(COLUMN_CLASS, "flex flex-1 flex-col justify-end gap-4 py-6")}>
          {props.earlier}
          <Said by={by}>
            <Words text={props.question} />
          </Said>
          {told ? (
            <div ref={startAtTop}>
              <Said by={by}>
                <ChatMarkdown text={props.more} cwd={undefined} className="text-sm" />
                {props.moreLink}
              </Said>
            </div>
          ) : null}
          {props.children}
          <div className="flex flex-col items-end gap-1.5 ps-12 sm:ps-24">
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={sending || !onAnswer}
                aria-pressed={picked === option}
                onClick={() => {
                  props.onTouch();
                  setPicked(option);
                  setWords(option.label);
                  // Enter then sends it.
                  box.current?.focus();
                }}
                className={cn(
                  "cursor-pointer rounded-2xl border px-3.5 py-2 text-left text-sm wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  picked === option ? "border-current bg-accent" : "border-border hover:bg-accent",
                  ACCENT_TEXT,
                )}
                dir={textDirection(option.label)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="flex justify-end gap-4 text-xs">
            {props.more && !told ? (
              <InlineButton
                tone="muted"
                onClick={() => {
                  props.onTouch();
                  setTold(true);
                }}
              >
                <T>Tell me more</T>
              </InlineButton>
            ) : null}
            {props.aside}
            <InlineButton tone="muted" disabled={sending} onClick={props.onSkip}>
              <T>Not now</T>
            </InlineButton>
          </div>
        </div>
      </div>
      {onAnswer && (props.allowWords || options.length > 0) ? (
        <form
          className="px-5 pb-5"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <ComposerSurface.Shell>
            <ComposerSurface.Host className="p-3">
              {picked?.description ? (
                <p
                  tabIndex={0}
                  className="max-h-40 overflow-y-auto px-2.5 pb-1.5 text-xs/4.5 text-muted-foreground wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  dir={textDirection(picked.description)}
                >
                  {picked.description}
                </p>
              ) : null}
              <div className="flex items-end gap-2 [&_textarea]:resize-none">
                <Textarea
                  ref={box}
                  autoFocus
                  unstyled
                  className="min-w-0 flex-1"
                  rows={1}
                  dir="auto"
                  aria-label={gt`Your answer`}
                  placeholder={gt`Message ${{ name: by.name }}`}
                  value={words}
                  readOnly={!props.allowWords}
                  disabled={sending}
                  onChange={(event) => {
                    props.onTouch();
                    setWords(event.target.value);
                    setPicked(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                      return;
                    event.preventDefault();
                    void send();
                  }}
                />
                <Button
                  type="submit"
                  size="icon-sm"
                  aria-label={gt`Send answer`}
                  disabled={sending || text === ""}
                >
                  <ArrowUpIcon />
                </Button>
              </div>
            </ComposerSurface.Host>
          </ComposerSurface.Shell>
        </form>
      ) : null}
    </div>
  );
}
