/** Fork: captains, as McpHttpServer adds them to the MCP server. See FORK.md "Captains". */
import * as Layer from "effect/Layer";

import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as CaptainTool from "./captainTool.ts";
import * as CrewWorker from "./crewWorker.ts";

export const layer = (register: typeof toolkitRegistration) =>
  Layer.merge(CaptainTool.layer(register), CrewWorker.layer);
