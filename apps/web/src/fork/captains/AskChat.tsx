import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AskBox as AskBoxState } from "@t3tools/client-runtime/state/ask-drafts";
import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import type { Ask, Speaker } from "@t3tools/client-runtime/state/asks";
import { shellKey } from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { ChildApproval } from "../../components/chat/ChildThreadApprovals";
import { ComposerPrimaryActions } from "../../components/chat/ComposerPrimaryActions";
import {
  ComposerSurface,
  composerMainSurfaceClassName,
} from "../../components/chat/ComposerSurface";
import { splitTransferredFiles } from "../../components/chat/workspaceFileDrop";
import { InlineButton } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { isEditableFocused } from "../../lib/editableFocus";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useOpenPageLink } from "../pages/useOpenPageLink";
import { ACCENT_FILL, ACCENT_TEXT } from "./accent";
import { askAnswers } from "./answerAsk";
import { CaptainPortrait } from "./CaptainPortrait";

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

const refOf = (thread: EnvironmentThreadShell) => scopeThreadRef(thread.environmentId, thread.id);

/** The way to the thread that asks, for what its own sentence does not say. */
function OpenThread({ thread }: { thread: EnvironmentThreadShell }) {
  const navigate = useNavigate();
  return (
    <InlineButton
      tone="muted"
      onClick={() =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(refOf(thread)),
        })
      }
    >
      <T>Open the chat</T>
    </InlineButton>
  );
}

/** The words for a question that is over go nowhere by themselves. */
function OverChoices(props: { ask: Ask; box: AskBoxState; hasNext: boolean; onDrop: () => void }) {
  const gt = useGT();
  const { ask, box, onDrop } = props;
  const send = async (chat: NonNullable<Ask["chat"]>) => {
    if (await box.pass((words) => askAnswers.toChat(chat, words))) onDrop();
  };
  return (
    <div className="flex flex-wrap justify-end gap-x-4 gap-y-1 text-xs">
      <span role="status" className="text-muted-foreground">
        {gt`This no longer waits for an answer.`}
      </span>
      <InlineButton disabled={box.sending} onClick={onDrop}>
        {props.hasNext ? gt`Next question` : gt`Discard draft`}
      </InlineButton>
      {ask.chat && box.words.trim() !== "" ? (
        <InlineButton disabled={box.sending} onClick={() => void send(ask.chat!)}>
          {gt`Send to ${{ name: ask.by.name }}`}
        </InlineButton>
      ) : null}
    </div>
  );
}

/**
 * Fork: one thing a captain waits for, as its text with the replies it offers under it. A reply that
 * is picked goes into the message box with what it leads to, and leaves with Enter.
 */
export function AskQuestion(props: {
  readonly ask: Ask;
  readonly box: AskBoxState;
  readonly onPick: (option: AskOption) => void;
  readonly onSkip: () => void;
  /** Leaves a question that is over, with what was written for it. */
  readonly onDrop: () => void;
  readonly hasNext: boolean;
  /** Set where the message box does not answer it now, but can. */
  readonly onOpen?: (() => void) | undefined;
  /** The key of the captain in whose chat it stands. */
  readonly here?: string;
}) {
  const { ask, box } = props;
  const { moreLink, thread } = ask;
  const [told, setTold] = useState(false);
  const openPageLink = useOpenPageLink();
  return (
    <div className="flex flex-col gap-4" data-testid="ask">
      <Said by={ask.by} onOpen={props.onOpen}>
        <Words text={ask.question} />
      </Said>
      {told ? (
        <div ref={startAtTop}>
          <Said by={ask.by}>
            <ChatMarkdown text={ask.more} cwd={undefined} className="text-sm" />
            {moreLink ? (
              <a
                href={moreLink.url}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => openPageLink(event, moreLink.url)}
                className="mt-2 inline-block text-xs text-muted-foreground underline hover:text-foreground"
              >
                {moreLink.label}
              </a>
            ) : null}
          </Said>
        </div>
      ) : null}
      {thread
        ? ask.approvals.map((approval) => (
            <ChildApproval
              key={approval.requestId}
              entry={{ thread: refOf(thread), title: thread.title, approval }}
            />
          ))
        : null}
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
      {ask.isOver ? (
        <OverChoices ask={ask} box={box} hasNext={props.hasNext} onDrop={props.onDrop} />
      ) : (
        <div className="flex justify-end gap-4 text-xs">
          {ask.more && !told ? (
            <InlineButton tone="muted" onClick={() => setTold(true)}>
              <T>Tell me more</T>
            </InlineButton>
          ) : null}
          {thread && shellKey(thread) !== props.here ? <OpenThread thread={thread} /> : null}
          <InlineButton tone="muted" disabled={box.sending} onClick={props.onSkip}>
            <T>Not now</T>
          </InlineButton>
        </div>
      )}
    </div>
  );
}

