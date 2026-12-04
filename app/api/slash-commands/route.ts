import { requireCaller } from "@/lib/http/auth";
import { corsHeaders, getAllowedOrigin } from "@/lib/http/cors";
import { loadSkillCatalog, skillDatabase } from "@/lib/skills/store";

export const runtime = "nodejs";

export function OPTIONS(request: Request) {
  const origin = getAllowedOrigin(request);
  if (origin === null) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
}

export async function GET(request: Request) {
  const origin = getAllowedOrigin(request);
  if (origin === null) return new Response(null, { status: 403 });
  const caller = await requireCaller(request, origin);
  if (caller instanceof Response) return caller;
  const headers = { ...corsHeaders(origin), "Cache-Control": "no-store" };
  if (caller.kind !== "pms") return Response.json({ commands: [] }, { headers });

  try {
    const [commands, skills] = await Promise.all([
      skillDatabase().from("slash_commands").select("command,description,parameter_hint,skill_key")
        .eq("environment", caller.environment).eq("enabled", true).order("sort_order").order("command"),
      loadSkillCatalog(caller),
    ]);
    if (commands.error) throw commands.error;
    const approved = new Set(skills.map(skill => skill.skill));
    return Response.json({ commands: commands.data.filter(row => approved.has(row.skill_key))
      .map(({ command, description, parameter_hint }) => ({ command, description, parameter_hint })) }, { headers });
  } catch {
    return Response.json({ error: "Could not load commands." }, { status: 503, headers });
  }
}
