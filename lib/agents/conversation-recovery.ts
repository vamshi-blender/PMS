import OpenAI from "openai";
import type { PmsScope } from "../../shared/pms-scope";
import { hasPendingConversationRun } from "./pending-runs";

/** Only this explicit pre-generation validation failure permits recovery. */
export function missingToolOutputCall(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const value = error as { status?: number; message?: string; param?: string };
  if (value.status !== 400 || typeof value.message !== "string" || (value.param && value.param !== "input")) return null;
  return value.message.match(/No tool output found for function call (call_[A-Za-z0-9_-]+)\.?/)?.[1] ?? null;
}

/**
 * Closes abandoned tool handoffs, never executing their functions. An absent
 * result does not prove a write failed: the browser may have completed it.
 */
export async function recoverMissingToolOutputs(
  conversationId: string, callId: string, scope: PmsScope, signal: AbortSignal,
): Promise<boolean> {
  if (hasPendingConversationRun(conversationId)) return false;
  const api = new OpenAI();
  const conversation = await api.conversations.retrieve(conversationId, { signal });
  const owner = (conversation.metadata ?? {}) as Record<string, unknown>;
  if (owner?.pms_environment !== scope.environment || owner?.pms_user !== scope.userId || owner?.pms_organization !== scope.organizationId) {
    throw new Error("Conversation recovery ownership mismatch.");
  }
  const calls = new Map<string, string>();
  const outputs = new Set<string>();
  let count = 0;
  // SDK pagination is necessary: the interrupted call need not be on page 1.
  for await (const item of api.conversations.items.list(conversationId, { order: "asc", limit: 100 }, { signal })) {
    if (++count > 5000) return false;
    if (item.type === "function_call") calls.set(item.call_id, item.name);
    if (item.type === "function_call_output") outputs.add(item.call_id);
  }
  if (!calls.has(callId) || outputs.has(callId)) return false;
  const missing = [...calls].filter(([id]) => !outputs.has(id));
  // One atomic item-create request; never partially repair a large history.
  if (missing.length > 20 || hasPendingConversationRun(conversationId)) return false;
  signal.throwIfAborted();
  await api.conversations.items.create(conversationId, {
    items: missing.map(([id, name]) => ({
      type: "function_call_output" as const,
      call_id: id,
      output: JSON.stringify({
        status: "interrupted", outcome: "unknown", tool: name,
        message: "The previous tool handoff ended without a recorded result. This recovery did not execute the tool. Do not assume success or failure. Do not repeat an earlier action automatically: verify its outcome in PMS first, and request the usual approval for any new write. Continue with the user's latest message.",
      }),
    })),
  }, { signal, maxRetries: 0 });
  console.warn("Recovered interrupted conversation tool results", { conversationId, callIds: missing.map(([id]) => id) });
  return true;
}
