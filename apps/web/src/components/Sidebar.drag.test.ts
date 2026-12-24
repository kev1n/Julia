import { describe, expect, it } from "vite-plus/test";
import { type CollisionDetection } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
  restrictCarriedRowsToScrollContent,
} from "./Sidebar.drag";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  sidebarProjectHeaderId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const thread = (key: string, section: SidebarSection): SidebarListItem => ({
  kind: "thread",
  key,
  section,
});
const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });
const project = (
  projectKey: string,
  section: SidebarSection,
  threadCount: number,
  expanded = true,
): SidebarListItem => ({
  kind: "project",
  key: sidebarProjectHeaderId(section, projectKey),
  projectKey,
  section,
  expanded,
  threadCount,
  visible: section === "active" || threadCount > 0,
});

const pinnedHeader = marker("pinned-header");
const divider = marker("pinned-divider");
const settledHeader = marker("settled-header");
const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

function layout(
  items: readonly SidebarListItem[],
  active: string,
  over: string,
  scale = 1,
  cardHeight = 82,
) {
  let top = 100;
  const rects = items.map((item) => {
    const boundaryMarker =
      item.kind === "marker" &&
      (item.marker === "pinned-header" || item.marker === "pinned-divider");
    // A project's own boundaries (fork) render no label, so they take no height.
    const projectBoundary = boundaryMarker && item.projectKey !== undefined;
    const boundary = boundaryMarker && !projectBoundary;
    const height =
      item.kind === "group" || (item.kind === "thread" && item.group !== undefined)
        ? 36 * scale
        : item.kind === "thread"
          ? (item.section === "pinned" || item.section === "active" ? cardHeight : 36) * scale
          : item.kind === "project"
            ? (item.visible ? 48 : 0) * scale
            : boundary
              ? 24 * scale
              : projectBoundary || item.marker.endsWith("placeholder")
                ? 0
                : 32 * scale;
    const rect = { top, height, bottom: top + height, left: 0, right: 260, width: 260 };
    top += height + (boundary || (height === 0 && !projectBoundary) ? 0 : 1);
    return rect;
  });
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === active);
  return {
    activeIndex,
    overIndex: items.findIndex((item) => sidebarListItemId(item) === over),
    activeNodeRect: rects[activeIndex]!,
    rects,
    index: 0,
  } satisfies Parameters<SortingStrategy>[0];
}

function preview(
  input: Parameters<typeof createSidebarSortingStrategy>[0],
  active: string,
  over: string,
  scale = 1,
) {
  const strategy = createSidebarSortingStrategy(input);
  const args = layout(input.items, active, over, scale);
  return new Map(
    input.items.map((item, index) => [sidebarListItemId(item), strategy({ ...args, index })]),
  );
}

