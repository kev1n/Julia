// oxlint-disable effecttsgo/node-builtin-import -- persists fork records with Node built-ins outside the Effect runtime
/**
 * Fork: a machine's own captain records, in `fork-captains.json`: the crew reports its captains have
 * not read yet, those its crew threads still owe a captain, and who the captains of its crew threads
 * are when they live on other machines.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { CaptainBrief } from "@t3tools/contracts/crewBrief";
import type { CrewJobState, CrewThreadRef } from "@t3tools/contracts/captain";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";

import type { CrewReport } from "./crewModel.ts";

interface Inbox {
  readonly reports: ReadonlyArray<CrewReport>;
  /**
   * The first `count` reports as one message, fixed before it is sent. A restart between the send
   * and this record's removal sends the same command again, which the orchestrator answers with
   * the first one's receipt.
   */
  readonly batch?: { readonly count: number; readonly attempt: number };
}

/** A run whose end a captain must still hear of. It is told from the thread when it is sent. */
export interface OwedReport {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly endedAt: number;
  readonly captain: CrewThreadRef;
  readonly job: CrewJobState;
}

interface CrewFile {
  /** Oldest first, and of one thread sent in that order. */
  readonly owed: ReadonlyArray<OwedReport>;
  /** By the captain's thread id. */
  readonly inbox: Record<string, Inbox>;
  /** The end of the last run each crew thread reported to a captain here, so a repeat is dropped. */
  readonly seen: Record<string, number>;
  readonly briefs: Record<string, CaptainBrief>;
  /**
   * Captains and crew threads that went on in another thread, by the one they left: those from here,
   * and the captains other machines told of.
   */
  readonly moves: Record<string, CrewMoved>;
}

interface CrewMoved {
  readonly from: CrewThreadRef;
  readonly to: CrewThreadRef;
  /** For a captain that left from here: whose crew must be told, and the machines that were. */
  readonly brief?: CaptainBrief;
  readonly told: ReadonlyArray<string>;
}

const EMPTY: CrewFile = { owed: [], inbox: {}, seen: {}, briefs: {}, moves: {} };

let path: string | null = null;
let here: EnvironmentId | null = null;

export const openStore = (userdataDir: string, environmentId: EnvironmentId) => {
  path = NodePath.join(userdataDir, "fork-captains.json");
  here = environmentId;
};
/** This machine, once its records are open. */
export const thisMachine = () => here;

export const refKey = (ref: CrewThreadRef) => `${ref.environmentId}:${ref.threadId}`;

export function readStore(): CrewFile {
  if (path === null || !NodeFS.existsSync(path)) return EMPTY;
  return { ...EMPTY, ...(JSON.parse(NodeFS.readFileSync(path, "utf8")) as Partial<CrewFile>) };
}

function updateStore(update: (file: CrewFile) => CrewFile) {
  if (path === null) throw new Error("The captains' records are not open yet.");
  const before = readStore();
  const after = update(before);
  if (after === before) return;
  NodeFS.writeFileSync(`${path}.tmp`, JSON.stringify(after), { mode: 0o600 });
  NodeFS.renameSync(`${path}.tmp`, path);
}

export const oweReports = (reports: ReadonlyArray<OwedReport>) =>
  updateStore((file) => {
    const known = new Set(file.owed.map(({ runId }) => runId));
    const added = reports.filter(({ runId }) => !known.has(runId));
    return added.length === 0 ? file : { ...file, owed: [...file.owed, ...added] };
  });

export const settleReport = (runId: RunId) =>
  updateStore((file) => ({ ...file, owed: file.owed.filter((report) => report.runId !== runId) }));

/** Keeps the report for its captain, unless this run, or a later one, was reported already. */
export const keepReport = (report: CrewReport) =>
  updateStore((file) => {
    const key = `${report.captainThreadId} ${refKey(report.thread)}`;
    if ((file.seen[key] ?? -1) >= report.endedAt) return file;
    const inbox = file.inbox[report.captainThreadId] ?? { reports: [] };
    return {
      ...file,
      seen: { ...file.seen, [key]: report.endedAt },
      inbox: {
        ...file.inbox,
        [report.captainThreadId]: { ...inbox, reports: [...inbox.reports, report] },
      },
    };
  });

/** Changes a captain's inbox as it is now; an empty one is removed. */
export const updateInbox = (captainThreadId: string, update: (inbox: Inbox) => Inbox) =>
  updateStore((file) => {
    const { [captainThreadId]: current, ...others } = file.inbox;
    if (current === undefined) return file;
    const inbox = update(current);
    return {
      ...file,
      inbox: inbox.reports.length === 0 ? others : { ...others, [captainThreadId]: inbox },
    };
  });

/** Keeps who a captain on another machine is; one here is read from its own thread. */
export const keepBrief = (captain: CrewThreadRef, brief: CaptainBrief) =>
  updateStore((file) =>
    captain.environmentId === here ||
    JSON.stringify(file.briefs[refKey(captain)]) === JSON.stringify(brief)
      ? file
      : { ...file, briefs: { ...file.briefs, [refKey(captain)]: brief } },
  );

export const keepMove = (move: CrewMoved) =>
  updateStore((file) => ({ ...file, moves: { ...file.moves, [refKey(move.from)]: move } }));

/** Where the captain is now, after every move this machine has heard of, in whatever order. */
export function whereNow(captain: CrewThreadRef): CrewThreadRef {
  const { moves } = readStore();
  let ref = captain;
  for (let move = moves[refKey(ref)]; move !== undefined; move = moves[refKey(ref)]) ref = move.to;
  return ref;
}
