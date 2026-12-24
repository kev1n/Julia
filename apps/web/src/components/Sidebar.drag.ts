import { closestCenter, type CollisionDetection, type Modifier } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";
import { withStageHeadersAmongRows } from "../fork/threadTriage/sidebarStages";

const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
const hidden = { ...stationary, scaleY: 0 };
// A row re-renders when its transform is a new object. Most rows keep their offset when the drop
// slot changes, so each offset has one object.
const offsets = new Map<number, typeof stationary>([[0, stationary]]);
function offsetBy(y: number) {
  let offset = offsets.get(y);
  if (!offset) {
    if (offsets.size > 2000) offsets.clear();
    offsets.set(y, (offset = { ...stationary, y }));
  }
  return offset;
}
type Row = Exclude<SidebarListItem, { kind: "marker" }>;
type ThreadItem = Extract<SidebarListItem, { kind: "thread" }>;
type Layout = Parameters<SortingStrategy>[0];
const isShelfHeader = (item: SidebarListItem | undefined) =>
  item?.kind === "marker" &&
  (item.marker === "working-header" ||
    item.marker === "snoozed-header" ||
    item.marker === "settled-header");

const endsSection = (item: SidebarListItem) =>
  item.kind === "marker" && (item.marker === "pinned-divider" || isShelfHeader(item));

/**
 * The row a dragged group is over. A heading and its member rows move as one block, which can be
 * taller than the room it has to travel. So its leading edge picks the slot: the top edge on the
 * way up, the bottom edge on the way down. Crossing the middle of a row moves the block past it.
 * The block stays in its section, and its own members are not targets.
 */
function groupDragOver(
  items: readonly SidebarListItem[],
  heading: Extract<Row, { kind: "group" }>,
  { droppableRects: rects, collisionRect }: Parameters<CollisionDetection>[0],
  valid: (id: string) => boolean,
) {
  const home = rects.get(heading.key);
  if (!home) return heading.key;
  const start = items.indexOf(heading);
  let end = start + 1;
  let height = home.height;
  for (let item = items[end]; item?.kind === "thread" && item.group === heading.group;) {
    height = Math.max(height, (rects.get(item.key)?.bottom ?? home.bottom) - home.top);
    item = items[++end];
  }
  const up = collisionRect.top < home.top;
  const edge = collisionRect.top + (up ? 0 : height);
  // The rows whose middle the edge crossed, nearest first.
  const crossed: string[] = [];
  for (let index = up ? start - 1 : end; index >= 0 && index < items.length; index += up ? -1 : 1) {
    const item = items[index]!;
    if (endsSection(item)) break;
    const id = sidebarListItemId(item);
    const rect = rects.get(id);
    if (!rect) continue;
    const middle = rect.top + rect.height / 2;
    if (up ? middle < edge : middle > edge) break;
    crossed.push(id);
  }
  return crossed.findLast(valid) ?? heading.key;
}

export function restrictBelowSidebarLabel(
  { transform, containerNodeRect, draggingNodeRect }: Parameters<Modifier>[0],
  offset: number,
) {
  if (!containerNodeRect || !draggingNodeRect) return transform;
  const minimumY = containerNodeRect.top + offset - draggingNodeRect.top;
  return transform.y < minimumY ? { ...transform, y: minimumY } : transform;
}

/**
 * Keeps the rows a lifted group heading carries above the end of the scroll content, measured at
 * pickup. Carried rows past it grow the scroll range, and autoscroll then chases them without end.
 */
export function restrictCarriedRowsToScrollContent(
  {
    transform,
    draggingNodeRect,
    scrollableAncestors,
    scrollableAncestorRects,
  }: Parameters<Modifier>[0],
  carried: { height: number; contentHeight: number } | null,
) {
  const scroller = scrollableAncestors[0];
  const bounds = scrollableAncestorRects[0];
  if (!carried || !scroller || !bounds || !draggingNodeRect) return transform;
  // Modifiers see the on-screen offset; dnd-kit adds the scroll delta afterwards.
  const contentBottom = bounds.top + carried.contentHeight - scroller.scrollTop;
  const maximumY = contentBottom - carried.height - draggingNodeRect.bottom;
  return transform.y > maximumY ? { ...transform, y: maximumY } : transform;
}

