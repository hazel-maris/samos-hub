// Tests for violet-chat's handler with a fake Supabase and a fake Violet.
// No network, no secrets. Run with macOS's built-in JavaScriptCore:
//   /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc -m supabase/functions/violet-chat/handler_test.js
// (Deno and Node also work.)

if (typeof URL === "undefined") {
  // Minimal stand-in for JavaScriptCore's shell, which has no URL class.
  globalThis.URL = class {
    constructor(value) {
      const m = /^([a-z][a-z0-9+.-]*:)\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^/?#]+)/i.exec(String(value));
      if (!m) throw new TypeError("Invalid URL");
      this.protocol = m[1].toLowerCase();
      this.username = m[2] || "";
      this.password = m[3] || "";
    }
  };
}
const print_ = typeof print === "function" ? print : console.log;

import { createHandler, MAX_MESSAGE_CHARS } from "./handler.js";

const RY = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-8888-4777-8666-555555555555";
const JWT = { [RY]: "aaa.bbb.ry", [OTHER]: "aaa.bbb.other" };
const GOOD_ENV = {
  VIOLET_CHAT_URL: "https://abc123.execute-api.us-east-2.amazonaws.com/chat",
  VIOLET_API_TOKEN: "test-token-not-real-0123456789",
  VIOLET_ALLOWED_USER_IDS: RY,
};

function setup({ env = GOOD_ENV, quota = "ok", violet, getUserThrows = false } = {}) {
  const calls = { violet: [], quota: 0, logs: [] };
  const handle = createHandler({
    env: name => env[name],
    async getUser(jwt) {
      if (getUserThrows) throw new Error("auth down");
      const id = Object.keys(JWT).find(key => JWT[key] === jwt);
      return id ? { id } : null;
    },
    async takeQuota() { calls.quota++; return typeof quota === "function" ? quota() : quota; },
    async callViolet(url, token, message) {
      calls.violet.push({ url, token, message });
      if (violet) return violet(message);
      return { status: 200, contentType: "application/json", text: JSON.stringify({ response: "Hey! " + message }) };
    },
    log: entry => calls.logs.push(entry),
    now: () => 0,
    requestId: () => "req-1",
  });
  return { handle, calls };
}

const post = (user, body, extra = {}) => ({
  method: "POST",
  origin: "https://hazel-maris.github.io",
  authorization: user ? `Bearer ${JWT[user] || user}` : "",
  bodyText: typeof body === "string" ? body : JSON.stringify(body),
  ...extra,
});

