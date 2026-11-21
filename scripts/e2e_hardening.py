#!/usr/bin/env python3
"""
E2E production tests for NEX-SCOPE hardening audit (bloque 5, item 20).

Tests:
  A. Rutas protegidas devuelven 401 sin sesión
  B. SSRF bloqueado (automations/dispatch con target_url privado)
  C. Scheduler persiste tras reiniciar (config en Prisma)
  D. Login rate-limited (429 tras 5 intentos)
  E. Rutas IA sin sesión devuelven datos falsos? → no: 401/503 honesto

Usage: python3 scripts/e2e_hardening.py <base_url>
"""
import json
import sys
import time
import urllib.request
import urllib.error
import http.cookiejar

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3495"
PASS = 0
FAIL = 0

AUTH_TOKEN = ""  # set after login; sent as explicit Cookie header


def req(method, path, body=None, headers=None, use_opener=True, retries=1):
    global AUTH_TOKEN
    url = f"{BASE}{path}"
    data = json.dumps(body).encode() if body is not None else None
    for attempt in range(retries + 1):
        r = urllib.request.Request(url, data=data, method=method)
        r.add_header("Content-Type", "application/json")
        if AUTH_TOKEN:
            r.add_header("Cookie", f"nexscope_token={AUTH_TOKEN}")
        for k, v in (headers or {}).items():
            r.add_header(k, v)
        try:
            with urllib.request.urlopen(r, timeout=15) as resp:
                # capture token from any Set-Cookie (login/register)
                set_cookie = resp.headers.get("set-cookie") or ""
                if "nexscope_token=" in set_cookie:
                    token = set_cookie.split("nexscope_token=")[1].split(";")[0]
                    AUTH_TOKEN = token
                return resp.status, json.loads(resp.read().decode() or "{}")
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read().decode() or "{}")
            except Exception:
                return e.code, {}
        except Exception as e:
            if attempt < retries:
                time.sleep(1)
                continue
            return 0, {"error": str(e)}
    return 0, {"error": "exhausted"}


def check(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"[OK]   {name}")
    else:
        FAIL += 1
        print(f"[FAIL] {name} — {detail}")


print(f"=== E2E hardening tests vs {BASE} ===")

# ── Register + login to get session ─────────────────────────────
email = f"hardening_{int(time.time())}@test.com"
s, b = req("POST", "/api/auth/register", {"email": email, "password": "test1234", "name": "Hardening"})
check("register 200", s == 200 and b.get("success"), f"{s} {b}")

# logout to test 401s anonymously first
s, b = req("POST", "/api/auth/logout", {})
check("logout 200", s == 200, f"{s}")

# ── A. Rutas protegidas → 401 sin sesión ────────────────────────
print("\n--- A. Rutas protegidas sin sesión (401) ---")
protected = [
    ("GET", "/api/provider-settings"),
    ("PUT", "/api/provider-settings"),
    ("GET", "/api/agent-identity"),
    ("PUT", "/api/agent-identity"),
    ("GET", "/api/scheduler"),
    ("POST", "/api/scheduler/run-cycle"),
    ("GET", "/api/automations"),
    ("POST", "/api/automations/dispatch"),
    ("GET", "/api/affiliate-offers"),
    ("POST", "/api/trends"),
    ("GET", "/api/doctor"),
    ("POST", "/api/mesh/external-signals"),
]
for method, path in protected:
    s, b = req(method, path, {} if method in ("POST", "PUT") else None, headers={"Cookie": ""})
    check(f"{method} {path} → 401", s == 401, f"got {s} {str(b)[:80]}")

# Públicas OK
s, b = req("GET", "/api/health", headers={"Cookie": ""})
check("GET /api/health → 200 (pública)", s == 200, f"{s}")
s, b = req("GET", "/api/version", headers={"Cookie": ""})
check("GET /api/version → 200 + version=package.json", s == 200 and b.get("version") == "0.4.0", f"{s} {b}")
try:
    with urllib.request.urlopen(f"{BASE}/api/cazador-download", timeout=15) as resp:
        zip_len = len(resp.read())
        check("GET /api/cazador-download → 200 + zip válido", resp.status == 200 and zip_len > 50000, f"{resp.status} len={zip_len}")
except Exception as e:
    check("GET /api/cazador-download → 200 + zip válido", False, str(e))

# ── Login again for authenticated tests ────────────────────────
s, b = req("POST", "/api/auth/login", {"email": email, "password": "test1234"})
check("login 200", s == 200 and b.get("success"), f"{s} {b}")