describe("sidebar collision detection", () => {
  function collisionArgs(blockedAboveSource = false) {
    const rows = [thread("source", "active"), thread("blocked", "active")];
    const items = [
      pinnedHeader,
      divider,
      ...(blockedAboveSource ? rows.toReversed() : rows),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex, overIndex } = layout(items, "source", "blocked");
    const collisionRect = rects[overIndex]!;
    return {
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: collisionRect } },
      },
      collisionRect,
      droppableRects: new Map(items.map((item, index) => [sidebarListItemId(item), rects[index]!])),
      droppableContainers: items.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: { current: null },
        rect: { current: rects[index]! },
      })),
      pointerCoordinates: null,
    } satisfies Parameters<CollisionDetection>[0];
  }

  // regression: a group taller than the rows above it could not reach the first slot, because
  // the label clamp stops its heading before the middle of the block gets near the first row.
  it("moves a group by its leading edge and skips its own members", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      marker("active-placeholder"),
      thread("a", "active"),
      thread("b", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      ...["g1", "g2", "g3", "g4"].map((key): SidebarListItem => ({
        kind: "thread",
        key,
        section: "active",
        group: "G",
      })),
      thread("c", "active"),
      settledHeader,
    ];
    const { rects, activeIndex } = layout(items, "heading", "heading");
    const home = rects[activeIndex]!;
    const rectOf = (id: string) =>
      rects[items.findIndex((item) => sidebarListItemId(item) === id)]!;
    const checked: string[] = [];
    const detect = createSidebarCollisionDetection(
      (id) => {
        checked.push(id);
        return true;
      },
      { items },
    );
    const over = (top: number) => {
      const collisionRect = { ...home, top, bottom: top + home.height };
      return detect({
        active: {
          id: "heading",
          data: { current: {} },
          rect: { current: { initial: home, translated: collisionRect } },
        },
        collisionRect,
        droppableRects: new Map(
          items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
        ),
        droppableContainers: [],
        pointerCoordinates: null,
      })[0]?.id;
    };
    expect(over(home.top + 20)).toBe("heading");
    expect(checked).toEqual([]);
    // The top edge passes the middle of the row above: one row up.
    expect(over(rectOf("b").top + 40)).toBe("b");
    // The heading rests on the first row while the middle of the block is still far below it.
    expect(over(rectOf("a").top)).toBe(sidebarMarkerId("active-placeholder"));
    // The bottom edge passes the middle of the row below the last member.
    expect(over(home.top + 42)).toBe("c");
    expect(checked).not.toContain("g1");
  });

  it.each([
    { sourceSection: "active", pins: 0 },
    { sourceSection: "active", pins: 1 },
    { sourceSection: "pinned", pins: 1 },
    { sourceSection: "settled", pins: 1 },
  ] as const)(
    "switches on crossing the divider row from $sourceSection with $pins pins",
    ({ sourceSection, pins }) => {
      const items = [
        pinnedHeader,
        ...(pins ? [thread("p", "pinned")] : []),
        ...(sourceSection === "pinned" ? [thread("source", "pinned")] : []),
        divider,
        thread("a", "active"),
        ...(sourceSection === "active" ? [thread("source", "active")] : []),
        settledHeader,
        ...(sourceSection === "settled" ? [thread("source", "settled")] : []),
      ];
      const { rects, activeIndex } = layout(items, "source", "a");
      const sourceRect = rects[activeIndex]!;
      let boundaryTop = 300;
      const boundaryNode = {
        querySelector: () => ({
          getBoundingClientRect: () => ({
            top: boundaryTop,
            bottom: boundaryTop + 16,
            left: 0,
            right: 260,
          }),
        }),
      } as unknown as HTMLElement;
      const detector = createSidebarCollisionDetection(() => true, {
        items,
        activationY: sourceSection === "pinned" ? 200 : 600,
      });
      const at = (center: number) => {
        const collisionRect = {
          ...sourceRect,
          top: center - sourceRect.height / 2,
          bottom: center + sourceRect.height / 2,
        };
        const args = {
          ...collisionArgs(),
          active: {
            id: "source",
            data: { current: {} },
            rect: { current: { initial: sourceRect, translated: collisionRect } },
          },
          collisionRect,
          pointerCoordinates: { x: 130, y: center },
          droppableRects: new Map(
            items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
          ),
          droppableContainers: items.map((item, index) => ({
            id: sidebarListItemId(item),
            key: sidebarListItemId(item),
            disabled: false,
            data: { current: {} },
            node: {
              current:
                item === divider
                  ? boundaryNode
                  : item === settledHeader
                    ? ({ getBoundingClientRect: () => ({ top: 600 }) } as unknown as HTMLElement)
                    : null,
            },
            rect: { current: rects[index]! },
          })),
        };
        const over = detector(args)[0];
        return over ? resolveSidebarDropTarget(items, "source", String(over.id))?.section : null;
      };
      expect(at(330)).toBe("active");
      expect(at(317)).toBe("active");
      expect(at(316)).toBe("pinned");
      boundaryTop = 400;
      expect(at(316)).toBe("pinned");
      expect(at(399)).toBe("pinned");
      expect(at(400)).toBe("active");
      boundaryTop = 300;
      expect(at(400)).toBe("active");
      expect(at(317)).toBe("active");
      // Autoscroll carries the divider past a stationary pointer.
      for (const rect of rects) rect.top += 10;
      boundaryTop += 10;
      expect(at(317)).toBe("pinned");
    },
  );
});

