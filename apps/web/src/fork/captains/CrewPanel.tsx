import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  CREW_GROUPS,
  firstSentenceLine,
  type CrewGroup,
  type CrewMember,
} from "@t3tools/client-runtime/state/captains";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { visibleThreadPullRequests } from "@t3tools/client-runtime/thread-pull-requests";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { useState } from "react";

import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { RelativeTime } from "../../components/RelativeTime";
import { Button } from "../../components/ui/button";
import { CollapsibleSectionHeader } from "../../components/ui/collapsible-section-header";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { ScrollArea } from "../../components/ui/scroll-area";
import { Spinner } from "../../components/ui/spinner";
import { useComposerHandleContext } from "../../composerHandleContext";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { RowWithTickets } from "../tickets/RowWithTickets";
import { TicketText } from "../tickets/TicketText";
import { ACCENT_TEXT } from "./accent";
import { removeFromCrew } from "./captainActions";
import { askText, useCaptainOfChat } from "./captainsState";

const GROUP_LABEL: Record<CrewGroup, string | Msg> = {
  needs_you: msg("Needs you"),
  running: msg({ context: "crew threads at work" })`Running`,
  open: msg({ context: "crew threads whose job is not closed" })`Open`,
  closed: msg({ context: "crew threads whose job is closed" })`Closed`,
};

/** What the row says under its title: the ask, how the job closed, or its last reply. */
function useMemberLine(member: CrewMember): { readonly text: string; readonly asks: boolean } {
  const m = useMessages();
  const ask = member.asks[0];
  if (ask) return { text: askText(ask, m), asks: true };
  if (member.job.outcome) return { text: member.job.outcome, asks: false };
  const reply = member.thread.source.latestVisibleMessage;
  return {
    text: reply?.role === "assistant" ? firstSentenceLine(reply.text) : "",
    asks: false,
  };
}

function CrewRow({ member, panel }: { member: CrewMember; panel: ScopedThreadRef }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { thread, job } = member;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const line = useMemberLine(member);
  const pullRequest = visibleThreadPullRequests(thread.pullRequests).at(-1);
  const open = () =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  const showMenu = (position: { x: number; y: number }, source: ContextMenuSource) =>
    void (async () => {
      const clicked = await settlePromise(
        async () =>
          (await readLocalApi()?.contextMenu.show(
            [
              { id: "open", label: gt`Open thread` },
              { id: "remove", label: gt`Remove from crew` },
            ],
            position,
            source,
          )) ?? null,
      );
      if (clicked._tag === "Failure") return;
      if (clicked.value === "open") open();
      if (clicked.value === "remove") await removeFromCrew(ref);
    })();
  return (
    <li className="list-none">
      <RowWithTickets
        label={[thread.title, line.text].join(" ")}
        place={{ environmentId: thread.environmentId, panel }}
        onClick={open}
        onContextMenu={(event) => {
          event.preventDefault();
          showMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
        }}
        className="flex flex-col rounded-lg px-2.5 py-2"
      >
        <span className="flex w-full min-w-0 items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate font-medium" dir={textDirection(thread.title)}>
            <TicketText text={thread.title} />
          </span>
          {pullRequest ? (
            <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
              <PullRequestGlyph.pullRequest className="size-3.5" />#{pullRequest.number}
            </span>
          ) : null}
          <span className="flex w-14 shrink-0 justify-end text-xs text-muted-foreground tabular-nums">
            {member.group === "running" ? (
              <Spinner
                size="xs"
                tone="accent"
                aria-label={gt({ context: "thread status" })`Working`}
              />
            ) : (
              <RelativeTime
                timestamp={
                  thread.latestRun?.completedAt ?? thread.latestRun?.requestedAt ?? thread.createdAt
                }
              />
            )}
          </span>
        </span>
        <span className="flex w-full min-w-0 gap-1.5 text-xs/5 text-muted-foreground empty:hidden">
          {job.state === "open" ? null : (
            <span className="shrink-0 text-foreground">
              {job.state === "delivered"
                ? gt({ context: "a job's state" })`Delivered`
                : gt({ context: "a job's state" })`Dropped`}
            </span>
          )}
          {line.text ? (
            <span
              className={cn("min-w-0 flex-1 truncate", line.asks && ACCENT_TEXT)}
              dir={textDirection(line.text)}
            >
              <TicketText text={line.text} />
            </span>
          ) : null}
        </span>
      </RowWithTickets>
    </li>
  );
}

function NoCrew({ name }: { name: string }) {
  const gt = useGT();
  const composer = useComposerHandleContext();
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyTitle>
          <T>No crew yet</T>
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={() => composer?.current?.focusAtEnd()}>
          {gt`Message ${{ name }}`}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** Fork: the captain's threads in the right panel, what needs the user first (FORK.md "Captains"). */
export function CrewPanel({ threadRef }: { threadRef: ScopedThreadRef }) {
  const m = useMessages();
  const entry = useCaptainOfChat(threadRef);
  const [folded, setFolded] = useState<ReadonlySet<CrewGroup>>(() => new Set(["closed"]));
  if (entry === null) return null;
  if (entry.crew.length === 0) return <NoCrew name={entry.captain.name} />;
  const toggle = (group: CrewGroup) =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  return (
    <ScrollArea className="min-h-0 flex-1" data-testid="crew-panel">
      <div className="flex flex-col gap-3 p-2">
        {CREW_GROUPS.map((group) => {
          const members = entry.crew.filter((member) => member.group === group);
          if (members.length === 0) return null;
          return (
            <section key={group}>
              <CollapsibleSectionHeader
                variant="panel"
                expanded={!folded.has(group)}
                onClick={() => toggle(group)}
                accessory={<span className="font-normal tabular-nums">{members.length}</span>}
              >
                {m(GROUP_LABEL[group])}
              </CollapsibleSectionHeader>
              {folded.has(group) ? null : (
                <ul className="flex flex-col gap-px">
                  {members.map((member) => (
                    <CrewRow key={member.key} member={member} panel={threadRef} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </ScrollArea>
  );
}
