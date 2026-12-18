import type { ThreadTriage, ThreadTriageLevel } from "@t3tools/contracts";
import { select, useGT } from "gt-react";

const BAR_HEIGHT: Record<ThreadTriageLevel, number> = { low: 4, medium: 8, high: 12 };
const URGENCY_FILL: Record<ThreadTriageLevel, string> = {
  high: "fill-destructive",
  medium: "fill-warning",
  low: "fill-muted-foreground/60",
};

function Bar(props: { x: number; level: ThreadTriageLevel; className: string }) {
  const height = BAR_HEIGHT[props.level];
  return (
    <rect
      x={props.x}
      y={12 - height}
      width="3"
      height={height}
      rx="1"
      className={props.className}
    />
  );
}

/**
 * Fork: a sidebar row's catalog as two bars in the gutter left of the row, so titles stay
 * aligned with uncataloged rows: urgency (colored) then importance (FORK.md "Thread triage").
 */
export function TriageMarker(props: { triage: ThreadTriage | null | undefined }) {
  const gt = useGT();
  if (!props.triage) return null;
  const { urgency, importance } = props.triage;
  return (
    <span className="pointer-events-none absolute top-4.5 left-3.5 flex -translate-1/2 items-center">
      <svg
        role="img"
        aria-label={gt`${select(
          { urgency },
          { high: "High urgency", medium: "Medium urgency", other: "Low urgency" },
        )}, ${select(
          { importance },
          { high: "high importance", medium: "medium importance", other: "low importance" },
        )}`}
        viewBox="0 0 9 12"
        className="h-3 w-[9px]"
      >
        <rect x="0" y="0" width="3" height="12" rx="1" className="fill-muted-foreground/20" />
        <rect x="5" y="0" width="3" height="12" rx="1" className="fill-muted-foreground/20" />
        <Bar x={0} level={urgency} className={URGENCY_FILL[urgency]} />
        <Bar x={5} level={importance} className="fill-foreground/70" />
      </svg>
    </span>
  );
}