describe("sidebar drag projection", () => {
  it.each([["a2", "a1"]])(
    "restores every row and marker when dragging %s out after hovering %s",
    (active, over) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        marker("active-placeholder"),
        thread("a1", "active"),
        thread("a2", "active"),
        marker("snoozed-header"),
        thread("z", "snoozed"),
        settledHeader,
        marker("settled-placeholder"),
        thread("s", "settled"),
      ];
      const input = {
        items,
        settledOrder: ["z", "s"],
        settledExpanded: true,
        snoozedThreadCount: 1,
      };
      const reordered = preview(input, active, over);
      expect([...reordered.values()].some((transform) => transform?.y !== 0)).toBe(true);

      const restored = preview({ ...input, enabled: false }, active, over);
      for (const transform of restored.values()) expect(transform).toEqual(stationary);

      expect(preview({ ...input, enabled: true }, active, over)).toEqual(reordered);
    },
  );

  const pinned = [
    pinnedHeader,
    thread("p1", "pinned"),
    thread("p2", "pinned"),
    divider,
    thread("a1", "active"),
    settledHeader,
    thread("s1", "settled"),
  ];

  it("closes the source gap and moves each project header with its rows during a transfer", () => {
    const items = [
      pinnedHeader,
      divider,
      project("A", "active", 2),
      thread("a1", "active"),
      thread("a2", "active"),
      project("B", "active", 1),
      thread("b1", "active"),
      settledHeader,
      project("A", "settled", 1),
      thread("s1", "settled"),
      project("B", "settled", 1),
      thread("s2", "settled"),
    ];
    const strategy = createSidebarSortingStrategy({
      items,
      // Time ordering interleaves projects, but the preview must keep their rows grouped.
      settledOrder: ["s2", "a1", "s1"],
      settledExpanded: true,
    });
    const args = layout(items, "a1", sidebarMarkerId("settled-header"), 1, 36);
    const at = (key: string) =>
      strategy({ ...args, index: items.findIndex((item) => sidebarListItemId(item) === key) });
    expect(at("a2")).toEqual({ ...stationary, y: -37 });
    expect(at(sidebarProjectHeaderId("active", "B"))).toEqual({ ...stationary, y: -37 });
    expect(at("b1")).toEqual({ ...stationary, y: -37 });
    expect(at(sidebarProjectHeaderId("settled", "A"))).toEqual({ ...stationary, y: -37 });
    expect(at("s1")).toEqual(stationary);
    expect(at(sidebarProjectHeaderId("settled", "B"))).toEqual(stationary);
    expect(at("s2")).toEqual(stationary);
  });

  it.each(["active", "pinned"] as const)(
    "previews %s reorder without shifting another project's header",
    (section) => {
      const items = [
        pinnedHeader,
        ...(section === "active" ? [divider] : []),
        project("A", section, 2),
        thread("a1", section),
        thread("a2", section),
        project("B", section, 1),
        thread("b1", section),
        ...(section === "pinned" ? [divider] : []),
        settledHeader,
      ];
      const strategy = createSidebarSortingStrategy({
        items,
        settledOrder: [],
        settledExpanded: false,
      });
      const args = layout(items, "a1", "a2", 1, 36);
      const at = (key: string) =>
        strategy({ ...args, index: items.findIndex((item) => sidebarListItemId(item) === key) });
      expect(at("a2")).toEqual({ ...stationary, y: -37 });
      expect(at(sidebarProjectHeaderId(section, "B"))).toEqual(stationary);
      expect(at("b1")).toEqual(stationary);
    },
  );

  it("reveals a new destination project and removes an emptied pinned project", () => {
    const items = [
      pinnedHeader,
      project("A", "pinned", 1),
      thread("a", "pinned"),
      divider,
      project("A", "active", 0),
      settledHeader,
      project("A", "settled", 0),
    ];
    const result = preview(
      { items, settledOrder: ["a"], settledExpanded: true },
      "a",
      sidebarMarkerId("settled-header"),
    );
    expect(result.get(sidebarProjectHeaderId("pinned", "A"))?.scaleY).toBe(0);
    expect(result.get(sidebarProjectHeaderId("settled", "A"))?.scaleY).toBe(1);
  });

  it("does not expand a collapsed settled shelf just to preview a drop", () => {
    const items = [
      pinnedHeader,
      divider,
      project("A", "active", 1),
      thread("a", "active"),
      settledHeader,
      project("A", "settled", 0),
    ];
    const result = preview(
      { items, settledOrder: ["a"], settledExpanded: false },
      "a",
      sidebarMarkerId("settled-header"),
    );
    expect(result.get(sidebarProjectHeaderId("settled", "A"))?.scaleY).toBe(0);
  });

  it("keeps the pinned header above the gap when a lower pin moves to the top", () => {
    const result = preview(
      { items: pinned, settledOrder: [], settledExpanded: true },
      "p2",
      sidebarMarkerId("pinned-header"),
    );
    expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
    expect(result.get("p1")).toEqual({ ...stationary, y: 83 });
    expect(result.get(sidebarMarkerId("pinned-divider"))).toEqual(stationary);
    expect(result.get("a1")).toEqual(stationary);
  });

  it.each([["a1", -83, 0]] as const)(
    "opens the active pointer slot over %s without adding an empty pinned row",
    (over, a1Offset, a2Offset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "p", over);
      expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
      expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(-83);
      expect(result.get("a1")?.y).toBe(a1Offset);
      expect(result.get("a2")?.y).toBe(a2Offset);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(0);
    },
  );

  it("uses the canonical settled rank and the destination's slim height", () => {
    const items = [
      pinnedHeader,
      thread("p", "pinned"),
      divider,
      thread("a", "active"),
      settledHeader,
      thread("s1", "settled"),
      thread("s2", "settled"),
    ];
    const result = preview(
      { items, settledOrder: ["s1", "a", "s2"], settledExpanded: true },
      "a",
      "s2",
    );
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(-46);
    expect(result.get("s1")?.y).toBe(-46);
    expect(result.get("s2")?.y).toBe(-9);
  });

  it.each([["a1", 83]] as const)(
    "reserves a full card at the pointer slot over %s when a slim row enters Active",
    (over, firstOffset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "s", over);
      expect(result.get("a1")?.y).toBe(firstOffset);
      expect(result.get("a2")?.y).toBe(83);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(83);
    },
  );

  it.each(["active", "settled"] as const)(
    "keeps bottom-pinned shelves in place when %s lists a collapsed group",
    (section) => {
      const collapsed: SidebarListItem[] = [
        { kind: "group", key: "heading", section, group: "G" },
        { kind: "thread", key: "g1", section, group: "G", hidden: true },
      ];
      const items = [
        pinnedHeader,
        divider,
        // Groups list above ungrouped threads in Active.
        ...(section === "active" ? collapsed : []),
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        marker("settled-placeholder"),
        thread("s1", "settled"),
        ...(section === "settled" ? collapsed : []),
      ];
      const isHidden = (item: SidebarListItem) => item.kind === "thread" && item.hidden === true;
      const mounted = layout(
        items.filter((item) => !isHidden(item)),
        "a1",
        "a2",
      );
      // Collapsed members mount no row, so dnd-kit leaves holes; the shelf sits 200px lower.
      const rects: typeof mounted.rects = Array(items.length);
      let next = 0;
      for (const [index, item] of items.entries()) {
        if (isHidden(item)) continue;
        const rect = mounted.rects[next++]!;
        rects[index] =
          index >= items.indexOf(settledHeader)
            ? { ...rect, top: rect.top + 200, bottom: rect.bottom + 200 }
            : rect;
      }
      const strategy = createSidebarSortingStrategy({
        items,
        settledOrder: [],
        settledExpanded: true,
      });
      const a2 = items.findIndex((item) => sidebarListItemId(item) === "a2");
      const args = { ...mounted, rects, activeIndex: a2 - 1, overIndex: a2 };
      expect(strategy({ ...args, index: a2 })?.y).toBe(-83);
      for (const id of [sidebarMarkerId("settled-header"), "s1", "heading"]) {
        expect(
          strategy({ ...args, index: items.findIndex((item) => sidebarListItemId(item) === id) }),
        ).toEqual(stationary);
      }
    },
  );

  it("updates the projection when the target or measured geometry changes", () => {
    const strategy = createSidebarSortingStrategy({
      items: pinned,
      settledOrder: [],
      settledExpanded: true,
    });
    const args = layout(pinned, "p1", "p1");
    expect(strategy({ ...args, index: 2 })?.y).toBe(0);
    const moved = strategy({ ...args, index: 2, overIndex: 4 });
    expect(moved?.y).toBe(-83);
    // A row that keeps its offset keeps its transform object, so the row does not render again.
    expect(strategy({ ...args, index: 2, overIndex: 2 })).toBe(moved);
    const smaller = layout(pinned, "p1", "a1", 0.75);
    expect(strategy({ ...smaller, index: 2 })?.y).toBe(-62.5);
  });

  it("keeps a group heading with its members while a thread or the group moves", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      thread("a", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      { kind: "thread", key: "g1", section: "active", group: "G" },
      { kind: "thread", key: "g2", section: "active", group: "G" },
      settledHeader,
      marker("settled-placeholder"),
    ];
    const input = { items, settledOrder: [], settledExpanded: true };
    // The card drops between the members: the heading and the first member close its gap.
    const joined = preview(input, "a", "g1");
    expect(["heading", "g1", "g2"].map((id) => joined.get(id)?.y)).toEqual([-83, -83, 0]);
    // The heading drags both members above the card.
    const lifted = preview(input, "heading", "a");
    expect(["a", "g1", "g2"].map((id) => lifted.get(id)?.y)).toEqual([111, -83, -83]);
  });

  // regression: #52953 a group drag counted an empty shelf's hint and lifted the bottom shelves
  it("keeps bottom-pinned shelves in place while a group moves", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      thread("a", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      { kind: "thread", key: "g1", section: "active", group: "G" },
      settledHeader,
      marker("settled-placeholder"),
    ];
    const strategy = createSidebarSortingStrategy({
      items,
      settledOrder: [],
      settledExpanded: true,
    });
    const args = layout(items, "heading", "a");
    // The shelf sits at the bottom of a taller list, below empty space.
    const rects = args.rects.map((rect, index) =>
      index < 5 ? rect : { ...rect, top: rect.top + 300, bottom: rect.bottom + 300 },
    );
    expect(strategy({ ...args, rects, index: 5 })?.y).toBe(0);
  });
});

