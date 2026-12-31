import { threadOrderSwitchLabel } from "@t3tools/client-runtime/state/thread-triage-order";
import { ClockArrowDownIcon, LayersIcon } from "lucide-react";

import { SidebarHeaderIconButton } from "../../components/sidebar/SidebarThreadHeader";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";

/** Fork: switches the open threads between stage groups and one list by the user's last message. */
export function SidebarOrderToggle() {
  const byLastMessage = useClientSettings((settings) => settings.sidebarSortByLastMessage);
  return (
    <SidebarHeaderIconButton
      label={threadOrderSwitchLabel(byLastMessage)}
      onClick={() => updateClientSettings({ sidebarSortByLastMessage: !byLastMessage })}
    >
      {byLastMessage ? <LayersIcon /> : <ClockArrowDownIcon />}
    </SidebarHeaderIconButton>
  );
}
