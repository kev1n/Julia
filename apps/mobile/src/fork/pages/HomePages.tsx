import { useNavigation } from "@react-navigation/native";
import type { ForkPage } from "@t3tools/contracts/forkPages";
import { Pressable } from "react-native";

import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";

/** The names a machine's file may use; the web knows the same ones (PageIcon.tsx). */
const ICONS: Readonly<Record<string, AppSymbolName>> = {
  banknotes: "banknote",
  mail: "envelope",
  shop: "storefront",
  users: "person.2",
  wallet: "wallet.bifold",
};

/** Fork: a row for each of the user's own web apps (FORK.md "Outside pages"). */
export function HomePages({ pages }: { readonly pages: ReadonlyArray<ForkPage> }) {
  const navigation = useNavigation();
  return pages.map(({ id, icon, label }) => (
    <Pressable
      key={id}
      accessibilityRole="button"
      onPress={() => navigation.navigate("OutsidePage", { pageId: id })}
      className="min-h-[52px] flex-row items-center gap-3 rounded-[20px] px-3 active:opacity-70"
    >
      <SymbolView
        name={ICONS[icon ?? ""] ?? "globe"}
        size={22}
        tintColorClassName="accent-foreground"
      />
      <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-base text-foreground">
        {label}
      </Text>
    </Pressable>
  ));
}
