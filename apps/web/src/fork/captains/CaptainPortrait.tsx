import { captainFace, type CaptainFace } from "@t3tools/contracts/captain";

import { cn } from "../../lib/utils";
import { ACCENT_FILL } from "./accent";
import captainUrl from "./faces/captain.webp";
import gardenerUrl from "./faces/gardener.webp";
import glassesUrl from "./faces/glasses.webp";
import hardHatUrl from "./faces/hard-hat.webp";
import headsetUrl from "./faces/headset.webp";
import spyglassUrl from "./faces/spyglass.webp";

const FACE_URL: Record<CaptainFace, string> = {
  "hard-hat": hardHatUrl,
  headset: headsetUrl,
  spyglass: spyglassUrl,
  gardener: gardenerUrl,
  glasses: glassesUrl,
  captain: captainUrl,
};

/** Fork: a captain's square portrait. Its name is always written beside it, so it has no label. */
export function CaptainPortrait({ face, className }: { face: string; className?: string }) {
  return (
    <img
      src={FACE_URL[captainFace(face)]}
      alt=""
      draggable={false}
      className={cn("aspect-square shrink-0 rounded-sm object-cover select-none", className)}
    />
  );
}

/** How many things wait on the user, on a portrait's corner. */
export function AskCount({ count, className }: { count: number; className?: string }) {
  if (count === 0) return null;
  return (
    <span
      className={cn(
        "flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-3xs leading-none font-semibold tabular-nums",
        ACCENT_FILL,
        className,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
