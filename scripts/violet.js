// ============================================================
// SamOS Hub — Violet chat
// Sends one message at a time to the violet-chat Edge Function, which
// checks the signed-in user and forwards the message to Violet's AWS API.
// The browser never holds Violet's AWS token. The conversation lives only
// in this page's memory: it isn't saved, and it clears on sign-out or
// when the account changes. Violet herself gets only the current message
// (no history) until her AWS memory is set up.
// ============================================================

(() => {
  const MAX_CHARS = 4000;
  const $ = id => document.getElementById(id);
  const gate = $("violet-gate");
  const chat = $("violet-chat");
  const log = $("violet-log");
  const form = $("violet-form");
  const input = $("violet-input");
  const send = $("violet-send");
  const count = $("violet-count");

  let busy = false;
  let userId = null;

  function showGate(text) {
    gate.textContent = text;
    gate.hidden = false;
    chat.hidden = true;
  }

  function showChat() {
    gate.hidden = true;
    chat.hidden = false;
  }

  function clearConversation() {
    log.replaceChildren();
    input.value = "";
    updateCount();
  }

  function scrollToEnd() {
    log.scrollTop = log.scrollHeight;
  }

  // Everything is added with textContent, never as HTML.
  function addMessage(role, text) {
    const item = document.createElement("li");
    item.className = `violet-message violet-${role}`;
    const who = document.createElement("span");
    who.className = "violet-who";
    who.textContent = role === "user" ? "You" : "Violet";
    const body = document.createElement("p");
    body.className = "violet-text";
    body.textContent = text;
    item.append(who, body);
    log.append(item);
    scrollToEnd();
    return item;
  }

  function addThinking() {
    const item = document.createElement("li");
    item.className = "violet-message violet-assistant violet-thinking";
    item.setAttribute("aria-label", "Violet is thinking");
    const who = document.createElement("span");
    who.className = "violet-who";
    who.textContent = "Violet";
    const body = document.createElement("p");
    body.className = "violet-text";
    body.textContent = "Thinking...";
    item.append(who, body);
    log.append(item);
    scrollToEnd();
    return item;
  }

  function addError(text, retryMessage) {
    const item = document.createElement("li");
    item.className = "violet-message violet-error";
    const body = document.createElement("p");
    body.className = "violet-text";
    body.textContent = text;
    item.append(body);
    if (retryMessage) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Try again";
      retry.addEventListener("click", () => {
        item.remove();
        ask(retryMessage, { alreadyShown: true });
      });
      item.append(retry);
    }
    log.append(item);
    scrollToEnd();
  }

  function setBusy(value) {
    busy = value;
    send.disabled = value;
    send.textContent = value ? "Sending..." : "Send";
  }

  function updateCount() {
    count.textContent = String(input.value.length);
  }

  // Reads the bridge's safe error message; never shows raw details.
  async function errorText(error) {
    try {
      const data = await error.context.json();
      if (data && typeof data.message === "string" && data.message.length < 200) return data.message;
    } catch (_) { /* fall through */ }
    return "Couldn't reach Violet. Please try again.";
  }

  async function ask(message, { alreadyShown = false } = {}) {
    if (busy) return;
    setBusy(true);
    if (!alreadyShown) addMessage("user", message);
    const thinking = addThinking();
    const askedAs = userId;

    try {
      const { data, error } = await supabaseClient.functions.invoke("violet-chat", {
        body: { message }
      });
      // Ignore the answer if the account changed while waiting.
      if (askedAs !== userId) return;
      thinking.remove();
      if (error) {
        addError(await errorText(error), message);
        return;
      }
      if (!data || typeof data.response !== "string" || !data.response.trim()) {
        addError("Violet sent an answer the Hub couldn't read.", message);
        return;
      }
      addMessage("assistant", data.response);
    } catch (_) {
      thinking.remove();
      addError("Couldn't reach Violet. Please try again.", message);
    } finally {
      setBusy(false);
      input.focus();
    }
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    const message = input.value.trim();
    if (!message || busy) return;
    if (message.length > MAX_CHARS) return;
    input.value = "";
    updateCount();
    ask(message);
  });

  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  input.addEventListener("input", updateCount);

  async function applySession(session) {
    const nextId = session?.user?.id || null;
    if (nextId !== userId) clearConversation();
    userId = nextId;

    if (!session) {
      showGate("Sign in from Settings to chat with Violet.");
      return;
    }
    if (session.user.app_metadata?.demo === true) {
      showGate("Violet is a private AI assistant, so her chat is off in the public demo. " +
        "At home she answers questions, reads the schedule and adds groceries, in English and Spanish. " +
        "She runs on AWS: API Gateway, Lambda and Amazon Bedrock.");
      return;
    }
    showChat();
  }

  supabaseClient.auth.onAuthStateChange((_event, session) => {
    setTimeout(() => applySession(session), 0);
  });

  supabaseClient.auth.getSession()
    .then(({ data }) => applySession(data.session))
    .catch(() => showGate("Couldn't check your sign-in. Reload to try again."));
})();
