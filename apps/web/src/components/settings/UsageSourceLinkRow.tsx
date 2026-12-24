/**
 * Fork: links a provider instance to a usage limit source (a CLIProxyAPI hub) on the same server,
 * so its usage is that of the hub's accounts instead of this machine's login. A matching base URL
 * only offers the link; nothing is linked until the user picks it.
 */
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import type { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { T, Var, useGT } from "gt-react";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { suggestedUsageLimitSource } from "./UsageSourceLink.logic";

const NOT_LINKED = "";

export function UsageSourceLinkRow({
  instanceId,
  instance,
  sources,
  readOnly,
  onUpdate,
}: {
  readonly instanceId: string;
  readonly instance: ProviderInstanceConfig;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => void;
}) {
  const gt = useGT();
  const linked = instance.usageLimitSourceId;
  const labelOf = (id: string) => {
    const source = sources[id as UsageLimitSourceId];
    return source ? source.label?.trim() || source.url : gt`${{ id }} (removed)`;
  };
  const suggestion = linked ? null : suggestedUsageLimitSource(instance, sources);
  const link = (id: string | null) => {
    const { usageLimitSourceId: _omit, ...rest } = instance;
    onUpdate(id ? { ...rest, usageLimitSourceId: id as UsageLimitSourceId } : rest);
  };
  const ids = Object.keys(sources);
  if (linked && !ids.includes(linked)) ids.push(linked);
  return (
    <SettingsRow
      title={gt`Usage from hub`}
      description={
        suggestion
          ? gt`Requests go to ${{ hub: labelOf(suggestion) }}. Link it so T3 Code knows when the hub's accounts are used up.`
          : gt`A linked instance is out of usage when its hub's accounts are, whatever this machine's login has left.`
      }
      control={
        <div className="flex items-center gap-2">
          {suggestion && !readOnly ? (
            <Button size="xs" variant="outline" onClick={() => link(suggestion)}>
              <T>
                Link <Var>{labelOf(suggestion)}</Var>
              </T>
            </Button>
          ) : null}
          <Select
            value={linked ?? NOT_LINKED}
            disabled={readOnly}
            onValueChange={(value) => {
              if (value === null) return;
              link(value === NOT_LINKED ? null : value);
            }}
          >
            <SelectTrigger
              aria-label={gt`Usage hub for ${{ instanceId }}`}
              className="w-44"
              size="sm"
            >
              <SelectValue>{linked ? labelOf(linked) : gt`Not linked`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={NOT_LINKED}>{gt`Not linked`}</SelectItem>
              {ids.map((id) => (
                <SelectItem key={id} value={id}>
                  {labelOf(id)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}
