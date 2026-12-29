// ============================================================
// violet-chat — the core logic, free of Deno and network code so it can
// be tested with fakes (see handler_test.js). index.ts wires it up.
//
// Flow: CORS -> POST only -> verified Supabase user -> allowlist ->
// valid message -> server-only AWS settings -> rate limit -> Violet's
// existing API Gateway route (POST /chat) -> {"response": "..."}.
//
// The browser never sees Violet's AWS token, and nothing here logs
// tokens, JWTs or what anyone said.
// ============================================================

export const MAX_MESSAGE_CHARS = 4000;
export const MAX_REPLY_CHARS = 20000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_ORIGINS = ["https://hazel-maris.github.io"];

function list(value) {
  return String(value || "").split(",").map(s => s.trim()).filter(Boolean);
}

// deps:
//   env(name)              -> string | undefined
//   getUser(jwt)           -> Promise<{ id } | null>     (verified by Supabase Auth)
//   takeQuota(jwt)         -> Promise<"ok" | "too_fast" | "daily_limit" | string>
//   callViolet(url, token, message)
//                          -> Promise<{ status, contentType, text }>
//                             rejects with { name: "TimeoutError" } on timeout
//   log(object)            -> void   (metadata only)
//   now()                  -> number (ms)
//   requestId()            -> string
export function createHandler(deps) {
  return async function handle({ method, origin, authorization, bodyText }) {
    const started = deps.now();
    const id = deps.requestId();
    const allowedOrigins = list(deps.env("VIOLET_ALLOWED_ORIGINS"));
    const origins = allowedOrigins.length ? allowedOrigins : DEFAULT_ORIGINS;

    const headers = {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Vary": "Origin",
    };
    if (origin && origins.includes(origin)) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Access-Control-Allow-Headers"] = "authorization, x-client-info, apikey, content-type";
      headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
      headers["Access-Control-Max-Age"] = "600";
    }

    let user = null;
    function reply(status, body, outcome) {
      deps.log({ request_id: id, outcome, status, user: user ? "verified" : "none", ms: deps.now() - started });
      return { status, headers, body: body == null ? "" : JSON.stringify(body) };
    }
    const fail = (status, code, message) => reply(status, { error: code, message }, code);

    if (method === "OPTIONS") return reply(204, null, "preflight");
    if (method !== "POST") return fail(405, "method_not_allowed", "Use POST.");

    // 1. A real, signed-in Supabase user (verified by Supabase Auth).
    const match = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/.exec(authorization || "");
    if (!match) return fail(401, "not_signed_in", "Sign in to chat with Violet.");
    const jwt = match[1];
    try {
      user = await deps.getUser(jwt);
    } catch {
      user = null;
    }
    if (!user || !UUID.test(user.id || "")) {
      user = null;
      return fail(401, "not_signed_in", "Your session has ended. Sign in again to chat with Violet.");
    }

    // 2. Explicitly allowed to use this Violet. Fails closed.
    const allowed = list(deps.env("VIOLET_ALLOWED_USER_IDS")).map(s => s.toLowerCase());
    if (!allowed.includes(user.id.toLowerCase())) {
      return fail(403, "not_allowed", "This account can't chat with Violet.");
    }

    // 3. A valid message, and nothing else.
    let payload;
    try {
      payload = JSON.parse(bodyText || "");
    } catch {
      return fail(400, "invalid_request", "Send JSON like {\"message\": \"Hi\"}.");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
        Object.keys(payload).some(key => key !== "message") ||
        typeof payload.message !== "string") {
      return fail(400, "invalid_request", "Send JSON like {\"message\": \"Hi\"}.");
    }
    const message = payload.message.trim();
    if (!message) return fail(400, "empty_message", "Type a message first.");
    if (message.length > MAX_MESSAGE_CHARS) {
      return fail(413, "message_too_long", `Messages can be up to ${MAX_MESSAGE_CHARS} characters.`);
    }

    // 4. Server-only settings for Violet's AWS endpoint.
    const url = deps.env("VIOLET_CHAT_URL") || "";
    const token = deps.env("VIOLET_API_TOKEN") || "";
    let validUrl = false;
    try {
      const parsed = new URL(url);
      validUrl = parsed.protocol === "https:" && !parsed.username && !parsed.password;
    } catch {
      validUrl = false;
    }
    if (!validUrl || token.length < 16) {
      return fail(503, "not_configured", "Violet isn't connected yet.");
    }

    // 5. Rate limit (kept in the database, per user).
    let quota;
    try {
      quota = await deps.takeQuota(jwt);
    } catch {
      quota = "error";
    }
    if (quota === "too_fast") return fail(429, "too_fast", "One moment: Violet is still catching up.");
    if (quota === "daily_limit") return fail(429, "daily_limit", "That's today's chat limit. Violet will be back tomorrow.");
    if (quota !== "ok") return fail(503, "unavailable", "Violet is unavailable right now. Please try again.");

    // 6. Violet's existing API. No retries, so nothing is sent twice.
    let upstream;
    try {
      upstream = await deps.callViolet(url, token, message);
    } catch (error) {
      if (error && error.name === "TimeoutError") {
        return fail(504, "timeout", "Violet took too long to answer. Please try again.");
      }
      return fail(502, "upstream_unreachable", "Couldn't reach Violet. Please try again.");
    }

    if (upstream.status === 401 || upstream.status === 403) {
      return fail(502, "upstream_auth", "Violet's connection needs attention.");
    }
    if (upstream.status === 429) {
      return fail(429, "upstream_busy", "Violet is busy right now. Please try again in a minute.");
    }
    if (upstream.status !== 200) {
      return fail(502, "upstream_error", "Violet ran into a problem. Please try again.");
    }
    if (!/^application\/json\b/i.test(upstream.contentType || "")) {
      return fail(502, "upstream_invalid", "Violet sent an answer the Hub couldn't read.");
    }

    let data;
    try {
      data = JSON.parse(upstream.text);
    } catch {
      return fail(502, "upstream_invalid", "Violet sent an answer the Hub couldn't read.");
    }
    const text = data && typeof data === "object" && typeof data.response === "string"
      ? data.response.trim()
      : "";
    if (!text) return fail(502, "upstream_invalid", "Violet sent an answer the Hub couldn't read.");

    return reply(200, { response: text.slice(0, MAX_REPLY_CHARS) }, "ok");
  };
}