export interface AskBoxHandle {
  readonly focus: () => void;
  /** Adds what was typed while nothing had the keys. */
  readonly type: (text: string) => void;
}

const nothing = () => {};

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

/**
 * The message box while it answers a question: the parts and the sizes of the ordinary one
 * (ChatComposer.tsx), without what an answer cannot carry.
 */
export function AskBox(props: {
  readonly ask: Ask;
  readonly box: AskBoxState;
  readonly ref?: Ref<AskBoxHandle>;
  /** Makes it an ordinary message box again; it then names the question it answers. */
  readonly onLeave?: (() => void) | undefined;
  /** An answer carries words only, so a pasted picture goes to the message box of a chat. */
  readonly onPictures: (files: File[]) => void;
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
  const attach = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const { files, unreadyImages } = splitTransferredFiles(event.clipboardData);
    if (files.length + unreadyImages === 0 || event.clipboardData.getData("text/plain")) return;
    event.preventDefault();
    if (files.length > 0) return props.onPictures(files);
    toastManager.add({
      type: "error",
      title: gt`The pasted image has not finished copying. Paste again in a moment.`,
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Safari ends a composition before the Enter that confirms it, which then has this code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && onLeave) {
      // It would stop the captain's run.
      event.preventDefault();
      if (box.words === "") onLeave();
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    box.send();
  };
  return (
    <form
      ref={focusUnlessTyping}
      onSubmit={(event) => {
        event.preventDefault();
        box.send();
      }}
      data-testid="ask-box"
    >
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <div className={composerMainSurfaceClassName()}>
            {onLeave ? (
              <div className="-mb-1.5 flex items-center justify-between gap-2 ps-4 pe-2 pt-2 text-xs text-muted-foreground">
                <span className="max-w-xs min-w-0 truncate" dir={textDirection(ask.question)}>
                  {ask.question}
                </span>
                <button
                  type="button"
                  aria-label={gt`Message ${{ name: ask.by.name }} instead`}
                  onClick={onLeave}
                  className="flex h-7 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            ) : null}
            <div className="px-4 pt-3.5 pb-2 sm:pt-4">
              {picked?.description ? (
                <p
                  tabIndex={0}
                  className="max-h-40 overflow-y-auto pb-2 text-xs/4.5 text-muted-foreground wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  dir={textDirection(picked.description)}
                >
                  {picked.description}
                </p>
              ) : null}
              <textarea
                ref={field}
                className="block field-sizing-content max-h-50 min-h-[round(up,2lh,1px)] w-full resize-none bg-transparent font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) leading-relaxed text-foreground wrap-anywhere outline-none placeholder:text-placeholder max-sm:pointer-coarse:text-(length:--font-size-prompt-touch)"
                rows={2}
                dir="auto"
                aria-label={gt`Your answer`}
                placeholder={onLeave ? gt`Your answer` : gt`Message ${{ name: ask.by.name }}`}
                value={box.words}
                readOnly={!ask.allowWords}
                disabled={box.sending}
                onChange={(event) => box.write(event.target.value)}
                onPaste={attach}
                onKeyDown={onKeyDown}
              />
            </div>
            <div className="flex items-center justify-end px-2 pb-2">
              <ComposerPrimaryActions
                compact={false}
                canOperateThread
                pendingAction={null}
                isRunning={false}
                canInterrupt={false}
                isSendBusy={box.sending}
                sendDisabledReason={ask.isOver ? gt`This no longer waits for an answer.` : null}
                isEnvironmentUnavailable={false}
                isPreparingWorktree={false}
                hasSendableContent={box.canSend}
                onPreviousPendingQuestion={nothing}
                onInterrupt={nothing}
              />
            </div>
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </form>
  );
}
