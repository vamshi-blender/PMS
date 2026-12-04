import { z } from "zod";

export const slashCommandSchema = z.object({
  command: z.string(),
  description: z.string(),
  parameter_hint: z.string(),
});

export type SlashCommand = z.infer<typeof slashCommandSchema>;

/** Recognize the command token only. The remaining text is for Donna to interpret. */
export function splitSlashCommand(message: string) {
  const match = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/i.exec(message);
  if (!match) return null;
  return { command: match[1].toLowerCase(), text: message.slice(match[0].length).trimStart() };
}
