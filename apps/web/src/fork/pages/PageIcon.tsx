import {
  AppWindowIcon,
  BanknoteIcon,
  type LucideIcon,
  MailIcon,
  StoreIcon,
  UsersIcon,
  WalletIcon,
} from "lucide-react";

const ICONS: Readonly<Record<string, LucideIcon>> = {
  banknotes: BanknoteIcon,
  mail: MailIcon,
  shop: StoreIcon,
  users: UsersIcon,
  wallet: WalletIcon,
};

/** The icon a machine's file names for a page. The phone knows the same names (HomePages.tsx). */
export function PageIcon(props: {
  readonly name?: string | undefined;
  readonly className?: string;
}) {
  const Icon = (props.name !== undefined && ICONS[props.name]) || AppWindowIcon;
  return <Icon className={props.className} />;
}
