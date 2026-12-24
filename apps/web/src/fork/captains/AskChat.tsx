import type { AskBox as AskBoxState } from "@t3tools/client-runtime/state/ask-drafts";
import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, XIcon } from "lucide-react";
import { useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { InlineButton } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import { isEditableFocused } from "../../lib/editableFocus";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { ACCENT_FILL, ACCENT_TEXT } from "./accent";
import { CaptainPortrait } from "./CaptainPortrait";
import type { Ask, Speaker } from "./useAsk";

const BUBBLE_CLASS =
  "w-fit max-w-full min-w-0 rounded-2xl bg-message px-3.5 py-2.5 text-sm leading-relaxed";

/** One text of a captain, as its own chat shows it. */
export function Said({
  by,
  onOpen,
  children,
}: {
  by: Speaker;
  /** Makes the text a way back to answering it. */
  onOpen?: (() => void) | undefined;
  children: ReactNode;
}) {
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
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className={cn(
            BUBBLE_CLASS,
            "col-start-2 row-start-2 cursor-pointer text-start hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          )}
        >
          {children}
        </button>
      ) : (
        <div className={cn(BUBBLE_CLASS, "col-start-2 row-start-2")}>{children}</div>
      )}
    </div>
  );
}

export function Words({ text }: { text: string }) {
  return (
    <span className="block whitespace-pre-wrap wrap-anywhere" dir={textDirection(text)}>
      {text}
    </span>
  );
}

/** A question of a captain and what the user answered. */
export function Exchange(props: { by: Speaker; question: string; answer: string }) {
  return (
    <div className="flex flex-col gap-4">
      <Said by={props.by}>
        <Words text={props.question} />
      </Said>
      <div className="flex justify-end">
        <div
          className={cn(
            "max-w-[75%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed",
            ACCENT_FILL,
          )}
        >
          <Words text={props.answer} />
        </div>
      </div>
    </div>
  );
}

/** A long answer is read from its start. */
const startAtTop = (element: HTMLElement | null) => element?.scrollIntoView({ block: "start" });

/**
 * Fork: one thing a captain waits for, as its text with the replies it offers under it. A reply that
 * is picked goes into the message box with what it leads to, and leaves with Enter.
 */
