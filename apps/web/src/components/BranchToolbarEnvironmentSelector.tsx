import { ComposerSelectControl } from "./chat/ComposerControl";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { PlusIcon, ScaleIcon } from "lucide-react";
import { Fragment, memo, useState } from "react";
import { T, useGT } from "gt-react";

import {
  handleHighlightedPinKeyDown,
  isPinnedSectionBoundary,
  useSetEnvironmentPinned,
} from "../hooks/useEnvironmentPin";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { ADD_TO_MACHINE_LABEL_CLASS, type EnvironmentOption } from "./BranchToolbar.logic";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectPinButton } from "./ProjectPinButton";
import { MachineUsageLine } from "../fork/machines/MachineUsageLine";
import { useMoveThread } from "../fork/moveThread/useMoveThread";
import { useComposerMenuProps } from "./chat/composerEventScope";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectValue,
} from "./ui/select";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { textDirection } from "~/textDirection";

interface BranchToolbarEnvironmentSelectorProps {
  autoEnvironmentLabel?: string | undefined;
  /** Fork (Owner): why Auto chose this machine and account; the tooltip. */
  autoEnvironmentDetail?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  threadRef?: ScopedThreadRef | null;
  envLocked: boolean;
  environmentId: EnvironmentId;
  availableEnvironments: readonly EnvironmentOption[];
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  onAddToMachine?: (() => void) | undefined;
}

// Action values cannot collide with server-minted environment IDs.
const AUTO_VALUE = "action:auto";
const ADD_MACHINE_VALUE = "action:add-machine";
const environmentValue = (id: EnvironmentId) => `env:${id}`;

