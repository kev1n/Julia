import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  CAPTAIN_FACES,
  captainFace,
  type Captain,
  type CaptainFace,
} from "@t3tools/contracts/captain";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { DialogWindow } from "../../components/DialogWindow";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useShownThreadRouteTarget } from "../../hooks/useShownThreadRouteTarget";
import { cn } from "../../lib/utils";
import { readThreadShell, useProjects } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  nextCaptainPosition,
  saveCaptain,
  useCaptainDialog,
  type CaptainDialogRequest,
} from "./captainActions";
import { CaptainPortrait } from "./CaptainPortrait";
import { createCaptain } from "./newCaptain";

const FACE_LABEL: Record<CaptainFace, string | Msg> = {
  "hard-hat": msg("Hard hat"),
  headset: msg("Headset"),
  spyglass: msg("Spyglass"),
  gardener: msg("Gardener"),
  glasses: msg("Glasses"),
  captain: msg("Captain's cap"),
};

export function CaptainDialogHost() {
  const request = useCaptainDialog((state) => state.request);
  if (!request) return null;
  const close = () => useCaptainDialog.setState({ request: null });
  return (
    <DialogWindow onWindowClosed={close}>
      <CaptainDialog request={request} close={close} />
    </DialogWindow>
  );
}

function Field(props: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      {props.children}
    </div>
  );
}

function FacePicker(props: { face: CaptainFace; onChange: (face: CaptainFace) => void }) {
  const gt = useGT();
  const m = useMessages();
  const name = useId();
  return (
    <div role="radiogroup" aria-label={gt`Portrait`} className="grid grid-cols-6 gap-2">
      {CAPTAIN_FACES.map((face) => (
        <label
          key={face}
          className="relative block cursor-pointer rounded-md has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring"
        >
          <input
            type="radio"
            name={name}
            className="sr-only"
            aria-label={m(FACE_LABEL[face])}
            checked={props.face === face}
            onChange={() => props.onChange(face)}
          />
          <CaptainPortrait
            face={face}
            className={cn(
              "w-full rounded-md",
              props.face === face && "outline-3 -outline-offset-3 outline-primary",
            )}
          />
        </label>
      ))}
    </div>
  );
}

const projectKeyOf = (project: EnvironmentProject) => `${project.environmentId}:${project.id}`;

function useProjectChoices() {
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const target = useShownThreadRouteTarget().shownTarget;
  const openThread = target?.kind === "server" ? readThreadShell(target.threadRef) : null;
  const machine = new Map(environments.map((entry) => [entry.environmentId, entry.label]));
  const choices = projects.map((project) => ({
    project,
    label:
      environments.length > 1
        ? `${project.title} (${machine.get(project.environmentId) ?? project.environmentId})`
        : project.title,
  }));
  const current = projects.find(
    (project) =>
      project.environmentId === openThread?.environmentId && project.id === openThread.projectId,
  );
  return { choices, initial: current ?? projects[0] ?? null };
}

function CaptainDialog({ request, close }: { request: CaptainDialogRequest; close: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const id = useId();
  const thread = request.thread ? readThreadShell(request.thread) : null;
  const existing = thread?.captain ?? null;
  const { choices, initial } = useProjectChoices();
  const [projectKey, setProjectKey] = useState(initial ? projectKeyOf(initial) : null);
  const [name, setName] = useState(existing?.name ?? thread?.title ?? "");
  const [role, setRole] = useState(existing?.role ?? "");
  const [face, setFace] = useState(captainFace(existing?.face ?? CAPTAIN_FACES[0]));
  const [home, setHome] = useState(existing?.home ?? "");
  const [busy, setBusy] = useState(false);
  const project = choices.find((choice) => projectKeyOf(choice.project) === projectKey)?.project;
  const ready =
    name.trim() !== "" && role.trim() !== "" && (request.thread !== null || project !== undefined);

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const captain: Captain = {
      name: name.trim(),
      role: role.trim(),
      face,
      ...(home.trim() ? { home: home.trim() } : {}),
      position: existing?.position ?? nextCaptainPosition(),
    };
    if (request.thread) {
      if (await saveCaptain(request.thread, captain)) return close();
    } else if (project) {
      const ref = await createCaptain(project, captain);
      if (ref) {
        close();
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
        return;
      }
    }
    setBusy(false);
  };

  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : close())}>
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {existing ? gt`Edit captain` : thread ? gt`Make a captain` : gt`New captain`}
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <FacePicker face={face} onChange={setFace} />
              <Field id={`${id}-name`} label={gt({ context: "a captain's name" })`Name`}>
                <Input
                  id={`${id}-name`}
                  autoFocus
                  dir="auto"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field id={`${id}-role`} label={gt`Looks after`}>
                <Input
                  id={`${id}-role`}
                  dir="auto"
                  placeholder={gt`Uptime, deploys and incidents`}
                  value={role}
                  onChange={(event) => setRole(event.target.value)}
                />
              </Field>
              {request.thread === null ? (
                <Field id={`${id}-project`} label={gt`Project`}>
                  <Select
                    value={projectKey}
                    onValueChange={setProjectKey}
                    items={choices.map((choice) => ({
                      value: projectKeyOf(choice.project),
                      label: choice.label,
                    }))}
                  >
                    <SelectTrigger id={`${id}-project`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {choices.map((choice) => (
                        <SelectItem
                          key={projectKeyOf(choice.project)}
                          value={projectKeyOf(choice.project)}
                        >
                          {choice.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </Field>
              ) : null}
              <Field id={`${id}-home`} label={gt`Folder with its rules (optional)`}>
                <Input
                  id={`${id}-home`}
                  font="mono"
                  placeholder="/home/me/captains/ops"
                  value={home}
                  onChange={(event) => setHome(event.target.value)}
                />
              </Field>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!ready || busy}>
              {existing ? gt`Save` : gt`Make captain`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