export function AskQuestion(props: {
  readonly ask: Ask;
  readonly box: AskBoxState;
  readonly onPick: (option: AskOption) => void;
  readonly onSkip: () => void;
  /** Set where the message box does not answer it now, but can. */
  readonly onOpen?: (() => void) | undefined;
}) {
  const { ask, box } = props;
  const [told, setTold] = useState(false);
  return (
    <div className="flex flex-col gap-4" data-testid="ask">
      <Said by={ask.by} onOpen={props.onOpen}>
        <Words text={ask.question} />
      </Said>
      {told ? (
        <div ref={startAtTop}>
          <Said by={ask.by}>
            <ChatMarkdown text={ask.more} cwd={undefined} className="text-sm" />
            {ask.moreLink}
          </Said>
        </div>
      ) : null}
      {ask.children}
      {ask.options.length > 0 ? (
        <div className="flex flex-col items-end gap-1.5 ps-12 sm:ps-24">
          {ask.options.map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={box.sending || !ask.onAnswer}
              aria-pressed={box.picked?.value === option.value}
              onClick={() => props.onPick(option)}
              className={cn(
                "cursor-pointer rounded-2xl border px-3.5 py-2 text-left text-sm wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                box.picked?.value === option.value
                  ? "border-current bg-accent"
                  : "border-border hover:bg-accent",
                ACCENT_TEXT,
              )}
              dir={textDirection(option.label)}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex justify-end gap-4 text-xs">
        {ask.more && !told ? (
          <InlineButton tone="muted" onClick={() => setTold(true)}>
            <T>Tell me more</T>
          </InlineButton>
        ) : null}
        {ask.aside}
        <InlineButton tone="muted" disabled={box.sending} onClick={props.onSkip}>
          <T>Not now</T>
        </InlineButton>
      </div>
    </div>
  );
}

export interface AskBoxHandle {
  readonly focus: () => void;
  /** Adds what was typed while nothing had the keys. */
  readonly type: (text: string) => void;
}

const focusAtEnd = (field: HTMLTextAreaElement | null) => {
  if (!field || field.ownerDocument.activeElement === field) return;
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
};

/**
 * A question that comes by itself takes no keys from another field, but those of the ordinary box it
 * stands in for (`data-captain-box`). It opens no phone's keyboard.
 */
const focusUnlessTyping = (form: HTMLFormElement | null) => {
  if (!form || window.matchMedia("(pointer: coarse)").matches) return;
  const active = form.ownerDocument.activeElement;
  const replaced = form.closest("[data-captain-box]")?.nextElementSibling;
  if (!isEditableFocused(active) || replaced?.contains(active)) {
    focusAtEnd(form.querySelector("textarea"));
  }
};

/** The message box while it answers a question. */
export function AskBox(props: {
  readonly ask: Ask;
  readonly box: AskBoxState;
  readonly ref?: Ref<AskBoxHandle>;
  /** Makes it an ordinary message box again; it then names the question it answers. */
  readonly onLeave?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { ask, box, onLeave } = props;
  const { picked } = box;
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(props.ref, () => {
    const focus = () => focusAtEnd(field.current);
    return {
      focus,
      type: (text) => {
        if (ask.allowWords && !box.sending) box.write(box.words + text);
        focus();
      },
    };
  });
  return (
    <form
      ref={focusUnlessTyping}
      onSubmit={(event) => {
        event.preventDefault();
        box.send();
      }}
      className="mx-auto w-full max-w-(--chat-content-max-width) rounded-xl border border-border bg-(--slim-box) py-1.5 ps-3.5 pe-1.5 text-sm [--contrast-placeholder:color-mix(in_oklab,var(--foreground)_55%,var(--background))] [--slim-box:var(--background)] focus-within:border-foreground/20 dark:[--slim-box:color-mix(in_srgb,var(--foreground)_4%,var(--background))] [&_textarea]:resize-none [&_textarea]:placeholder:text-placeholder [&_textarea]:px-0 [&_textarea]:py-1"
      data-testid="ask-box"
    >
      {onLeave ? (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="max-w-xs min-w-0 truncate" dir={textDirection(ask.question)}>
            {ask.question}
          </span>
          <button
            type="button"
            aria-label={gt`Message ${{ name: ask.by.name }} instead`}
            onClick={onLeave}
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}
      {picked?.description ? (
        <p
          tabIndex={0}
          className="max-h-40 overflow-y-auto pt-1 pe-2 pb-1.5 text-xs/4.5 text-muted-foreground wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          dir={textDirection(picked.description)}
        >
          {picked.description}
        </p>
      ) : null}
      <div className="flex items-end gap-2">
        <Textarea
          ref={field}
          unstyled
          className="flex min-w-0 flex-1"
          rows={1}
          dir="auto"
          aria-label={gt`Your answer`}
          placeholder={onLeave ? gt`Your answer` : gt`Message ${{ name: ask.by.name }}`}
          value={box.words}
          readOnly={!ask.allowWords}
          disabled={box.sending}
          onChange={(event) => box.write(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape" && onLeave) {
              // It would stop the captain's run.
              event.preventDefault();
              if (box.words === "") onLeave();
            }
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            box.send();
          }}
        />
        <button
          type="submit"
          aria-label={gt`Send answer`}
          disabled={!box.canSend}
          className={cn(
            "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:cursor-default [&_svg]:size-4",
            box.canSend ? ACCENT_FILL : "bg-foreground/8 text-muted-foreground",
          )}
        >
          <ArrowUpIcon />
        </button>
      </div>
    </form>
  );
}