export const BranchToolbarEnvironmentSelector = memo(function BranchToolbarEnvironmentSelector({
  autoEnvironmentLabel,
  autoEnvironmentDetail,
  onAutoEnvironment,
  envLocked,
  threadRef,
  environmentId,
  availableEnvironments,
  onEnvironmentChange,
  onAddToMachine,
}: BranchToolbarEnvironmentSelectorProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const setEnvironmentPinned = useSetEnvironmentPinned();
  const composerFloatingLayerProps = useComposerMenuProps();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "composer.host");
  const pinShortcutLabel = shortcutLabelForCommand(keybindings, "thread.pin");
  const moveThread = useMoveThread(envLocked ? (threadRef ?? null) : null);
  const canMove = envLocked && moveThread.choices.length > 0;
  const options: readonly EnvironmentOption[] = canMove
    ? [
        {
          environmentId,
          projectId: null,
          isPrimary: false,
          label:
            availableEnvironments.find((env) => env.environmentId === environmentId)?.label ??
            gt`This machine`,
          machine:
            availableEnvironments.find((env) => env.environmentId === environmentId)?.machine ??
            ("server" as const),
        },
        ...moveThread.choices.map((choice) => ({
          environmentId: choice.environmentId,
          projectId: null,
          isPrimary: false,
          label: choice.label,
          machine: choice.machine,
        })),
      ]
    : availableEnvironments;
  const showAddToMachine = !envLocked && onAddToMachine !== undefined;
  const orderedEnvironments = useOrderWhileOpen(
    options,
    (env) => env.environmentId,
    open,
  );
  const activeEnvironment =
    availableEnvironments.find((env) => env.environmentId === environmentId) ?? null;

  const environmentItems = [
    ...(!envLocked && onAutoEnvironment
      ? [{ value: AUTO_VALUE, label: autoEnvironmentLabel ?? gt`Auto balance` }]
      : []),
    ...orderedEnvironments.map((env) => ({
      value: environmentValue(env.environmentId),
      label: `${env.label}${env.detail === "Project setup required" ? " · Set up project" : ""}`,
    })),
    ...(showAddToMachine ? [{ value: ADD_MACHINE_VALUE, label: gt`Add to another machine` }] : []),
  ];

  // Match the xs control's height and padding: the composer strip has no min-height,
  // and its glass seam assumes that height even when this label is the only control.
  if (
    !canMove &&
    (envLocked || (onEnvironmentChange === undefined && onAddToMachine === undefined))
  ) {
    const lockedRow = (
      <span
        className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 border border-transparent px-1.75 font-normal text-muted-foreground/70 text-sm sm:h-6 sm:text-xs"
        data-composer-context-control
      >
        <EnvironmentMachineIcon
          kind={activeEnvironment?.machine ?? "server"}
          className="size-3 shrink-0"
        />
        <ComposerContextLabel>
          <span dir={activeEnvironment ? textDirection(activeEnvironment.label) : undefined}>
            {activeEnvironment?.label ?? gt`Run on`}
          </span>
        </ComposerContextLabel>
      </span>
    );
    return (
      <SharedTooltipTrigger
        render={lockedRow}
        label={
          envLocked
            ? gt`Moving requires another connected machine with this project and provider.`
            : (activeEnvironment?.label ?? gt`Run on`)
        }
      />
    );
  }

  const triggerLabel = autoEnvironmentLabel ?? activeEnvironment?.label;
  return (
    <Select
      modal={false}
      open={open}
      onOpenChange={setOpen}
      value={!envLocked && autoEnvironmentLabel ? AUTO_VALUE : environmentValue(environmentId)}
      onValueChange={(value) => {
        if (value === ADD_MACHINE_VALUE) {
          onAddToMachine?.();
        } else if (value === AUTO_VALUE) {
          onAutoEnvironment?.();
        } else if (value?.startsWith("env:")) {
          const nextEnvironmentId = value.slice(4) as EnvironmentId;
          if (canMove) {
            const choice = moveThread.choices.find(
              (choice) => choice.environmentId === nextEnvironmentId,
            );
            if (choice) void moveThread.move(choice.menuId);
          } else {
            onEnvironmentChange?.(nextEnvironmentId);
          }
        }
      }}
      disabled={moveThread.isMoving}
      items={environmentItems}
    >
      <SharedTooltipTrigger
        render={
          <ComposerSelectControl
            size="xs"
            className="min-w-0 max-w-full"
            aria-label={gt`Run on`}
            data-composer-shortcut="composer.host"
            data-composer-context-control
          />
        }
        label={
          <>
            <span className="whitespace-pre-line">
              {canMove
                ? (moveThread.disabledReason ?? gt`Move this thread to another machine`)
                : (autoEnvironmentDetail ??
                  autoEnvironmentLabel ??
                  activeEnvironment?.label ??
                  gt`Run on`)}
            </span>
            {shortcutLabel ? ` · ${shortcutLabel}` : null}
          </>
        }
      >
        {!envLocked && autoEnvironmentLabel ? (
          <ScaleIcon className="size-3 shrink-0" aria-hidden="true" />
        ) : (
          <EnvironmentMachineIcon
            kind={activeEnvironment?.machine ?? "server"}
            className="size-3 shrink-0"
          />
        )}
        <ComposerContextLabel>
          <span dir={triggerLabel ? textDirection(triggerLabel) : undefined}>
            <SelectValue />
          </span>
        </ComposerContextLabel>
      </SharedTooltipTrigger>
      <SelectPopup
        alignItemWithTrigger={false}
        onKeyDown={(event) =>
          handleHighlightedPinKeyDown(
            event,
            keybindings,
            orderedEnvironments,
            (env) => env.environmentId,
            (env) => setEnvironmentPinned(env.environmentId, !env.pinned),
          )
        }
        {...composerFloatingLayerProps}
      >
        <SelectGroup>
          <SelectGroupLabel>
            {canMove ? gt`Move to another machine` : gt`Run on`}
          </SelectGroupLabel>
          {canMove && moveThread.disabledReason ? (
            <SelectGroupLabel>{moveThread.disabledReason}</SelectGroupLabel>
          ) : null}
          {!envLocked && onAutoEnvironment && (
            <SelectItem
              value={AUTO_VALUE}
              onClick={() => {
                if (autoEnvironmentLabel) onAutoEnvironment?.();
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <ScaleIcon className="size-3" aria-hidden="true" />
                {autoEnvironmentLabel ?? gt`Auto balance`}
              </span>
            </SelectItem>
          )}
          {orderedEnvironments.map((env, index) => {
            const showPinnedBreak = isPinnedSectionBoundary(
              orderedEnvironments,
              index,
              (candidate) => candidate.pinned === true,
            );
            return (
              <Fragment key={env.environmentId}>
                {showPinnedBreak ? <SelectSeparator /> : null}
                <SelectItem
                  value={environmentValue(env.environmentId)}
                  data-pin-item-id={env.environmentId}
                  disabled={
                    env.disabled === true ||
                    (canMove
                      ? moveThread.disabledReason !== null || env.environmentId === environmentId
                      : onEnvironmentChange === undefined && env.environmentId !== environmentId)
                  }
                >
                  <span className="flex w-full min-w-0 flex-col">
                    <span className="flex w-full min-w-0 items-center gap-1.5">
                      <EnvironmentMachineIcon kind={env.machine} className="size-3 shrink-0" />
                      <span className="min-w-0 flex-1 truncate" dir={textDirection(env.label)}>
                        {env.label}
                      </span>
                      <ProjectPinButton
                        name={env.label}
                        pinned={env.pinned === true}
                        shortcutLabel={pinShortcutLabel}
                        onToggle={() => setEnvironmentPinned(env.environmentId, !env.pinned)}
                      />
                    </span>
                    {env.detail ? (
                      <span className="block text-xs text-muted-foreground">{env.detail}</span>
                    ) : null}
                    {/* Fork (Owner): live CPU, memory and disk while the menu is open. */}
                    <MachineUsageLine environmentId={env.environmentId} />
                  </span>
                </SelectItem>
              </Fragment>
            );
          })}
          {showAddToMachine ? (
            <SelectItem value={ADD_MACHINE_VALUE}>
              <span className={ADD_TO_MACHINE_LABEL_CLASS}>
                <PlusIcon aria-hidden="true" className="size-3" />
                <T>Add to another machine</T>
              </span>
            </SelectItem>
          ) : null}
        </SelectGroup>
      </SelectPopup>
    </Select>
  );
});
