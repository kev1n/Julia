import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ListIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Replied, Said, type Speaker, Words } from "./AskChat";
import { openCaptainDialog } from "./captainActions";
import { CaptainPortrait } from "./CaptainPortrait";
import { needsYouAtom, needText, outsideAsksAtom, useCaptains } from "./captainsState";
import { NeedChat, speakerOf } from "./NeedChat";
import { useAskDrafts } from "./useAskDrafts";

function NothingWaits() {
  const navigate = useNavigate();
  const gt = useGT();
  const first = useCaptains().captains[0];
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <T>Nothing needs you</T>
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button
          variant="outline"
          onClick={() => {
            if (!first) return openCaptainDialog(null);
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(
                scopeThreadRef(first.thread.environmentId, first.thread.id),
              ),
            });
          }}
        >
          {first ? gt`Message ${{ name: first.captain.name }}` : gt`New captain`}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

interface Answered {
  readonly key: string;
  readonly by: Speaker;
  readonly question: string;
  readonly answer: string;
}

/** Every open question in one line each, to go straight to one. */
function AllNeeds({ needs, onPick }: { needs: ReadonlyArray<Need>; onPick: (need: Need) => void }) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="sm" className="ms-auto" aria-label={gt`All questions`}>
            <ListIcon />
            <span className="tabular-nums">{needs.length}</span>
          </Button>
        }
      />
      <PopoverPopup align="end" width="lg" padding="none">
        <ul className="max-h-[min(32rem,70vh)] overflow-y-auto p-1">
          {needs.map((need) => {
            const { name, face } = speakerOf(need);
            const text = needText(need, m);
            return (
              <li key={need.key}>
                <button
                  type="button"
                  className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                  onClick={() => {
                    setOpen(false);
                    onPick(need);
                  }}
                >
                  {face === null ? null : <CaptainPortrait face={face} className="size-5" />}
                  <span className="min-w-0 truncate" dir={textDirection(text)}>
                    {face === null ? `${name}: ${text}` : text}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * Fork: everything that waits on the user, over all captains, threads and machines, as a chat: one
 * question at a time, and the next once it is answered or put off.
 */
export function NeedsYouPage() {
  const needs = useAtomValue(needsYouAtom);
  const drafts = useAskDrafts(needs);
  const failed = useAtomValue(outsideAsksAtom).flatMap(({ sources }) =>
    sources.flatMap(({ label, error }) => (error ? [{ label, error }] : [])),
  );
  const { captain } = useSearch({ from: "/_chat/needs-you" });
  const [answered, setAnswered] = useState<ReadonlyArray<Answered>>([]);
  const [sent, setSent] = useState<ReadonlyArray<string>>([]);
  const [putOff, setPutOff] = useState<ReadonlySet<string>>(new Set());
  const [pickedKey, setPickedKey] = useState<string | null>(null);

  // A list still holds what was just answered until it is read again. A question that left the list
  // and comes back is a new one.
  const listed = new Set(needs.map(({ key }) => key));
  if (sent.some((key) => !listed.has(key))) setSent(sent.filter((key) => listed.has(key)));
  if ([...putOff].some((key) => !listed.has(key)))
    setPutOff(new Set([...putOff].filter((key) => listed.has(key))));
  const open = needs.filter(({ key }) => !sent.includes(key));
  const inTurn = open.filter(({ key }) => !putOff.has(key));
  const current =
    open.find(({ key }) => key === pickedKey) ??
    (captain ? inTurn.find((need) => need.captain?.key === captain) : undefined) ??
    inTurn[0] ??
    null;
  const earlier = answered.map(({ key, by, question, answer }) => (
    <div key={key} className="flex flex-col gap-4">
      <Said by={by}>
        <Words text={question} />
      </Said>
      <Replied text={answer} />
    </div>
  ));
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader backToThreads electron={isElectron}>
        <h1 className="truncate text-sm font-medium">
          <T>Needs you</T>
        </h1>
        {open.length > 0 ? <AllNeeds needs={open} onPick={({ key }) => setPickedKey(key)} /> : null}
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col bg-background" data-testid="needs-you">
        {failed.map(({ label, error }) => (
          <p
            key={label}
            role="status"
            className="mx-auto w-full max-w-3xl px-5 pt-3 text-xs text-muted-foreground wrap-anywhere"
          >
            {label}: {error}
          </p>
        ))}
        {current ? (
          <NeedChat
            key={current.key}
            need={current}
            earlier={earlier}
            drafts={drafts}
            onAnswered={(said) => {
              // The user can be at another question by now.
              setPickedKey((key) => (key === current.key ? null : key));
              // What holds a thread's run has one key for each thread; its next question follows at once.
              if (current.type === "outside" || current.ask.type === "sentence")
                setSent((before) => [...before, current.key]);
              setAnswered((before) => [
                ...before,
                {
                  key: `${before.length}:${current.key}`,
                  by: speakerOf(current),
                  ...said,
                },
              ]);
            }}
            onTouch={() => setPickedKey(current.key)}
            onSkip={() => {
              setPickedKey(null);
              setPutOff((before) => new Set(before).add(current.key));
            }}
          />
        ) : open.length > 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>The rest waits</T>
              </EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" onClick={() => setPutOff(new Set())}>
                <T>Go through them again</T>
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <NothingWaits />
        )}
      </div>
    </SidebarInset>
  );
}
