import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { WizardFooter, WizardPanel } from "../ui/wizard";
import {
  offersSignInEverywhere,
  ProviderAuthenticationSection,
} from "./ProviderAuthenticationSection";
import { ProviderSetupSection } from "./ProviderSetupSection";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

export function ProviderWizardAuthenticationStep({
  environmentId,
  environmentLabel,
  instanceId,
  description,
  onFinish,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly description?: string | undefined;
  readonly onFinish: () => void;
}) {
  const gt = useGT();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  const query = useEnvironmentQuery(
    serverEnvironment.providerAuthState({ environmentId, input: { instanceId } }),
    useMessages(),
  );
  const auth = query.data;
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const signedIn =
    provider?.auth.status === "authenticated" ||
    (provider?.auth.status === "unknown" && auth?.phase === "succeeded");
  const isDiscovering = !signedIn && !query.error && auth?.methods === undefined;
  const canAuthenticate = (auth?.methods?.length ?? 0) > 0;
  const { environments } = useEnvironments();
  const [everywhereOpen, setEverywhereOpen] = useState(false);
  // Signing in on this machine is only part of the job when other machines can
  // sign in too, so the footer leads there instead of closing the wizard.
  const offerEverywhere =
    provider !== undefined &&
    canAuthenticate &&
    !everywhereOpen &&
    offersSignInEverywhere(provider, environments.length);

  return (
    <>
      <WizardPanel className="min-h-72">
        {description ? <p className="mb-4 text-sm text-muted-foreground">{description}</p> : null}
        <SettingsGroup variant="plain">
          {provider?.setup?.canInstall ? (
            // Installs the provider's CLI first when it is missing, then signs in.
            <ProviderSetupSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={provider}
              enabled={provider.enabled}
              readOnly={false}
              onEnable={() => undefined}
              displayName={provider.displayName ?? provider.driver}
            />
          ) : provider && (canAuthenticate || signedIn) ? (
            <ProviderAuthenticationSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={{
                ...provider,
                setup: {
                  ...provider.setup,
                  canInstall: provider.setup?.canInstall ?? false,
                  canAuthenticate,
                },
              }}
              readOnly={false}
              everywhereOpen={everywhereOpen}
              onEverywhereOpenChange={setEverywhereOpen}
            />
          ) : (
            <SettingsRow
              title={gt`Account`}
              description={
                isDiscovering
                  ? gt`Discovering sign-in methods…`
                  : (query.error ??
                    auth?.message ??
                    gt`No in-app sign-in advertised. Follow the provider's docs to finish setup.`)
              }
              control={
                isDiscovering ? (
                  <Button disabled size="sm" variant="outline">
                    <T>Sign in</T>
                  </Button>
                ) : provider?.setup?.documentationUrl ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <a href={provider.setup.documentationUrl} target="_blank" rel="noreferrer" />
                    }
                  >
                    <T>Open docs</T>
                  </Button>
                ) : undefined
              }
            />
          )}
        </SettingsGroup>
      </WizardPanel>
      <WizardFooter>
        <Button
          size="sm"
          variant={offerEverywhere ? "ghost-muted" : signedIn || everywhereOpen ? "default" : "outline"}
          disabled={active}
          onClick={onFinish}
        >
          {signedIn || everywhereOpen ? gt`Done` : gt`Skip for now`}
        </Button>
        {offerEverywhere ? (
          <Button size="sm" disabled={active} onClick={() => setEverywhereOpen(true)}>
            <T>Sign in on every machine</T>
          </Button>
        ) : null}
      </WizardFooter>
    </>
  );
}