describe("lifted card clearance", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  const apply = (cardTop: number, cardHeight: number, y: number, listTop = 136, offset = 32) =>
    restrictBelowSidebarLabel(
      {
        transform: { ...stationary, y },
        containerNodeRect: rect(listTop, 500),
        draggingNodeRect: rect(cardTop, cardHeight),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [],
        scrollableAncestorRects: [],
        windowRect: null,
      },
      offset,
    );

  // regression: #10453 the label clamp must not swallow drags that are already below it
  it("preserves pointer movement below the label", () => {
    expect(apply(511, 36, -200).y).toBe(-200);
  });
});

describe("carried group rows", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  // A 416px viewport at y=100 over 520px of content; the heading starts at y=442.
  const apply = (y: number, scrollTop: number, carriedHeight = 74) =>
    restrictCarriedRowsToScrollContent(
      {
        transform: { ...stationary, y },
        containerNodeRect: null,
        draggingNodeRect: rect(442, 36),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [{ scrollTop } as Element],
        scrollableAncestorRects: [rect(100, 416)],
        windowRect: null,
      },
      { height: carriedHeight, contentHeight: 520 },
    );

  // regression: #52953 members carried past the content end grew the scroll range without limit
  it("stops the heading where its members reach the end of the scroll content", () => {
    expect(apply(200, 0).y).toBe(620 - 74 - 478);
    expect(apply(200, 104).y).toBe(516 - 74 - 478);
  });

  it("lets a group whose members already run past the fold follow the pointer", () => {
    expect(apply(40, 0).y).toBe(40);
    expect(apply(-40, 0).y).toBe(-40);
  });
});

