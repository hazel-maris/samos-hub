// violet-chat — authenticated bridge from the SamOS Hub chat page to
// Violet's existing AWS API (API Gateway "violet-api", POST /chat).
// The logic lives in handler.js; this file connects it to Deno, Supabase
// Auth, the rate limit and the network.
//
// Server-only secrets (Supabase dashboard > Edge Functions > Secrets):
//   VIOLET_CHAT_URL          https://<api-id>.execute-api.us-east-2.amazonaws.com/chat
//   VIOLET_API_TOKEN         the bearer token Violet's authorizer expects
//   VIOLET_ALLOWED_USER_IDS  comma-separated Supabase user ids allowed to chat
//   VIOLET_DEMO_CHAT_URL     Violet Demo's endpoint (demo account only)
//   VIOLET_DEMO_API_TOKEN    the bearer token Violet Demo expects
//   VIOLET_ALLOWED_ORIGINS   optional; defaults to https://hazel-maris.github.io

import { createClient } from "npm:@supabase/supabase-js@2";
import { createHandler, MAX_MESSAGE_CHARS } from "./handler.js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_UPSTREAM_BYTES = 256 * 1024;
const UPSTREAM_TIMEOUT_MS = 25_000;

function clientFor(jwt: string) {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function readLimited(body: ReadableStream<Uint8Array> | null, limit: number): Promise<string | null> {
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

const handle = createHandler({
  env: (name: string) => Deno.env.get(name),

  async getUser(jwt: string) {
    const { data, error } = await clientFor(jwt).auth.getUser(jwt);
    if (error || !data?.user) return null;
    return { id: data.user.id, demo: data.user.app_metadata?.demo === true };
  },

  async takeQuota(jwt: string) {
    const { data, error } = await clientFor(jwt).rpc("violet_take_quota");
    if (error) throw new Error("quota check failed");
    return data;
  },

  // Only this function can write demo transcripts; the API can't read them.
  async saveDemoTurn({ userId, sessionId, message, reply }: { userId: string; sessionId: string; message: string; reply: string }) {
    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await admin.from("violet_demo_messages").insert([
      { user_id: userId, session_id: sessionId, role: "user", content: message },
      { user_id: userId, session_id: sessionId, role: "assistant", content: reply },
    ]);
    if (error) throw new Error("save failed");
  },

  async callViolet(url: string, token: string, body: Record<string, unknown>) {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const text = await readLimited(response.body, MAX_UPSTREAM_BYTES);
    return {
      status: text === null ? 502 : response.status,
      contentType: response.headers.get("content-type") ?? "",
      text: text ?? "",
    };
  },

  log: (entry: Record<string, unknown>) => console.log(JSON.stringify(entry)),
  now: () => Date.now(),
  requestId: () => crypto.randomUUID(),
});

Deno.serve(async (req) => {
  const bodyText = req.method === "POST" ? await readLimited(req.body, MAX_BODY_BYTES) : "";
  const result = await handle({
    method: req.method,
    origin: req.headers.get("origin") ?? "",
    authorization: req.headers.get("authorization") ?? "",
    bodyText: bodyText === null ? "{\"message\": " + JSON.stringify("x".repeat(MAX_MESSAGE_CHARS + 1)) + "}" : bodyText,
  });
  return new Response(result.status === 204 ? null : result.body, {
    status: result.status,
    headers: result.headers,
  });
});