export function createSidebarCollisionDetection(
  isValidTarget: (id: string) => boolean,
  options: {
    items?: readonly SidebarListItem[];
    activationY?: number | null;
  } = {},
): CollisionDetection {
  const validity = new Map<string, boolean>();
  const { items, activationY } = options;
  const dividerId = sidebarMarkerId("pinned-divider");
  const divider = items?.findIndex((item) => sidebarListItemId(item) === dividerId) ?? -1;
  const shelf = items?.findIndex(isShelfHeader) ?? -1;
  const shelfId = items && shelf >= 0 ? sidebarListItemId(items[shelf]!) : null;
  let previousY = activationY;
  let previousTop: number | undefined;
  let section: "pinned" | "active" | undefined;
  return (args) => {
    const { active, pointerCoordinates: pointer, droppableRects: rects, collisionRect } = args;
    const source = items?.find(
      (item): item is Row => item.kind !== "marker" && item.key === active.id,
    );
    // The pointer chooses a slot, not the centre of the card picked up.
    const sharedPins = items?.some((item) => item.kind === "marker" && item.sharedPins);
    const unified = sharedPins || items?.some((item) => item.kind === "project" && item.unified);
    const boundary = args.droppableContainers
      .find((container) => container.id === dividerId)
      ?.node.current?.querySelector(".sidebar-drag-boundary-label")
      ?.getBoundingClientRect();
    let nearest: string | number | undefined;
    const valid = (id: string) => {
      const known = validity.get(id) ?? isValidTarget(id);
      validity.set(id, known);
      return known;
    };
    if (items && source?.kind === "group")
      return [{ id: groupDragOver(items, source, args, valid) }];
    if (
      items &&
      pointer &&
      boundary &&
      source &&
      divider >= 0 &&
      !items.some((item) => item.kind === "project" && item.unified)
    ) {
      section ??= source.section === "pinned" ? "pinned" : "active";
      // Scroll moves the pointer through the list too. Opening a gap moves only the label.
      const top = rects.get(sidebarMarkerId("pinned-header"))?.top ?? 0;
      const delta = pointer.y - (previousY ?? pointer.y) - (top - (previousTop ?? top));
      previousY = pointer.y;
      previousTop = top;
      if (delta < 0 && pointer.y <= boundary.bottom) section = "pinned";
      else if (delta > 0 && pointer.y >= boundary.top) section = "active";

      const shelfTop =
        shelfId === null
          ? undefined
          : args.droppableContainers
              .find((container) => container.id === shelfId)
              ?.node.current?.getBoundingClientRect().top;
      // The divider itself is a slot on the far side of the source.
      const firstActive = divider + (source.section === "pinned" ? 0 : 1);
      const from = section === "pinned" ? 0 : firstActive;
      const fromShelf = source.section === "settled" || source.section === "snoozed";
      const to = section === "pinned" ? firstActive : shelf + (fromShelf ? 1 : 0);
      if (section === "pinned" || (shelfTop !== undefined && pointer.y < shelfTop)) {
        const y = collisionRect.top + collisionRect.height / 2;
        let distance = Infinity;
        for (let i = from; i < to; i++) {
          const id = sidebarListItemId(items[i]!);
          const rect = rects.get(id);
          if (!rect) continue;
          const next = Math.abs(rect.top + rect.height / 2 - y);
          if (next > distance) break;
          nearest = id;
          distance = next;
        }
      }
    }
    nearest ??= closestCenter(
      unified && pointer
        ? {
            ...args,
            // Layout-only markers have no visible hit area. Their centres
            // must not steal the edges of a row or project heading.
            droppableContainers: args.droppableContainers.filter(
              (container) => (args.droppableRects.get(container.id)?.height ?? 0) >= 1,
            ),
            collisionRect: {
              ...collisionRect,
              top: pointer.y,
              bottom: pointer.y,
              left: pointer.x,
              right: pointer.x,
              height: 0,
              width: 0,
            },
          }
        : args,
    )[0]?.id;
    if (nearest === undefined) return [];
    if (nearest === active.id) return [{ id: nearest }];
    return [{ id: valid(String(nearest)) ? nearest : active.id }];
  };
}