describe("unified project ordering", () => {
  const row = (key: string, section: SidebarSection, projectKey = "p"): SidebarListItem => ({
    kind: "thread",
    key,
    section,
    projectKey,
  });
  const header = (projectKey: string): SidebarListItem =>
    ({ ...project(projectKey, "active", 3), unified: true }) as SidebarListItem;
  const items = [
    pinnedHeader,
    divider,
    header("p"),
    row("pin", "pinned"),
    row("a", "active"),
    row("b", "active"),
    header("q"),
    row("other", "active", "q"),
    settledHeader,
  ];

  it("reorders active rows without changing pins or crossing projects", () => {
    expect(resolveSidebarDropTarget(items, "b", "a")).toEqual({
      section: "active",
      rows: [],
      group: null,
      pinnedOrder: ["pin"],
      activeOrder: ["b", "a", "other"],
    });
    expect(resolveSidebarDropTarget(items, "b", "other")).toBeNull();
    expect(resolveSidebarDropTarget(items, "pin", "other")).toBeNull();
  });

  it("allows pinning and unpinning under one project header", () => {
    expect(resolveSidebarDropTarget(items, "b", "pin")).toEqual({
      section: "pinned",
      rows: [],
      group: null,
      pinnedOrder: ["b", "pin"],
      activeOrder: ["a", "other"],
    });
    expect(resolveSidebarDropTarget(items, "pin", "b")).toEqual({
      section: "active",
      rows: [],
      group: null,
      pinnedOrder: [],
      activeOrder: ["a", "b", "pin", "other"],
    });
  });

  it("slides neighbours to the committed slot without moving other project headers", () => {
    const transforms = preview({ items, settledOrder: [], settledExpanded: false }, "b", "a");
    expect(transforms.get("a")?.y).toBe(83);
    expect(transforms.get("pin")?.y).toBe(0);
    expect(transforms.get(sidebarProjectHeaderId("active", "p"))?.y).toBe(0);
    expect(transforms.get(sidebarProjectHeaderId("active", "q"))?.y).toBe(0);
  });

  it("keeps empty shelf project headers hidden throughout a reorder", () => {
    const shelfItems = [...items, project("p", "settled", 0), project("q", "settled", 0)];
    const transforms = preview(
      { items: shelfItems, settledOrder: [], settledExpanded: false },
      "b",
      "a",
    );
    expect(transforms.get(sidebarProjectHeaderId("settled", "p"))?.scaleY).toBe(0);
    expect(transforms.get(sidebarProjectHeaderId("settled", "q"))?.scaleY).toBe(0);
  });

  it("uses row sections rather than a global pin boundary", () => {
    const multiProject = [
      ...items.slice(0, -1),
      row("q-pin", "pinned", "q"),
      row("q-active", "active", "q"),
      settledHeader,
    ];
    expect(resolveSidebarDropTarget(multiProject, "other", "q-pin")?.section).toBe("pinned");
    expect(
      resolveSidebarDropTarget(multiProject, "b", sidebarProjectHeaderId("active", "p"))
        ?.pinnedOrder,
    ).toEqual(["b", "pin", "q-pin"]);
  });
  const localMarker = (marker: SidebarListMarker, projectKey = "p"): SidebarListItem => ({
    kind: "marker",
    marker,
    projectKey,
  });
  const localItems = [
    header("p"),
    localMarker("pinned-header"),
    row("pin", "pinned"),
    localMarker("pinned-divider"),
    localMarker("draft-block"),
    row("a", "active"),
    row("b", "active"),
    header("q"),
    localMarker("pinned-header", "q"),
    row("other", "active", "q"),
    settledHeader,
  ];

  it("does not carry the next project's spacing upward with the last thread", () => {
    const args = layout(localItems, "b", "a", 1, 36);
    const nextProject = localItems.findIndex(
      (item) => item.kind === "project" && item.projectKey === "q",
    );
    for (let index = nextProject; index < args.rects.length; index++) {
      const rect = args.rects[index]!;
      args.rects[index] = { ...rect, top: rect.top + 48, bottom: rect.bottom + 48 };
    }
    const strategy = createSidebarSortingStrategy({
      items: localItems,
      includeActiveSlot: true,
      settledOrder: [],
      settledExpanded: false,
    });
    const aIndex = localItems.findIndex((item) => sidebarListItemId(item) === "a");
    const bIndex = args.activeIndex;
    const aTop = args.rects[aIndex]!.top + strategy({ ...args, index: aIndex })!.y;
    const bTop = args.rects[bIndex]!.top + strategy({ ...args, index: bIndex })!.y;
    expect(bTop).toBe(args.rects[aIndex]!.top);
    expect(aTop).toBe(args.rects[bIndex]!.top);
    for (let index = nextProject; index < localItems.length; index++) {
      expect(strategy({ ...args, index })).toEqual(stationary);
    }
  });

  it.each(["other", sidebarProjectHeaderId("active", "q"), sidebarMarkerId("pinned-header", "q")])(
    "rejects foreign project destination %s without changing any row's section",
    (over) => {
      expect(resolveSidebarDropTarget(localItems, "b", over)).toBeNull();
      const args = layout(localItems, "b", over, 1, 36);
      const strategy = createSidebarSortingStrategy({
        items: localItems,
        includeActiveSlot: true,
        settledOrder: [],
        settledExpanded: false,
      });
      for (let index = 0; index < localItems.length; index++)
        expect(strategy({ ...args, index })).toEqual(stationary);
    },
  );

  it("accepts a project's empty pin target without a global Pins section", () => {
    const emptyPins = localItems.filter((item) => item.kind !== "thread" || item.key !== "pin");
    expect(
      resolveSidebarDropTarget(emptyPins, "b", sidebarMarkerId("pinned-header", "p")),
    ).toMatchObject({ section: "pinned", pinnedOrder: ["b"] });
    expect(
      resolveSidebarDropTarget(emptyPins, "b", sidebarProjectHeaderId("active", "p")),
    ).toMatchObject({ section: "pinned", pinnedOrder: ["b"] });
    expect(
      resolveSidebarDropTarget(emptyPins, "b", sidebarMarkerId("pinned-header", "q")),
    ).toBeNull();
  });

  it("can leave pins through the source project's active boundary", () => {
    expect(
      resolveSidebarDropTarget(localItems, "pin", sidebarMarkerId("pinned-divider", "p")),
    ).toMatchObject({
      section: "active",
      pinnedOrder: [],
      activeOrder: ["pin", "a", "b", "other"],
    });
  });

  it.each(["a", sidebarMarkerId("pinned-header", "p"), sidebarMarkerId("draft-block", "p")])(
    "reserves a nonoverlapping outlined slot over %s, including measured drafts",
    (over) => {
      const args = layout(localItems, "b", over, 1, 36);
      const draftIndex = localItems.findIndex(
        (item) => sidebarListItemId(item) === sidebarMarkerId("draft-block", "p"),
      );
      const draft = args.rects[draftIndex]!;
      const extra = 72 - draft.height;
      args.rects[draftIndex] = { ...draft, height: 72, bottom: draft.top + 72 };
      for (let index = draftIndex + 1; index < args.rects.length; index++) {
        const rect = args.rects[index]!;
        args.rects[index] = { ...rect, top: rect.top + extra, bottom: rect.bottom + extra };
      }
      const strategy = createSidebarSortingStrategy({
        items: localItems,
        includeActiveSlot: true,
        settledOrder: [],
        settledExpanded: false,
      });
      const activeTransform = strategy({ ...args, index: args.activeIndex })!;
      const slot = args.rects[args.activeIndex]!;
      const top = slot.top + activeTransform.y;
      for (let index = 0; index < localItems.length; index++) {
        if (index === args.activeIndex) continue;
        const transform = strategy({ ...args, index })!;
        if (transform.scaleY === 0) continue;
        const rect = args.rects[index]!;
        // Zero-height pin targets don't occupy visual space.
        const item = localItems[index]!;
        if (
          item.kind === "marker" &&
          (item.marker === "pinned-header" || item.marker === "pinned-divider")
        )
          continue;
        expect(
          rect.bottom + transform.y <= top || rect.top + transform.y >= top + slot.height,
        ).toBe(true);
      }
    },
  );

  it.each(["pin", sidebarProjectHeaderId("active", "p")])(
    "does not let invisible boundaries steal the bottom edge of %s",
    (target) => {
      const edgeItems = [pinnedHeader, marker("active-placeholder"), ...localItems];
      const args = layout(edgeItems, "b", target, 1, 36);
      const targetRect = args.rects[args.overIndex]!;
      const detector = createSidebarCollisionDetection(
        (id) => resolveSidebarDropTarget(edgeItems, "b", id) !== null,
        { items: edgeItems },
      );
      const collisionRect = args.rects[args.activeIndex]!;
      const collisions = detector({
        active: {
          id: "b",
          data: { current: {} },
          rect: { current: { initial: collisionRect, translated: collisionRect } },
        },
        collisionRect,
        droppableRects: new Map(
          edgeItems.map((item, index) => [sidebarListItemId(item), args.rects[index]!]),
        ),
        droppableContainers: edgeItems.map((item, index) => ({
          id: sidebarListItemId(item),
          key: sidebarListItemId(item),
          disabled: false,
          data: { current: {} },
          node: { current: null },
          rect: { current: args.rects[index]! },
        })),
        pointerCoordinates: { x: 100, y: targetRect.bottom - 2 },
      });
      expect(collisions[0]?.id).toBe(target);
      expect(resolveSidebarDropTarget(edgeItems, "b", String(collisions[0]?.id))?.section).toBe(
        "pinned",
      );
    },
  );

  it("keeps a scrolled shelf transition anchored to the list, never the fixed pin target", () => {
    const shelfItems = [
      pinnedHeader,
      marker("active-placeholder"),
      ...localItems,
      project("p", "settled", 0),
    ];
    const args = layout(shelfItems, "b", sidebarMarkerId("settled-header"), 1, 36);
    const strategy = createSidebarSortingStrategy({
      items: shelfItems,
      settledOrder: [],
      settledExpanded: true,
      includeActiveSlot: true,
    });
    const before = shelfItems.map((_, index) => strategy({ ...args, index }));
    const scrolled = args.rects.map((rect, index) =>
      index === 0
        ? { ...rect, top: 60, bottom: 92, height: 32 }
        : { ...rect, top: rect.top - 400, bottom: rect.bottom - 400 },
    );
    const after = shelfItems.map((_, index) => strategy({ ...args, rects: scrolled, index }));
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  it("targets the pointer's pin slot regardless of where the original row was picked up", () => {
    const args = layout(localItems, "b", "a", 1, 36);
    const pinRect = args.rects[0]!;
    const collisionRect = args.rects[args.activeIndex]!;
    const detector = createSidebarCollisionDetection(
      (id) => resolveSidebarDropTarget(localItems, "b", id) !== null,
      { items: localItems },
    );
    const collisions = detector({
      active: {
        id: "b",
        data: { current: {} },
        rect: { current: { initial: collisionRect, translated: collisionRect } },
      },
      collisionRect,
      droppableRects: new Map(
        localItems.map((item, index) => [sidebarListItemId(item), args.rects[index]!]),
      ),
      droppableContainers: localItems.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: { current: null },
        rect: { current: args.rects[index]! },
      })),
      pointerCoordinates: { x: 100, y: pinRect.top },
    });
    expect(collisions[0]?.id).toBe(sidebarProjectHeaderId("active", "p"));
  });
});
