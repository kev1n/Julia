import {
  PAGE_THEME_COLORS,
  type PageLook,
  type PageTheme,
} from "@t3tools/client-runtime/state/fork-pages";

const hexByte = (share: string | undefined, fallback: number) => {
  const value = share === undefined ? fallback : Number.parseFloat(share) || 0;
  return Math.round(Math.min(1, Math.max(0, value)) * 255)
    .toString(16)
    .padStart(2, "0");
};

/** Reads what the browser makes of a colour mixed in sRGB: `color(srgb 0.1 0.2 0.3 / 0.5)`. */
function hexOf(computed: string): string {
  const [red, green, blue, alpha] = computed
    .replace(/^color\(srgb|[/)]/g, " ")
    .trim()
    .split(/\s+/);
  const opacity = hexByte(alpha, 1);
  return `#${hexByte(red, 0)}${hexByte(green, 0)}${hexByte(blue, 0)}${opacity === "ff" ? "" : opacity}`;
}

/** The theme as it is drawn now. The variables hold mixes and other variables; a page gets hex. */
export function readPageLook(): PageLook {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const probe = document.createElement("span");
  probe.style.transition = "none";
  root.append(probe);
  const theme = {
    ...Object.fromEntries(
      PAGE_THEME_COLORS.map((name) => {
        probe.style.color = `color-mix(in srgb, var(--${name}), var(--${name}))`;
        return [name, hexOf(getComputedStyle(probe).color)];
      }),
    ),
    radius: styles.getPropertyValue("--radius").trim(),
    "font-sans": styles.getPropertyValue("--font-sans").trim(),
  } as PageTheme;
  probe.remove();
  return { appearance: root.classList.contains("dark") ? "dark" : "light", theme };
}

/** A theme is classes and variables on the root element, and style sheets in the head. */
export function onPageLookChange(listener: (look: PageLook) => void): () => void {
  let last = JSON.stringify(readPageLook());
  const check = () => {
    const look = readPageLook();
    const next = JSON.stringify(look);
    if (next === last) return;
    last = next;
    listener(look);
  };
  const root = new MutationObserver(check);
  root.observe(document.documentElement, { attributes: true });
  const head = new MutationObserver(check);
  head.observe(document.head, { childList: true, subtree: true, characterData: true });
  return () => {
    root.disconnect();
    head.disconnect();
  };
}