export function createSidebarSortingStrategy(input: {
  items: readonly SidebarListItem[];
  enabled?: boolean;
  settledOrder: readonly string[];
  settledExpanded: boolean;
  settledVisibleCount?: number;
  routeThreadKey?: string | null;
  snoozedThreadCount?: number;
  cardHeight?: number;
  slimHeight?: number;
  /** Active order to project, when a drag reorders Active by more than its drop. */
  activeOrder?: readonly string[];
  boundaryLabelHeight?: number;
  /** Expose the reserved destination for the outlined slot, never a floating card. */
  includeActiveSlot?: boolean;
}): SortingStrategy {
  if (input.enabled === false) return () => stationary;
  const { items } = input;
  const indices = new Map(items.map((item, index) => [sidebarListItemId(item), index]));
  let previous: Pick<Layout, "rects" | "activeIndex" | "overIndex"> | undefined;
  let transforms: ReturnType<SortingStrategy>[] = [];

  function project({ rects, activeIndex, overIndex }: Layout) {
    const active = items[activeIndex];
    const over = items[overIndex] ?? active;
    if (!active || active.kind === "marker" || active.kind === "project" || !over || !rects[0])
      return [];
    const target = resolveSidebarDropTarget(items, active.key, sidebarListItemId(over));
    if (!target) return [];
    if (
      active.kind === "thread" &&
      items.some((item) => item.kind === "marker" && item.sharedPins)
    ) {
      const pinnedRanks = new Map(target.pinnedOrder.map((key, index) => [key, index]));
      const activeRanks = new Map(
        (input.activeOrder ?? target.activeOrder).map((key, index) => [key, index]),
      );
      const projected: SidebarListItem[] = [];
      const pins = items.filter(
        (item): item is ThreadItem =>
          item.kind === "thread" && item.section === "pinned" && item.key !== active.key,
      );
      if (target.section === "pinned") pins.push({ ...active, section: "pinned" });
      pins.sort(
        (a, b) => (pinnedRanks.get(a.key) ?? Infinity) - (pinnedRanks.get(b.key) ?? Infinity),
      );
      for (let index = 0; index < items.length; index++) {
        const item = items[index]!;
        if (item.kind === "thread" && (item.section === "pinned" || item.key === active.key))
          continue;
        projected.push(item);
        if (item.kind === "marker" && item.marker === "pinned-header") {
          projected.push(...pins);
        }
        if (item.kind !== "project") continue;
        const children: SidebarListItem[] = [];
        while (index + 1 < items.length) {
          const child = items[index + 1]!;
          if (child.kind === "project" || child.projectKey !== item.projectKey) break;
          index++;
          if (child.kind !== "thread" || child.key !== active.key) children.push(child);
        }
        const destination =
          item.projectKey === active.projectKey && item.section === target.section;
        const rows = children.filter((child): child is ThreadItem => child.kind === "thread");
        if (
          destination &&
          (item.expanded || input.routeThreadKey === active.key) &&
          (target.section !== "settled" ||
            input.settledExpanded ||
            input.routeThreadKey === active.key)
        )
          rows.push({ ...active, section: target.section });
        if (item.section === "active")
          rows.sort(
            (a, b) => (activeRanks.get(a.key) ?? Infinity) - (activeRanks.get(b.key) ?? Infinity),
          );
        else if (item.section === "settled") {
          const ranks = new Map(input.settledOrder.map((key, index) => [key, index]));
          rows.sort((a, b) => (ranks.get(a.key) ?? Infinity) - (ranks.get(b.key) ?? Infinity));
        }
        const count =
          item.threadCount -
          Number(item.section === active.section && item.projectKey === active.projectKey) +
          Number(destination);
        if ((!item.visible && rows.length === 0) || (item.section !== "active" && count <= 0))
          projected.pop();
        // Fork: stage headings stay above their stage's rows (fork/threadTriage).
        projected.push(
          ...withStageHeadersAmongRows(
            children.filter((child) => child.kind !== "thread"),
            rows,
          ),
        );
      }
      const result = items.map(() => hidden);
      // Slot spacing belongs to the list, never to a row's old trailing gap.
      // Preserve the shelf's flexible bottom space without carrying it upward.
      const firstShelf = items.findIndex(isShelfHeader);
      const heightOf = (item: SidebarListItem) => {
        const rect = rects[indices.get(sidebarListItemId(item))!];
        if (item.kind === "project" && !item.visible) return 48;
        return rect?.height ?? 0;
      };
      const shelfGap =
        firstShelf > 0 && rects[firstShelf]!.top > rects[firstShelf - 1]!.bottom + 1
          ? Math.max(
              0,
              Math.max(...rects.map((rect) => rect?.bottom ?? 0)) -
                rects[0].top -
                projected.reduce((sum, item) => {
                  const height = heightOf(item);
                  return sum + height + (height > 0 ? 1 : 0);
                }, -1),
            )
          : 0;
      let top = rects[0].top;
      let gapApplied = false;
      for (const item of projected) {
        if (!gapApplied && isShelfHeader(item)) {
          top += shelfGap;
          gapApplied = true;
        }
        const index = indices.get(sidebarListItemId(item))!;
        const rect = rects[index];
        if (!rect) continue;
        result[index] = { ...stationary, y: top - rect.top };
        top += heightOf(item) + (rect.height > 0 ? 1 : 0);
      }
      if (!input.includeActiveSlot) result[activeIndex] = stationary;
      return result;
    }
    if (active.kind === "thread" && items.some((item) => item.kind === "project" && item.unified)) {
      // Pins and active rows share a fixed project footprint. Reorder only
      // that block: a gap after its last row belongs to the next header, not
      // to the row when it moves upward. Other projects never participate.
      const headerIndex = items.findIndex(
        (item) => item.kind === "project" && item.unified && item.projectKey === active.projectKey,
      );
      if (
        headerIndex >= 0 &&
        (active.section === "pinned" || active.section === "active") &&
        (target.section === "pinned" || target.section === "active")
      ) {
        let end = headerIndex + 1;
        while (
          end < items.length &&
          items[end]?.kind !== "project" &&
          items[end]?.projectKey === active.projectKey
        )
          end++;
        const block = items.slice(headerIndex + 1, end);
        const ranks = new Map(
          [...target.pinnedOrder, ...(input.activeOrder ?? target.activeOrder)].map(
            (key, index) => [key, index],
          ),
        );
        const rows = block.flatMap((item) =>
          item.kind === "thread"
            ? [{ ...item, section: item.key === active.key ? target.section : item.section }]
            : [],
        );
        rows.sort((a, b) => (ranks.get(a.key) ?? Infinity) - (ranks.get(b.key) ?? Infinity));
        const projected = [
          ...block.filter((item) => item.kind === "marker" && item.marker === "pinned-header"),
          ...rows.filter((item) => item.section === "pinned"),
          ...block.filter((item) => item.kind === "marker" && item.marker !== "pinned-header"),
          ...rows.filter((item) => item.section !== "pinned"),
        ];
        const result = items.map((item) =>
          item.kind === "project" && !item.visible ? hidden : stationary,
        );
        let top = rects[headerIndex + 1]?.top ?? rects[headerIndex]!.bottom;
        for (const [slot, item] of projected.entries()) {
          const index = indices.get(sidebarListItemId(item))!;
          const rect = rects[index];
          if (!rect) continue;
          result[index] = { ...stationary, y: top - rect.top };
          const original = rects[headerIndex + 1 + slot];
          const next = rects[headerIndex + 2 + slot];
          const gap = original && next ? Math.min(1, Math.max(0, next.top - original.bottom)) : 0;
          top += rect.height + gap;
        }
        if (!input.includeActiveSlot) result[activeIndex] = stationary;
        return result;
      }
      // Keep one measured header per project. Only the destination project
      // receives the lifted row; pins and active rows retain independent ranks.
      const pinnedRanks = new Map(target.pinnedOrder.map((key, index) => [key, index]));
      const activeRanks = new Map(
        (input.activeOrder ?? target.activeOrder).map((key, index) => [key, index]),
      );
      const settledRanks = new Map(input.settledOrder.map((key, index) => [key, index]));
      const floatingPinTarget =
        items[0]?.kind === "marker" &&
        items[0].marker === "pinned-header" &&
        items[0].projectKey === undefined;
      const projected: SidebarListItem[] = [];
      let index = 0;
      while (index < items.length) {
        const item = items[index++]!;
        if (floatingPinTarget && index === 1) continue;
        if (item.kind !== "project") {
          if (item.kind !== "thread" || item.key !== active.key) projected.push(item);
          continue;
        }
        const rows: ThreadItem[] = [];
        const markers: Extract<SidebarListItem, { kind: "marker" }>[] = [];
        let containsActive = false;
        while (index < items.length) {
          const child = items[index]!;
          if (child.kind === "thread") {
            if (child.key === active.key) containsActive = true;
            else rows.push(child);
          } else if (child.kind === "marker" && child.projectKey === item.projectKey) {
            markers.push(child);
          } else break;
          index++;
        }
        const destination =
          item.projectKey === active.projectKey &&
          (item.unified
            ? target.section === "pinned" || target.section === "active"
            : item.section === target.section);
        if (
          destination &&
          (item.expanded || input.routeThreadKey === active.key) &&
          (target.section !== "settled" ||
            input.settledExpanded ||
            input.routeThreadKey === active.key)
        )
          rows.push({ ...active, section: target.section });
        rows.sort((a, b) => {
          if (item.unified && a.section !== b.section) return a.section === "pinned" ? -1 : 1;
          const ranks =
            a.section === "pinned"
              ? pinnedRanks
              : a.section === "settled"
                ? settledRanks
                : activeRanks;
          return (ranks.get(a.key) ?? Infinity) - (ranks.get(b.key) ?? Infinity);
        });
        const count = item.threadCount - Number(containsActive) + Number(destination);
        if (item.unified || count > 0) {
          projected.push(item);
          if (markers.length === 0) projected.push(...rows);
          else {
            projected.push(...markers.filter((marker) => marker.marker === "pinned-header"));
            projected.push(...rows.filter((row) => row.section === "pinned"));
            projected.push(...markers.filter((marker) => marker.marker !== "pinned-header"));
            projected.push(...rows.filter((row) => row.section !== "pinned"));
          }
        }
      }
      const result = items.map(() => hidden);
      const scale = (rects[activeIndex]?.height ?? 36) / 36;
      const heightOf = (item: SidebarListItem) => {
        const rect = rects[indices.get(sidebarListItemId(item))!];
        if (item.kind === "project") return rect?.height || 48 * scale;
        if (
          item.kind === "marker" &&
          (item.marker === "pinned-header" || item.marker === "pinned-divider")
        )
          return (
            (item.projectKey === undefined || item.projectKey === active.projectKey
              ? rect?.height || input.boundaryLabelHeight || 0
              : 0) * scale
          );
        return rect?.height ?? 0;
      };
      const gapAfter = (item: SidebarListItem) => {
        const index = indices.get(sidebarListItemId(item));
        const rect = index === undefined ? undefined : rects[index];
        const next = index === undefined ? undefined : rects[index + 1];
        return rect && next && !isShelfHeader(items[index! + 1])
          ? Math.max(0, next.top - rect.bottom)
          : 1;
      };
      let top = floatingPinTarget ? rects[1]!.top : rects[0].top;
      const firstShelf = items.findIndex(isShelfHeader);
      const shelfGap =
        firstShelf > 0 && rects[firstShelf]!.top > rects[firstShelf - 1]!.bottom + 1
          ? Math.max(
              0,
              Math.max(...rects.map((rect) => rect?.bottom ?? 0)) -
                top -
                projected.reduce((sum, item) => sum + heightOf(item) + gapAfter(item), 0) -
                gapAfter(projected.at(-1)!),
            )
          : 0;
      let gapApplied = false;
      for (const item of projected) {
        const index = indices.get(sidebarListItemId(item));
        const rect = index === undefined ? undefined : rects[index];
        if (!gapApplied && isShelfHeader(item)) {
          top += shelfGap;
          gapApplied = true;
        }
        if (index !== undefined && rect) result[index] = { ...stationary, y: top - rect.top };
        top += heightOf(item) + gapAfter(item);
      }
      if (!input.includeActiveSlot) result[activeIndex] = stationary;
      return result;
    }
    if (active.kind === "thread" && items.some((item) => item.kind === "project")) {
      type ProjectItem = Extract<SidebarListItem, { kind: "project" }>;
      const groups: { header: ProjectItem | null; section: SidebarSection; rows: ThreadItem[] }[] =
        [];
      let group: (typeof groups)[number] | undefined;
      for (const item of items) {
        if (item.kind === "marker") group = undefined;
        else if (item.kind === "project") {
          group = { header: item, section: item.section, rows: [] };
          groups.push(group);
        } else if (item.kind === "thread") {
          if (!group) {
            group = { header: null, section: item.section, rows: [] };
            groups.push(group);
          }
          group.rows.push(item);
        }
      }
      const source = groups.find((group) => group.rows.some((row) => row.key === active.key));
      if (!source) return [];
      const destination = groups.find(
        (group) =>
          group.section === target.section &&
          group.header?.projectKey === source.header?.projectKey,
      );
      if (!destination) return [];
      const order =
        target.section === "pinned"
          ? target.pinnedOrder
          : target.section === "settled"
            ? input.settledOrder
            : (input.activeOrder ?? target.activeOrder);
      const ranks = new Map(order.map((key, index) => [key, index]));
      const settledVisible = new Set(
        input.settledExpanded
          ? input.settledOrder.slice(0, input.settledVisibleCount ?? input.settledOrder.length)
          : [],
      );
      if (input.routeThreadKey) settledVisible.add(input.routeThreadKey);
      const projected: SidebarListItem[] = [];
      const marker = (name: SidebarListMarker) => projected.push({ kind: "marker", marker: name });
      const appendGroups = (section: SidebarSection) => {
        let visibleCount = 0;
        for (const group of groups.filter((group) => group.section === section)) {
          const rows = group.rows.filter(
            (row) =>
              row.key !== active.key && (section !== "settled" || settledVisible.has(row.key)),
          );
          if (
            group === destination &&
            (group.header?.expanded !== false || input.routeThreadKey === active.key) &&
            (section !== "settled" || settledVisible.has(active.key))
          ) {
            rows.push({ ...active, section });
            rows.sort((a, b) => (ranks.get(a.key) ?? Infinity) - (ranks.get(b.key) ?? Infinity));
          }
          const count =
            (group.header?.threadCount ?? group.rows.length) -
            Number(group === source) +
            Number(group === destination);
          if (section === "settled" && !input.settledExpanded && rows.length === 0) continue;
          if (group.header && (section === "active" || count > 0)) {
            projected.push(group.header);
            visibleCount++;
          }
          projected.push(...rows);
          visibleCount += rows.length;
        }
        if (
          visibleCount === 0 &&
          (section === "active" || (section === "settled" && input.settledExpanded))
        ) {
          marker(`${section}-placeholder`);
        }
      };
      marker("pinned-header");
      appendGroups("pinned");
      marker("pinned-divider");
      appendGroups("active");
      for (const section of ["working", "snoozed", "settled"] as const) {
        if (!items.some((item) => item.kind === "marker" && item.marker === `${section}-header`))
          continue;
        if (
          section === "snoozed" &&
          active.section === "snoozed" &&
          (input.snoozedThreadCount ?? 0) <= 1
        )
          continue;
        marker(`${section}-header`);
        appendGroups(section);
      }
      const scale = (rects[activeIndex]?.height ?? 36) / 36;
      const heightOf = (item: SidebarListItem) => {
        if (item.kind === "project") return 48 * scale;
        if (item.kind === "thread") return rects[indices.get(item.key)!]?.height ?? 36 * scale;
        if (item.kind === "group") return 36 * scale;
        if (item.marker === "pinned-header" || item.marker === "pinned-divider") {
          const rect = rects[indices.get(sidebarListItemId(item))!];
          // Each labelled boundary cancels the list's 1px gap with a negative margin.
          return rect && rect.height > 0
            ? rect.height - 1
            : (input.boundaryLabelHeight ?? 0) * scale;
        }
        if (item.marker.endsWith("placeholder")) return 36 * scale;
        return rects[indices.get(sidebarListItemId(item))!]?.height ?? 32 * scale;
      };
      const firstShelf = items.findIndex(isShelfHeader);
      const shelfRect = rects[firstShelf];
      const beforeShelf = rects[firstShelf - 1];
      const bottom = Math.max(...rects.map((rect) => rect?.bottom ?? 0));
      let shelfSpace =
        shelfRect && beforeShelf && shelfRect.top > beforeShelf.bottom + 1
          ? Math.max(
              0,
              bottom - rects[0].top - projected.reduce((sum, item) => sum + heightOf(item) + 1, -1),
            )
          : 0;
      const result = items.map(() => hidden);
      let top = rects[0].top;
      for (const item of projected) {
        if (isShelfHeader(item)) {
          top += shelfSpace;
          shelfSpace = 0;
        }
        const index = indices.get(sidebarListItemId(item));
        const rect = index === undefined ? undefined : rects[index];
        if (index !== undefined && rect) result[index] = { ...stationary, y: top - rect.top };
        top += heightOf(item) + 1;
      }
      if (!input.includeActiveSlot) result[activeIndex] = stationary;
      return result;
    }
    // A heading drags its members with it.
    const block: Row[] = [active];
    if (active.kind === "group") {
      for (const item of items.slice(activeIndex + 1)) {
        if (item.kind !== "thread" || item.group !== active.group) break;
        block.push(item);
      }
    }
    const groups: Record<SidebarSection, Row[]> = {
      pinned: [],
      active: [],
      working: [],
      snoozed: [],
      settled: [],
    };
    let cardHeight = input.cardHeight;
    let slimHeight = input.slimHeight;
    let headerScale: number | undefined;
    for (const [index, item] of items.entries()) {
      if (item.kind === "marker") {
        if (isShelfHeader(item)) {
          const height = rects[index]?.height;
          if (height) headerScale ??= height / 32;
        }
        continue;
      }
      if (item.kind === "project") continue;
      if (item.kind === "thread" && item.hidden) continue;
      // Rows under a group heading have their own height.
      if (item.kind === "thread" && item.group === undefined) {
        if (item.section === "pinned" || item.section === "active" || item.section === "working")
          cardHeight ??= rects[index]?.height;
        else slimHeight ??= rects[index]?.height;
      }
      // A heading whose last listed member is leaving has no row after the drop.
      const emptied =
        item.kind === "group" &&
        active.kind === "thread" &&
        active.group === item.group &&
        active.section === item.section &&
        (target.section !== item.section || target.group !== item.group) &&
        !items.some(
          (other) =>
            other.kind === "thread" &&
            other !== active &&
            other.group === item.group &&
            other.section === item.section,
        );
      if (!block.includes(item) && !emptied) groups[item.section].push(item);
    }
    const scale =
      slimHeight !== undefined ? slimHeight / 36 : (headerScale ?? (cardHeight ?? 82) / 82);
    cardHeight ??= 82 * scale;
    slimHeight ??= 36 * scale;
    const group = groups[target.section];
    const order = target.section === "settled" ? input.settledOrder : target.rows;
    const ranks = new Map(order.map((key, index) => [key, index]));
    const rank = ranks.get(active.key) ?? Number.POSITIVE_INFINITY;
    // The settled order has no headings. There, a thread that sorts first in a group goes above it.
    let index = group.findIndex(
      (item) =>
        (ranks.get(item.key) ?? (item.kind === "group" ? -1 : Number.POSITIVE_INFINITY)) > rank,
    );
    const heading = group[index - 1];
    if (target.section === "settled" && heading?.kind === "group" && heading.group !== target.group)
      index -= 1;
    group.splice(
      index < 0 ? group.length : index,
      0,
      ...block.flatMap((item) =>
        item.kind === "thread" && item.hidden ? [] : [{ ...item, section: target.section }],
      ),
    );
    const settledOrder = (
      input.settledOrder.length > 0 ? input.settledOrder : groups.settled.map((item) => item.key)
    ).filter((key) => key !== active.key || target.section === "settled");
    const visible = input.settledExpanded
      ? settledOrder.slice(0, input.settledVisibleCount ?? settledOrder.length)
      : [];
    const routeKey = input.routeThreadKey;
    if (routeKey && settledOrder.includes(routeKey) && !visible.includes(routeKey)) {
      visible.push(routeKey);
    }
    // The settled order names threads only, so a shelf with group headings keeps its rows as listed.
    if (!groups.settled.some((item) => item.kind === "group")) {
      groups.settled = visible.map((key) => ({ kind: "thread", key, section: "settled" }));
    }
    const projected: SidebarListItem[] = [];
    const marker = (name: SidebarListMarker) => projected.push({ kind: "marker", marker: name });
    const section = (name: "active" | "settled") => {
      if (groups[name].length > 0) projected.push(...groups[name]);
      else marker(`${name}-placeholder`);
    };
    marker("pinned-header");
    projected.push(...groups.pinned);
    marker("pinned-divider");
    section("active");
    if (items.some((item) => item.kind === "marker" && item.marker === "working-header")) {
      marker("working-header");
      projected.push(...groups.working);
    }
    if (
      groups.snoozed.length > 0 ||
      ((active.section !== "snoozed" || (input.snoozedThreadCount ?? 0) > 1) &&
        items.some((item) => item.kind === "marker" && item.marker === "snoozed-header"))
    ) {
      marker("snoozed-header");
      projected.push(...groups.snoozed);
    }
    marker("settled-header");
    section("settled");
    const heights = projected.map((item) => {
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      const fallback =
        item.kind === "thread" &&
        item.group === undefined &&
        (item.section === "pinned" || item.section === "active" || item.section === "working")
          ? cardHeight
          : slimHeight;
      const moved =
        item.kind === "thread" && item.key === active.key && active.section !== item.section;
      if (
        item.kind === "marker" &&
        (item.marker === "pinned-header" || item.marker === "pinned-divider")
      ) {
        // Each boundary cancels the list's 1px gap with a negative margin.
        return (rect?.height ?? 0) - 1;
      }
      // A group drag shows no drop hints, so its placeholders keep their empty height.
      return item.kind === "marker" && item.marker.endsWith("placeholder")
        ? active.kind === "group"
          ? (rect?.height ?? 0)
          : slimHeight
        : moved
          ? fallback
          : (rect?.height ?? fallback);
    });
    const firstShelf = items.findIndex(isShelfHeader);
    const shelfRect = rects[firstShelf];
    // Collapsed group members mount no row, so their rects are holes.
    const beforeShelf = rects.slice(0, firstShelf).findLast(Boolean);
    const lastRect = rects.findLast(Boolean);
    let shelfSpace =
      shelfRect && beforeShelf && lastRect && shelfRect.top > beforeShelf.bottom + 1
        ? Math.max(
            0,
            lastRect.bottom - rects[0].top - heights.reduce((sum, height) => sum + height + 1, -1),
          )
        : 0;
    const result = items.map(() => hidden);
    let top = rects[0].top;
    for (const [projectedIndex, item] of projected.entries()) {
      if (isShelfHeader(item)) {
        top += shelfSpace;
        shelfSpace = 0;
      }
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      if (index !== undefined && rect) result[index] = offsetBy(top - rect.top);
      top += heights[projectedIndex]! + 1;
    }
    if (!input.includeActiveSlot) result[activeIndex] = stationary;
    return result;
  }

  return (args) => {
    if (
      previous?.rects !== args.rects ||
      previous.activeIndex !== args.activeIndex ||
      previous.overIndex !== args.overIndex
    ) {
      previous = args;
      transforms = project(args);
    }
    return transforms[args.index] ?? stationary;
  };
}
