"""Demo account tests against the live SamOS Hub project. Touches only the
demo account. Run: python3 supabase/demo/demo_test.py
Afterwards run `select private.demo_reset();` (or wait for the nightly
reset) to put the starter data back."""
import json, sys, urllib.request, urllib.error, base64, hashlib, os

SB = "https://yeszbhvgwelxyoqsxpvp.supabase.co"
KEY = "sb_publishable_rEgo_bAsRnytGsBws-Ebvg_9t_M7O9J"
DEMO = {"email": "demo.samos@example.com", "password": "try-samos-hub"}

failures = 0
def check(name, ok, detail=""):
    global failures
    print(("  ok   " if ok else "  FAIL ") + name + (f"  ({detail})" if detail and not ok else ""))
    if not ok: failures += 1

def req(method, path, body=None, token=None, headers=None):
    h = {"apikey": KEY, "Content-Type": "application/json"}
    if token: h["Authorization"] = "Bearer " + token
    h.update(headers or {})
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(SB + path, method=method, headers=h, data=data)
    try:
        resp = urllib.request.urlopen(r)
        text = resp.read()
        try: return resp.status, (json.loads(text) if text else None)
        except ValueError: return resp.status, text
    except urllib.error.HTTPError as e:
        text = e.read()
        try: return e.code, json.loads(text)
        except Exception: return e.code, text.decode(errors="replace")

def sign_in(creds):
    return req("POST", "/auth/v1/token?grant_type=password", creds)

def claims(token):
    part = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))

def count(table, tok):
    _, rows = req("GET", f"/rest/v1/{table}?select=user_id", token=tok)
    return rows

print("Demo sign-in")
status, auth = sign_in(DEMO)
check("demo signs in", status == 200, status)
tok, uid = auth["access_token"], auth["user"]["id"]
check("demo flag is in the session", claims(tok).get("app_metadata", {}).get("demo") is True)

print("Starter data, and only the demo's own")
expected = {"upcoming_items": 12, "grocery_items": 7, "grocery_defaults": 10, "triage_items": 4,
            "triage_goals": 2, "triage_tasks": 7, "recipes": 4, "currently_reading": 2,
            "morning_schedule": 1, "morning_overrides": 2, "samos_memories": 3}
for table, n in expected.items():
    rows = count(table, tok)
    check(f"{table}: {n} rows, all the demo's", len(rows) == n and all(r["user_id"] == uid for r in rows),
          f"{len(rows)} rows")

print("Visitors can add and delete")
status, body = req("POST", "/rest/v1/grocery_items",
                   {"user_id": uid, "name": "Test oranges", "storage": "Fresh produce", "stores": []},
                   token=tok, headers={"Prefer": "return=representation"})
check("add a grocery item", status == 201, status)
if status == 201:
    status, _ = req("DELETE", f"/rest/v1/grocery_items?id=eq.{body[0]['id']}", token=tok)
    check("delete it again", status in (200, 204), status)
status, _ = req("DELETE", f"/rest/v1/triage_items?user_id=eq.{uid}", token=tok)
check("delete the whole brain dump", status in (200, 204) and len(count("triage_items", tok)) == 0, status)

print("Limits")
status, _ = req("POST", "/rest/v1/triage_items", {"user_id": uid, "content": "x" * 5000}, token=tok)
check("a very long brain-dump note is refused", status >= 400, status)
status, _ = req("POST", "/rest/v1/triage_items",
                [{"user_id": uid, "content": f"bulk {i}"} for i in range(200)], token=tok)
check("200 notes at once are refused (cap 150)", status >= 400, status)
check("nothing from the refused bulk insert was saved", len(count("triage_items", tok)) == 0)

print("No Watch pairing in the demo")
token_hash = hashlib.sha256(os.urandom(32)).hexdigest()
status, _ = req("POST", "/rest/v1/samos_watch_tokens?on_conflict=user_id",
                {"user_id": uid, "token_hash": token_hash},
                token=tok, headers={"Prefer": "resolution=merge-duplicates"})
check("pairing a device is refused", status >= 400, status)
check("no pairing token exists", len(count("samos_watch_tokens", tok)) == 0)
status, _ = req("POST", "/functions/v1/samos-command", {"command": "hello"},
                headers={"x-samos-token": "samos_" + "0" * 64})
check("Violet's command function refuses an unpaired token", status == 401, status)

print("The demo login can't be changed")
req("PUT", "/auth/v1/user", {"password": "someone-else-was-here-1"}, token=tok)
status, _ = sign_in({"email": DEMO["email"], "password": "someone-else-was-here-1"})
check("the new password does not work", status == 400, status)
status, _ = sign_in(DEMO)
check("the public password still works", status == 200, status)

print(f"\n{'all passed' if not failures else f'{failures} failed'}")
sys.exit(1 if failures else 0)
