import { askOptions } from "@t3tools/client-runtime/state/ask-options";
import type { OutsideNeed } from "@t3tools/client-runtime/state/needs-you";
import { useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { RelativeTime } from "../../components/RelativeTime";
import { textDirection } from "../../textDirection";
import { answerOutside } from "./answerAsk";
import { AskCard } from "./AskCard";

/** An ask that a machine read from outside T3, answered through the same machine. */
export function OutsideAskRow({ need }: { need: OutsideNeed }) {
  const gt = useGT();
  const { ask, source } = need;
  return (
    <AskCard
      who={
        ask.link ? (
          <a
            href={ask.link}
            target="_blank"
            rel="noreferrer"
            aria-label={gt`Open in ${{ source: source.label }}`}
            className="flex min-w-0 items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span className="truncate" dir={textDirection(source.label)}>
              {source.label}
            </span>
            <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0" />
          </a>
        ) : (
          <span className="min-w-0 truncate" dir={textDirection(source.label)}>
            {source.label}
          </span>
        )
      }
      age={ask.askedAt ? <RelativeTime timestamp={ask.askedAt} /> : null}
      question={ask.question}
      details={[ask.context, ask.detail].filter(Boolean).join("\n\n")}
      options={askOptions(
        (ask.options ?? []).map(({ id, label, detail, recommended }) => ({
          value: id,
          label,
          description: detail,
          recommended,
        })),
      )}
      allowWords={ask.allowText}
      onAnswer={(answer) => answerOutside(need, answer)}
    />
  );
}