# ── B. SSRF bloqueado ──────────────────────────────────────────
print("\n--- B. SSRF bloqueado en automations/dispatch ---")
for target, label in [
    ("http://10.0.0.5/webhook", "IP privada 10.x"),
    ("http://192.168.1.1/hook", "IP privada 192.168.x"),
    ("http://172.16.0.9/hook", "IP privada 172.16.x"),
    ("http://169.254.169.254/latest/meta-data/", "cloud metadata"),
    ("file:///etc/passwd", "protocolo file://"),
    ("http://internal.local/hook", "hostname interno .local"),
]:
    s, b = req("POST", "/api/automations/dispatch", {
        "rule_name": "ssrf-test",
        "target_url": target,
        "payload": {"title": "x"},
    })
    check(f"SSRF bloqueado: {label}", s == 400, f"got {s} {str(b)[:80]}")

# La fábrica :8000 está permitida (excepción documentada)
s, b = req("POST", "/api/automations/dispatch", {
    "rule_name": "factory-test",
    "target_url": "http://127.0.0.1:8000/api/factory/ideas",
    "payload": {"idea": "test"},
})
# Puede ser 200 (con log failed si la fábrica no corre) pero NO 400 SSRF
check("Fábrica :8000 NO bloqueada por SSRF", s != 400, f"got {s} {str(b)[:100]}")

# ── C. Scheduler persiste tras reiniciar (Prisma) ───────────────
print("\n--- C. Scheduler persistencia ---")
s, b = req("POST", "/api/scheduler", {"action": "update", "updates": {"preferred_niche": "Finanzas & Trading", "max_videos_per_cycle": 3}})
check("scheduler update 200", s == 200 and b.get("ok"), f"{s} {str(b)[:100]}")
check("scheduler stats empiezan en 0", b["config"]["stats"]["total_cycles_run"] == 0, f"{b['config']['stats']}")
check("scheduler NOT enabled by default (honesto)", b["config"]["enabled"] is False, f"{b['config']['enabled']}")
check("worker alive = false sin worker", b["config"]["worker"]["alive"] is False, f"{b['config']['worker']}")

# Verificar persistencia leyendo de nuevo (simula restart: nueva lectura de DB)
s, b = req("GET", "/api/scheduler")
check("scheduler persiste nicho tras relectura", s == 200 and b["config"]["preferred_niche"] == "Finanzas & Trading", f"{b['config']['preferred_niche']}")
check("cron_status=stopped sin worker", b.get("cron_status") == "stopped", f"{b.get('cron_status')} — {b.get('cron_status_detail')}")

# ── D. Rate limit login ────────────────────────────────────────
print("\n--- D. Rate limit login (5/15min) ---")
anon_opener = urllib.request.build_opener()  # sin cookies para no llevar sesión
rl_failures = 0
rl_email = f"ratelimit_{int(time.time())}@x.com"
for i in range(6):
    try:
        r = urllib.request.Request(f"{BASE}/api/auth/login", data=json.dumps({"email": rl_email, "password": "wrongpass"}).encode(), method="POST")
        r.add_header("Content-Type", "application/json")
        with anon_opener.open(r, timeout=15) as resp:
            code = resp.status
    except urllib.error.HTTPError as e:
        code = e.code
    except Exception:
        code = 0
    if code == 429:
        rl_failures += 1
check("6º intento login → 429", rl_failures >= 1, f"ningún 429 en 6 intentos (rl_failures={rl_failures})")

# ── E. run-cycle sin catálogo → 400 honesto ─────────────────────
print("\n--- E. run-cycle honesto ---")
s, b = req("POST", "/api/scheduler/run-cycle", {})
check("run-cycle sin catálogo → 400 honesto (no éxito falso)", s == 400 and b.get("status") == "failed", f"{s} {str(b)[:100]}")

# ── affiliate-offers: plantilla sembrada ────────────────────────
print("\n--- F. Catálogo afiliados (bloque 4) ---")
s, b = req("GET", "/api/affiliate-offers")
check("affiliate-offers 200", s == 200, f"{s}")
check("catalog_type=plantilla editable", b.get("catalog_type") == "plantilla editable por el usuario", f"{b.get('catalog_type')}")
check("plantillas sembradas con is_template", any(o.get("is_template") for o in b.get("offers", [])), "no templates")
s, b = req("POST", "/api/affiliate-offers", {"action": "create", "offer": {"title": "Mi oferta real", "network": "JVZoo", "niche": "Test"}})
check("create oferta propia 200", s == 200 and b.get("ok"), f"{s} {str(b)[:80]}")
my_id = b.get("offer", {}).get("id")
s, b = req("POST", "/api/affiliate-offers", {"action": "delete", "id": my_id})
check("delete oferta propia 200", s == 200 and b.get("ok"), f"{s}")

# SSRF en affiliate create
s, b = req("POST", "/api/affiliate-offers", {"action": "create", "offer": {"title": "x", "affiliate_page_url": "http://169.254.169.254/x"}})
check("create oferta con URL metadata → 400", s == 400, f"{s}")

print("\n" + "=" * 60)
print(f"RESULTADO: {PASS} PASS / {FAIL} FAIL")
print("=" * 60)
sys.exit(1 if FAIL else 0)
