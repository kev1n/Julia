/**
 * Fork: the services Auto's git steps use (`remoteTasks.ts`), captured when the fleet routes are
 * built so MCP tools and background loops reach them without their own requirements.
 */
import type * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import type * as HandoffGit from "../../peer/handoff/HandoffGit.ts";
import type * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import type * as WorkspaceFolders from "../../workspace/WorkspaceFolders.ts";

export interface GitServices {
  readonly handoffGit: HandoffGit.HandoffGit["Service"];
  readonly workspaceFolders: WorkspaceFolders.WorkspaceFolders["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly repositories: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"];
}

let captured: GitServices | null = null;

export const captureGitServices = (services: GitServices) => {
  captured = services;
};

export const gitServices = () => captured;

/** Whether this server can pack code for an Auto child and start one from a parent's code. */
export const carriesCode = () => captured !== null;
