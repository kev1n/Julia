# Julia: a T3 Code fork

Julia is a fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code) for
people who run T3 Code on several Macs (and an Android phone) and want them to work as one fleet.
The fork branch is always "the newest numbered upstream release plus a short list of fork
commits", rebased by a daily job on one of the Macs (the build Mac), which also builds and publishes
the release every other Mac installs. The rebased branch is force-pushed, so its history is
rewritten onto every upstream release: rebase your own work onto it rather than merging it.

Everything personal (your repository, host names, labels, signing keys, cloud accounts) lives in
local config files on your machines, never in the repository: see [Configuration](#configuration).
Without them the features that need them are off, never broken.

## Features

**Auto placement** (`apps/web/src/fork/autoPlacement/`, `packages/shared/src/machineChoice.ts`). New threads default to Auto. Auto picks the machine
(eligible: connected, has the project, the draft's provider instance usable there, Auto preference
not "Manual only"; laptops stay out until their preference is set) with the fewest running threads
for its size (threads there, plus this one, divided by total memory, so a 40 GB machine takes a bit
over twice a 17 GB one's share), then by most available memory, then most free disk. Each machine keeps its own preference in its server
settings (`autoWeight`; Settings > Connections writes it on that machine), so the fleet hub reads
the same value when it places agents' tasks and threads (Remote subagents, below); preferences saved
per client before this are not carried over. The composer's existing machine chip names the machine
(`studio-b`), and its tooltip says why (`Auto chose studio-b: fewest agents for its size`). With no eligible
machine the chip says so and sending asks you to pick one.

**Codex default** (`apps/server/src/fork/codexDefaults.ts`). Codex's catalog marks GPT-6.2-Sol as
its default model and High as that model's default reasoning, so a new Codex chat on any
client starts there. A model you already chose for Codex in a draft is kept.

**Machine pictures** (`apps/web/src/fork/machinePictures/`). MacBook Pro 16 (space black) and
Mac mini product pictures wherever T3 draws a laptop or Mac mini environment icon (environment
lists, icon picker, composer, sidebar), bundled in the app; environment lists draw them large
enough to read.

**Accounts behind a proxy** (`apps/server/src/usage/LinkedUsageProviderRegistry.ts`,
`packages/shared/src/accountChoice.ts`). Several accounts per provider run through one instance on
a CLIProxyAPI proxy (README.md, Pooling accounts), which picks the account for every request; T3
Code picks none. An instance linked to the proxy's hub (`usageLimitSourceId`, **Usage from hub** on
its settings page) reports the hub's accounts instead of its own login, and is used up once every
account for its driver has a limit under 5% left (at 99% of a week the session may be fresh, but a
turn needs more than 1%) or is cooling down; a hub that cannot be read leaves it unknown. Three
things act on that: limited threads continue elsewhere (below), the sync's auto-fix chat skips the
model, and new threads start on upstream's Fallback model (`fallbackModelSelection`, Settings >
Threads) when their default model (`defaultModelSelection`) runs on that instance. The fallback
replaces the default model only, so set both: without a default, a new thread keeps the model last
used.

**Delegates held at a usage limit** (`apps/server/src/fork/delegateHubs.ts`). After a usage limit,
upstream holds every delegated start on that instance until the reset the error named, hours or days
away, even when another account behind the proxy has room. The fork carries upstream's open fix
(pingdotgg/t3code#59794), which ends a hold when a newer turn on the instance succeeds or the hub
reports an account with room, and adds three things it lacks. The hub is the one the instance is
linked to: a proxy on the same machine has another address than the hub, which is all upstream
compares. And while a delegate waits, the server reads the hub every 5 minutes: otherwise hubs are
read only while someone looks at T3, so a machine nobody watches held its delegates until a restart,
and a waiting update with them. And an account has room by the rule above, so another model's
cooldown or a used-up extra-spend budget holds nothing. A hold on one of Claude's named weekly
windows (`seven_day_opus`) ends only with a newer turn on that model or its reset, as upstream has
it.

**Claude plan tier** (`apps/server/src/fork/claudePlanTier.ts`). Claude Code reports every Max plan
as `Claude Max`, so upstream's own labels never reach Ultra. The server adds the rate-limit tier
(`default_claude_max_20x`) from Claude Code's profile file `.claude.json` (no credentials). An
unknown tier keeps the plan as reported.

**Codex and Claude Code update themselves** (`apps/server/src/fork/providerAutoUpdate.ts`). A new
model can need a newer CLI, and upstream only offers an Update button per machine. When the
server's update check finds a newer version that it can install, it runs that same update itself
(a version this T3 Code release marks broken is not installed):

- Codex gets the newest release at once.
- Claude Code ships almost daily and every agent runs on it, so it gets the newest release that
  npm has listed for at least three days, installed by exact version (`claude install <version>`,
  the native installer). A bad release is usually replaced before it is three days old.

Running sessions keep their binary; new ones use the new CLI. One attempt per version until the
server restarts, a planned restart waits for a running install, and Settings > General > Check
for provider updates off turns it off. Upstream cannot trace an asdf shim to its npm install and
leaves it manual-only; the fork follows the shim with `asdf which`.
**Continue limited threads on another account** (`apps/server/src/fork/limitFailover.ts`). When a
turn stops on a usage limit, the server forks the thread into a new tab of the same chat (title
unchanged) and sends it "continue where you left off" on the first model in Settings > General >
Continue limited threads on another account whose provider has an account other than the limited
one with usage left, on the one with the most left. The default list is Claude Opus 5.5, then
GPT-6.2 Sol; on by default. Replacements must support the chosen model and options, and only
global or matching model-family quota windows determine its capacity. App-owned subagents retry
in their existing thread on a compatible account (`accountWithLimitLeft.ts`), bounded to three
continuations within five minutes. Stop cancels recovery. Parents with outstanding delegate results
stay in place and can receive those results on a compatible account, preserving task ownership.
The source thread's limit recovery is set off for a forked run, which marks
it handled and keeps auto-resume from also resuming it, and names the new tab (`continuedIn`), so
every client shows the source as finished instead of Limited and drops its recovery banner. The
source names the new tab before that tab gets its first message, so nothing reading the source
(an external bridge that settles a finished run) sees it finished while its work runs unnamed; a
source naming a tab with no first message yet stays in the sweep, settled or not, until that
message is sent (until the limit resets), and auto-resume never resumes a source that names a
tab. Only a
thread no fallback could take reads Limited; with no account left anywhere, auto-resume and snooze
apply as before. The web "Usage limit reached" alert waits 12 seconds (past one sweep) and is
dropped if the thread moved meanwhile. Top-level failover runs inside upstream's usage-limit
sweep; child recovery is reserved when the failed turn commits. Both work with no client connected and
survives restarts; its command ids derive from the failed run, so a sweep cut short repeats the
same commands, except the tab's first message, which gets a new command id per attempt (a rejected
command id stays rejected) under one fixed message id. The phone has the switch (Settings > Threads); the model list is on desktop and web.

A tab moved from Claude to Codex goes back by itself (`apps/server/src/fork/limitFailoverReturn.ts`).
The tab keeps the Claude selection it left (`limitReturnTo`). Once a usage reading taken after the
move shows that account with at least 10% left, the same sweep sets the tab's selection back,
within about ten minutes and without sending anything, so its next turn runs on Claude. Only an
untouched tab at rest goes back: a pick on the tab (even of the same model) or a message sent on
another model keeps it where it is, and it waits while anything runs, is queued or held, waits for
an answer or is owed by a delegate, after a turn that did not complete, and until T3 has let the
tab's idle Codex session go (so a background command or an agent's dev server is never cut off).
Settled and archived tabs stay. Unknown usage is no proof, so an account that reports
none never gets its tabs back. With the switch off, as on a machine that must keep its work on one
provider, nothing moves in either direction. Tabs from before this existed have no `limitReturnTo`
and stay.

**Claude-only threads** (`apps/server/src/fork/claudeOnly.ts`). A thread tagged `claude-only` holds
text that must not reach another model, such as customers' mail. Whoever starts the thread sets the
tag (`tags` on the launch); forks, helper threads (on another machine too) and threads its agent
starts get it as well, and removing the tag in the app ends it.

- Its turns run only on Claude. A message, model pick or helper on another provider is refused, and a
  usage limit moves it only to another Claude account, or it waits.
- Agents on other models, and callers whose model T3 does not know (an outside client, a linked
  environment, a machine on an older version), do not find it in the thread search and lists and
  cannot read it. They can still send it a message, which tells them nothing. In the fleet list
  everyone sees "Claude-only thread" instead of its title.
- T3's own writing models never get its messages, since a limit can move them to any provider: it
  keeps its title and its first branch name, and a generated pull request text leaves them out.
- An agent sets it on a thread it starts with `tags` on `t3_thread_launch`, which then needs a Claude
  model. Before that no tool could set a tag.
- Its agent cannot start work in a linked environment, or schedule work outside this thread. A move to
  another environment takes the tag along, and one that does not know the tag refuses the thread.
- The tag covers forks, helper threads and messages made after it is set. Older forks and helpers need
  it themselves, and a message already queued on another model still runs there.
- Not covered: what its agent itself writes elsewhere (a message to another thread, a file, a pull
  request), and an agent that opens T3's database or a provider's session files on the machine.

**Machines** (`apps/web/src/fork/machines/`, `apps/mobile/src/fork/machines.tsx`). Usage > **Machines**, beside Limits, shows one card per paired
environment (respecting the page's environment filter) with its picture, name and three bars: CPU
%, memory used of total, disk used of total (the home volume). The numbers are each server's own
`server.getHostResources` snapshot, the same one Auto reads; the fork adds `freeDiskBytes`
and `totalDiskBytes` of the home volume (optional, so an older server shows disk as not reported).
While the tab is open and the window visible (phone: screen focused and app in front) the client
asks each connected server again every 5 seconds, the server's own snapshot cache; otherwise it
asks nothing. A machine whose connection is down, or whose server stops answering, shows
`Offline · last seen 12m ago` from the newest snapshot time this client saw. A machine whose build
is three days older than the newest one on any paired machine shows `3d 4h behind the newest version`
(the build time is in the version). That is a reason to look, for example at something there that
never stops running, a broken installer or a release without a Linux archive; nothing is forced. An
offline machine shows only that it is offline, since it cannot update. The phone has the
same tab on its Usage screen, drawn from the same `machineCards.ts`.

Wherever a machine is picked, each machine also shows those numbers on one line
(`CPU 8% · Mem 9.6/16 GB · Disk 107/245 GB`, `machineSummary` in `machineCards.ts`): the
composer's machine menu, for a new thread and for a started one (under each machine; the Auto
option keeps its own text), and the phone's new task Environment picker, each polled every 5
seconds only while that menu or screen is open (`MachineUsageLine.tsx`, `useMachineSummaries`).

**Move to another machine** (`apps/web/src/fork/machines/useMoveMachines.ts`). The move is
upstream's (`apps/server/src/peer/handoff/`): over a link between the two machines, with the
conversation, the branch and uncommitted changes, leaving a read-only copy behind. The fork only
chooses where it starts (owner decision, 2026-12-21), which on web and desktop is two places:

- the machine picker (**Run on**) in the thread details and under the message box. In a started
  thread it lists the other connected machines, and choosing one opens upstream's dialog with that
  machine picked. The one under the message box shows in started threads only while Settings >
  Appearance > Composer context is on.
- asking the agent, which shows upstream's card (`t3_thread_handoff`).

The title menu, the sidebar's right-click menu and the command palette leave upstream's entry out;
the phone keeps it. The dialog and the server say what stands in the way (no link, no project, a
running turn).

**Move to project moves the whole chat.** Upstream's Move to project changes one thread, which
would leave a chat's other tabs behind in the old project, where settling the chat no longer
reaches them. On the fork every tab goes in one command, under the locks and with the sibling
search that settling uses, and a tab that is still working refuses the move by its title before
anything changes. Choosing a folder inside the thread's project is still about the one tab.

**Machine names** (`apps/server/src/fork/environmentLabel.ts`). A one-line file
`~/.t3/userdata/environment-label` names the environment for every client (`laptop`, `studio-a`,
`studio-b`), instead of the computer name. Clients store the name when they
pair, so a client paired before the file existed keeps the old name until it is paired again.

**Pairings stay paired** (`apps/server/src/fork/sessionRenewal.ts`). Upstream ends every pairing
30 days after it was made, even while the client is connected, and a client has no way to renew
it, so each paired desktop or phone stops connecting on that day until it is paired again. On the
fork a pairing lasts until its client has not been connected for 30 days: each connect and
disconnect, and a connection still open at the deadline, restarts the 30 days. Sessions issued for less (T3
Connect's 1-hour tokens, `t3 auth session issue --ttl`) keep their fixed deadline. A client whose
pairing already ended pairs again with a new link through its environment's **Add route** in
Settings > Connections, which replaces the credential without disconnecting the environment.
Upstream also never widens a stored grant, so a client paired before a permission existed would
lose what needs it. On the fork a client paired by link or QR with run access
(`orchestration:operate`) gets every standard permission at read time
(`apps/server/src/fork/pairedOperatorScopes.ts`), such as the provider settings
(`providers:manage`); read-only pairings, agent MCP tokens and CLI-issued sessions keep exactly
their grant.

**A new machine joins the phone and desktop apps by itself**
(`packages/client-runtime/src/newMachines.ts`, `startNewMachines.ts`, started by
`fork/installNewMachines.ts` in `apps/mobile` and `apps/web`). Without T3 Connect, upstream's apps
show a machine only after a pairing in each: by QR code, by link, by typed code or by **Connect to
interact** on one of its threads. On the fork the app asks each machine it connects to, at the
start and on each return to the front, which machines that one links to, and pairs itself with any
it lacks, the way **Connect to interact** does: the new machine issues the one-time code only over a
full-access link, only for a client that may manage access, and with no more permissions than the
app has on the linking machine. So linking a new machine to the others (Link another environment in
`docs/user/remote-access.md`) is all it needs. A machine removed from the app stays removed until
it is paired by hand (the app's own record of removals, which it also keeps for T3 Connect). A
machine that is off is tried once on each return. A browser tab still asks for a pairing, since it
is often a visit to one machine.

**Fleet awareness** (`apps/server/src/fork/fleet/`). Agents can list, read and message the threads
on the other machines, and delegate tasks to those machines. Each server rebuilds a snapshot of its
own threads from its projections (never from the live-tail event stream, so a restart or reconnect
always yields a full snapshot, under a new incarnation id) and publishes it to an in-memory index
on one machine, the hub. Authority stays with the owning server; if the hub is down, the tools
answer from the local server plus the last index seen and say so in `coverage`, and nothing else is
affected.

```
laptop ───┐ full snapshot every heartbeat,      ┌──────── hub machine (in memory) ──────┐
studio-a ─┼─ and at once on lifecycle change ──▶│ latest snapshot per environment       │
studio-b ─┘   POST /fork/fleet/hub/publish      │ stale after 3 missed heartbeats       │
                                               └───────────────────────────────────────┘
tool on any server ── GET hub/index ─▶ answered here, own snapshot substituted
t3_fleet_thread_read/send ────── POST <owner>/fork/fleet/peer/{read,send}
```

A record holds a thread's lifecycle (running, idle, settled), repository, branch, folder and last
activity. Its identity is the environment and thread id, and the repository's canonical key says
which threads work on the same code. Archived threads and subagents are not in it.

- Timing: a heartbeat every 10 s republishes the full snapshot, and lifecycle events (run
  created/updated, thread created, archived, settled, deleted, renamed) trigger an immediate
  rebuild and publish. A round only reads the database and the machine's load: the one thing it asks
  git is which repository a folder is a checkout of, kept once found.
  Records turn stale after three missed heartbeats (30 s) and are never deleted for being absent;
  a complete snapshot drops the threads it no longer lists, an incomplete one only adds.
  One heartbeat is also the limit for every fleet HTTP call.
- Tools (one toolkit, same pattern as T3's own): `t3_fleet_list` (open threads, and settled ones
  with `includeInactive`), `t3_fleet_thread_read` (fetched from the owning server, T3's paging) and
  `t3_fleet_thread_send` (auto, queue or steer; no restart across machines; `idempotencyKey`
  required; a timeout or lost answer comes back as `outcome: "unknown"` and is never retried
  silently). An agent waits for the answer with T3's own `t3_thread_wait` on that machine and the
  returned `runId`, which needs the two machines linked. Every answer carries `asOf`, the hub's
  state and per-machine `coverage`.
- Project mirroring (`projectMirror.ts`): a project created on one machine is cloned on the
  others into their Add-project base folder (`~` when unset). Machines match projects by
  repository, so one with no remote is first published as a private GitHub repository, and a
  non-git folder stays local. Requests wait in `fork-project-mirror.json` until the other machine
  answers (up to 7 days), so a sleeping laptop catches up when it wakes. `"mirrorProjects": false`
  in `fork-fleet.json` opts a machine out both ways. Removing a project is never passed on, and a
  machine asked to by an older server refuses (owner decision, 2026-12-21): a removal erases that
  machine's threads for good, while the app promises that other machines are not touched. Settings
  > Projects > **Remove this project everywhere** removes it on every connected machine.
- Remote subagents (`remoteTasks.ts`): `delegate_task` takes an optional `machine` (label or
  environment id); omitted or this machine means T3's own local child. On another machine the
  child is a subagent thread of the parent: its lineage names the parent (`remoteParentThreadId`
  on `thread.create`), so neither machine lists it as a top-level thread and every client nests
  it under the parent, which lives in the other machine's database (there is no subagent node in
  the parent's run; those records cannot span two databases). It runs in the project with the
  same repository, in a fresh worktree of the parent checkout's base branch from origin (the
  default branch, or the local branch it is stacked on, as `resolveBase` finds it when the task is
  delegated), so the parent's uncommitted or unpushed work is not there (an Auto child, below,
  starts from it). Every 30 s, with result delivery, the
  child's machine asks each other machine directly (`peer/thread-lifecycles`, answered from that
  machine's own database, subagents included) about the parents of its idle remote children, and
  settles each child whose parent is settled or archived. A machine that does not answer changes
  nothing; the hub index only supplies addresses, never the parent's state. A user's follow-up to
  a remote child starts a run like any thread's (no task is recorded on a parent that is not in
  this database).
  Model and modes inherit as for a local child, and the instance must exist there (instance ids
  match across the machines). Its task id is `fleet:<environmentId>:<threadId>`, which
  `task_status` and `task_cancel` route to the owning machine. The task ends by T3's own rule for a
  local child (`delegatedTaskProgress`): not with its first run, which an agent ends while a
  command it started still runs, but with the run that leaves nothing running or awaited. Then the
  child's machine posts the result to the parent's (`peer/task-result`), which wakes the parent
  thread like a local child's result, within the parent's own modes. Undelivered results wait in
  `~/.t3/userdata/fork-remote-tasks.json` and are retried every 30 s, so a restart or an offline
  parent only delays them; a parent that reads a terminal result with `task_status` or
  `mode: "wait"` acknowledges it instead. A task still at work after 7 days is no longer followed,
  and its parent is told so. A subagent can use another machine too, but its call waits for the
  result, for up to an hour: its own parent sees no record of that child, so ending the turn would hand it an
  unfinished report. `orchestrator_capabilities` takes the same `machine` and
  lists that machine's providers and models (`peer/providers`) with the caller's own inheritance.
