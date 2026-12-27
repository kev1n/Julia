import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type Ask, isAnswerable, speakerOf } from "@t3tools/client-runtime/state/asks";
import type { NeedQueue } from "@t3tools/client-runtime/state/need-queue";
import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ListIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { SidebarInset } from "../../components/ui/sidebar";
import { toastManager } from "../../components/ui/toast";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { useSidebarPendingFileDropStore } from "../../sidebarPendingFileDropStore";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { TicketPlaceContext } from "../tickets/TicketText";
import { AskBox, type AskBoxHandle, AskQuestion, Exchange } from "./AskChat";
import { openCaptainDialog } from "./captainActions";
import { CaptainPortrait } from "./CaptainPortrait";
import { needText, outsideAsksAtom, useCaptains } from "./captainsState";
import { useNeedQueue } from "./useNeedQueue";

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

/** Its tickets are those of the machine that asks. This page has no panel of its own. */
const ticketPlaceOf = ({ thread, chat }: Ask) => ({
  environmentId: (thread ?? chat)?.environmentId ?? null,
  panel: null,
});

const LANE_CLASS = "mx-auto w-full max-w-(--chat-content-max-width)";

/** One question after what was answered before it, and the message box that answers it. */
function CurrentNeed({ queue }: { queue: NeedQueue }) {
  const gt = useGT();
  const navigate = useNavigate();
  const field = useRef<AskBoxHandle>(null);
  const { ask, box } = queue;
  if (ask === null || box === null) return null;
  const takePictures = (files: File[]) => {
    if (ask.chat === null) {
      toastManager.add({ type: "error", title: gt`An answer cannot carry a picture.` });
      return;
    }
    const target = scopeThreadRef(ask.chat.environmentId, ask.chat.id);
    useSidebarPendingFileDropStore.getState().queuePendingFileDrop({ target, files });
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) });
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto px-5">
        <div className={cn(LANE_CLASS, "flex flex-1 flex-col justify-end gap-4 py-6")}>
          {queue.answered.map((answered) => (
            <TicketPlaceContext
              key={answered.key}
              value={{ environmentId: answered.environmentId, panel: null }}
            >
              <Exchange {...answered} />
            </TicketPlaceContext>
          ))}
          <AskQuestion
            key={ask.askKey}
            ask={ask}
            box={box}
            onPick={(option) => {
              box.pick(option);
              // Enter then sends it.
              field.current?.focus();
            }}
            onSkip={queue.skip}
            onDrop={queue.drop}
            hasNext={queue.hasNext}
          />
        </div>
      </div>
      {isAnswerable(ask) ? (
        <div className="px-5 pb-5">
          <AskBox key={ask.askKey} ref={field} ask={ask} box={box} onPictures={takePictures} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Fork: everything that waits on the user, over all captains, threads and machines, as a chat: one
 * question at a time, and the next once it is answered or put off.
 */
export function NeedsYouPage() {
  const queue = useNeedQueue();
  const { open } = queue;
  const failed = useAtomValue(outsideAsksAtom).flatMap(({ sources }) =>
    sources.flatMap(({ label, error }) => (error ? [{ label, error }] : [])),
  );
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader backToThreads electron={isElectron}>
        <h1 className="truncate text-sm font-medium">
          <T>Needs you</T>
        </h1>
        {open.length > 0 ? <AllNeeds needs={open} onPick={({ key }) => queue.pick(key)} /> : null}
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
        {queue.ask ? (
          <TicketPlaceContext value={ticketPlaceOf(queue.ask)}>
            <CurrentNeed queue={queue} />
          </TicketPlaceContext>
        ) : open.length > 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>The rest waits</T>
              </EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" onClick={queue.goAgain}>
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
