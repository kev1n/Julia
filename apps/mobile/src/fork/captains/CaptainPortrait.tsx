/**
 * Fork: a captain's square portrait, the same bundled images the web uses
 * (apps/web/src/fork/captains/faces). Its name is always written beside it, so it has no label.
 */
import { captainFace, type CaptainFace } from "@t3tools/contracts/captain";
import { Image } from "expo-image";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

const FACE_IMAGE: Record<CaptainFace, number> = {
  "hard-hat": require("../../../../web/src/fork/captains/faces/hard-hat.webp"),
  headset: require("../../../../web/src/fork/captains/faces/headset.webp"),
  spyglass: require("../../../../web/src/fork/captains/faces/spyglass.webp"),
  gardener: require("../../../../web/src/fork/captains/faces/gardener.webp"),
  glasses: require("../../../../web/src/fork/captains/faces/glasses.webp"),
  captain: require("../../../../web/src/fork/captains/faces/captain.webp"),
};

export function CaptainPortrait(props: {
  readonly face: string;
  readonly size: number | "100%";
  readonly radius: number;
}) {
  return (
    <Image
      source={FACE_IMAGE[captainFace(props.face)]}
      contentFit="cover"
      accessible={false}
      style={{ width: props.size, aspectRatio: 1, borderRadius: props.radius }}
    />
  );
}

/** How many things wait on the user. `className` places it, with a rim in the surface's colour. */
export function AskCount(props: { readonly count: number; readonly className?: string }) {
  if (props.count === 0) return null;
  return (
    <View
      className={cn(
        "h-[22px] min-w-[22px] items-center justify-center rounded-full bg-primary px-1.5",
        props.className,
      )}
    >
      <Text className="font-t3-bold text-3xs tabular-nums text-primary-foreground">
        {props.count > 99 ? "99+" : props.count}
      </Text>
    </View>
  );
}

export function WorkingMark() {
  return (
    <AppActivityIndicator
      size="small"
      colorClassName="accent-primary"
      style={{ transform: [{ scale: 0.7 }] }}
    />
  );
}
