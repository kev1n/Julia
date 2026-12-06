/**
 * Fork: a moved thread's first message, drawn the way upstream draws a thread that moved
 * machines ("Thread moved · Mac A → Mac B") instead of as the long prompt the agent reads.
 * The conversation the move carried opens from the divider.
 */
import { useGT } from "gt-react";
import { ArrowRightIcon, MonitorUpIcon } from "lucide-react";
import { use, useState } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { EnvironmentMachineIcon } from "../../components/EnvironmentMachineIcon";
import { TimelineSystemDivider } from "../../components/chat/TimelineSystemDivider";
import { TimelineRowCtx } from "../../components/chat/timelineRowContext";
import { useEnvironmentMachines, useEnvironments } from "../../state/environments";
import { parseMoveMessage } from "./moveContext";

export function isMoveMessage(text: string): boolean {
  return text.startsWith('This thread ("') && parseMoveMessage(text) !== null;
}

function Machine({ label }: { readonly label: string }) {
  const { environments } = useEnvironments();
  const machines = useEnvironmentMachines();
  const environment = environments.find((candidate) => candidate.label === label);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <EnvironmentMachineIcon
        kind={(environment && machines.get(environment.environmentId)) ?? "server"}
        className="size-3 shrink-0"
      />
      <span className="truncate font-medium">{label}</span>
    </span>
  );
}

export function MovedThreadDivider({ text }: { readonly text: string }) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const [open, setOpen] = useState(false);
  const moved = parseMoveMessage(text);
  if (!moved) return null;
  return (
    <div className="flex flex-col">
      {open ? (
        <div className="flex flex-col gap-3 border-l border-border/70 py-2 pl-3 text-muted-foreground">
          {moved.omitted > 0 ? (
            <p className="text-2xs">
              {gt(
                "{count, plural, one {# earlier message} other {# earlier messages}} not carried over",
                {
                  count: moved.omitted,
                },
              )}
            </p>
          ) : null}
          {moved.messages.map((message) => (
            <div key={message.offset} className="flex flex-col gap-1">
              <span className="text-2xs font-medium">
                {message.role === "user" ? gt("You") : gt("Agent")}
              </span>
              <ChatMarkdown
                text={message.text}
                cwd={ctx.markdownCwd}
                threadRef={ctx.threadRef ?? undefined}
                className="text-sm"
                lineBreaks={message.role === "user"}
              />
            </div>
          ))}
        </div>
      ) : null}
      <TimelineSystemDivider
        icon={MonitorUpIcon}
        label={gt("Thread moved")}
        showDetailSeparator={false}
        actionLabel={
          open ? gt("Hide the earlier conversation") : gt("Show the earlier conversation")
        }
        onAction={() => setOpen(!open)}
        detail={
          <span className="inline-flex min-w-0 flex-wrap items-center justify-center gap-1.5">
            <Machine label={moved.fromMachine} />
            <ArrowRightIcon aria-hidden="true" className="size-3 shrink-0" />
            <Machine label={moved.toMachine} />
          </span>
        }
      />
    </div>
  );
}
