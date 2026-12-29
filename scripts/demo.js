// ============================================================
// SamOS Hub — Public demo account
// A "Try the demo" login with made-up data for visitors (for example,
// people reading a resume). It resets every night. Real accounts never
// see this: the notice only appears when signed out or signed in as demo.
// Guardrails live in the database:
// supabase/migrations/20261228000000_demo_account.sql
// ============================================================

(() => {
  const DEMO_EMAIL = "demo.samos@example.com";
  const DEMO_PASSWORD = "try-samos-hub"; // public on purpose; it can't be changed
  const COLLAPSED_KEY = "samos_demo_notice_collapsed";

  // Other pages open in a frame on top of Home. Home shows the notice.
  const inFrame = window.parent !== window;
  const onVioletPage = window.location.pathname.endsWith("/violet.html");

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  async function signInToDemo(button, status) {
    button.disabled = true;
    const label = button.textContent;
    button.textContent = "Opening the demo...";
    const { error } = await supabaseClient.auth.signInWithPassword({
      email: DEMO_EMAIL,
      password: DEMO_PASSWORD
    });
    if (error) {
      console.error("Demo sign-in failed:", error);
      button.disabled = false;
      button.textContent = label;
      if (status) status.textContent = "The demo couldn't open. Please try again.";
      return;
    }
    // Reload Home so every panel loads the demo data.
    window.top.location.reload();
  }

  // Signed out, on Home: a box in the bottom-right corner. It hides while
  // another page is open over Home (like Settings, to sign in).
  function showHomeInvite() {
    if (document.querySelector(".samos-demo-corner")) return;
    const box = el("aside", "samos-demo-corner");
    box.setAttribute("aria-labelledby", "samos-demo-corner-title");
    const title = el("h2", "", "Exploring SamOS Hub?");
    title.id = "samos-demo-corner-title";
    const text = el("p", "",
      "It's a home dashboard built around a neurodivergent brain. Try the demo, filled with made-up data.");
    const button = el("button", "samos-demo-corner-try", "Try the demo");
    button.type = "button";
    const status = el("p", "samos-demo-status");
    status.setAttribute("role", "status");
    button.addEventListener("click", () => signInToDemo(button, status));
    const signIn = el("p", "samos-demo-corner-signin");
    const link = el("a", "", "Sign in under Settings");
    link.href = "./html/settings.html";
    link.addEventListener("click", event => {
      const tab = document.querySelector('.journal-tab[data-page="settings"]');
      if (tab) { event.preventDefault(); tab.click(); }
    });
    signIn.append("Have an account? ", link, ".");
    box.append(title, text, button, status, signIn);
    document.body.append(box);

    // Watch only the page frame (nav.js creates it), so the box's own
    // changes never trigger the watcher.
    const watcher = new MutationObserver(sync);
    let watched = null;
    function sync() {
      const frame = document.getElementById("samos-page-frame");
      if (frame && frame !== watched) {
        watched = frame;
        watcher.observe(frame, { attributes: true, attributeFilter: ["hidden"] });
      }
      const covered = Boolean(frame && !frame.hidden);
      if (box.hidden !== covered) box.hidden = covered;
    }
    new MutationObserver(sync).observe(document.body, { childList: true });
    sync();
  }

  // Pages open in a frame over Home, so signing in or out on Settings
  // happens in another document. When the signed-in account changes,
  // reload Home so every panel (books, schedule, this notice) catches up.
  function accountIn(value) {
    try { return JSON.parse(value)?.user?.id || null; } catch (_) { return null; }
  }
  function reloadOnAccountChange() {
    window.addEventListener("storage", event => {
      if (!event.key || !/^sb-.+-auth-token$/.test(event.key)) return;
      if (accountIn(event.oldValue) !== accountIn(event.newValue)) window.location.reload();
    });
  }

  // Signed in as demo: a warning that collapses into a small badge.
  function showDemoNotice() {
    const notice = el("aside", "samos-demo-notice");
    notice.setAttribute("aria-label", "Demo notice");
    const text = el("p");
    text.append(el("strong", "", "You're exploring a public demo. "),
      "Everything here is made up. Please don't enter personal information: anyone can see the demo, and it resets every night.");
    const actions = el("div", "samos-demo-actions");
    const hide = el("button", "", "Got it");
    const signOut = el("button", "", "Leave demo");
    hide.type = signOut.type = "button";
    actions.append(hide, signOut);
    notice.append(text, actions);

    const badge = el("button", "samos-demo-badge", "DEMO");
    badge.type = "button";
    badge.setAttribute("aria-label", "Demo: show notice");

    function setCollapsed(collapsed, remember = true) {
      notice.hidden = collapsed;
      badge.hidden = !collapsed;
      if (remember) sessionStorage.setItem(COLLAPSED_KEY, String(collapsed));
    }
    // The Violet page shows its own "don't share personal information"
    // note, so the notice folds into the badge there instead of covering
    // the message box (without changing what "Got it" remembers).
    window.addEventListener("message", event => {
      if (event.origin === window.location.origin && event.data?.type === "samos-demo-fold") {
        setCollapsed(true, false);
      }
    });
    hide.addEventListener("click", () => { setCollapsed(true); badge.focus(); });
    badge.addEventListener("click", () => { setCollapsed(false); hide.focus(); });
    signOut.addEventListener("click", async () => {
      await supabaseClient.auth.signOut();
      sessionStorage.removeItem(COLLAPSED_KEY);
      window.top.location.reload();
    });

    document.body.append(notice, badge);
    setCollapsed(sessionStorage.getItem(COLLAPSED_KEY) === "true");
    if (onVioletPage) setCollapsed(true, false);
  }

  // Settings: a "Try the demo" button under the sign-in form, and Watch
  // pairing turned off for the demo (the database also refuses it).
  function adjustSettings(isDemo, signedIn) {
    const loginForm = document.getElementById("supabase-login-form");
    if (loginForm && !signedIn) {
      const wrap = el("div", "settings-login samos-demo-settings");
      const button = el("button", "", "Try the demo");
      button.type = "button";
      const status = document.getElementById("supabase-auth-status");
      button.addEventListener("click", () => signInToDemo(button, status));
      wrap.append(el("span", "", "Just visiting?"), button);
      loginForm.after(wrap);
    }

    const pair = document.getElementById("watch-pair");
    if (pair && isDemo) {
      const section = pair.closest(".settings-section");
      section.querySelectorAll("button").forEach(button => { button.disabled = true; });
      const note = el("p", "samos-demo-inline",
        "Watch pairing is off in the demo. At home, this connects Violet, the voice assistant, to an Apple Watch shortcut.");
      section.querySelector("h2").after(note);
    }
  }

  // Home: Spotify needs a real Spotify account, so it's off in the demo.
  function adjustSpotify() {
    const panel = document.querySelector(".spotify-panel");
    if (!panel) return;
    const login = document.getElementById("spotify-login");
    if (login) login.hidden = true;
    const note = el("p", "samos-demo-inline",
      "Spotify is off in the demo. At home, this panel plays and switches playlists right from the Hub.");
    panel.querySelector(".spotify-heading-row")?.after(note);
  }

  async function init() {
    const { data: { session } } = await supabaseClient.auth.getSession();
    const isDemo = session?.user?.app_metadata?.demo === true;
    document.documentElement.classList.toggle("samos-demo", isDemo);

    adjustSettings(isDemo, Boolean(session));
    if (isDemo) adjustSpotify();

    if (inFrame) {
      if (isDemo && onVioletPage) {
        window.parent.postMessage({ type: "samos-demo-fold" }, window.location.origin);
      }
      return;
    }
    reloadOnAccountChange();
    if (isDemo) showDemoNotice();
    else if (!session) showHomeInvite();
  }

  init().catch(error => console.error("Demo setup failed:", error));
})();
