/**
 * Fork: where a moved thread went. The source thread is renamed and
 * settled on its own server; this client also remembers the destination so
 * the source thread can show a banner that opens the new one. Other clients
 * learn the move from the source's "Moved to <machine> · " title.
 */
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, MonitorUpIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import type { ComposerBannerStackItem } from "../../components/chat/ComposerBannerStack";
import { Button } from "../../components/ui/button";
import { useThreadShell } from "../../state/entities";

export interface MovedThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly machine: string;
}

const STORAGE_KEY = "t3code-fork:moved-threads:v1";
const listeners = new Set<() => void>();
/** Moves under way from this client, by source thread. */
const moving = new Map<string, string>();
let movingVersion = 0;

function readAll(): Record<string, MovedThread> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, MovedThread>) : {};
  } catch {
    return {};
  }
}

const keyOf = (ref: ScopedThreadRef) => `${ref.environmentId}/${ref.threadId}`;

function notify() {
  movingVersion += 1;
  for (const listener of listeners) listener();
}

export function recordMovedThread(source: ScopedThreadRef, target: MovedThread): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [keyOf(source)]: target }));
  } catch {}
  notify();
}

export function setThreadMoving(source: ScopedThreadRef, machine: string | null): void {
  if (machine === null) moving.delete(keyOf(source));
  else moving.set(keyOf(source), machine);
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function readSnapshot() {
  try {
    return `${movingVersion}:${localStorage.getItem(STORAGE_KEY) ?? ""}`;
  } catch {
    return String(movingVersion);
  }
}

const MOVED_TITLE = /^Moved to (.+?) · /;

type MoveState =
  | { readonly state: "moving"; readonly machine: string }
  | { readonly state: "moved"; readonly machine: string; readonly target: MovedThread | null };

function useMoveState(threadRef: ScopedThreadRef | null): MoveState | null {
  useSyncExternalStore(subscribe, readSnapshot);
  const title = useThreadShell(threadRef)?.title ?? "";
  if (threadRef === null) return null;
  const machine = moving.get(keyOf(threadRef));
  if (machine !== undefined) return { state: "moving", machine };
  const target = readAll()[keyOf(threadRef)] ?? null;
  if (target) return { state: "moved", machine: target.machine, target };
  const fromTitle = MOVED_TITLE.exec(title)?.[1];
  return fromTitle ? { state: "moved", machine: fromTitle, target: null } : null;
}

/** Why the composer is closed on a thread that moved away, or null. */
export function useMovedThreadSendBlockReason(threadRef: ScopedThreadRef | null): string | null {
  const gt = useGT();
  const move = useMoveState(threadRef);
  if (move === null) return null;
  return move.state === "moving"
    ? gt("Moving to {machine}", { machine: move.machine })
    : gt("Continues on {machine}", { machine: move.machine });
}

/** Upstream's handoff notice, for the fork's move: under way, then where it continues. */
export function useMovedThreadBanner(
  threadRef: ScopedThreadRef | null,
): ComposerBannerStackItem | null {
  const navigate = useNavigate();
  const gt = useGT();
  const move = useMoveState(threadRef);
  if (move === null) return null;
  const { machine } = move;
  if (move.state === "moving") {
    return {
      id: "fork-moved-thread:moving",
      variant: "info",
      icon: <MonitorUpIcon />,
      title: gt("Moving to {machine}…", { machine }),
    };
  }
  const target = move.target;
  return {
    id: "fork-moved-thread",
    variant: "info",
    icon: <MonitorUpIcon />,
    title: gt("This thread continues on {machine}", { machine }),
    description: gt("This copy is read-only."),
    ...(target
      ? {
          actions: (
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId: target.environmentId, threadId: target.threadId },
                })
              }
            >
              {gt("Open on {machine}", { machine })}
              <ArrowUpRightIcon />
            </Button>
          ),
        }
      : {}),
  };
}
