import { useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { Portrait } from "./Texts";

const DOTS = [0, 1, 2];
const STEP_MS = 400;

/** Fork: the captain is at it, as a chat shows that someone types. */
export function Typing(props: { readonly face: string; readonly color: string }) {
  const gt = useGT();
  const [step, setStep] = useState(0);
  const active = useAppActive();
  const focused = useIsFocused();
  const moves = !useReduceMotionEnabled() && active && focused;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- steps the dots on a timer while they can be seen; a running animation would redraw every frame
  useEffect(() => {
    if (!moves) return;
    const timer = setInterval(() => setStep((dot) => (dot + 1) % DOTS.length), STEP_MS);
    return () => clearInterval(timer);
  }, [moves]);
  return (
    <View
      accessible
      accessibilityLabel={gt`Working`}
      accessibilityLiveRegion="polite"
      className="mb-3 flex-row items-end gap-2 px-1"
    >
      <Portrait face={props.face} />
      <View
        className="h-9 flex-row items-center gap-1 rounded-[20px] px-3.5"
        style={{ backgroundColor: props.color }}
      >
        {DOTS.map((dot) => (
          <View
            key={dot}
            className={cn(
              "size-1.5 rounded-full bg-foreground-muted",
              moves && dot !== step && "opacity-40",
            )}
          />
        ))}
      </View>
    </View>
  );
}
