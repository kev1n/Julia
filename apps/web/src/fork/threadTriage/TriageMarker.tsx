import type { ThreadTriage, ThreadTriageLevel } from "@t3tools/contracts/threadTriage";

const BAR_HEIGHT: Record<ThreadTriageLevel, number> = { low: 4, medium: 8, high: 12 };
const URGENCY_FILL: Record<ThreadTriageLevel, string> = {
  high: "fill-destructive",
  medium: "fill-warning",
  low: "fill-muted-foreground/60",
};
// English in every language, as the stage headings are (THREAD_TRIAGE_GROUP_LABEL).
const URGENCY_LABEL: Record<ThreadTriageLevel, string> = {
  high: "High urgency",
  medium: "Medium urgency",
  low: "Low urgency",
};
const IMPORTANCE_LABEL: Record<ThreadTriageLevel, string> = {
  high: "high importance",
  medium: "medium importance",
  low: "low importance",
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
  if (!props.triage) return null;
  const { urgency, importance } = props.triage;
  return (
    <span className="pointer-events-none absolute top-4.5 left-3.5 flex -translate-1/2 items-center">
      <svg
        role="img"
        aria-label={`${URGENCY_LABEL[urgency]}, ${IMPORTANCE_LABEL[importance]}`}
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
