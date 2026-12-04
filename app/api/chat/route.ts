import { z } from "zod";
import OpenAI from "openai";
import { corsHeaders, getAllowedOrigin } from "@/lib/http/cors";
import { callerOwnsScope, requireCaller, scopeForbidden } from "@/lib/http/auth";
import { streamDonnaRun } from "@/lib/agents/stream-run";
import { pmsScopeSchema } from "@/shared/pms-scope";
import { pmsUserProfileSchema } from "@/shared/pms-user-profile";
import { splitSlashCommand } from "@/shared/slash-commands";
import { readSkill, skillDatabase, type Skill } from "@/lib/skills/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const chatRequestSchema = z
  .object({
    message: z.string().trim().min(1).max(20_000),
    conversationId: z.string().min(1).max(200).optional(),
    scope: pmsScopeSchema,
    userProfile: pmsUserProfileSchema.nullable().optional(),
  })
  .strict();

function unavailableReason(): string | null {
  if (!process.env.OPENAI_API_KEY) return "OPENAI_API_KEY is not configured.";
  // SECURITY: the ENABLE_PRODUCTION_CHAT production kill-switch was removed
  // here (dev-phase decision; see this commit). Restore it together with
  // authentication and rate limiting before locking production down again.
  return null;
}

export function OPTIONS(request: Request) {
  const origin = getAllowedOrigin(request);
  if (origin === null) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
}

export async function POST(request: Request) {
  const origin = getAllowedOrigin(request);
  if (origin === null) {
    return Response.json({ error: "Origin is not allowed." }, { status: 403 });
  }

  const caller = await requireCaller(request, origin);
  if (caller instanceof Response) return caller;

  const unavailable = unavailableReason();
  if (unavailable) {
    return Response.json(
      { error: unavailable },
      { status: 503, headers: corsHeaders(origin) },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Request body must be valid JSON." },
      { status: 400, headers: corsHeaders(origin) },
    );
  }

  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "A non-empty message is required." },
      { status: 400, headers: corsHeaders(origin) },
    );
  }

  let conversationId = parsed.data.conversationId;
  const scope = parsed.data.scope;
  if (!callerOwnsScope(caller, scope)) return scopeForbidden(origin);
  const command = splitSlashCommand(parsed.data.message);
  let skill: Skill | undefined;
  if (command) {
    try {
      const { data, error } = await skillDatabase().from("slash_commands").select("skill_key")
        .eq("environment", scope.environment).eq("command", command.command).eq("enabled", true)
        .abortSignal(request.signal).maybeSingle();
      if (error) throw error;
      skill = (data && await readSkill(scope, data.skill_key)) || undefined;
      if (!skill) return Response.json({ error: `/${command.command} is unavailable in this environment.` }, { status: 404, headers: corsHeaders(origin) });
    } catch {
      return Response.json({ error: "Could not load the slash command. Please try again." }, { status: 503, headers: corsHeaders(origin) });
    }
  }
  const metadata = { pms_environment: scope.environment, pms_user: scope.userId, pms_organization: scope.organizationId };
  if (conversationId) {
    try {
      const openai = new OpenAI();
      const conversation = await openai.conversations.retrieve(conversationId, { signal: request.signal });
      const stored = (conversation.metadata ?? {}) as Record<string, unknown>;
      if (!stored.pms_environment && scope.environment === "staging") {
        // Pre-environment conversations were staging-only. Adopt once.
        await openai.conversations.update(conversationId, { metadata }, { signal: request.signal });
      } else if (Object.entries(metadata).some(([key, value]) => stored[key] !== value)) {
        return Response.json({ error: "This conversation belongs to another PMS environment or user. Start a new chat." }, { status: 409, headers: corsHeaders(origin) });
      }
    } catch {
      return Response.json({ error: "Could not verify the conversation. Please try again." }, { status: 502, headers: corsHeaders(origin) });
    }
  }
  if (!conversationId) {
    try {
      const openai = new OpenAI();
      const conversation = await openai.conversations.create(
        { metadata },
        { signal: request.signal },
      );
      conversationId = conversation.id;
    } catch (error) {
      console.error("Failed to create an OpenAI conversation", error);
      return Response.json(
        { error: "Donna could not start a conversation. Please try again." },
        { status: 502, headers: corsHeaders(origin) },
      );
    }
  }

  const stream = streamDonnaRun({
    input: command && skill ? command.text || `Use /${command.command}.` : parsed.data.message,
    conversationId,
    signal: request.signal,
    // Profile is a display-context snapshot, never authorization evidence.
    context: {
      clientToolResults: {}, scope, userProfile: parsed.data.userProfile ?? undefined,
      ...(command && skill ? { selectedSlashCommand: command.command, loadedSkills: [skill] } : {}),
    },
  });

  return new Response(stream, {
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Content-Type-Options": "nosniff",
      "X-Accel-Buffering": "no",
    },
  });
}
