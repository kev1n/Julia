import { useNavigation } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { T } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAtomValueWhileVisible } from "../../features/home/home-route-visibility";
import { AskCount } from "./CaptainPortrait";
import { captainsAtom, needsByCaptainAtom, needsYouAtom, NO_NEEDS } from "./captainsState";
import { CaptainRow, CaptainTile, type CaptainItemProps } from "./HomeCaptainItem";
import { HomePages } from "../pages/HomePages";
import { pagesAtom } from "../pages/pagesState";

const TILE_COUNT = 3;

/**
 * Fork: above the thread list, the way into Needs you and the captains, the first three as
 * portraits and the rest as rows (FORK.md "Captains"). Hidden while a search lists its matches.
 */
export function HomeCaptains(props: {
  /** Whether the list is on screen; it stops following the threads while a chat covers it. */
  readonly visible: boolean;
  readonly searching: boolean;
  readonly surface: "screen" | "drawer";
  readonly selectedThreadKey: string | null;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const navigation = useNavigation();
  const view = useAtomValueWhileVisible(captainsAtom, props.visible);
  const needs = useAtomValueWhileVisible(needsYouAtom, props.visible);
  const needsByCaptain = useAtomValueWhileVisible(needsByCaptainAtom, props.visible);
  const { pages } = useAtomValueWhileVisible(pagesAtom, props.visible);
  if (props.searching || (view.captains.length === 0 && needs.length === 0 && pages.length === 0)) {
    return null;
  }

  const { selectedThreadKey, onSelectThread } = props;
  const openCaptain =
    selectedThreadKey === null
      ? null
      : (view.captainByKey.get(selectedThreadKey) ??
        view.captainByCrewKey.get(selectedThreadKey) ??
        null);
  const itemProps = (entry: (typeof view.captains)[number]): CaptainItemProps => ({
    entry,
    needs: needsByCaptain.get(entry.key) ?? NO_NEEDS,
    selected: entry === openCaptain,
    rimClassName: props.surface === "drawer" ? "border-drawer" : "border-screen",
    onOpen: () => onSelectThread(entry.thread),
  });
  const tiles = view.captains.slice(0, TILE_COUNT);
  const rows = view.captains.slice(TILE_COUNT);
  return (
    <View className="px-2 pb-4">
      <Pressable
        accessibilityRole="button"
        onPress={() => navigation.navigate("NeedsYou")}
        className="min-h-[52px] flex-row items-center gap-3 rounded-[20px] px-3 active:opacity-70"
      >
        <SymbolView name="user.exclamation" size={22} tintColorClassName="accent-foreground" />
        <Text className="min-w-0 flex-1 font-t3-medium text-base text-foreground">
          <T>Needs you</T>
        </Text>
        <AskCount count={needs.length} />
      </Pressable>
      <HomePages pages={pages} />
      {tiles.length > 0 ? (
        <View className="flex-row pt-1">
          {tiles.map((entry) => (
            <CaptainTile key={entry.key} {...itemProps(entry)} />
          ))}
        </View>
      ) : null}
      {rows.length > 0 ? (
        <View className="pt-1">
          {rows.map((entry) => (
            <CaptainRow key={entry.key} {...itemProps(entry)} />
          ))}
        </View>
      ) : null}
    </View>
  );
}