let passed = 0, failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    print_("  ok   " + name);
  } catch (error) {
    failed++;
    print_("  FAIL " + name + ": " + (error && error.message));
  }
}
function eq(actual, expected, label = "") {
  if (actual !== expected) throw new Error(`${label} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
const body = result => JSON.parse(result.body);

await test("allowed user, valid message: Violet's real reply comes back", async () => {
  const { handle, calls } = setup();
  const result = await handle(post(RY, { message: "  Hello, Violet!  " }));
  eq(result.status, 200);
  eq(body(result).response, "Hey! Hello, Violet!");
  eq(calls.violet.length, 1);
  eq(calls.violet[0].message, "Hello, Violet!", "trimmed message");
  eq(calls.violet[0].token, GOOD_ENV.VIOLET_API_TOKEN, "server token");
  eq(result.headers["Cache-Control"], "no-store");
});

await test("signed out: rejected, no AWS call", async () => {
  const { handle, calls } = setup();
  eq((await handle(post(null, { message: "hi" }))).status, 401);
  eq(calls.violet.length, 0);
});

await test("expired or fake session: rejected, no AWS call", async () => {
  const { handle, calls } = setup();
  eq((await handle(post("aaa.bbb.expired", { message: "hi" }))).status, 401);
  eq((await handle(post(null, { message: "hi" }, { authorization: "Bearer not-a-jwt" }))).status, 401);
  eq(calls.violet.length, 0);
});

await test("Supabase Auth unavailable: rejected, no AWS call", async () => {
  const { handle, calls } = setup({ getUserThrows: true });
  eq((await handle(post(RY, { message: "hi" }))).status, 401);
  eq(calls.violet.length, 0);
});

await test("signed-in user who isn't on the allowlist (like the demo): 403, no AWS call", async () => {
  const { handle, calls } = setup();
  eq((await handle(post(OTHER, { message: "hi" }))).status, 403);
  eq(calls.violet.length, 0);
});

await test("missing allowlist fails closed", async () => {
  const { handle, calls } = setup({ env: { ...GOOD_ENV, VIOLET_ALLOWED_USER_IDS: "" } });
  eq((await handle(post(RY, { message: "hi" }))).status, 403);
  eq(calls.violet.length, 0);
});

await test("empty, invalid, extra-field or oversized messages: safe errors, no AWS call", async () => {
  const { handle, calls } = setup();
  eq((await handle(post(RY, { message: "   " }))).status, 400, "blank");
  eq((await handle(post(RY, "not json"))).status, 400, "not json");
  eq((await handle(post(RY, { message: 42 }))).status, 400, "number");
  eq((await handle(post(RY, ["hi"]))).status, 400, "array");
  eq((await handle(post(RY, { message: "hi", url: "https://evil.example" }))).status, 400, "extra field");
  eq((await handle(post(RY, { message: "x".repeat(MAX_MESSAGE_CHARS + 1) }))).status, 413, "too long");
  eq(calls.violet.length, 0);
  eq(calls.quota, 0, "invalid messages don't use up the rate limit");
});

await test("missing or bad server settings: safe failure, nothing leaked", async () => {
  for (const env of [
    { ...GOOD_ENV, VIOLET_API_TOKEN: "" },
    { ...GOOD_ENV, VIOLET_CHAT_URL: "" },
    { ...GOOD_ENV, VIOLET_CHAT_URL: "http://abc.example/chat" },
    { ...GOOD_ENV, VIOLET_CHAT_URL: "https://user:pass@abc.example/chat" },
  ]) {
    const { handle, calls } = setup({ env });
    const result = await handle(post(RY, { message: "hi" }));
    eq(result.status, 503);
    eq(result.body.includes("test-token"), false, "no token in reply");
    eq(calls.violet.length, 0);
  }
});

await test("rate limit: too fast and daily limit are 429s, no AWS call", async () => {
  for (const quota of ["too_fast", "daily_limit"]) {
    const { handle, calls } = setup({ quota });
    const result = await handle(post(RY, { message: "hi" }));
    eq(result.status, 429);
    eq(body(result).error, quota);
    eq(calls.violet.length, 0);
  }
  const { handle, calls } = setup({ quota: () => { throw new Error("db down"); } });
  eq((await handle(post(RY, { message: "hi" }))).status, 503, "quota check failing fails closed");
  eq(calls.violet.length, 0);
});

await test("AWS timeout, throttling, 5xx, auth problems and bad replies: errors, never a fake success", async () => {
  const cases = [
    [() => { const e = new Error("t"); e.name = "TimeoutError"; throw e; }, 504],
    [() => { throw new TypeError("network"); }, 502],
    [() => ({ status: 429, contentType: "application/json", text: '{"message":"Too Many Requests"}' }), 429],
    [() => ({ status: 500, contentType: "application/json", text: '{"message":"Internal Server Error"}' }), 502],
    [() => ({ status: 403, contentType: "application/json", text: '{"message":"Forbidden"}' }), 502],
    [() => ({ status: 200, contentType: "text/html", text: "<html>" }), 502],
    [() => ({ status: 200, contentType: "application/json", text: "not json" }), 502],
    [() => ({ status: 200, contentType: "application/json", text: '{"answer":"wrong key"}' }), 502],
    [() => ({ status: 200, contentType: "application/json", text: '{"response":"   "}' }), 502],
  ];
  for (const [violet, status] of cases) {
    const { handle } = setup({ violet });
    const result = await handle(post(RY, { message: "hi" }));
    eq(result.status, status);
    eq("response" in body(result), false, "no response field on errors");
    eq(result.body.includes("Internal Server Error"), false, "raw upstream text not passed on");
  }
});

await test("HTML in a reply is passed on as plain text for the page to show as text", async () => {
  const { handle } = setup({ violet: () => ({ status: 200, contentType: "application/json; charset=utf-8",
    text: JSON.stringify({ response: "<img src=x onerror=alert(1)>" }) }) });
  const result = await handle(post(RY, { message: "<script>alert(1)</script>" }));
  eq(result.status, 200);
  eq(body(result).response, "<img src=x onerror=alert(1)>");
});

await test("CORS: only the Hub's origin, and preflight works", async () => {
  const { handle } = setup();
  const pre = await handle({ method: "OPTIONS", origin: "https://hazel-maris.github.io", authorization: "", bodyText: "" });
  eq(pre.status, 204);
  eq(pre.headers["Access-Control-Allow-Origin"], "https://hazel-maris.github.io");
  const evil = await handle(post(RY, { message: "hi" }, { origin: "https://evil.example" }));
  eq(evil.headers["Access-Control-Allow-Origin"], undefined, "no CORS for other origins");
  eq((await handle({ method: "GET", origin: "", authorization: "", bodyText: "" })).status, 405);
});

await test("logs hold metadata only: no message, token or JWT", async () => {
  const { handle, calls } = setup();
  await handle(post(RY, { message: "my secret diary" }));
  const logged = JSON.stringify(calls.logs);
  eq(logged.includes("secret diary"), false, "message");
  eq(logged.includes(GOOD_ENV.VIOLET_API_TOKEN), false, "token");
  eq(logged.includes(JWT[RY]), false, "jwt");
  eq(calls.logs[0].outcome, "ok");
});

print_(`\n${passed} passed, ${failed} failed`);
if (failed && typeof quit === "function") quit(1);
