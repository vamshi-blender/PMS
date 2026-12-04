import { z } from "zod";
import { slashCommandSchema } from "../../../shared/slash-commands";
import type { PmsEnvironment } from "./pmsEnvironment";
import { getBackendUrl } from "./backend";
import { currentBackendAuthHeaders } from "./backendAuth";

const catalogSchema = z.object({ commands: z.array(slashCommandSchema) });

export async function fetchSlashCommands(environment: PmsEnvironment, signal: AbortSignal) {
  const [backend, headers] = await Promise.all([getBackendUrl(), currentBackendAuthHeaders(environment)]);
  const response = await fetch(`${backend}/api/slash-commands`, { headers, signal });
  if (response.status === 404) throw new Error("Slash commands need a newer Donna backend. Check the Backend URL.");
  if (response.status === 401) throw new Error("Sign in to PMS to load commands.");
  if (response.status === 503) throw new Error("Donna can’t reach the command catalog. Check the backend’s connection and try again.");
  if (!response.ok) throw new Error("Could not load commands. Try again.");
  return catalogSchema.parse(await response.json()).commands;
}