- Auto for delegated tasks (`placement.ts`, `codeTransfer.ts`, `load.ts`): `machine: "auto"`
  lets the hub place the child and starts it from the parent's exact code. T3's own agent
  instructions send builds, tests, gates, dev servers and screenshots there; native subagents
  stay local for light work, and a `delegate_task` without `machine` is unchanged.

  ```
  parent machine                    hub                               chosen machine (or parent)
  delegate_task{machine:"auto"}
    POST hub/place {key, repoKey, provider}
                                    admit, rank, reserve -> M
    snapshot (private index; checkout untouched), held at refs/t3code/fleet/snapshot/<child>
    POST M/peer/delegate {.., start:{snapshotId, sha}, placementKey}  ─▶ answers at once
                                                         POST parent/peer/snapshot {haves}
                                                         unbundle, check sha, worktree at sha
                                                         child runs; its tip (and a commit of
                                                         what it left uncommitted) held at
                                                         refs/t3code/fleet/result/<child>
    ◀── POST peer/task-result {.., branch, head, snapshotHead?}  ─▶ answers "importing" at once
    POST M/peer/result {haves}; refs/fleet/<env>/<child>; then the wake and POST M/peer/task {ack}
    (or task_status/wait: fetch, then ack); M then deletes refs/t3code/fleet/result/<child>
  ```

  Each server publishes its load (T3's memory, CPU, IO and disk pressure grades from
  `HostResources`, available and total memory, free disk, running agents from the `liveWork.ts`
  projections, busy GitHub Actions jobs counted as `Runner.Worker` processes of any user) and what
  it can take (machine kind, Auto weight, the repositories of its projects, each with the provider
  instances usable in the project a child would start in, as the composer judges them with that
  project's settings, and `snapshot-v1`). The hub admits a machine whose heartbeat is fresh, whose
  weight is above 0, whose project of the repository has the provider, that speaks
  `snapshot-v1`, whose memory and CPU grades are both `none`, and whose IO grade is not `severe`
  (CI alone makes it `elevated`); with none admitted the call
  fails ("every machine is under pressure") and the agent waits or runs the work one task at a
  time. Admitted machines rank by a fair share: fewest agents for their size (running agents, plus
  the children reserved there and not yet reported, plus one, divided by total memory in whole
  GiB), then available memory divided by those reservations plus one, then fewest busy CI jobs,
  then most free disk. A reservation is made at once, so a burst spreads instead of
  sharing one winner between heartbeats; it stops counting when that machine's snapshot lists the
  child (launched, so its own load counts it), and ends when the parent releases it after a
  failed start, when a fresh snapshot of that machine no longer lists the child (as starting or
  launched), or, never listed, after the staleness window. The same key gets the same machine
  while it lasts, or while a fresh snapshot of a machine lists it (a machine briefly stale loses
  no child), so a retried request never starts a second child. The hub names the provider instance
  it admitted, and the child runs on that one. This machine can
  win too; its child takes the same path over its own URL, never the shared checkout.
  The child's code travels as git bundles over the fleet routes, never a git remote: the
  receiver sends its own branch and remote-tracking tips, so a machine whose origin is behind
  still gets every commit it lacks, and over the handoff cap (50 MiB) the transfer is refused.
  The child's acceptance answers before the transfer, and the child is launched once the commit
  is verified; until then the task reads as `starting`, and a failed fetch is delivered as a
  failed task. Uncommitted work in another repository of the thread (such as a separate `docs/`
  repository, including one checked out into its folder after it started, as T3's workspace
  folders find it, or any repository git lists as an untracked or ignored folder of the checkout)
  refuses Auto with a message; clean ones start as for any worktree. The child's
  work comes back into `refs/fleet/<environmentId>/<threadId>` of the parent's checkout (ids made
  into valid ref components); the wake, `task_status` and a wait each fetch it before the result
  counts as delivered (`importThenAcknowledge`; a read that finds the ref already at the
  result's commit skips the fetch), and its `ref` field and wake message name it.
  The automatic delivery is answered before the fetch (a bundle can outlast one fleet request);
  the child keeps offering the result each sweep until the parent acknowledges it after the
  fetch. A child whose working tree cannot be snapshotted (a merge conflict) still sends its
  committed tip; with nothing to hold, its result stays undelivered and reading it shows why.
  Cancelling an Auto task lets go of the code held for it.

- Auto for launched threads (`launchPlacement.ts`): a thread's `t3_thread_launch` without
  `environmentId`, for a new worktree of a branch on the primary remote, is placed by the same
  `hub/place`, among this machine and those it has a link to that allows the thread's mode. On
  another machine it goes over that link like a launch with its `environmentId` (so with the
  caller's modes and thread group), in the first project of the same repository, with the caller's
  model and options, from the remote's current branch; the result names the `machine`, and its
  `environmentId` when it is another one. What needs this machine stays here: `root`,
  `existing_worktree`, a base that is not on that remote or that `startFromOrigin` (omitted, the
  `newWorktreesStartFromOrigin` setting) takes from the local branch, named `repositories`, `scratch`,
  attachments, delegated and workflow launches, a caller with its own tool switches (they name this
  machine's servers and skills), one started over a link below full access (it may not use this
  machine's links), and `create_threads`, which shares the caller's checkout. An `environmentId`,
  this machine's own included, is always obeyed. With every machine that could take it under
  pressure the launch fails and says to start it later or to pass `environmentId`; without a fleet,
  links or an answer from the hub, or when no machine on Auto has the project and provider, it
  starts here. The server remembers where each `clientRequestId` went before it launches, so a retry
  goes to the same machine after the reservation is gone, and that machine replays the first launch.
  Two calls with one key run one after the other. A machine that lacks the model (its provider CLI is
  older) creates no thread, so the launch then starts here and its retries do too; the hub still
  counts its reservation on that machine, so a burst is not sent there over and over.
  That memory ends with the process, as the caller's provider session does, which scopes the key.
  No snapshot lists a launched thread's placement key, so its reservation ends after the staleness
  window, and until then the thread may count twice.

- Permissions: fleet servers authenticate each other with a shared secret in
  `~/.t3/userdata/fork-fleet.json` (mode 600, never in git; see Configuration). The
  source server vouches for the calling thread; the destination acts for it as a client whose
  ceiling is that thread's runtime mode, so T3's own rule ("the target may not run with broader
  modes than the caller") is enforced at the destination, and idempotency keys are namespaced per
  source thread. Any holder of the secret can speak for any machine, so share it only among machines you own.

**Settled threads offloaded** (`apps/server/src/fork/threadHistory/`,
`apps/web/src/fork/threadHistory/`, `apps/mobile/src/fork/ThreadHistoryNotice.tsx`). Optional, off
without `~/.t3/userdata/fork-thread-history.json` (see Configuration). A thread that is settled
(`settledOverride = "settled"`) or archived, and not deleted, moves its history off the machine
once it has been settled or archived for an hour (so a thread just settled opens instantly; the
sweep rechecks at least every 10 minutes): every projection row (nodes, turn items, tool output,
checkpoints...) except its thread row, its messages, its runs and its provider sessions, and the
logged events behind them. The rows move, not the events: upstream prunes its event log to about a
day (`ProjectionMaintenance`), so for a longer-lived thread only the rows are complete. Runs stay
because a thread's status in every list comes from its latest run; without them a finished thread
showed the working spinner. On one busy machine that moved 473 MB of the settled threads' 499 MB
of event JSON; the kept message text was about 18 MB, so lists, titles and content search
(`ThreadSearch`, which reads `orchestration_v2_projection_messages`, used by the sidebar search,
the phone and `t3_thread_search`) still find the thread by any phrase in it. A content search over
the store would have to download every blob per query. Attachments stay on disk.

- The one store today is `"azure-keyvault"`: an Azure Blob container, reached with a service
  principal whose credential is JSON in an Azure Key Vault secret, read with the machine's own
  `az` login when first needed and kept only in memory. `T3CODE_THREAD_HISTORY_SECRET` picks
  another secret, `off` turns the feature off. A Mac without an `az` login offloads nothing.
- Offload uploads a gzip bundle, one event per row, to
  `<environment id>/<SHA-256 of thread id>/<time>.json.gz` (thread ids can pass Azure's
  1,024-character name limit), downloads it and checks its SHA-256, then deletes locally in one
  transaction that checks the thread again and compares every row with the downloaded copy. If one
  row is missing or differs, or a restore could not read it, the thread stays as it is. It never
  moves a thread with a running or queued turn, a waiting request or secret request, pending
  effects or background work, a message waiting to start, a scheduled usage-limit resume, an open
  fork of it (forks read their source's rows), an event type it does not know, or a row id another
  thread owns (external bridges may reuse message ids). `fork_thread_history` keeps the pointer.
- Restore runs before every thread read and every command except metadata-only ones (visit, pin,
  rename, pull request sync, snooze, settle, archive, delete), from `ensureLegacyTranscript` in
  `ThreadManagementService`: opening, unsettling, unarchiving, sending, MCP `t3_thread_read` and the
  fleet's peer read all go through it. The rows come back as events under new sequence numbers (so a
  client that cached the stub receives them), rebuilt with the current projection code. A
  thread opened to read stays local until it is settled or archived again; each offload is a new
  blob.
- Blobs from before 2026-12-21 (`format` 1) hold logged events, so they lack what was older than the
  event log then. In them, later events of a subagent point at the one that keeps its prompt
  (`promptSequence`); a restore re-points them, since every event gets a new sequence.
- What a blob lacks, or the whole thread when the store no longer has its blob, comes back from the
  messages and runs kept on the machine (`keptMessages.ts`): each message gets its timeline item
  back in its own run and place, and a notice closes the last run that lost something ("This
  thread's commands and output are gone. Its messages are still here."). It is a timeline item, so
  every client shows it; `t3_thread_read` leaves notices out of its messages view, so there the last
  message carries the sentence as its title. Only the store's own answer that it has no such blob
  (`BlobNotFound`) leads there: after any other failure the next open asks again. A thread that came
  back from such a blob before 2026-12-21 is filled the same way on the server's first sweep. Such a
  thread can be continued, forked, settled and offloaded like any other. If its provider session is
  unknown, its next run gets the messages as context (`keptContext.ts`).
- `fork.threadHistory` (stream RPC, read scope) reports `restoring` or `unavailable`, shown in the
  composer's activity slot on web and desktop and above the composer on the phone. Unavailable
  fails the read, so the client keeps retrying, and the notice has Retry.
- Nothing deletes blobs. Keep the storage account free of a lifecycle rule that covers the
  container: a thread whose blob is deleted keeps only its messages.
- Credentials: give the service principal only Storage Blob Data Contributor on the container.
  The Key Vault secret's value is JSON:
  `{"tenantId", "clientId", "clientSecret", "account", "container"}` (`blobStore.ts`).
- Disk: rows deleted inside SQLite free pages, not disk. `install-runtime.sh` switches the
  database to incremental vacuum once per machine, at a deploy (one `VACUUM` with the server
  stopped, 42 s for a 2.8 GB database), and the server runs `PRAGMA incremental_vacuum` after each
  offload.

**Restarts keep background work** (`apps/server/src/fork/restartWake.ts`, `apps/server/src/fork/drain.ts`,
`apps/server/src/fork/liveWork.ts`, `fork/scripts/live-work.sh`, `fork/scripts/deploy-when-idle.sh`). A thread whose turn has ended can still have work running:
Claude subagents, background shells and Monitors, which report back by waking the thread. A T3
restart kills them, and upstream only tells the agent on the user's next message (#15604 stopped
waking settled threads because stale "running" rows under stopped sessions woke long-finished
ones). Before this, two deploys and a restart once killed a thread's subagents and nothing
resumed them for an hour.

- Planned restarts drain the server first. Live work is what a restart would cut off: runs
  that are working or about to start, the provider's background roster (shells, Monitors),
  running subagent/shell/tool items, and a wake turn Claude started for a finished task.
  Background work counts only while its provider session is live. A held queued message (after
  Stop, a provider failure or a restart) does not count: it waits for a person and survives a
  restart. Two things count although nothing runs, because a restart should not land in the middle
  of them: a thread between two turns of a merge or deploy (its stage is `shipping`, or it watches a
  pull request whose checks still run) whose last turn ended within the hour, and a one-off
  scheduled wake-up due within the hour. A watched pull request alone does not count, nor a
  repeating task: some stay for weeks, and the machine would never update. A planned quiet window
  must therefore be free of one-off wake-ups for an hour.
  Sending a message to a thread with a held queue, from the user or over MCP, resumes that queue,
  earliest message first; upstream starts the user's new message ahead and leaves the hold to
  anything an agent sends. The server reads live work
  from its own projections (`liveWork.ts`, the same query as `live-work.sh`; `liveWork.test.ts`
  checks that they agree).
- The drain (`drain.ts`). Every 30 s run of a `deploy-when-idle.sh` job first POSTs
  `/fork/fleet/drain` on its own Mac with `{"action": "peek", "release", "requester"}` (the fleet
  secret as bearer), which changes nothing, and waits while the answer is not `idle`, taking new
  work as before. Once it is idle the run sends `"start"`: the server refuses new threads, messages
  and delegated tasks from clients and agents' tools (`ThreadManagementService.dispatch`),
  scheduled runs included, with "Not taking new work: this machine restarts for an update as soon
  as its running work finishes (waiting for <thread titles>). Send this to another machine, or
  again after the restart." and answers what is live again, also counting any command between the
  drain check and its commit. Idle: install. Not idle (work began between the two): the run sends
  `"cancel"` at once and waits again. So new work is refused only for the seconds between idle and
  the restart. The server's own continuations and wakes are never refused, since they finish the
  work it waits for; it refuses rather than queues because startup recovery holds every queued
  message until a person resumes it. A job scheduled from an agent's shell passes that agent's
  provider session (`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`) as `requester`, and both answers
  leave that thread's own work out (logged as `Not waiting for the thread that scheduled this
  deploy`), so an agent can wait for its own deploy; the restart cuts that work off and wakes the
  thread. The drain is held in memory: the restart ends it, and the job cancels it whenever it will
  not install (work began, superseded, installer failed). A server without the drain (a release
  before it, or no
  `fork-fleet.json`) is checked with `live-work.sh` instead. The daily `pull-deploy.sh` still
  waits for the next day while `live-work.sh` prints anything; when it prints nothing it
  schedules the `deploy-when-idle.sh` job, which drains before installing. There is no timeout:
  every check logs what it waits for and since when (`~/t3-fork/logs/deploy-when-idle-<sha>.log`).
  A newer release takes a waiting job's place (`make_way`): releases come daily, so a machine busy
  at every 05:45 check would otherwise lose each wait and never update (four of six on 2026-12-22).
  While a job waits, `pull-deploy.sh` only prunes old downloads and leaves the release to it.
  A dev server left running holds the deploy until it stops, which is the same rule. Restarts
  started by hand (`rollback.sh`, the in-app Update, `deploy-when-idle.sh --now`) and the
  watchdog's (a hung or runaway server cannot drain) do not wait.
- Any restart wakes the thread. When the server stops (SIGTERM from launchd or a deploy) it records
  each settled thread whose background work is live; after a crash, startup recovery does the same,
  since nothing marked the session stopped. The thread then gets a turn by itself whose prompt is
  the same note upstream used to prepend to the next message ("Note: the T3 server restarted, and
  this background work was cancelled before it finished. It will not report back: ..."), so the
  agent can relaunch or check on it. It runs as upstream's restart continuation does: once (its
  message id is derived from the run, and the next user turn no longer repeats the note), before a
  held queue, in the thread's own mode, and at most three automatic continuations in a row. A
  message the user sends first carries the note instead. Settled and snoozed threads are woken
  (sending unsettles them, as any message does); archived and deleted ones are not, since the user
  put them away. A run stopped with "stop only the main agent" is woken too, since its subagents
  were kept on purpose. It follows Settings > "Continue threads after server update" (on by default).

**Start a thread snoozed** (`snoozedUntil` on `orchestration.launchThread` and `thread.create`,
`keepSnoozed` on `message.dispatch`). A caller running unattended work (an external bridge's
routine runs) creates its thread already snoozed, so it never shows in the inbox while its
worktree is prepared and its first message waits. Upstream refuses to snooze a thread with a
queued run and wakes a thread on every new message; a launch's initial message, or a later
message sent with `keepSnoozed`, leaves the snooze in place. A usage-limit continuation
(`fork/limitFailover.ts`) forks with `keepSnoozed` on `thread.fork`, so it keeps its source's wake
time; a fork asked by a person still starts visible. The wake rules are upstream's: the
run completing or failing after creation brings the thread back.

**Phone app** (`apps/mobile/src/fork/`, `fork/scripts/build-mobile.sh`,
`fork/scripts/artifacts-server.py`). An Android build, **Julia** (package `mobile_package`, the
Nightly icon), installs beside the Play Store app and pairs with your servers like the official
one. Where the phone has the matching screen it shows the fork: machine names (server side, so any
app shows them after pairing), machine pictures wherever it draws an environment's machine glyph,
and Usage > Machines and the usage line in the new task Environment picker (above). Fleet awareness
is agent-side, so the phone sees it only in the agents' transcripts. Not on the phone, because it
has no matching screen: the Auto chip (the phone's new-thread flow has no machine balancing at all),
the large environment-list pictures (the phone's environment rows draw the glyph at 14 pt, and the
picture keeps that height). No push notifications about threads (the fork build has no Firebase
project; alerts of your own web apps do arrive, see Outside pages) and no T3
Connect (no Clerk keys); pairing is direct, for example over a tailnet.

The phone stays current without reinstalling. The app is Expo with `expo-updates`, and its runtime
version is the native fingerprint (`runtimeVersion.policy: fingerprint` in `app.config.ts`), so a
JavaScript-only change can be delivered over the air to every binary with the same native code,
and a native change cannot. The fork serves the Expo Updates protocol itself from the build Mac
instead of EAS (no Expo account, nothing leaves your network):

```
sync.sh ─▶ build-mobile.sh build: runtime = fingerprint of apps/mobile (expo-updates CLI)
           APK for that runtime already published? no ─▶ expo prebuild + gradle assembleRelease
                                                         (arm64 only), signed with the fork key
           always ─▶ expo export (Hermes bundle + assets) + manifest.json (id = hash of the files)
        ─▶ build-mobile.sh publish ─▶ ~/t3-fork/out/mobile/android/<runtime>/
                                       updates/<id>/..., manifest.json (written last), *.apk
                                      ~/t3-fork/out/mobile/latest.json (newest runtime, its APK)
phone, every launch ── GET /mobile/manifest  (expo-platform, expo-runtime-version headers) ──▶
        artifacts-server.py: that runtime's manifest.json, or 204 = no update
        newer id ─▶ download in the background; T3's own update flow applies it at the next
        backgrounding (or asks, if the app stays in front)
phone, every launch and return to the front ── GET /mobile/latest.json ──▶
        another runtime than its own ─▶ the notice with Install
```

The app's package, scheme and update URL are passed to `app.config.ts` by `build-mobile.sh`
(`T3CODE_MOBILE_FORK=1`, `T3CODE_MOBILE_PACKAGE`, `T3CODE_MOBILE_SCHEME`,
`T3CODE_MOBILE_UPDATES_URL`, applied by `withForkConfig`); they are part of the native
fingerprint, so changing one needs a new APK. When an upstream release changes native code
the fingerprint changes: the sync builds a new APK (Gradle took 7 minutes cold and 3m20s with its
cache on one build Mac; a JavaScript-only update is an export of about a minute), and no update
reaches the installed app any more. The app says so itself: above the phone's thread list (not in a
tablet's two columns) it shows **A new version of Julia is ready.** with **Install**, which opens
the APK's address. Dismissing it lasts until the next start, and without a connection to the build
Mac there is no notice. The sync also opens (or comments on) the issue **"Install the new phone app
build"** on your fork's repository with the link. Install it once on the phone; the APK is signed
with the same key, so it installs over the old one and keeps the pairings.

- Install link: `<artifacts_url>/mobile/<mobile_apk_name>.apk` (Android asks once to allow
  installs from the browser). Pair: on a Mac, `t3 pair` (or `t3 pair --tailscale`), then in the
  app Settings > Environments > + : the server's host, the code is the `token=` part of the
  printed link (or scan the QR with the camera button).
- Signing key: make it once on the build Mac with `keytool -genkeypair -storetype PKCS12
  -keystore <mobile_keystore>` (one key; `apksigner` signs with it) and write its password to
  `mobile_keystore_pass`, both mode 600 in a 700 directory, never in git. Losing it means every
  later APK needs an uninstall first (Android refuses a different key), which loses the app's
  pairings, so back it up.
- Toolchain on the build Mac: a JDK 21 (`JAVA_HOME`, default `~/t3-fork/toolchain/jdk21`) and the
  Android SDK in `~/Library/Android/sdk` (`ANDROID_HOME`; cmdline-tools, platform-tools, the
  platforms, build-tools, NDK and CMake versions React Native's `libs.versions.toml` pins).
- Manual: `fork/scripts/build-mobile.sh build <version> <out> ~/t3-fork/out/mobile` then
  `fork/scripts/build-mobile.sh publish <out> ~/t3-fork/out/mobile`.

**Thread triage** (`apps/server/src/fork/threadTriage/`, `packages/contracts/src/threadTriage.ts`,
`packages/client-runtime/src/state/threadTriageOrder.ts`, `apps/web/src/fork/threadTriage/`,
`apps/mobile/src/fork/threadListStages.ts`). Each top-level thread's agent catalogs it with
`t3_thread_triage`: urgency and importance (high, medium, low) and a stage (Waiting on you,
Doing, Shipping, Done, or Waiting: nothing to do until time passes and the agent checks back, as
while a metric collects or a deploy soaks; Waiting on you is for what needs the user). T3's own
agent instructions, which every provider gets with the T3 tools, ask for it on a thread's first
turn, and that it keep notes (Thread notes), which hold what it asks. A captain, and an agent told by its
project to, ends each reply with a closing line instead: `Needs you (<kind>):
<sentence>` for each open ask, else `Nothing needed from you.` The instructions say what each kind means, because
agents took "public" for a pull request on a public repository and stopped finished work to ask; the
fork's `AGENTS.md` has them open that pull request, where upstream's says to wait. The agent calls the tool again only
for Shipping or Waiting.

The server moves the stage itself (owner decision, 2026-12-18; `triageAutoStage.ts`). When a run
starts on a cataloged thread that is Waiting on you, Done or Waiting, it moves to Doing. When a run
that started ends and the next one is not already live:

- It completed and its last reply ends in asks (`packages/shared/src/closingLine.ts`): Waiting on you, from any stage,
  even while work the run started goes on.
- It completed and nothing is needed: Done, if the thread is still Doing.
- Neither, or it failed, was interrupted or was cancelled (a queued run cancelled before it started
  does not count): Waiting on you, if the thread is still Doing.

The last two wait while the run left work that holds the thread as the sidebar's Working does (a
subagent, a background task, an awaited command, Monitor or pull request watch), unless an ask is
still open. Any other stage, urgency and importance stay the agent's; uncataloged, archived, settled
and snoozed threads are left alone, as are the runs of T3's own idle compaction.

When the next run is already live, as when a wake-up follows at once, an end leaves the stage to
that run. It only stores what its closing line asks, if the user has typed nothing since it ended.

The asks are stored with the catalog (`needs`, each a kind and a sentence, both plain text) and stay
until the user writes: a prompt the user typed (not `/compact` or Resume) clears them when
it starts a run, or at the end of the run it was sent into. A run started by a wake-up, a helper's
result, a pull request watch, a schedule or another agent keeps them: the thread is in Doing, where
the lists show no ask, and shows it again if that run ends without a closing line. A closing line
replaces them, `t3_thread_triage` clears them, and settling and archiving keep them.

A move rides `thread.metadata.update` as `triageStageMove` (from stages, to stage, and the asks when
they change), which the orchestrator applies only while the stage is still one it moves from,
keeping the agent's levels, so a catalog the agent records meanwhile wins. Each move is keyed to its
run and edge, so a replayed event changes nothing, and an end is ignored if the thread's latest run
has ended after it.
The catalog rides the existing `thread.metadata.update` command and `thread.metadata-updated`
event, stored in the thread's JSON (no migration) without counting as activity, and shows in
`t3_thread_list` and `t3_thread_read`. When a completed run leaves a thread the user started in the
app (web, desktop or phone; top level, not delegated, not from a scheduled task, not settled or
snoozed) still uncataloged, the server records that it asked (`triageNudgedAt`) and queues one short
message asking the agent to catalog it, once per thread.

The open threads (not Pins, Working, Snoozed or Settled) list by stage, Waiting on you, Doing,
Shipping, Done, Uncataloged, then Waiting (below Uncataloged: owner decision, 2026-12-18), each
most urgent first, then most important, and otherwise in
their usual order. A chat with several tabs takes its most pressing tab's catalog. Where project
folders show (the web sidebar's project headers; the phone's project headers and its project
folder mode), the project stays the outer grouping, each project listed once as before, and
inside it the project's open threads split by stage under small headings, only for the stages it
has. Without folders (the phone filtered to one project), the stages head the open list. A project,
or a list, with nothing cataloged has no stage headings. A stage heading shows no count and
collapses or expands its group like a project folder, keeping the open thread in view; each
project and stage keeps its own state, where that surface keeps its folders' (web: the stored
sidebar state; phone: the list's own, as its project headers). Dragging (web) and moving (phone) reorder
only among threads of one project, stage, urgency and importance (the phone's folder mode has
moving off, as upstream).
One button switches the open threads to a single list, newest first by the user's last message, and
back (web and desktop: on the Threads heading; phone: the filter menu, on iOS a chip; both: the
command palette). That list has no project or stage headings and no Working shelf, so a thread just
written to is on top; each row carries its project's icon. Messages agents sent do not count, a
thread nobody wrote to takes its creation time, and a chat with several tabs takes the tab last
written in. Rows cannot be dragged within it. Pins, Snoozed and Settled stay as they are. The choice
(`sidebarSortByLastMessage`) is kept per device.
Old threads are not backfilled; they stay Uncataloged until their agent next catalogs them.
On the web sidebar each cataloged row carries two small bars left of its title: the first one's
height is the urgency, colored by it (red, amber, grey), the second one's is the importance;
screen readers hear both ("High urgency, low importance"). Uncataloged rows show none.
Under Waiting on you, and nowhere else, a row whose thread asked something shows the first ask on a
muted line under its title, cut to one line, with `+1` or more when there are others (web, desktop
and phone; a chat with several tabs shows the tab its stage comes from). On the web and desktop the
hover card of a row shows every ask in full, first under the title. Such a thread leaves the Working
shelf even while work it started goes on, as one with an open question does.

**Thread notes** (`notesTool.ts` and `notesRules.ts` in `apps/server/src/fork/threadTriage/`,
`apps/web/src/fork/threadTriage/`, `apps/mobile/src/fork/threadNotes/`,
`packages/client-runtime/src/state/backgroundTurns.ts`). One page per thread that its agent rewrites with
`t3_thread_notes`, in place of repeating itself in the chat: what the thread is for, what it asks, now, next
and done. On the web and desktop it stands under the thread's details card, half the height at most going
to the card; where the details are closed or do not fit, a line at the end of the chat says how many
questions wait and opens them, in place in a side chat, which has no details. On the phone a pill above the message box opens it. Answers are written in
the ordinary message box.

- One list of asks: the notes' asks are the catalog's `needs`, so the thread lists, Needs you and crew
  reports read the same ones. The rest is in the thread's `notes`, which only its detail carries, since
  drafts are long; `details` finds the text behind an ask by the ask's own sentence.
- In a thread with notes an ask stays until the notes are rewritten or it is answered on Needs you. A message
  the user types takes none off, since it may answer only one, and neither does `t3_thread_triage`. A run that
  completes leaves it Done when nothing is asked. Asks in a closing line join those in the notes, unless the
  run wrote the notes itself. They go along when the thread moves to another machine or continues in a new
  tab; any other fork starts without them.
- The chat of a cataloged thread shows replies without their closing lines. Turns that no person started fold
  into "3 background updates", all but the newest that says something, so a reply the user is reading stays
  put. A turn with a failure, a failed helper, an approval or something made for the user never folds, and searching
  the chat or following a link into it shows it as it was written. Captains keep their own rules, and no notes.
- What the user reads stays in sight: such a thread opens at the last message a person wrote, with its answer
  under it, and a run that no person started makes the chat let go of its end, once per run. "Scroll to end"
  follows it again. A notice such as "checks passed" belongs to the turn it starts.
- A subagent or delegated child inherits neither its parent's catalog nor its notes.

**Captains** (`apps/server/src/fork/captains/`, `packages/contracts/src/captain.ts`, `crewBrief.ts`,
`forkAsks.ts`). A captain is a standing thread with a name, a face and a role that runs a crew of
other threads, hears from each when it ends a turn, and tells the user only what needs them. The
thread's `captain` record makes it one, and a crew thread's `crew` record names its captain and
holds the job: open, delivered or dropped. The orchestrator refuses a captain in a crew, and a
closed job without an outcome (`crewRules.ts`).

- Tools (`captainTool.ts`): `t3_captain` makes a thread a captain, changes it or makes it ordinary
  again; `t3_crew_job` adds a thread to the caller's crew, closes, reopens or releases its job, or
  makes it wait on other jobs; `t3_crew_list` lists the crew on every machine and names the machines
  that did not answer. Only the job's captain or the user changes a job.
- Joining: a thread that a captain, or a thread of its crew, starts with `t3_thread_launch` or
  `create_threads` has its job from the moment it is made, on another machine too (`crew` on the
  launch, which only a linked environment's word fills). A delegated task or a subagent joins no crew and
  is no captain: it reports to its parent, and neither record is copied onto it. Without a fleet, a
  captain's launch on another machine is refused, since no report could come back.
- Reports: one loop (`crewWorker.ts`) compares each crew thread's runs with its `crewReportedAt`, so
  a run that ended while the server was down is reported too; events only start a round early, and
  every 30 s one runs anyway. A run is reported when no next one was there as it ended and nothing it left
  running holds the stage (Thread triage); an open ask is reported at once. A run whose next message comes within
  a second is left to the next run's report, since the captain then hears of the thread's newest state,
  and is told after all if that run is rolled back. While a turn runs, earlier ones without an ask wait. The crew thread's machine
  notes each such run in its `fork-captains.json` until the captain's machine took the report, so every
  turn that ends while that machine is away is told once it is back, in order. The captain's machine
  keeps the reports in its own file until the captain is idle, then sends all of them as one message.
  That message is fixed in the file before it is sent, and a thread's reports are ordered by when
  the run ended, so a restart or a repeated request adds nothing. Reports do not release messages
  held by Stop.
  `notifyOnCompletion` sends no notice of its own for a launch that joins a crew.

  ```
  crew thread's machine                          captain's machine
  run ends ─ round ─ fork-captains.json
             POST peer/crew-report ─────────▶  fork-captains.json ─ captain idle ─▶ one message
  taken off the file ◀─ who the captain is ──
  ```

- Waiting: `waitsOn` names jobs on any machine. When none of them is open, the thread gets one message
  with the outcome of each, and `waitsOn` leaves the job, so neither a later round nor a move wakes it
  again. Setting it anew, even to the same jobs, is a new wait. A thread that has no job any more blocks nothing.
- Moving: a usage-limit failover moves the captain's record, or the job, to the new tab in the commit
  that makes the tab, and a move to another machine takes it along, so in the end one of the two threads
  holds it. The new captain gets the reports the old one had not read, every machine's crew is pointed at it
  (`crewMoves.ts`; a machine that is away when it is back, and it keeps the moves it heard of, so they
  may come in any order), archived threads too, and `waitsOn` follows a moved job. An
  ordinary fork is no captain and has no job. A captain's `home` stays the path it was, so after a move
  to another machine its folder has to be there too.
- Instructions (`captainInstructions.ts`) ride the runtime block that providers get for each thread
  (`buildRuntimeInstructions`), Codex in entries of its own. Claude Code reads them when its
  session starts, so `t3_captain` also returns them to a thread that makes itself a captain. A
  crew thread is told to open CREW.md; on another machine it is given the text, which goes there with
  the launch and is renewed with each report. Pi gets no runtime block and so none of this.
- One ask of several: `fork.answerThreadAsk` sends the thread the answer with its question and takes
  only that ask off (`triageAnswered`). It is no typed prompt, so it does not clear the others, and the
  message repeats them for the agent's next closing line.
- Asks from outside T3 (`askSources.ts`): `fork.listOutsideAsks` and `fork.answerOutsideAsk` run the
  commands in `fork-ask-sources.json` (Configuration), without a shell. A list can take long, so each source's last result stays in
  memory and answers every client at once: a result a minute old starts one new read behind it, never
  two for one source, and only the very first read is waited for. An answered ask leaves the result at
  once, also when a read was already under way. A read that fails keeps the asks of the one before and
  adds an `error`; an unreadable file has only that.
- Claude-only: a report from such a thread carries its link, how the run ended and the job's state,
  and no title, reply or ask, unless its captain is claude-only too. The crew list and the messages to
  waiting jobs leave the same out.

- The chat (`packages/client-runtime/src/state/captainRows.ts`): a captain's chat shows texts. Of a turn
  it keeps what a person wrote and the last reply without the marks of its closing line
  (`packages/shared/src/closingLine.ts`). What
  no person wrote (another agent, a script, a schedule, a crew report, T3 Code itself; `isByPerson`) is
  part of the work that led to the reply. While the captain works it shows a typing bubble. The portrait
  beside a reply opens all of that turn's work; a fold without a reply keeps its own row. Replies that
  follow each other have the name above the first and the portrait at the last, and while the work of
  one is open each has its own portrait. Approvals, errors and what asks the user something always stay.
  A turn that says nothing new shows nothing, and so nothing of what started it.
  Branch, scripts and terminal controls are gone from the header. Search opens the work of what it
  finds, also where the chat leaves the message out (`leftOutRunId`).
- What waits on the user in a captain's chat is what the captain says itself: the sentences of its closing line
  are the end of its text, each shown once until it is asked anew, since every turn repeats those still open. Its message box is
  the ordinary one, and its portrait counts only its own asks (`ownAsks`). What its crew and outside sources ask stands on
  Needs you alone, and the captain brings it up in its own words. A captain that never spoke says its `role`
  (`CaptainIntro`). An approval or a form of its own run shows as in any chat.
- The box that answers (`AskBox` in `AskChat.tsx`) is built from the parts of upstream's composer at its
  sizes, without attachments and the model; after a sync, compare the two. An answer sends words only: a
  pasted picture goes to the message box of the captain's chat.
- Needs you (`NeedsYouPage.tsx`, `AskChat.tsx`, `useNeedQueue.ts`) is a chat too: one question at a time, the answered ones
  above it, and a list of all in the corner. A reply that is picked goes into the message box with what
  it leads to; only Enter or the button sends it.
- The phone (`apps/mobile/src/fork/captains/`) shows the same chat and the same Needs you. The box that
  answers there (`AskBox.tsx`) is built from the parts of `ThreadComposer.tsx` at its sizes; after a sync,
  compare the two. A question too high for the space left scrolls on its own, from its start to its last button. A jump
  from search asks again for history until a thread that was shown from memory has reconnected, in any thread.

**Outside pages** (`fork/pages/` in `apps/server/src`, `apps/web/src` and `apps/mobile/src`,
`apps/desktop/src/fork/outsidePages.ts`, `packages/client-runtime/src/state/forkPages.ts`). The user's
own web apps, one row each under Needs you, in the command palette and on the phone's home screen, open
over the whole main area at `/pages/<id>`. Each stays where it is served. Machines name them in
`fork-pages.json` (Configuration); a page several machines name is shown once. In the sidebar the arrow on Needs you folds the rows away, all but the open one. `fork.listPages` gives
the list to signed-in clients; no agent tool or instruction mentions it.

- Address: the page's own, plus `shell=none` (draw no frame of your own), `appearance=light|dark` and
  `theme=`, URL-encoded JSON of plain colours under `background`, `foreground`, `card`,
  `card-foreground`, `popover`, `popover-foreground`, `muted`, `muted-foreground`, `accent`,
  `accent-foreground`, `border`, `input`, `ring`, `primary`, `primary-foreground`, `secondary` and
  `secondary-foreground`, and of `radius` and `font-sans`.
- Message: `{type: "host-theme", appearance, theme}` as a `message` event of `window`, after each load
  and when the theme changes, so what is typed stays. In a browser it is a `postMessage` from the app's
  origin to the page's exact origin. In the desktop app and on the phone the app runs a script in the
  page that dispatches a `MessageEvent` with `origin: "t3code://app"` and no `source`.
- The page's side: let the app's origin frame it (`frame-ancestors`, no `X-Frame-Options`), and send no
  `Cross-Origin-Resource-Policy: same-origin`, which reads as unreachable. In a browser a login cookie
  needs the page on the app's own site, or `SameSite=None; Secure`. A link that leaves the page's
  origin needs `target="_blank"` there, since a browser lets no app catch another site's links; the
  desktop app and the phone catch them all.
- Desktop: a `<webview>` in the partition `persist:fork-pages`, which holds the login. The partition is
  no Browser profile (`isBrowserPartition` is false), gets no preload and never the Browser's debugger.
  Three rules keep it from agents, and an update must keep them: `DesktopWindow.ts` skips
  `prepareWebview` for it, `Manager.ts` refuses to register it as a tab, and `CdpRelay.ts` refuses an
  agent's own tab every `Target.*` command about another target, since Chromium's debugger would
  otherwise list the page and attach to it. The cookies on disk are protected by file permissions only
  (Keychain), so an agent with a shell on that same computer could read them.
- Way back: there is no toolbar. The row of the open page loads it from its own address again. In the
  desktop app the user's Back shortcut and the mouse's back button go back in the page first, and in
  the app once the page has no way back.
- A link to a page, or to an address under it, opens in the app from a chat and from a captain's
  question, at `/pages/<id>?at=<path>` (`useOpenPageLink.ts` on web and phone); Back leads to the chat.
  A click with a key held, and any other path of the same site, go to the browser: a page that needs
  one, for push say, can live beside the others.
- A page's link to a thread, its web address `https://<machine>/<environment id>/<thread id>`, opens in the
  desktop app and on the phone when this client knows the machine (`threadForPageLink`), whatever
  address the machine has there. In a browser it opens in a new tab.
- The side thread (`PageSideThread.tsx`), in the desktop app: a link to a thread that is clicked in a page
  opens beside the page, which stays loaded, as the same chat as anywhere; in a narrow window it covers the
  page. A page that names the thread of what it shows as `data-thread` of its root element, the thread's web
  address or empty for none, has the open chat follow it (`pageThreadScript`). The chat never opens by itself.
  On the phone the link opens the thread's own screen, and Back leads to the page.
- Alerts, on Android only (`apps/mobile/src/fork/pages/pageAlerts.ts`,
  `apps/mobile/modules/fork-page-alerts/`): a page's `alerts` names two paths on its origin.
  `GET <subscribe>` answers `{publicKey, phones}`: the VAPID key, and the lowercase hex SHA-256 of each
  endpoint the service sends to; without `phones` the app trusts its own note of what it sent. `POST
  <subscribe>` takes `{endpoint, p256dh, auth}` with the page's origin as `Origin`, any 2xx meaning kept;
  each phone is one more. Neither is asked with cookies or followed through a redirect. The app asks once
  for the notification permission and subscribes by itself. It posts only a subscription that is new, has
  changed or is missing from `phones`, since the service may greet each with a test alert, and checks at
  its start and at a return to the front, at most every five minutes. A failure is tried again after a
  minute or when the connection returns, a 404 or 410 at the next start. An endpoint Google renews is
  posted at once, without the app being open. Registrations and links go by the address, not the page's
  `id`, which another machine may give to another origin.
  The service sends standard Web Push whose text is JSON `{title, body, tag, text}`; one with the
  `tag` of an earlier one of that page replaces it and alerts again. A tap opens `<show>#<encodeURIComponent of
  {title, text, at}>`, `at` in epoch ms, on the page's screen. Google's push service delivers it through UnifiedPush's embedded
  distributor, which needs Google Play services and no Firebase project; other distributor apps are
  never used. To stop alerts, turn off the channel Alerts in Android's settings for the app: taking
  `alerts` out of the file only stops new subscriptions.
- Cards (`PageCard.tsx` on web and phone, `packages/shared/src/markdownLoneLinks.ts`): a page's `cards`
  names a folder on its origin. An address under it that stands alone in a paragraph of an agent's own
  final message of a turn (`cardParts`) is drawn as that page between the message's texts, in their width,
  in a captain's chat and in any other thread. Anywhere else, in a thread that a helper of another agent
  or a captain's crew works in (`showsCards`), and where the page cannot be loaded, it stays a link. The frames
  are those above, so the partition's rules hold; a pop-out window of the desktop app has none of the
  partition's guards and shows the link.
  - Height: in a browser the page posts `{type: "page-height", height}`, whole CSS pixels, to its parent
    after each change; it counts only from that frame's window and the page's origin. The desktop app and
    the phone measure `document.documentElement.offsetHeight` themselves. So `html`, `body` and the root
    are `height: auto`, and nothing in the page is sized by the window's height. A page over 6,000 px
    scrolls in its frame.
  - A page takes no press, focus or key until it has been in view for half a second (`PAGE_SETTLE_MS`), a
    page over the whole window too: a press meant for the placeholder must not hit a button. The phone has
    no `inert`, and a hardware keyboard gets past `pointerEvents`, so there a script holds the page's keys.
  - An error page is no card. A browser does not tell one, so there a card counts only once it said its
    height, and gives way to the link after five seconds in view without one; out of view a browser halts
    the page. The desktop app and the phone read the main frame's status.
  - Nothing reloads a card that had the keyboard's focus (`keptCardRowsAtom` keeps its row in the list, once
    for each such card in it): what is typed outlives scrolling, new messages and a new theme, but not
    leaving the chat, so the page saves drafts itself, as they are typed and on `pagehide`.
  - Taking a web view away ends its page without `pagehide`, in Electron and on Android. So leaving a screen
    waits up to 300 ms while the page gets that event from `pageLeaveScript`. A view that goes without a
    navigation, or with the app itself, has no such moment. The web's list moves rows in the document, which reloads a web view; `holdInPlace` stops
    that for a row with a card. An unused card far off the screen is let go.
  - Links: on the desktop and the phone one to anything but the card itself opens in the app, a thread or
    a page, else in the browser. A browser lets no app catch them, so there they need `target="_blank"`
    and open in a new tab, as from any page.
  - The phone's script (`pageCardScript`) also tells the line that is typed in, since the system scrolls
    only the app's own fields clear of the keyboard (`revealInFeed.ts`).
- Sending through Discord, in the desktop app on a Mac (`apps/desktop/src/fork/discordSend.ts`, its steps in
  `discordSend.jxa.js`): a page whose row has `discordSend` can have a direct message typed into the user's
  own Discord app. Never through Discord's API.
  - The page is opened with `sends=discord` in its address. It hands over by going to
    `t3code-page://discord-send?attempt=<id>&token=<token>`; the app stops that navigation, and the page stays.
  - The main process asks the page's own server, with the page's cookies: `POST <discordSend>/claim`,
    `{attemptId, token}`, answers `{channelId, body}` once. `POST <discordSend>/result` gets `outcome`
    `aborted` with a `detail`, or `submitted`. The page then gets a `discord-send-result` message, as
    `host-theme` comes. Nothing that a script in the page says is ever typed.
  - The same attempt handed over again while it is under way is ignored; another one meanwhile is `aborted`.
    A page that is closed after its claim still gets its result to the server.
  - Each check that fails, or cannot be read, stops before Enter: Discord in front, the box "Message @…" of
    exactly that conversation, empty, and the same again right before the paste; after pasting that same box in the same process with exactly that text,
    and all of it once more right before Enter. Enter is never pressed later than 30 s after the claim was
    asked for, by the clock, so also not after the Mac slept, and not once this app has quit: the script
    then ends by itself and puts the clipboard back. With 5 s for the script to end
    and 10 s for the `result` call, the page may offer to settle an attempt 45 s after its claim. Key presses go to that process only, and the clipboard is put
    back. When the typing breaks off, nobody can say whether Enter was pressed: the server is told nothing and
    the page `unknown`.
  - An Electron app shows its page to Accessibility two seconds after it was asked, and asking again starts
    those seconds anew, so the steps ask once.
  - It needs Accessibility for this app. While that is off an attempt ends as `aborted` before it is claimed,
    and System Settings opens with the app's own helper.
- Links between pages stay in the window (the app hands their origins to the main process); any other
  opens in the default browser, a sign-in on another origin too. A `discord:` link opens Discord's app
  (`isDiscordLink`), on the desktop and the phone; every other scheme that is no web address is refused. Pages get clipboard and
  notifications, and no other permission.

**Tickets** (`packages/issue-tracker-tickets`, `fork/tickets/` in `apps/server/src`, `apps/web/src`
and `apps/mobile/src`, `packages/client-runtime/src/ticketLinks.ts`). The user's own ticket service as a
third standalone issue tracker, kind `tickets`, beside Linear and Jira: an address and a token in
Settings, one scope, and the same Issues page, panel and agent tools. The service answers T3's own issue
shapes under `<address>/api/tickets`, so the driver (`TicketsIssueTracker.ts`) only checks them.

- Mentions: a link to `<address>/tickets/<key>`, a link that starts with one of the service's
  `linkPrefixes` (old links), and a bare key with one of its `prefixes` open the ticket in the right
  panel of the chat they are in, in a captain's bubbles, crew rows and a ticket's own text too; the phone
  opens its issue screen. Inline code that is exactly a key counts, code blocks do not. Under Needs you,
  which has no panel, the Issues page opens with the ticket. A click with a key held stays the browser's.
- A ticket belongs to the service, not to a project or a machine: it is read on the machine of the text, or
  else on the first connected one that has the service (`createTicketServiceAtoms`). There is one service,
  so a machine takes one connection (`singleAccount`).
  A project has to be linked (Settings, or `--project` below) only for the Issues page to list tickets, and
  for agents to list, file or name them by key alone.
- No page stands behind a ticket's address, so nothing offers to open it in the browser (`hasWebPage`).
- Who is calling: the service hides some tickets from agents that do not run on Claude, by the headers
  `X-Julia-Agent` (the driver) and `X-Julia-Thread`. `IssueTrackerCaller` holds the caller and is an
  unknown agent unless someone says otherwise; `ws.ts` says "the user" for the user's own screens and
  the MCP issue tools name their thread. So a new path that forgets it, and a workflow, count as an
  unknown agent. What the user's screens read is cached for them alone (`readShared`), and
  `list_thread_issues` asks for a linked ticket's title again as the agent, since the link keeps the
  one the user saw (`linksForAgent`).
- Connecting to another address, or to none, drops what was read before (`credentialChanges`). The service
  has three seconds to say who it is, since Linear and Jira links wait for the same answer.
- Each server holds its own connection. Connect a machine from a script, with the server running and the
  token in a file only its owner can read (mode 600), or the command refuses it:

  ```
  t3 tickets connect --address http://desk.example:4100 --token-file ~/.config/julia/tickets-token
  ```

  `--project <id or folder>` also links that project. The command checks the token with the service
  and saves nothing when it is refused; running it again replaces what is saved.

**Agents know about chat tabs** (`packages/shared/src/chatStrip.ts`). For agents every chat tab is a
thread of its own. When a thread has several, `t3_thread_read` (and `t3_fleet_thread_read`, which
uses the same service) lists them all on its first page, last used first: id, title, status, when
each was last used, and which are closed. `t3_thread_list` gives the tabs of one thread the same
`tabGroup` number. A thread with one tab shows neither. An agent that settles its own thread while
another of its tabs is not finished is refused at once, with that tab's title: settling takes every
tab, and the settle that waits for the turn's end would be refused when nobody hears it. A tab that
gets busy only after the agent asked still holds that settle back without a word.

**No telemetry** (`packages/shared/src/forkTelemetry.ts`, `apps/server/src/fork/noAnalytics.ts`,
`apps/mobile/src/fork/appConfig.ts`). No build sends usage or diagnostic data to T3 Code, PostHog
or Axiom, whatever the environment variables, settings or managed policy say: the server drops
product events where they are recorded, relay connection traces are never exported (server, web,
desktop and phone), and the phone's crash reports and startup timings have no endpoint and are
never dispatched, so its **Send crash reports** switch is gone. The Welcome page and Settings >
About > Legal no longer say usage data is collected. Your own OpenTelemetry export (Settings >
Maintenance > Diagnostics, `T3CODE_OTLP_*`, `OTEL_EXPORTER_OTLP_*`), provider CLI update checks,
T3 Connect and **Publish agent activity** work as upstream.

**Packaging** (`apps/desktop/src/fork/`, `fork/scripts/`). The desktop app is **Julia**
(`desktop_bundle_id`) with its own Chromium profile
(`~/Library/Application Support/<desktop_package_name>`) and state (`~/<desktop_home_dirname>`),
no keychain use, and no update feed. The app is opened from Finder and never reads `fork.env`,
so `build.sh` writes those folder names into `apps/desktop/src/fork/identity.ts` for the build
(and restores the file afterwards), and passes the bundle id and package name to the packager.

## Configuration

All personal values live in files on your machines. The repository carries neutral defaults only.

### `~/.config/julia/fork.env` (the scripts)

`fork/scripts/fork.env` holds the defaults and sources `~/.config/julia/fork.env` when it exists
(a fixed path, so launchd jobs read it too), then derives `artifacts_url`. Same variable names,
shell syntax (`name=value`, quote values with spaces; `$HOME` may be used). Put the same file on
every Mac: every value is shared by the whole fleet, none is per machine.

| Variable               | Default                                 | Meaning                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fork_repo`            | (empty)                                 | The GitHub repository, `owner/name`, that gets the releases and the "Fork sync failed" and "Install the new phone app build" issues; the code goes to the clone's `origin` instead. It can be a separate private repository, which is wise: releases embed your hosts and issues carry logs. Empty: `sync.sh` (except `--dry-run`) and the deploy jobs refuse to run. |
| `fork_branch`          | `main`                                  | The branch the daily sync rebases onto upstream and pushes.                                                                                                                                                                                                                                                                                                           |
| `version_label`        | `fork`                                  | The word in fork versions (`<nightly>.<word>.<epoch>+<word>.<sha>`) and release tags (`<word>-<nightly>-<sha>`); `install-runtime.sh` prunes old runtimes by it.                                                                                                                                                                                                      |
| `job_label_prefix`     | `dev.julia.fork`                        | Prefix of the LaunchAgent labels: `.sync`, `.deploy`, `.watchdog`, `.artifacts`, `.deploy-when-idle-<sha>`.                                                                                                                                                                                                                                                           |
| `desktop_bundle_id`    | `dev.julia.app`                         | The desktop app's bundle id. `install-desktop.sh` refuses to replace an app with another id, and fixes the Dock tile with it.                                                                                                                                                                                                                                         |
| `desktop_package_name` | `julia`                                 | The desktop app's package name: its keychain item name and its Chromium profile folder under `~/Library/Application Support`. Embedded at build.                                                                                                                                                                                                                      |
| `desktop_home_dirname` | `.julia-app`                            | The folder in `$HOME` for the desktop app's own state (its pairings). Embedded at build; `install-desktop.sh` seeds its settings there.                                                                                                                                                                                                                               |
| `desktop_legacy_app`   | (empty)                                 | An older name of the desktop app in `/Applications` (without `.app`) that `install-desktop.sh` replaces with `Julia.app` and the deploy jobs still recognize. Empty: none.                                                                                                                                                                                            |
| `mobile_package`       | `dev.julia.app`                         | The Android app's package id. Part of the native fingerprint.                                                                                                                                                                                                                                                                                                         |
| `mobile_scheme`        | `julia`                                 | The Android app's URL scheme. Part of the native fingerprint.                                                                                                                                                                                                                                                                                                         |
| `mobile_apk_name`      | `Julia`                                 | File name (without `.apk`) of the published APKs and of the install link `<artifacts_url>/mobile/<name>.apk`.                                                                                                                                                                                                                                                         |
| `mobile_keystore`      | `$HOME/t3-fork/keys/julia-release.jks`  | The APK release signing key (PKCS12).                                                                                                                                                                                                                                                                                                                                 |
| `mobile_keystore_pass` | `$HOME/t3-fork/keys/julia-release.pass` | The file holding that key's password.                                                                                                                                                                                                                                                                                                                                 |
| `build_mac_url`        | (empty)                                 | The build Mac's T3 Code server as the other machines reach it (for example its Tailscale Serve URL); auto-fix chat links point there.                                                                                                                                                                                                                                 |
| `artifacts_url`        | `<build_mac_url>:8444`                  | Where the build Mac serves its build outputs and the phone's updates (`install-jobs.sh artifacts`). Every Mac downloads releases from it. `T3CODE_ARTIFACTS_URL` overrides it for `build-mobile.sh`.                                                                                                                                                                  |

`build.sh` also exports `T3CODE_FORK_RELEASE_BASE_URL` from `artifacts_url` for the build, and
`apps/server/vite.config.ts` embeds it in the server (`packages/shared/src/cliRelease.ts`): a
server built with it downloads fork runtimes (versions with `+<version_label>.<sha>`) for **Update
all** from `<artifacts_url>/<version>`. Built without it (for example a plain `vp run build`), fork
versions are looked up on upstream's GitHub releases, where they do not exist.

The desktop and phone identities are compiled into the apps, so changing one later means a new
app: a new bundle id or package name is a different app with no pairings, and a new
`desktop_home_dirname` starts with empty state.

### `~/.config/julia/denylist` (the literal check)

Optional. One fixed string per line (your host names, tailnet name, account logins, emails, label
prefixes). `fork/scripts/check-literals.sh`, run first by `checks.sh`, fails when any line the
fork adds or changes against its upstream base contains one (case-insensitive), besides its
built-in patterns for tailnet hosts, Mac host names and Tailscale IPs. Keep it on the build Mac at
least, since the sync runs the check there. The repository's pre-push hook
(`.vite-hooks/pre-push`) runs the same check on each pushed commit, so a committed personal value
blocks any push from a clone whose hooks are installed (the `prepare` script, `vp config`, sets
`core.hooksPath`), while uncommitted and untracked files do not. With `--commit`, as in that hook, it also
checks the author, committer and message of every commit since the base; an author or committer
on GitHub's `<id>+<login>@users.noreply.github.com` address is skipped, since GitHub shows that
login and name on the commit anyway. For the same reason the login in the subject GitHub writes
on a pull request merge commit ("Merge pull request #<n> from <login>/<branch>") is skipped; the
branch and the rest of the message are still checked.

### Per-machine server files (`~/.t3/userdata/`)

- `environment-label`: one line, the machine's short name for every client (Machine names).
- `fork-fleet.json` (mode 600): fleet awareness and remote subagents.
  `{"hubUrl", "selfUrl", "secret", "hub": true only on the hub}`.
  `hubUrl` and `secret` are the same on every machine; `selfUrl` is the machine's own URL as the
  others reach it. Generate the secret once (`openssl rand -hex 32`). Without the file the fleet is
  off and the drain falls back to `live-work.sh`. `"mirrorProjects": false` turns off project
  mirroring on that machine.
- `fork-remote-tasks.json`, `fork-fleet-snapshots.json`: remote tasks this machine runs until their
  parent takes the result, and the code it holds for its own Auto children until their work is
  back (or 7 days). `fork-remote-task-results.json` keeps how each of the last 1,000 remote tasks
  ended (its run and commit), so `task_status` gives the same result after later turns. Written by the server; nothing to configure.
- `fork-captains.json`: crew reports a captain here has not read, runs whose captain has not heard of
  them yet, who the captains on other machines
  are, and where captains and jobs moved. Written by the server; nothing to configure.
- `fork-ask-sources.json`: asks from outside T3 that this machine shows (Captains). A list of
  `{"id", "label", "list": [argv], "answer": [argv]}`. `list` prints `{"asks": [{"id", "question",
  "detail"?, "context"?, "options"?: [{"id", "label", "detail"?, "recommended"?}], "allowText",
  "link"?, "askedAt"?, "captain"?}]}`; `answer` reads `{"id", "optionId"?, "text"?}` from stdin and
  exits 0 once it is taken. The server runs them as its own user, so only that user may write the
  file. Without it there are none.
- `fork-pages.json`: the user's own web apps (Outside pages), in the order of their rows:
  `[{"id": "mail", "label": "Mail", "icon": "mail", "url": "https://tools.example.com/mail"}]`. `icon`
  is `mail`, `users`, `shop`, `banknotes` or `wallet`; any other, or none, gets a plain window. A page whose
  address is not http or https is left out. Optional: `"alerts": {"subscribe": "/api/alerts", "show":
  "/alerts"}`, paths on the page's own origin where the phone app subscribes to its alerts and shows one,
  and `"cards": "/mail/card/"`, the folder on that origin whose pages stand in a chat in place of their
  links, and `"discordSend": "/api/discord-send"`, the folder that hands out a direct message to send through
  the user's Discord app (Outside pages). Clients notice a change within a minute. Without the file
  there are none.
- `fork-thread-history.json` (mode 600): offloading settled threads.
  `{"store": "azure-keyvault", "keyVault": "<vault name>", "secret": "<secret name>"}`, the same on
  every machine. Put it on every machine before the first deploy that uses it if any thread was
  ever offloaded there: restoring needs it too. Without it nothing is offloaded or restored.

## Upstream files touched

Everything else lives in `fork/`, `FORK.md`, and the `fork/` directories under `apps/`. Each
upstream edit is a hook (an import plus a call), marked `Fork:` where it is not obvious.

```
git diff --stat <upstream-tag>...<fork_branch> -- . ':(exclude)FORK.md' ':(exclude)fork/**' ':(glob,exclude)apps/*/src/fork/**'
```

- Thread notes: `packages/contracts/src/orchestrationV2.ts` (the `notes` field and command),
  `apps/server/src/orchestration-v2/Orchestrator.ts` (stores them), `apps/server/src/mcp/McpHttpServer.ts` and
  `packages/shared/src/t3McpToolPresentation.ts` (the tool), `packages/provider-core/src/server/orchestrationInstructions.ts`
  (asks for them), `subagentProjection.ts` (a child starts without), `ThreadForkService.ts` (so does a fork), `packages/contracts/src/orchestratorMcp.ts`,
  `ThreadImportService.ts` and `peer/handoff/ThreadHandoff.ts` (`asks`: a move takes them along),
  `apps/server/src/provider/agentContextBudget.json`;
  `apps/web/src/components/`: `ChatView.tsx` and `chat/ThreadNow.tsx` (the line that leads to them), `chat/MessagesTimeline.tsx` (the folded
  rows, where a thread opens), `chat/useTimelinePositionRestore.ts` and `chat/useTimelineFollow.ts` (what stays in sight) and `chat/ThreadDetailsCard.tsx` (the card's place); `apps/mobile/src/features/threads/`:
  `ThreadDetailScreen.tsx` (the pill) and `ThreadFeed.tsx` (the folded rows).
- `packages/shared/src/assistantInsights.ts`: a reply that ends in asks (Thread triage) keeps its line
  breaks, so two asks under each other are not one paragraph; `apps/mobile/src/features/threads/ThreadFeed.tsx`
  asks the same function, which upstream only does on the web.
- `packages/contracts/src/resourceTelemetry.ts`: optional `freeDiskBytes` and `totalDiskBytes` on `HostResourcesSnapshot`.
- `apps/server/src/resourceTelemetry/HostResources.ts`: fills both from the home volume it samples.
- `apps/server/src/provider/ClaudeProvider.ts`: passes the Max tier into T3's plan label.
- `apps/server/src/environment/ServerEnvironment.ts`: the `environment-label` file wins over the computer name.
- `packages/contracts/src/settings.ts`: Auto (`loadBalancingEnabled`) on by default.
- `packages/contracts/src/settings.test.ts`: the test of that default.
- `apps/server/src/orchestration-v2/runtimeLayer.ts`: registers the CLI auto-update.
- `packages/provider-core/src/server/maintenanceResolver.ts`: `followAsdfShim`, so an npm global
  behind an asdf shim gets an update command, and an exact-version install for Claude's native
  installer (`maintenanceResolver.test.ts`: their tests).
- `apps/server/src/provider/providerMaintenanceRunner.ts`: `unrecommended`, so the server can
  install a version it picked without the manifest recommending it.
- `packages/contracts/src/settings.ts` (again): `syncAutofixModelSelections`, the auto-fix chat's
  models in order (default Claude Opus, then GPT-6.1).
- `apps/web/src/components/settings/SettingsPanels.tsx`, `settingsSearch.ts`: its row
  (`ModelOrderSettings.tsx`) and restore entry.
- `packages/contracts/src/settings.ts` (again): `continueLimitedThreadsElsewhere` (on by default) and
  `limitFailoverModelSelections` (default Claude Opus 5.5, then GPT-6.2 Sol).
- Claude-only threads: `packages/contracts/src/threadTags.ts` (the tag) and `orchestrationV2.ts`
  (`tags` on `thread.create` and the launch); `Orchestrator.ts` (`refuseOffClaude`, before every turn
  and model pick); `ThreadLaunchService.ts`, `ThreadTitleRegenerationService.ts` and
  `git/GitManager.ts` (nothing to a writing model); `ThreadSearch.ts` (`hiddenTag`);
  `ThreadImportService.ts` and `apps/server/src/peer/` (linked environments and moves);
  `mcp/threadAccess.ts`, `mcp/OrchestratorMcpService.ts`, `mcp/ThreadMetadataMcpService.ts` and the
  thread, project and device toolkits (who may read); `mcp/McpInvocationContext.ts`, `mcp/McpSessionRegistry.ts` and
  `ProviderSessionManager.ts` (`driver`: what the calling agent runs on).
- `apps/server/src/orchestration-v2/UsageLimitRecoveryWorker.ts`: its sweep offers each newly
  limited thread to `fork/limitFailover.ts` first, and ends by letting `fork/limitFailoverReturn.ts`
  send stand-in tabs back to Claude.
- `limitReturnTo` on the thread and on `thread.fork` (`packages/contracts/src/orchestrationV2.ts`):
  `ThreadForkService.ts` sets it on the failover's own tab and never copies it to another fork;
  `Orchestrator.ts` drops it on an explicit model pick, and `setModelSelectionIf` there changes a
  selection only if a check still holds under the thread's lock.
- `apps/web/src/components/settings/SettingsPanels.tsx`, `settingsSearch.ts` (again): its row
  (`LimitFailoverRow` in `ModelOrderSettings.tsx`) and restore entry.
- `apps/mobile/src/features/settings/ThreadSettingsSections.tsx`: its switch.
- `packages/contracts/src/orchestrationV2.ts`: `continuedIn` on the limit recovery record and update;
  `apps/server/src/orchestration-v2/Orchestrator.ts` keeps it across later recovery updates.
- `packages/client-runtime/src/state/models.ts`: `limitContinuedElsewhere` presents such a run as
  completed; `apps/web/src/components/ChatView.tsx` hides its recovery banner;
  `apps/web/src/components/ThreadNotificationCoordinator.tsx` delays the limit alert.
- `apps/web/src/components/chat/useDraftEnvironmentRouting.ts`: Auto's candidates, rule and hook
  (replacing upstream's weighted balance), and the Auto chip's text and tooltip;
  `apps/web/src/components/ChatView.tsx`: passes that tooltip on.
- `apps/web/src/components/BranchToolbar.tsx`, `apps/web/src/components/BranchToolbarEnvironmentSelector.tsx`:
  an optional tooltip text for the Auto chip (`autoEnvironmentDetail`); each machine in their
  menus (the composer's combined Run on / Workspace menu and the machine-only select) shows its
  usage line (`MachineUsageLine`). `BranchToolbar.tsx`: under the message box a started thread
  picks among `useMoveMachines`, and a pick opens upstream's move dialog.
- `apps/web/src/components/chat/threadOverlayRetention.ts`, `ThreadHandoffDialog.tsx`: the dialog
  opens with the picked machine, says when that machine has no link yet, and never picks another
  one in its place.
- `apps/web/src/components/settings/LoadBalancingSettings.tsx`: laptops show as Manual only by
  default; describes the fork rule; each machine's preference is read from and written to its own
  server settings (`autoWeight`) instead of the client's `loadBalancingWeights`, which the fork no
  longer reads. `apps/web/src/components/chat/useDraftEnvironmentRouting.ts` (and its browser
  test) and `ChatView.tsx` drop the client weights they passed along; `docs/user/remote-access.md`
  says the machine keeps its own preference.
- `packages/contracts/src/settings.ts` (again): `autoWeight`, null by default (the machine kind's
  default: laptops 0, others 50).
- `packages/contracts/src/settings.ts` (again): automatic settling is off by default
  (`sidebarAutoSettleAfterDays` null, `sidebarAutoSettleOnMerge` false);
  `apps/server/benchmarks/wireTransferBenchmark.integration.test.ts` turns it on for its settings edit.
- `apps/server/src/environment/ServerEnvironment.ts`: announces the per-thread auto-settle switch
  only while automatic settling is on, so no menu offers it before; test beside it.
- `apps/server/src/orchestration-v2/ThreadSettlementService.ts`: `maySettleByItself` drops the
  threads that must not settle while it is off (Deviations); test in `ThreadSettlementService.test.ts`.
  `Orchestrator.ts`: `thread.auto-settle` also waits for a usage-limited subagent's reserved retry;
  test in `DelegatedCompletionDelivery.test.ts`.
- `apps/web/src/components/EnvironmentMachineIcon.tsx`: looks up a picture before T3's icon.
- `apps/web/src/components/settings/EnvironmentRow.tsx`: environment lists draw the picture
  large enough to read.
- `apps/web/src/components/usage/UsagePage.tsx`, `usageShortcuts.ts`, `usagePagePreferences.ts`: the
  Machines tab (an option without a shortcut; period and refresh disabled as for Limits).
- `apps/web/src/components/settings/KeybindingsSettings.logic.ts`: skips a Usage option without a
  shortcut when ordering Usage bindings.
- `apps/web/src/hooks/useThreadActionMenu.ts` (the title menu and the command palette),
  `Sidebar.tsx`: leave out upstream's Continue on another machine;
  `scripts/scenarios/handoff-picks-project-on-linked-machine.e2e.ts` starts the move from the
  machine picker instead.
- `apps/server/src/orchestration-v2/Orchestrator.ts`: `thread.workspace.move` to a project takes
  the thread's other chat tabs along, and names the tab that refuses;
  `apps/server/src/project/ThreadWorkspaceService.ts`: checks the tabs before it makes a folder,
  and moves their scheduled tasks (`liveStripSiblingsForThread`, through
  `ThreadManagementService.ts`); test in `runtimeLayer.test.ts`.
- `apps/server/src/ws.ts`: `getThreadFamily` also returns the thread's other chat tabs
  (`getChatTabs`). The list leaves out settled threads older than the 25 newest, and upstream's
  family is a lineage, which a tab opened with + does not share, so an old thread opened without
  its other tabs. `apps/web/src/components/ThreadRouteView.tsx` reads the family of every open
  settled thread and of the strip a new tab belongs to, not only of a thread missing from the
  list; `apps/mobile/src/features/threads/ThreadChatTabsBar.tsx` likewise. Tests in `ws.test.ts`
  and `ThreadRouteView.browser.test.tsx`. Not covered: an open thread whose other tab was settled
  alone long ago still opens without that tab.
- `AGENTS.md`: the pull request for finished work is opened without asking (see Thread triage).
- `apps/mobile/src/App.tsx`: starts `fork/installNewMachines.ts` with the app's other services.
- `apps/web/src/appInit.tsx`: likewise, in the desktop app only.
- `packages/client-runtime/package.json`: the `./new-machines` export.
- `apps/desktop/src/main.ts`: imports `fork/keychain.ts` first (see Keychain).
- `apps/desktop/src/app/DesktopStatePaths.ts`: the fork app's state directory.
- `apps/desktop/src/app/DesktopUserData.ts`: the fork app's Electron profile directory.
- `apps/server/vite.config.ts`: embeds `T3CODE_FORK_RELEASE_BASE_URL` (the fork's release host for
  `packages/shared/src/cliRelease.ts`) at build time.
- `apps/server/src/cloud/selfUpdate.ts`: a fork build (`isForkBuild` in `cliRelease.ts`) skips
  upstream's hourly download of its newest release: once upstream numbers the version a fork build
  sits on, it reads as newer, and every machine would fetch a server it never runs. Test in
  `selfUpdate.test.ts`.
- `scripts/build-desktop-artifact.ts`: app id, product name and package name from the environment
  (`build.sh` passes them from `fork.env`).
- `apps/server/src/mcp/McpHttpServer.ts`: adds the fleet layer (toolkit, publisher) to the MCP server, and the fleet routes beside `/mcp`, outside its auth middleware.
- `packages/contracts/src/orchestratorMcp.ts`: optional `machine` (a label, or `"auto"`) on
  `delegate_task`; `machine`, `link`, and for a fleet child `branch`, `head`, `snapshotHead` and
  `ref` on its result.
- `apps/server/src/peer/handoff/HandoffGit.ts`: `snapshot`, the working tree as a commit made in
  `pack`'s private index, reporting other repositories with uncommitted changes instead of refusing.
- `apps/server/src/mcp/toolkits/orchestrator/handlers.ts`, `tools.ts`: `delegate_task`,
  `task_status` and `task_cancel` hand remote tasks to `fork/fleet/remoteTasks.ts` (`machine:
  "auto"` to its `delegateAuto`); the tool descriptions mention `machine` and `"auto"`;
  `orchestrator_capabilities` takes a `machine` too.
- `apps/server/src/mcp/McpToolAccess.ts`: `afterForwarding` takes `placed`, which picks where a call
  without `environmentId` runs; `apps/server/src/mcp/toolkits/project/handlers.ts` passes
  `fork/fleet/launchPlacement.ts` for `t3_thread_launch`, whose result gains `machine` and
  `environmentId` (`tools.ts`, with the description); tests in `handlers.test.ts`.
- `apps/server/src/peer/RemoteDelegation.ts`: `inheritedLaunch`, the project and model such a launch
  starts with there, from the project lookup and option rule that `delegate` uses.
- `apps/server/src/mcp/OrchestratorMcpService.ts`: exports `taskStatusForRun`.
- `packages/contracts/src/orchestrationV2.ts`, `apps/server/src/orchestration-v2/ThreadLaunchService.ts`,
  `Orchestrator.ts`: optional `remoteParentThreadId` on `thread.create` and the launch input makes
  the new thread a subagent of a thread on another machine; `recordSubagentFollowup` in
  `Orchestrator.ts` skips children not forked from a parent task node, so a follow-up to such a
  thread is not refused for its missing parent; tests in `ThreadLaunchService.test.ts`.
  `packages/client-runtime/src/state/threadShell.ts`: `subagentThreadShellsAtom` also nests
  subagents from other environments that name a parent their own environment lacks; test in
  `threadShell.test.ts`.
- `packages/provider-core/src/server/orchestrationInstructions.ts`: the advice for work on another
  machine: heavy work (builds, tests, gates, dev servers, screenshots) through `delegate_task` with
  `machine:"auto"`, light work in native subagents, and a named machine only when the user names
  one or the task needs it; many threads through `t3_thread_launch`, whose message must stand alone.
- `apps/mobile/app.config.ts`: `withForkConfig(config)` (identity and update URL, only with `T3CODE_MOBILE_FORK=1`).
- `apps/mobile/src/features/home/HomeRouteScreen.tsx`: the notice of a new app version above the thread list.
- `apps/mobile/src/components/EnvironmentMachineSymbol.tsx`: looks up a machine picture before T3's glyph.
- `apps/mobile/src/features/usage/UsageRouteScreen.tsx`: the Machines tab (no pull to refresh; it is live).
- `apps/mobile/src/features/threads/NewTaskContextPickerScreens.tsx`: the new task Environment
  picker's rows get the usage line as their subtitle.
- `packages/shared/package.json`: exports `./accountChoice`, the account rule at a usage limit.
- `packages/shared/src/usageLimits.ts`: `exhaustedUsageWindow` judges an instance linked to a hub by
  the hub's accounts, and `providersWithLimits` leaves it out, since the hub lists them.
- `apps/web/src/components/ChatView.tsx` (again): the unavailable-machine banner says whether this
  device's network or that server is at fault (`fork/outageCause/`): every machine unreachable
  means the network, another machine connected means the server.
- `apps/server/src/provider/CodexProvider.ts`: the Codex default model and effort from
  `fork/codexDefaults.ts`.
- `apps/server/src/auth/SessionStore.ts`: session scopes go through `fork/pairedOperatorScopes.ts`.
- `apps/server/src/auth/SessionStore.ts` (again): a session's deadline is its stored row, which
  `fork/sessionRenewal.ts` moves on connect, on disconnect and when a live socket reaches it.
- `apps/server/src/persistence/AuthSessions.ts`: `setExpiresAt`, the write that renewal uses.
- `apps/server/src/orchestration-v2/ThreadManagementService.ts`: `ensureLegacyTranscript` also restores a
  settled thread's history (`fork/threadHistory`), given the command type when dispatching.
- `apps/server/src/orchestration-v2/Orchestrator.ts`: the next run of a thread rebuilt from its kept
  messages gets them as a handoff (`fork/threadHistory/keptContext.ts`).
- `apps/server/src/orchestration-v2/runtimeLayer.ts`: provides `ThreadHistory` and registers its sweep.
- `packages/contracts/src/rpc.ts`, `index.ts`: the `fork.threadHistory` stream RPC
  (`forkThreadHistory.ts`); `apps/server/src/ws.ts`, `auth/RpcAuthorization.ts`,
  `observability/RpcInstrumentation.ts`: its handler, read scope and span kind.
- `packages/client-runtime/src/rpc/client.ts`, `state/server.ts`: its subscription atom.
- `apps/web/src/components/ChatView.tsx`: the history notice, in place of "Syncing messages" while
  it restores or fails; `apps/mobile/src/features/threads/ThreadDetailScreen.tsx`: the phone's notice.
- `packages/contracts/src/orchestrationV2.ts`, `apps/server/src/orchestration-v2/ThreadLaunchService.ts`,
  `Orchestrator.ts`: start a thread snoozed (`snoozedUntil`, `keepSnoozed`); test in
  `ThreadLaunchService.test.ts`; `ws.ts` maps the client's launch request through
  `ThreadLaunchService.launchInputFromWire`. `ThreadForkService.ts`, `fork/limitFailover.ts`: a
  continuation keeps the snooze; tests in `ThreadFork.execution.test.ts`, `ThreadForkService.test.ts`,
  `limitFailover.test.ts`.
- `apps/server/src/orchestration-v2/ThreadManagementService.ts` (again), `fork/pendingSettle.ts`,
  `runtimeLayer.ts`: an agent's settle of its own thread mid-turn is kept on the thread
  (`settleAfterRunId` on the thread and `thread.metadata.update`), and startup waits again for
  each one a restart cut off; test in `runtimeLayer.test.ts`.
- `apps/server/src/orchestration-v2/Orchestrator.ts` (again): `run.interrupt` on a run still waiting
  in the queue cancels it (as `queued-run.cancel`) instead of refusing; test in
  `ThreadLaunchService.test.ts`.
- `apps/server/src/orchestration-v2/ProviderSessionManager.ts`: a settled Codex thread with
  background work stays loaded instead of having its terminals stopped; test in
  `ProviderSessionManager.test.ts`.
- `apps/server/src/orchestration-v2/ThreadManagementService.ts` (again): `dispatch` goes through
  `fork/drain.ts`'s `admit`; `apps/server/src/ws.ts`: a launch the drain refused says why.
- `apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts`: shutdown intent and crash
  recovery also queue a restart continuation for `fork/restartWake.ts`'s settled run;
  `RestartContinuation.ts` and `Orchestrator.ts` admit that continuation with the note as its prompt.
  Their tests (`RestartContinuation.test.ts`, `runtimeLayer.test.ts`,
  `apps/server/replays/RestartBackgroundNote.replay.test.ts`) expect the wake;
  `apps/server/testkit/ProviderReplayHarness.ts` gains `shutdownLikeServer` to close as the server does.
- `apps/server/src/terminal/Manager.ts`, `project/ProjectSetupScriptRunner.ts`: `open` takes
  `workspaceLeaseHeld`, which `workspace/WorktreeRestore.ts` sets so the setup terminal of a
  restored worktree opens under the run start's lease instead of waiting on it forever. Every
  terminal open, launching attach and restart takes the lease before the thread lock, so a user
  terminal on the same thread cannot deadlock that setup open; attaching to an existing session
  takes no lease. Tests in `WorktreeRestore.test.ts` and `terminal/Manager.test.ts`.
- `scripts/build-cli-archive.ts`: a Linux archive built on a Mac skips the steps that need a Linux
  host (bundling `libatomic.so.1` with `ldd`, `dpkg-query` and `patchelf`, and GNU tar's
  `--hard-dereference`), so a Linux machine running it needs the `libatomic1` package (Linux
  machines, below).
- `apps/server/src/server.ts`: provides `fork/noAnalytics.ts` instead of `AnalyticsService.layer`
  (no telemetry). `packages/shared/src/relayTracing.ts`: `layer` exports nothing unless
  `forkTelemetry.ts` allows it (`packages/shared/package.json`: its export), and only its own tests
  build the ungated `exportingLayer`; tests in
  `apps/server/src/cloud/relayTracing.test.ts`, `apps/web/src/lib/runtime.test.ts` and
  `apps/mobile/src/features/observability/tracing.test.ts`.
  `apps/mobile/src/features/observability/observe.ts`: crash reporting is unavailable the same way.
  `apps/web/src/components/onboarding/WelcomePage.tsx`: its usage-data notice is removed;
  `apps/web/src/components/settings/SettingsPanels.tsx`: so is the privacy policy row's.
- `packages/contracts/src/threadTriage.ts` (new), `index.ts`: the catalog's schema.
- `packages/contracts/src/orchestrationV2.ts`: `triage` and `triageNudgedAt` on the thread (and its
  JSON form), `triage` on the shell and its patch, both and `triageStageMove` on
  `thread.metadata.update`;
  `orchestrationV2ShellWire.ts`: `triage` kept on the wire; `orchestratorMcp.ts`: `triage` on the
  MCP thread list item and detail.
- `apps/server/src/orchestration-v2/Orchestrator.ts`: `thread.metadata.update` stores both without
  moving `updatedAt`, and a stage move keeps the asks unless it brings its own;
  `ProjectionStore.ts`: copies `triage` onto shells;
  `apps/server/src/mcp/OrchestratorMcpService.ts`: lists and reads it.
- `apps/server/src/mcp/McpHttpServer.ts`: registers `t3_thread_triage`;
  `apps/server/src/orchestration-v2/runtimeLayer.ts`: registers the nudge, the stage moves and the
  request to split;
  `packages/shared/src/t3McpToolPresentation.ts`: the tool's label.
- `packages/provider-core/src/server/orchestrationInstructions.ts`: the bullet asking for it and for
  the closing line;
  `apps/server/src/provider/agentContextBudget.json`: the measured sizes.
- Captains, `packages/contracts/src/`: `captain.ts`, `crewBrief.ts` and `forkAsks.ts` (new), `index.ts`;
  `orchestrationV2.ts`: `captain`, `crew` and `crewReportedAt` on the thread and
  `thread.metadata.update`, the first two on the shell, `triageAnswered` on that command, `crew` on
  `thread.create`, `continuesSource` on `thread.fork`; `orchestrationV2ShellWire.ts`: both kept on the
  wire; `orchestratorMcp.ts`: both on a thread's import; `rpc.ts`, `clientRpcPermissions.ts`: the
  three ask RPCs.
- Captains, `apps/server/src/orchestration-v2/`: `Orchestrator.ts` stores and checks the records
  (`fork/captains/crewRules.ts`), and drops them from a thread that a failover or a move replaced;
  `ProjectionStore.ts` copies them onto shells; `ThreadForkService.ts`, `ThreadImportService.ts` and
  `ThreadLaunchService.ts` give them to a new thread; `ProviderTurnStartService.ts` adds the
  instructions to a turn's policy, and `ProviderSessionManager.ts` does not reload a thread for them;
  `Adapters/ClaudeAdapter.ts`, `Adapters/CodexAdapter.ts` and `provider/CodexDeveloperInstructions.ts`
  pass them on.
- Captains, the rest of `apps/server/src/`: `mcp/McpHttpServer.ts` registers the tools and the loop;
  `mcp/toolkits/project/tools.ts`, `handlers.ts`: `tags` and `crew` on `t3_thread_launch`;
  `mcp/OrchestratorMcpService.ts`: `create_threads` joins the crew; `peer/PeerForwarding.ts` sends the
  crew with a launch, `peer/handoff/ThreadHandoff.ts` with a move; `ws.ts`,
  `auth/RpcAuthorization.ts`, `observability/RpcInstrumentation.ts`: the ask RPCs;
  `provider/agentContextBudget.json`: the measured size. Tests in `ThreadHandoff.test.ts`,
  `PeerForwarding.test.ts`, `toolkits/project/handlers.test.ts` and `OrchestratorMcpService.test.ts`.
- Captains, `apps/web/src/components/`: `ChatView.tsx` puts `CaptainPill` above the message box and keeps
  the end of a captain's chat in view after a send; `chat/MessagesTimeline.tsx` and `.logic.ts` show a
  captain's rows and `CaptainIntro`.
  `packages/provider-core/src/server/subagentProjection.ts`: no child thread gets the records.
- Captains, `apps/mobile/src/`: `features/threads/ThreadDetailScreen.tsx` puts `CaptainPill` above the
  composer and repeats a jump's lost request; `ThreadFeed.tsx` and `pending-thread-feed.ts` show a captain's rows and
  `CaptainIntro`; the translations; `lib/filePreview.test.ts` stands in for `CaptainIntro`.
- Captains: `packages/shared/src/automaticPrompts.ts` (new) and `package.json` (its export).
- Outside pages: `packages/contracts/src/forkPages.ts` (new), `index.ts`, `rpc.ts`, `ipc.ts`
  (`setOutsidePages`); `packages/client-runtime/package.json` (the export); `ws.ts`,
  `auth/RpcAuthorization.ts` and `observability/RpcInstrumentation.ts` in `apps/server/src/`: the RPC;
  in `apps/web/src/`, `components/CommandPalette.tsx`: the pages, `components/ChatMarkdown.tsx`: links to them, `components/sidebar/mainAppLocation.ts`:
  a page is no place Back leads to, `components/workflows/WorkflowThreadPane.tsx`: exports the pane that the
  side thread is, `routes/_chat.pages.$pageId.tsx` (new), `routeTree.gen.ts`;
  in `apps/desktop/src/`, `window/DesktopWindow.ts`, `preview/Manager.ts` and `preview/CdpRelay.ts`: the
  partition's rules, `preload.ts`, `ipc/channels.ts` and `ipc/DesktopIpcHandlers.ts`: `setOutsidePages`; tests
  in `DesktopWindow.test.ts`, `Manager.test.ts` and `CdpRelay.test.ts`; in `apps/mobile/src/`,
  `Stack.tsx`: the screen, `native/useOpenPullRequest.ts`: links to them, `components/ui/AppSymbol.android.tsx`: four icons, `App.tsx`: mounts `PageAlertsSubscriber`; the
  translations of both. Their cards: `packages/shared/src/markdownLoneLinks.ts` (new) and `package.json` (its
  export); in `apps/web/src/`, `components/chat/TimelineAssistantRows.tsx`: draws a message's text through
  `MarkdownWithPageCards`, `chat/MessagesTimeline.tsx`: keeps rows with a used card, `routes/__root.tsx`:
  mounts `DesktopPageLinks`; in `apps/mobile/src/`, `features/threads/ThreadFeed.tsx`: `WithPageCards`, the
  kept rows and `revealInFeed`, `lib/filePreview.test.ts` stands in for `PageCard`, `vite.config.ts` names its test. `apps/mobile/modules/fork-page-alerts/` (new) is the alerts' native part,
  `apps/mobile/plugins/withForkColdStartLink.cjs` (new, added in `src/fork/appConfig.ts`) lets a tap open its
  link in an app Android had stopped.
- Tickets, server: `packages/contracts/src/issue.ts` (`mentions` on a connection);
  `packages/source-control-core/src/server/IssueTracker.ts` (`resolveIssueUrl`, `mentions`),
  `IssueTrackerCaller.ts` (new) and `package.json`; in `apps/server/src/`, `issue/IssueTrackerRegistry.ts`,
  `issue/IssueTrackerConnections.ts` (passes `mentions` on), `issue/IssueService.ts` (`readShared`,
  `resolveIssueUrl`), the settings of the web and both phone apps (no second account), `ws.ts` and `mcp/toolkits/issues/handlers.ts` (who is calling; tests in
  `handlers.test.ts`), `binCli.ts` (the command); `apps/server/package.json`, `scripts/release-smoke.ts`,
  `pnpm-lock.yaml`.
- Tickets, clients: in `packages/client-runtime/`, `src/issueLinks.ts`, `src/state/issueTrackers.ts`
  (`mentions`, the connections read at most every two minutes) and `package.json`; in `apps/web/src/`,
  `markdown/wordsHast.ts` and `components/ChatMarkdown.tsx` (keys as links), `index.css`, `lib/openIssueLink.ts`,
  `components/issue/` (name, icon, states without colour, no way to the browser) and its callers
  `RightPanelTabs.tsx`, `ThreadStatusIndicators.tsx`, `chat/ThreadDetailsIssueRows.tsx`,
  `settings/IssueTrackerSettings.tsx` (icon); in `apps/mobile/src/`, `native/SelectableMarkdownText.tsx`,
  `native/useOpenPullRequest.ts` and `features/threads/ThreadFeed.tsx` (a ticket comes before a page and before a
  localhost preview), `vite.config.ts` (its test), `features/pull-requests/pullRequestAutolinks.ts`
  (inline code) and `features/issues/` (as on the web); `lib/filePreview.test.ts` stands in for the helpers;
  `vite.config.ts` at the root: the package's shared code may use only what the phone's engine has.
- `packages/provider-core/src/server/ProviderAdapter.ts` (`crewInstructions` on the runtime policy),
  `runtimeInstructions.ts` (adds it to the block) and `orchestrationInstructions.ts` (takes it off an
  echoed prompt); `packages/shared/src/t3McpToolPresentation.ts`: the tools' labels;
  `evals/mcp-tool-use/run.ts`: offers them to the models.
- `packages/client-runtime/src/state/threadTriageOrder.ts` (new), `package.json` (its export),
  `models.ts` (`triage` on client shells), `threadList.ts` (open threads in stage order),
  `threadInbox.ts` (a thread that asks something leaves Working); test in `threadInbox.test.ts`.
- `apps/web/src/components/Sidebar.tsx`: stage headings inside each project folder of Active,
  drop renumbering within one rank; `Sidebar.logic.ts`: the `stage-header` marker and its id,
  rank fields on list items, and the drop check; `Sidebar.drag.ts`: keeps stage headings above
  their rows while a row is dragged; `sidebar/SidebarListMarkers.tsx`: a marker's stage in its id.
  `Sidebar.tsx` also hides a collapsed stage group's rows and toggles it, and hands each row its
  catalog; `sidebar/SidebarThreadRow.tsx` and `sidebar/SidebarTabSessionRow.tsx` (a row of several
  chat tabs, marked by its most pressing tab): draw `fork/threadTriage/TriageMarker.tsx` on the row;
  `Sidebar.browser.test.tsx`: the tabbed row's marker. The same two rows draw the first ask under
  the title and all of them in their hover card (`fork/threadTriage/AskLine.tsx`); `Sidebar.tsx`
  decides which rows ask, and `Sidebar.logic.ts` keeps it on the list item, since the row is a line
  taller.
- `packages/client-runtime/src/state/threadListLayout.ts`: the phone's list builder keeps open
  threads in stage order, puts each chat-tab strip on one row (`tabs`), sets `asks` and
  `stageHeadings` (`threadTriageOrder.ts`); `apps/mobile/src/features/threads/threadList.ts` turns
  those into `list-stage` rows; `useThreadList.ts`, `apps/mobile/src/features/home/useThreadListActions.ts`: moves within one
  rank; `threadSidebarGroups.ts`: stage headings inside each project; `ThreadNavigationSidebar.tsx`,
  `apps/mobile/src/features/home/HomeScreen.tsx`: draw the headings and collapse stage groups.
  `threadListLayout.ts`: what a row asks, passed on by both screens to `thread-list-items.tsx`, which
  draws `apps/mobile/src/fork/ThreadAskLine.tsx` under the title.
- `apps/web/src/components/Sidebar.tsx`: rows memoized again, a sortable context that holds an idle
  strategy between drags, the row layout from its own hook, a stable rename handler, and the open
  thread's key only on its own row, so a sidebar render leaves other rows alone;
  `Sidebar.browser.test.tsx`: card layout and thread group tests removed (the sidebar draws compact
  rows under project headers), and the projects menu test counts favicons from when it opens.
- `apps/web/src/components/sidebar/SidebarDraftBlock.tsx`: an unsent draft is a one-line row
  at the slim thread row's height, without the card height or the project name line;
  `SidebarThreadRow.tsx`: `sidebarCardHeightRem` no longer exported; `Sidebar.tsx`: no row layout
  passed to the draft blocks; `SidebarDraftBlock.browser.test.tsx`: the one-line height test
  replaces the project name test.
- `evals/mcp-tool-use/run.ts`: offers `t3_thread_triage` to the models;
  `evals/mcp-tool-use/cases/thread-triage.ndjson` (new): its cases.
- `packages/contracts/src/orchestratorMcp.ts`: `tabs` on the MCP thread detail and `tabGroup` on the
  list item; `apps/server/src/mcp/OrchestratorMcpService.ts` fills them, with
  `ThreadManagementService.getChatTabs`; `mcp/toolkits/orchestrator/tools.ts`: a sentence on
  `t3_thread_read` (`provider/agentContextBudget.json`: the measured size). The thread management
  stand-ins in `OrchestratorMcpService.activity.test.ts`, `toolkits/core.test.ts`,
  `PeerForwarding.test.ts`, `RemoteDelegation.test.ts` and `AgentAwarenessRelay.test.ts` gain
  `getChatTabs`.
- `apps/server/src/orchestration-v2/ThreadManagementService.ts` (again): `settleThread` asks
  `Orchestrator.ts`'s `findTabBlockingSettle` before it promises an agent to settle at the turn's
  end; tests in `ChatStrip.test.ts`.
- `packages/contracts/src/git.ts`: optional `finishedThreadIds` on `VcsRemoveWorktreeInput`;
  `apps/server/src/ws.ts` passes it on and `apps/server/src/workspace/TaskFolders.ts` then lets only
  another open thread keep the worktree. Upstream (#59129) counts every thread, archived ones and
  subagents included, so a script that archives a thread and then removes its worktree was always
  refused. A thread that comes back gets its checkout restored. Test in `TaskFolders.test.ts`.
- `apps/server/src/usage/cliproxyApi.ts`: a hub account may have no `observed_at`. Upstream requires
  it, so one account without recorded use made the whole hub unreadable: from 2026-12-22 to 24 no
  machine saw any account's usage. Test in `cliproxyApi.test.ts`.
- pingdotgg/t3code#59794, unmerged, as of its commit 1355fdd26a: `DelegateLaunches.ts`,
  `RunExecutionService.ts` and `Adapters/CodexAdapter.ts` in `apps/server/src/orchestration-v2/`,
  `apps/server/src/usage/UsageLimitSources.ts` (`hubRouteOpen`),
  `packages/provider-core/src/server/ProviderAdapter.ts` (`localCommand`) and
  `packages/provider-opencode/src/server/v2/adapter.ts`; its tests in `EffectWorker.test.ts`. The
  fork's own part is `accountStanding` in `hubRouteOpen` and, in `DelegateLaunches.ts`, `turnHubs`
  in place of the address comparison, and the hub read while a delegate waits
  (`fork/delegateHubs.test.ts`). Once upstream has merged it, drop everything but that part.
- Fewer round trips to a distant machine:
  - `packages/client-runtime/src/authorization/service.ts`, `remote.ts`: over `https:` the identity
    check and the sign-in run side by side. Over plain `http:` the check still comes first, so an
    impostor on the network never receives a credential. `authorizeHeldDirectDpop` signs in on the
    socket upgrade with the saved DPoP credential. Test in `stories/Authorization.story.ts`.
  - `packages/client-runtime/src/connection/resolver.ts` (`prepareHeld`), `driver.ts`, `layer.ts`: a
    reconnect tries that first, from the saved server configuration, and takes the full path when it
    is refused. Test in `stories/ConnectionLifecycle.story.ts`.
  - `apps/mobile/src/native/nativeWebSocket.ts`, `src/connection/runtime.ts`: the socket takes
    headers, on Android only; iOS and `apps/mobile-nitro` keep the full path.
  - `apps/web/index.html`, `src/lib/earlyRequests.ts` (new), `src/lib/runtime.ts`,
    `src/environments/primary/httpLayer.ts`, `src/vite-env.d.ts`: the page starts its first two
    requests before the app has loaded, and the app takes those answers.
  - `apps/web/vite/preloadStartup.ts` (new), `vite.config.ts`, `src/main.tsx`: the HTML names the
    startup chunks, and browsers load the chat route chunk beside the sign-in check too.
    `apps/web/scripts/verify-eager-chunks.ts` fails when a startup chunk is not named.

**Commits.** The fork branch starts with one commit per area: scripts and notes, server, web and
desktop, phone, and the rest. Each file is in exactly one of them, so an update can stop on a file
only once. Later changes come on top, one commit each. Past 40 commits `sync.sh` folds them all into
the areas again (`fork/scripts/fold.sh`), content unchanged. The single commits stay reachable: until
2026-12-21 on the branch `history/2026-12-21`, after that through the release tags on `fork_repo`.

## Sync, build, deploy

One Mac is the build Mac: it holds a clone of your fork at `~/src/t3code-fork` (with `origin` =
your fork, `upstream` = pingdotgg/t3code), rebases and builds daily, and serves the build
outputs. The scripts push code to that clone's `origin` remote; releases and issues go to
`fork_repo`, which can be a different, private repository. When it is, `sync.sh` also
force-pushes the rebased branch there, since a release can only point at a commit its repository
has. Every Mac, the build Mac included, pulls and installs the newest release.

```
build Mac 05:00  <prefix>.sync    fork/scripts/sync.sh
             fetch upstream tags -> rebase fork_branch onto the newest numbered release (vX.Y.Z),
                by the nightly tag upstream cut it from
             -> fork/scripts/checks.sh (check-literals.sh: no personal host or ID in the fork's
                changes; typecheck of contracts/web/server/desktop/scripts/mobile,
                lint of every file the fork touches, fork tests + tests beside touched files;
                a test file that fails runs once more on its own)
             -> fork/scripts/build.sh (server runtime archives darwin-arm64 and linux-x64
                + Julia.app)
             -> fork/scripts/boot-check.sh (the built server starts and answers, in a home of its own)
             -> fork/scripts/build-mobile.sh build (phone update; an APK only on a new fingerprint)
             any of these fails -> fork/scripts/autofix.sh: an agent chat on the build Mac fixes
                it, then the same checks and builds run again (see "When the sync fails")
             fetches, pushes and the release upload get three tries each
             -> push fork_branch, GitHub release <version_label>-<version>-<sha> on fork_repo
                (VERSION, SHA256SUMS, install scripts); a commit merged while a build of the fork's
                own commits ran stays for the next run
             -> ~/t3-fork/out/latest-release (<tag> <version>), for the Linux machines
             -> build-mobile.sh publish (into ~/t3-fork/out/mobile); a new APK opens the issue
                "Install the new phone app build"
build Mac always <prefix>.artifacts  ~/t3-fork/artifacts-server.py: ~/t3-fork/out served at
             artifacts_url (Tailscale Serve :8444 -> 127.0.0.1:8790), plus /mobile/manifest
phone  every launch  Julia asks /mobile/manifest for its runtime; downloads a newer update in
             the background and applies it at the next backgrounding
every Mac 05:45 <prefix>.deploy ~/t3-fork/pull-deploy.sh
             newest release not yet running -> download its artifacts from artifacts_url, check
             SHA256SUMS -> deploy-when-idle.sh --schedule (and install-desktop.sh where the app
             is installed); waits for the next day while live-work.sh reports anything
any Mac, on demand  <prefix>.deploy-when-idle-<sha>  ~/t3-fork/deploy-when-idle.sh
             fork/scripts/deploy-when-idle.sh --schedule <release tag> waits until nothing is
             live (checked every 30 s, logged), drains the server for the restart and installs
             that release, then removes itself; a newer release takes its place in the wait
every Mac every 60 s <prefix>.watchdog ~/t3-fork/watchdog.sh
             restarts the T3 service after 3 failed localhost health checks (counted once the
             process has answered since it started) or above 12 GB RSS, first saving a 5 s `sample` to ~/t3-fork/logs/watchdog-sample-*.txt
```

`<prefix>` is `job_label_prefix`. To ship a release to a Mac without waiting for 05:45, schedule
it with `fork/scripts/deploy-when-idle.sh --schedule <release tag>`. Add `--now` to install
without waiting, cutting off whatever runs. `--cancel <release tag>` removes a waiting job and
ends its drain. `install-runtime.sh` also refreshes `~/t3-fork/pull-deploy.sh` and `fork.env`, and
installs or refreshes the watchdog from the release it installs.

The scripts read every name, host and ID from `fork/scripts/fork.env` (and through it your
`~/.config/julia/fork.env`), which ships in each release and is installed beside every script
copied to `~/t3-fork`.

**Setting up.** On every Mac: install T3 Code's service (`t3 service install`), `gh auth login`
with access to your fork, write `~/.config/julia/fork.env`, then from a fork checkout
`fork/scripts/install-jobs.sh deploy`. On the build Mac, in `~/src/t3code-fork`:
`fork/scripts/install-jobs.sh sync artifacts deploy`. Toolchain on the build Mac: `vp`
(`curl -fsSL https://vite.plus | VP_NODE_MANAGER=no bash`), Rust stable via rustup, Node 24,
Xcode command line tools, `gh`, Tailscale (for `tailscale serve`), and the Android toolchain
above; for the Linux archive, `rustup target add x86_64-unknown-linux-musl` once. Where
`~/t3-fork` is a symlink onto a removable volume, an `ExternalLauncher.app` in
`~/Applications` holding the macOS access grant runs the jobs (`install-jobs.sh`,
`deploy-when-idle.sh`); jobs it has no service for are refused. Where `~/t3-fork` is a real
directory, the jobs run their scripts directly even with the launcher installed.

**Why a build Mac and not a GitHub Action:** the desktop app must be built on macOS. GitHub's
macOS runners bill private-repo minutes at ten times the Linux rate, and an Action cannot reach
the Macs without putting a tailnet auth key in GitHub. A Mac that is always on builds in a few
minutes, and every Mac reaches GitHub with its own `gh` login, so a pull from each Mac replaces a
push from the build Mac (no Mac needs Remote Login). The large artifacts travel over your network
from the build Mac, not through GitHub: uploading 80-150 MB artifacts to GitHub failed about one
time in three in testing (broken pipe and TLS errors).

**When the sync fails** (a rebase conflict, or a failed check, desktop build or phone build),
`fork/scripts/autofix.sh` hands it to an agent chat in T3 Code on the build Mac (full access; the
first model in Settings > General > "Fork sync auto-fix models" whose provider has an account with
usage left, on the one with the most left; default Claude Opus, then GPT-6.1; see
`apps/server/src/fork/autofixAccount.ts`), titled "Fork sync auto-fix: <upstream ref>", so it
appears in the app under the fork's project on the build Mac. The chat works in the git worktree
`~/t3-fork/autofix/<stamp>/worktree` (branch `autofix/<stamp>`, started at `origin/<fork_branch>`,
or an earlier run's worktree when that one stopped before it was done; see below): it rebases, resolves conflicts inside the fork commit being replayed, reruns `checks.sh`,
`build.sh` and `build-mobile.sh build`, and writes `~/t3-fork/autofix/<stamp>/report.md`
(`RESOLVED` or `UNRESOLVED`, what conflicted and how it was resolved). The sync waits for the
chat to finish, at most one hour: after that it stops the chat's turn, as the Stop button does,
and treats it as unresolved. It then accepts its branch only if the report says `RESOLVED`, no
rebase is left in progress, the branch sits on the upstream ref, the fork's commit subjects are
unchanged in order and number (no "fix conflicts" commit; merge commits from GitHub's "Merge pull
request" button are not counted, since a rebase drops them), nothing under `fork/` changed, and
its `.skip`/`.only`/`@ts-ignore`/`@ts-expect-error`/lint-disable count did not grow
(`fork/scripts/autofix-guards.sh`). Test cases that went away do not stop an update; the release
notes name them. It then runs the very same rebase check, checks and builds itself on that
branch; only if they pass does the normal push and release happen, and the release notes carry
the chat link and the agent's report for audit. The chat's worktree is removed then. Each
auto-fix chat is settled once a newer one starts or a sync publishes, so the active list shows at
most the latest failed sync's chat; the rest stay under Settled. Chats someone pinned or reopened
are left alone.

**Where a failure shows up:** if the agent cannot get everything green, times out ("timed
out after 1 hour"), or its branch fails the guards or the rerun, nothing is released, so nothing
deploys, and the job opens (or comments on) the issue **"Fork sync failed"** on `fork_repo` with
the step, conflicting files, the chat link, the agent's report and verdict, and the log tail. The
agent's worktree is kept in `~/t3-fork/autofix/<stamp>/worktree`, and the next daily sync continues
from it: its chat finishes the rebase, moves it to a newer release if there is one and puts the
fork commits made since on top; a branch that was accepted but not published goes straight to the
checks, builds and upload. `fork/scripts/prune-autofix.sh` removes a run once the fork has the
upstream it worked towards and nothing works in it (branches stay). GitHub
notifies the repository's owner; the daily deploy job on a Mac with the desktop app also raises
a macOS notification while that issue is open. The next successful sync closes it. Logs:
`~/t3-fork/logs/` on each Mac.

Only the first run in 23 hours (normally the 05:00 job) looks at upstream and may start an
auto-fix chat; it records that in `~/t3-fork/upstream-checked`. Any later run builds and
publishes the fork on its current base, and on a failure it only opens the issue. Without this a
manual ship would start its own hour-long chat. Dry runs ignore the gate.

Manual runs, on the build Mac:

```
~/src/t3code-fork/fork/scripts/sync.sh                          # publish now (rebase only if upstream unchecked for 23 h)
~/src/t3code-fork/fork/scripts/sync.sh --dry-run                # rebase+check+build (+auto-fix) only
~/src/t3code-fork/fork/scripts/sync.sh --dry-run upstream/main
~/t3-fork/pull-deploy.sh                                        # on any Mac: install now
```

Resolving a conflict by hand: do it in the run's worktree, which the next daily sync then finds
finished, or `cd ~/src/t3code-fork && git rebase <tag>` on the build Mac, fix the hook in the listed
upstream file, `git rebase --continue`, push, then run `fork/scripts/sync.sh`. `sync.sh --dry-run <ref> <seconds>` shortens the one-hour limit for a
test; only a dry run accepts it, and the 05:00 job passes no arguments. A dry run with a failure
also starts a real auto-fix chat (it publishes nothing and prints the issue body or release notes
it would have used). `sync.sh` works on the clone it lives in, so a test can run from a scratch
clone whose `origin`/`upstream` are local.

### How a deploy works on one Mac

The LaunchAgent `com.t3tools.t3code.service` stays exactly as `t3 service install` wrote it:
it runs the **stock** runtime's `t3 __service-launcher`, which starts
`~/.t3/runtime/versions/<activeVersion>/t3 serve`. `install-runtime.sh` unpacks the fork
runtime beside the stock one, sets `activeVersion` in `~/.t3/runtime/service-state.json`,
restarts the agent, and waits for `/.well-known/t3/environment` to report the new version: up to
an hour while the same new server process keeps working, because it may be upgrading the database
(73 s for 7 GB on 2026-12-21), two minutes otherwise. A version that does not come up is switched
back to the previous one, except when it has already upgraded the database, which an older version
cannot read. Same data dir, label, port 3773 and Tailscale Serve. Because the launcher binary does not change,
its Full Disk Access grant keeps applying. It keeps the stock runtime and the previous fork
runtime on disk.

Fork versions are `<upstream nightly>.<version_label>.<build epoch seconds>+<version_label>.<sha>`.
The numeric prerelease revision orders fork builds of one nightly; the hash is only artifact
identity. The existing stock launcher understands this ordering without changing its binary or
privacy grants. A newer upstream nightly still sorts after every fork build of the previous
nightly. The fork remains outside upstream's nightly-channel pattern, so it reports the stable
channel.

Fork runtime downloads use the build Mac's artifact server (`T3CODE_FORK_RELEASE_BASE_URL`,
embedded at build; see Configuration) and exact-version directories, including checksum
verification; `T3CODE_RELEASE_BASE_URL` still overrides the source for an explicit mirror. The built-in **Update all** can then synchronize older servers with the
client's fork version.

### Linux machines

Linux x86_64 machines (systemd, for example Ubuntu Server) run the same server from the
release's `t3-<version>-linux-x64.tar.gz`, cross-built on the build Mac by `build.sh`: Node's
single executable for linux-x64, the runtime packages' linux-x64 builds, and a static (musl)
resource monitor. If only that cross-build fails, the release ships without it: the Macs deploy
it, `latest-release` keeps naming the last release with a Linux archive, and the "Fork sync
failed" issue says so. Every machine downloads only the files it installs (`fork_release_files` in
`fork.env`): a Linux machine its archive, a Mac everything else.

The service is upstream's systemd user unit `t3code.service`, which `t3 service install` writes
and which needs lingering (`sudo loginctl enable-linger <user>`). It starts the launcher of the
runtime it was installed from, and there is no stock runtime to keep, so `install-runtime.sh`
switches versions with the new runtime's own `t3 service install` (also on the first install,
where no service exists yet) and rolls back the same way. The deploy job is a systemd user timer
and service named like the LaunchAgent (`<prefix>.deploy`, 05:45, `Persistent=true`), and
`deploy-when-idle.sh --schedule` writes a timer that runs every 30 s and retires itself after the
install. Not on Linux: the watchdog (the unit's `Restart=always` covers a crash, not a hang),
the desktop app, the build jobs. Packages the scripts need: `libatomic1`, `curl`, `python3` and
`sqlite3` (for `live-work.sh`).

A Linux machine holds no GitHub login. It learns the newest release from `artifacts_url/latest-release`
(`<tag> <version>`, which `sync.sh` writes with `latest-release.sh` once the release is
published, and again when a rerun finds it already published) and downloads
`VERSION`, `SHA256SUMS` and `fork-scripts.tar.gz` from `artifacts_url/<version>/` beside the
archive (`fork_latest_release` and `fork_download_release` in `fork.env`; a Mac still uses the
GitHub release). Its checksums so come from the same server as the archive: they catch transfer
errors, and the build Mac is trusted for both, as it already is for the archives.

Setting up one: put the four local files (Configuration) in place, download the newest release
(the tag and version in `artifacts_url/latest-release`, then `VERSION`, `SHA256SUMS`,
`fork-scripts.tar.gz` and the archive from `artifacts_url/<version>/`), check the archive with
`sha256sum -c`, run its `install-runtime.sh <archive>`, then `install-jobs.sh deploy`, and publish
port 3773 with `tailscale serve --bg --https=443 http://127.0.0.1:3773`.

### Rollback (one line per machine)

```
~/t3-fork/rollback.sh <stock runtime version, e.g. 0.0.46-nightly.20261005.2702>
```

Run it on each Mac. It switches the service back to the stock runtime and stops the daily
deploy job and any pending `deploy-when-idle` job. On a Linux machine, give it the previous fork version under `~/.t3/runtime/versions`. Desktop: quit Julia and open T3 Code (Nightly), which keeps its own pairings. To
resume the fork: `fork/scripts/install-jobs.sh deploy` then `~/t3-fork/pull-deploy.sh`.

### Building by hand

```
fork/scripts/build.sh <version> <out-dir>
fork/scripts/install-runtime.sh <out-dir>/t3-<version>-darwin-arm64.tar.gz   # linux-x64 on Linux
fork/scripts/install-desktop.sh <out-dir>/T3-Code-*-arm64.zip
fork/scripts/install-jobs.sh deploy        # every Mac;  on the build Mac: sync artifacts deploy
```

## Keychain

Nothing the fork deploys asks for the keychain.

- **Desktop app.** Electron safe storage (which encrypts the saved pairings) keeps its key in a
  keychain item whose access list names the app by code hash: an app signed without an Apple
  Team ID cannot be named any other way, so every rebuild would prompt for the login password
  again (seen in securityd's log as "ACL partition mismatch: client cdhash"). The fork app
  starts Chromium with `--use-mock-keychain` (`apps/desktop/src/fork/keychain.ts`), so safe
  storage uses a fixed key and never reads the keychain. The trade-off: the fork app's saved
  pairings in `~/<desktop_home_dirname>` are protected by file permissions only, the same as the
  server's own secrets in `~/.t3/userdata/secrets`.
- **Servers.** The T3 server reads one keychain item, the Cursor CLI login for Cursor usage, and
  only when "Cursor account usage" is turned on. Claude and Codex read their own credentials in
  their own processes, whose binaries the fork does not change.

## Proposing upstream

Each feature is independent of the packaging and the scripts.

- **Free disk in host resources**: small, self-contained; propose as "report free disk with host
  resources" with a use in the load-balancing view.
- **Auto placement rule**: propose as an alternative load-balancing policy rather than a
  replacement: a setting "Balance by: free resources (current) / fewest threads for the machine's
  size, then free memory, then free disk". The rule functions are pure and tested; `useAutoPlacement`
  mirrors `useLoadBalancedEnvironment`.
- **Machine pictures**: upstream would want vector art, not Apple product photos (licensing).
  Propose the lookup hook (`machinePicture(kind)`) with optional user-supplied images per
  environment instead.
- **Claude plan tier**: a standalone fix ("a 20x plan reads Ultra").
- **Fleet awareness**: the record model and toolkit are generic; upstream would want the hub
  replaced by T3's own environment connections (each client already talks to every machine) rather
  than a fork-only shared secret.
- **Packaging**: `T3CODE_DESKTOP_APP_ID`/`_PRODUCT_NAME`/`_PACKAGE_NAME` overrides are useful to
  any fork; the profile split would need a build-time flag instead of the bundle-name check and
  the generated `identity.ts`.

## Implementation notes

- Accounts at a usage limit (`chooseAutoAccount`): among a provider's enabled, installed, signed-in
  instances, the one whose tightest window has the most left. Session = the window of kind `session`;
  weekly = the tightest window of kind `weekly`; a window for another model does not count, and one
  whose reset time has passed counts as full. Accounts reporting no usage rank last.
- Running threads per machine: thread shells in `preparing`, `starting` or `running`, from the
  shell stream every client already has.
- Machines: memory used = total - T3's available memory (see Deviations); disk used = total - free
  on the home volume, which on APFS counts every volume in the container, as Finder does. Memory
  is shown in binary units and disk in decimal ones, as Activity Monitor and Finder do. The web and
  phone hooks are two small copies because a file under `apps/web` imported by the phone must not
  import `@effect/atom-react` (a second copy would miss the phone's registry context).
- Disk: worktree `node_modules` are APFS clones that share blocks, so `du` and Finder count each
  copy in full (about 250 GB for 70 GB actually used on one machine).
  `fork/scripts/prune-build-caches.py --apply` (hourly on the
  build Mac, installed by `fork/scripts/install-jobs.sh cleanup`) trims idle checkouts' build output and dependencies, following a symlinked
  `~/t3-fork` or `~/.t3/worktrees` and judging low space on the volume that holds them. Never run `pnpm store prune` here: with clones every store
  file has one link, so prune deletes the whole store and the next install downloads it again.

## Deviations

- Thread triage's stage headings and row marker label are English in every language. They stay out
  of the translation catalogs, which upstream changes in almost every release.
- Unsent drafts in the web and desktop sidebar are one-line rows (pencil, project favicon,
  preview) the height of the compact thread rows beside them, not upstream's thread-card-height
  card with a project name line (owner decision, 2026-12-18): the fork draws only compact rows.
- The web and desktop sidebar has no Thread groups (beta) (owner decision, 2026-12-18): its rows
  sit under project headers, where group headings do not fit. `apps/web/src/components/sidebar/SidebarThreadGroup.tsx`
  and its sidebar test are removed; the phone, the server and the contracts keep groups, and
  `docs/user/thread-sidebar.md` describes them as phone-only.
- No thread with a row of its own settles by itself (owner decision, 2026-10-11). Automatic
  settling after days of inactivity or when a pull request merges is upstream's, off by default;
  Settings > Threads turns it on, for one project too. Upstream settles two more kinds of thread
  whatever those settings say, a thread whose run ended without a reply (a scheduled check that
  found nothing) and a finished task delegated from a linked environment; on the fork both follow
  the settings. Finished subagents, which only ever nest under a parent, still settle.
- "Delete merged worktrees" waits until the thread is settled or archived, and for a worktree that
  independent threads share until every one of them is. Upstream removes it as soon as the pull request merges and no turn
  runs, with its ignored files (notes, `.env`), while the thread may go on; the next turn then gets
  a new checkout without them. The other rules, such as days without activity, are upstream's.
- A scheduled task that writes into one thread goes on after a failed run. Upstream holds
  everything queued in a thread when its run fails or is stopped, or when the server restarts,
  until a person resumes it, and skips a task while a copy of its own is held, so one failure
  stopped a repeating check for good. When the task is due again, `ScheduledTaskService.ts` starts
  that copy (`queued-run.start` with `unattended`), unless a turn runs or a usage limit holds the
  thread. What a person queued stays held.
- Limit failover names its tab on the source before sending the tab's first message. A crash between the two would leave a named tab that never starts, so the usage-limit
  sweep keeps such a source as a candidate until the tab's `<tab id>:continue` message exists,
  bounded like every failover by the limit's reset. That branch ignores the source's settled or
  archived state, because an external bridge may settle a source once it names its tab.
- Auto reuses upstream's load-balancing switch and preference levels, but keeps each machine's
  preference in that machine's server settings (`autoWeight`) instead of upstream's per-client
  `loadBalancingWeights`, so the fleet hub reads the same value: "Manual only" excludes a machine;
  any other preference makes it eligible, and the Prefer/Normal/Less often levels have no further
  effect under the fork rule.
- Auto for delegated tasks shares a machine's available memory among the children reserved there
  (memory divided by reservations plus one) rather than subtracting a per-child memory figure:
  T3 measures no such figure while a machine is calm, and inventing one would be a guess.
- Auto's code transfer asks with `POST` and a JSON body of ref tips rather than a query string: a
  checkout's tips can outgrow a URL. The sender buffers the bundle (at most the 50 MiB handoff
  cap) and the receiver streams it to disk.
- "Laptops excluded unless enabled" is implemented as "laptops default to Manual only", since the
  environment's machine kind (`laptop`) is what T3 knows about a laptop.
- Available memory is T3's own `server.getHostResources` figure (free + inactive + speculative
  pages on macOS), not Activity Monitor's "memory used" figure the Happier fork used.
- The desktop app's window title and menu read "T3 Code (Alpha)": T3 derives that label from the
  version, and the fork version's `+<version_label>` suffix is outside upstream's nightly pattern.
  The app bundle, Dock and Finder name are "Julia".
- The fork app is paired fresh with each server (rather than granted the official app's keychain
  item), so it has its own pairing records on each server.
- Desktop updates install into /Applications without quitting a running app; the new build runs
  at the next launch.
- The phone app is Android only; the iOS config is untouched. Its build is part
  of the sync, so a phone build failure holds back that day's server and desktop release too, the
  same rule as every other failed step. If that proves too strict, the phone step can report on
  the same issue without stopping the release.
- The phone app rides upstream's `preview` variant (Nightly icon and label) rather than a new
  variant, and overrides only name, package, scheme and update URL.
- The phone's pictures import the desktop's files across apps (`apps/web/src/fork/...`) rather than
  copying them, so there is one owner of each.
- Usage > Machines has no keyboard shortcut (Cost, Tokens and Limits have C, T, L): one would need
  a new keybinding command in contracts and shared defaults for a tab opened by clicking.
- A machine's "last seen" is what this client saw since it started; a machine already offline when
  the app opens shows `not seen since the app opened`. No server keeps a history to ask.
- Fleet lifecycle changes are noticed through the domain event stream only as a trigger to
  rebuild from projections; T3 has no lifecycle-only subscription, so the fork filters the event
  types itself. A Claude read-only (Supervised) thread does not pre-approve the fleet tools; T3's
  read-only allowlist is upstream code the fork leaves alone.
- Usage in the machine pickers ("show the usage details when deciding what machine to put the
  code on") was read as: wherever a machine is picked for a thread, each
  machine shows its live CPU, memory and disk from the Machines tab's own data and formatting.
  The Auto option keeps its "why" text and gets no line of its own.
- No telemetry cuts product analytics where the server provides the service rather than inside
  `AnalyticsService.ts`, so upstream's delivery tests still describe upstream's code unchanged;
  the fork never builds that layer. `docs/user/telemetry.md` stays upstream's; this file's No
  telemetry entry is the fork's account.
- Thread triage reads "user-created" as `createdBy: "user"` from the web, desktop or phone app
  (`creationSource` web or mobile), so threads an agent, an MCP client or an outside routine
  opened are never nudged. Neither is a thread a scheduled task started (its first message came
  from the task; no thread field records it), even after the user replies in it, nor a run a
  scheduled task sent, nor a settled or snoozed thread, so the nudge never wakes one the user
  parked. A chat's row takes the catalog of its
  most pressing tab whole (that tab's urgency and importance).
