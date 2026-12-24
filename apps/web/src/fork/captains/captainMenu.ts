/** Fork: what a thread's menu and the command palette offer for captains and crews. */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ContextMenuItem, LocalApi } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { readThreadShell } from "../../state/entities";
import {
  addToCrew,
  moveCaptain,
  openCaptainDialog,
  removeFromCrew,
  saveCaptain,
} from "./captainActions";
import { readCaptains } from "./captainsState";

export type CaptainMenuId =
  | "captain:make"
  | "captain:edit"
  | "captain:up"
  | "captain:down"
  | "captain:return"
  | "crew"
  | `crew:add:${string}`
  | "crew:remove";

export const isCaptainMenuId = (id: string): id is CaptainMenuId =>
  id.startsWith("captain:") || id === "crew" || id.startsWith("crew:");

type Items<Id extends string> = ReadonlyArray<ContextMenuItem<Id | CaptainMenuId>>;

/** A captain stands apart from the thread list, so what arranges that list is not offered for one. */
const NOT_FOR_CAPTAINS: ReadonlySet<string> = new Set([
  "new-thread-on-branch",
  "pin",
  "unpin",
  "settle",
  "unsettle",
  "auto-settle",
  "snooze",
  "unsnooze",
  "groups",
  "group",
  "ungroup",
  "rename",
  "regenerate-title",
  "turn-into-project",
]);

/** A thread's menu with what captains and crews add: first for a captain, else above Copy. */
export function withCaptainMenu<Id extends string>(
  items: ReadonlyArray<ContextMenuItem<Id>>,
  ref: ScopedThreadRef,
  m: MessageResolver,
): Items<Id> {
  const own = captainMenuItems(ref, m);
  if (own.some((item) => item.id === "captain:edit")) {
    const rest = items.filter((item) => !NOT_FOR_CAPTAINS.has(item.id));
    return [
      ...own,
      ...rest.map((item, index) => (index === 0 ? { ...item, separatorBefore: true } : item)),
    ];
  }
  const at = items.findIndex((item) => item.id === "copy-thread");
  return at < 0 ? [...items, ...own] : [...items.slice(0, at), ...own, ...items.slice(at)];
}

/** The local menu's `show`, for a thread's own menu. */
export const showThreadMenu =
  (api: LocalApi, ref: ScopedThreadRef, m: MessageResolver) =>
  <Id extends string>(
    items: ReadonlyArray<ContextMenuItem<Id>>,
    ...rest: MenuPlacement
  ): Promise<Id | CaptainMenuId | null> =>
    api.contextMenu.show(withCaptainMenu(items, ref, m), ...rest);

type MenuPlacement =
  Parameters<LocalApi["contextMenu"]["show"]> extends [unknown, ...infer Rest] ? Rest : never;

function captainMenuItems(
  ref: ScopedThreadRef,
  m: MessageResolver,
): ReadonlyArray<ContextMenuItem<CaptainMenuId>> {
  const thread = readThreadShell(ref);
  if (!thread || thread.lineage.relationshipToParent === "subagent") return [];
  const { captains } = readCaptains();
  if (thread.captain) {
    const index = captains.findIndex((entry) => entry.key === scopedThreadKey(ref));
    return [
      { id: "captain:edit", label: m(msg("Edit captain")), icon: "pencil" },
      ...(index > 0 ? [{ id: "captain:up" as const, label: m(msg("Move up")) }] : []),
      ...(index >= 0 && index < captains.length - 1
        ? [{ id: "captain:down" as const, label: m(msg("Move down")) }]
        : []),
      { id: "captain:return", label: m(msg("Return to an ordinary thread")) },
    ];
  }
  const own = thread.crew ? scopedThreadKey(thread.crew.captain) : null;
  const others = captains.filter((entry) => entry.key !== own);
  return [
    {
      id: "captain:make",
      label: m(msg("Make a captain")),
      icon: "user-plus",
      separatorBefore: true,
    },
    ...(others.length > 0
      ? [
          {
            id: "crew" as const,
            label: m(msg("Add to crew")),
            icon: "list-tree",
            children: others.map((entry) => ({
              id: `crew:add:${entry.key}` as const,
              label: entry.captain.name,
            })),
          },
        ]
      : []),
    ...(own === null
      ? []
      : [{ id: "crew:remove" as const, label: m(msg("Remove from crew")), icon: "ungroup" }]),
  ];
}

export async function runCaptainMenu(ref: ScopedThreadRef, id: CaptainMenuId): Promise<void> {
  const { captains, captainByKey } = readCaptains();
  const index = captains.findIndex((entry) => entry.key === scopedThreadKey(ref));
  const neighbour = captains[index + (id === "captain:up" ? -1 : 1)];
  if (id === "captain:make" || id === "captain:edit") openCaptainDialog(ref);
  else if (id === "captain:return") await saveCaptain(ref, null);
  else if (id === "crew:remove") await removeFromCrew(ref);
  else if (id.startsWith("crew:add:")) {
    const captain = captainByKey.get(id.slice("crew:add:".length));
    if (captain) await addToCrew(ref, captain);
  } else if (neighbour && id !== "crew") await moveCaptain(scopedThreadKey(ref), neighbour.key);
}
