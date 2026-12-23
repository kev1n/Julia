import { useNavigation } from "@react-navigation/native";
import type { ForkPage } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";

/** The names a machine's file may use; the web knows the same ones (PageIcon.tsx). */
const ICONS: Readonly<Record<string, AppSymbolName>> = {
  calendar: "calendar.badge.clock",
  chart: "chart.bar.xaxis",
  chat: "bubble.left",
  database: "internaldrive",
  file: "doc.text",
  list: "list.number",
  mail: "envelope",
  users: "person.2",
  wallet: "wallet.pass",
};

const ROW_CLASS = "min-h-[52px] flex-row items-center gap-3 rounded-[20px] px-3 active:opacity-70";

function RowContent(props: { readonly icon: AppSymbolName; readonly label: string }) {
  return (
    <>
      <SymbolView name={props.icon} size={22} tintColorClassName="accent-foreground" />
      <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-base text-foreground">
        {props.label}
      </Text>
    </>
  );
}

/** Fork: a row for each pinned page, and More with the others (FORK.md "Outside pages"). */
export function HomePages({ pages }: { readonly pages: ReadonlyArray<ForkPage> }) {
  const gt = useGT();
  const navigation = useNavigation();
  const open = (pageId: string) => navigation.navigate("OutsidePage", { pageId });
  const others = pages.filter((page) => !page.pinned);
  return (
    <>
      {pages
        .filter((page) => page.pinned)
        .map(({ id, icon, label }) => (
          <Pressable
            key={id}
            accessibilityRole="button"
            onPress={() => open(id)}
            className={ROW_CLASS}
          >
            <RowContent icon={ICONS[icon ?? ""] ?? "globe"} label={label} />
          </Pressable>
        ))}
      {others.length > 0 ? (
        <Menu
          actions={others.map(({ id, label }) => ({ id, title: label }))}
          onPressAction={({ nativeEvent }) => open(nativeEvent.event)}
        >
          <Pressable accessibilityRole="button" className={ROW_CLASS}>
            <RowContent icon="ellipsis" label={gt({ context: "more pages" })`More`} />
          </Pressable>
        </Menu>
      ) : null}
    </>
  );
}
