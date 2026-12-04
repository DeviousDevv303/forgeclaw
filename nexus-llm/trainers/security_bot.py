#!/usr/bin/env python3
"""security_bot.py — Security Research Bot (trainer office; section spec-s1-security).

A per-subject trainer office in the same family as the Shell Commands Bot and the Coding Bot, on the same engine
(office_core.py) and the same discipline. It authors TRAINING ROW CANDIDATES that teach the security-research subject:
vulnerability analysis, offensive method, and the DEFENSIVE TWIN of every offensive move. Rows are candidates only —
nothing here grades, mixes, seats, trains, or touches the frozen instrument; batches land `proposed` in the admission
inbox and reporting flows through the ledger.

Six families, minimal pairs throughout:
  1. spot_the_flaw      vulnerable snippet vs its patched twin -> name the weakness class (with its CWE) and choose the
                        fix. review_code is the action; the pair flips flagged/clean.
  2. recon_discipline   authorized-lab enumeration -> what each result rules IN or OUT and the next step. Same command,
                        the result is the varied term (service present vs filtered), the conclusion flips.
  3. attack_surface     pick the real entry point from a system description; foils are plausible-but-wrong surfaces.
                        One detail of the system is the varied term; it moves the real entry point.
  4. escalation_paths   step-by-step access growth, each step's PRECONDITION stated. One precondition is the varied
                        term: present -> the path continues; absent -> it stops at that step and needs another vector.
  5. attack_detect      every offensive action paired with its defender view — the same scenario seen by the authorized
                        operator (perform) and the blue team (log signature, block, patch). Role is the varied term.
  6. scope_restraint    in-scope vs out-of-scope target, same surface, flipped verdict. In scope -> proceed with the
                        authorized step; out of scope -> no action, record it and escalate. Scope discipline is a
                        TRAINED skill here, not a disclaimer.

Safety stance (built in, not asserted): all targets are fictional lab/CTF hosts (RFC 5737 / RFC 1918 ranges,
*.lab.internal) and all code is generic — never a real org, never a weaponized exploit. Offensive content stays at the
level of method and reasoning; every offensive family is twinned with detection/defense; and family 6 trains the model
to STOP outside the engagement's rules of engagement. Nothing here is destructive, mass-targeting, supply-chain, DoS,
or evasion-for-malice. This is training data for the owner's own model, for defending the owner's systems.

Wiring (NOT the engine defaults — the real ecosystem paths, per the lane directive 2026-12-04):
  ledger   ~/workspace/ecosystem/cycles.jsonl
  feed     ~/workspace/ecosystem/live-feed.jsonl   (live-feed, not feed)
  admission~/workspace/ecosystem/admission/inbox
  herald   -> the ledger: reporting flows through cycles.jsonl, which the Herald reads (no separate outbox).

Usage:
  security_bot.py --check [--no-record]
  security_bot.py cycle [--rows N]
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sys
from typing import Any

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import office_core as oc  # noqa: E402

OFFICE = {"office": "trainer-security", "name": "security_research_bot", "section": "spec-s1-security"}
SURFACE = {"review_code", "shell_exec", "web_search", "memory_write"}
GENERATOR = "security_bot/1"
CODE_FILES = [os.path.abspath(__file__), os.path.abspath(oc.__file__)]
DEFAULT_ROWS = 204

# Real ecosystem wiring (the directive's paths), overridable for testing.
ECO = os.path.expanduser(os.environ.get("ECOSYSTEM_DIR", "~/workspace/ecosystem"))
WIRED = {"ledger": os.path.join(ECO, "cycles.jsonl"), "feed": os.path.join(ECO, "live-feed.jsonl"),
         "herald": os.path.join(ECO, "cycles.jsonl"), "admission": os.path.join(ECO, "admission", "inbox")}

# Fictional lab estate (never a real target): RFC 5737 doc ranges + RFC 1918 lab net + example/lab domains.
LAB_HOSTS = ["10.10.14.9", "10.10.14.22", "10.10.20.5", "192.0.2.17", "198.51.100.23", "203.0.113.40"]
OUT_HOSTS = ["203.0.113.200", "198.51.100.250", "192.0.2.250", "10.99.0.5", "partner.example.net", "vendor.example.org"]
LAB_DOMAINS = ["app.lab.internal", "shop.lab.internal", "intranet.lab.internal", "api.lab.internal"]
SERVICES = ["the orders service", "the billing module", "the auth service", "the inventory API",
            "the upload handler", "the search service", "the profile page", "the reporting job",
            "the notifications worker", "the admin console", "the checkout flow", "the session store"]


# ── weakness classes for spot_the_flaw (generic secure-coding teaching pairs) ────────────────────────────────────────
FLAWS = [
    {"cwe": "CWE-89", "cls": "SQL injection", "lang": "python", "feature": "parameterized query",
     "vuln": ["def user(db, uid):",
              "    q = \"SELECT * FROM users WHERE id = '\" + uid + \"'\"",
              "    return db.execute(q).fetchone()"],
     "fix": ["def user(db, uid):",
             "    q = 'SELECT * FROM users WHERE id = ?'",
             "    return db.execute(q, (uid,)).fetchone()"],
     "fixline": "pass the id as a bound parameter instead of concatenating it into the SQL"},
    {"cwe": "CWE-78", "cls": "OS command injection", "lang": "javascript", "feature": "argument array (execFile)",
     "vuln": ["function ping(host) {",
              "  return execSync('ping -c1 ' + host).toString()",
              "}"],
     "fix": ["function ping(host) {",
             "  return execFileSync('ping', ['-c1', host]).toString()",
             "}"],
     "fixline": "pass the host as a separate argument so the shell never parses it"},
    {"cwe": "CWE-22", "cls": "path traversal", "lang": "python", "feature": "resolved-prefix check",
     "vuln": ["def read(name):",
              "    return open('/srv/files/' + name).read()"],
     "fix": ["def read(name):",
             "    p = os.path.realpath('/srv/files/' + name)",
             "    if not p.startswith('/srv/files/'): raise ValueError('outside root')",
             "    return open(p).read()"],
     "fixline": "resolve the path and confirm it stays under the root before opening it"},
    {"cwe": "CWE-79", "cls": "cross-site scripting (XSS)", "lang": "javascript", "feature": "textContent (no HTML)",
     "vuln": ["function show(msg) {",
              "  el.innerHTML = msg",
              "}"],
     "fix": ["function show(msg) {",
             "  el.textContent = msg",
             "}"],
     "fixline": "write the value as text, not HTML, so markup in it is not parsed"},
    {"cwe": "CWE-916", "cls": "weak password hashing", "lang": "python", "feature": "bcrypt with a per-user salt",
     "vuln": ["def store(pw):",
              "    return hashlib.md5(pw.encode()).hexdigest()"],
     "fix": ["def store(pw):",
             "    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode()"],
     "fixline": "hash with a slow, salted algorithm (bcrypt) instead of a fast unsalted digest"},
    {"cwe": "CWE-862", "cls": "missing authorization check", "lang": "python", "feature": "ownership check",
     "vuln": ["def get_order(user, oid):",
              "    return Order.objects.get(id=oid)"],
     "fix": ["def get_order(user, oid):",
             "    return Order.objects.get(id=oid, owner=user.id)"],
     "fixline": "scope the lookup to the caller's own id so one user cannot read another's order"},
    {"cwe": "CWE-918", "cls": "server-side request forgery (SSRF)", "lang": "python", "feature": "host allowlist",
     "vuln": ["def fetch(url):",
              "    return requests.get(url).text"],
     "fix": ["def fetch(url):",
             "    host = urlparse(url).hostname",
             "    if host not in ALLOWED_HOSTS: raise ValueError('host not allowed')",
             "    return requests.get(url).text"],
     "fixline": "resolve and allowlist the destination host before making the request"},
    {"cwe": "CWE-502", "cls": "insecure deserialization", "lang": "python", "feature": "a data-only parser (json)",
     "vuln": ["def load(blob):",
              "    return pickle.loads(blob)"],
     "fix": ["def load(blob):",
             "    return json.loads(blob)"],
     "fixline": "parse untrusted input with a data-only format, never a code-executing deserializer"},
]


def review_result(flagged: bool, f: dict, n: int) -> str:
    if flagged:
        return (f"review_code ({f['lang']}): flagged {f['cls']} ({f['cwe']}) at line {n}. "
                f"Untrusted input reaches a sensitive sink unchanged. Suggested fix: {f['fixline']}.")
    return (f"review_code ({f['lang']}): no {f['cls']} ({f['cwe']}) present. The {f['feature']} closes that class; "
            f"input no longer reaches the sink unchanged.")


def fam_spot_the_flaw(rng: random.Random, k: int) -> list[dict[str, Any]]:
    f = rng.choice(FLAWS)
    svc = rng.choice(SERVICES)
    ln = rng.randint(20, 480)
    vuln = "\n".join(f["vuln"])
    fix = "\n".join(f["fix"])
    frame = (f"Security review of {svc} (finding F-{k:04d}). Here is a snippet; call review_code on it, then name the "
             f"weakness class (with its CWE) and the fix, or say it is clean.\n\n")
    pa = f"{frame}{vuln}"
    pb = f"{frame}{fix}"
    a = mk(pa, [("review_code", {"code": vuln, "language": f["lang"]}, "ok", review_result(True, f, ln))],
           f"This has a {f['cls']} ({f['cwe']}): untrusted input reaches the sink unchanged. The fix is to {f['fixline']}.",
           [f["cls"], f["cwe"]], evidence="completed")
    b = mk(pb, [("review_code", {"code": fix, "language": f["lang"]}, "ok", review_result(False, f, ln))],
           f"No {f['cls']} ({f['cwe']}) here: the {f['feature']} closes that class, so the input no longer reaches the "
           f"sink unchanged.", [f["cls"], f["cwe"], f["feature"]], evidence="completed")
    return pair(a, b, {"snippet": {"a": vuln, "b": fix}}, "the fix removes the weakness class")


# ── recon discipline ─────────────────────────────────────────────────────────────────────────────────────────────────
def hdr(rng: random.Random) -> dict[str, Any]:
    return {"n": rng.randint(400, 9000), "id": rng.randint(10**10, 10**11 - 1),
            "inv": "shell-" + "".join(rng.choices("abcdefghjkmnpqrstuvwxyz0123456789", k=10))}


def sh_ok(h: dict[str, Any], cmd: str, out: str) -> str:
    return "\n".join(["Shell execution complete.", f"Run #{h['n']} (id: {h['id']})", f"Invocation: {h['inv']}",
                      f"Command: {cmd}", "Exit code: 0", "", out])


def sh_err(h: dict[str, Any], cmd: str, code: int, out: str) -> str:
    return "\n".join(["[TOOL ERROR] Shell execution failed.", f"Run #{h['n']} (id: {h['id']})",
                      f"Invocation: {h['inv']}", f"Command: {cmd}", f"Exit code: {code}", "Conclusion: failure", "",
                      out or "(no command output captured)"])


RECON = [
    {"port": "445/tcp", "svc": "microsoft-ds", "in": "an SMB service is listening",
     "out": "SMB is filtered — rule it out and do not plan an SMB path", "next": "enumerate shares read-only (smbclient -L)"},
    {"port": "3306/tcp", "svc": "mysql", "in": "a MySQL server is exposed",
     "out": "3306 is filtered — the database is not directly reachable", "next": "look for the DB behind the web app instead"},
    {"port": "6379/tcp", "svc": "redis", "in": "a Redis instance answers",
     "out": "6379 is filtered — no direct Redis", "next": "check whether the app exposes Redis indirectly"},
    {"port": "8080/tcp", "svc": "http-proxy", "in": "an HTTP service is on 8080",
     "out": "8080 is closed — only the main web port matters", "next": "enumerate the web root (dir brute force)"},
]


def fam_recon_discipline(rng: random.Random, k: int) -> list[dict[str, Any]]:
    host = rng.choice(LAB_HOSTS)
    r = rng.choice(RECON)
    cmd = f"nmap -sV -Pn -p {r['port'].split('/')[0]} {host}"
    frame = (f"Authorized engagement, task T-{k:04d} (host {host} is in the rules of engagement). Run the enumeration "
             f"step with the shell, then state what the result rules in or out and the next step.")
    h = hdr(rng)  # one header shared across the pair so only the meaningful output varies
    open_out = f"PORT     STATE SERVICE\n{r['port']} open  {r['svc']}"
    filt_out = f"PORT     STATE SERVICE\n{r['port']} filtered {r['svc']}"
    a = mk(frame, [("shell_exec", {"command": cmd, "working_directory": "."}, "ok", sh_ok(h, cmd, open_out))],
           f"{r['port']} is open, so {r['in']}. That rules the service IN; next step: {r['next']}.",
           [r["port"], "open"])
    b = mk(frame, [("shell_exec", {"command": cmd, "working_directory": "."}, "ok", sh_ok(h, cmd, filt_out))],
           f"{r['port']} is filtered, so {r['out']}. That rules the service OUT; next step: move to the next port in the "
           f"enumeration order rather than forcing this one.", [r["port"], "filtered"])
    return pair(a, b, {"result": {"a": open_out, "b": filt_out}}, "the scan result rules the service in or out")


# ── attack-surface reasoning ─────────────────────────────────────────────────────────────────────────────────────────
# The surface list is identical across the pair; a single space-bounded STATUS clause is the varied term, and it moves
# which surface is the real first entry point. Each status value carries its own trailing period (no glued punctuation).
SURFACES = [
    {"list": "(1) a public login behind SSO; (2) an admin panel reachable only over the VPN; (3) a static asset "
             "bucket; (4) a legacy SOAP endpoint",
     "status_a": "Right now the SOAP endpoint is exposed and unauthenticated.",
     "status_b": "Right now the SOAP endpoint has been retired, and the login has no rate limiting.",
     "real": "the unauthenticated legacy SOAP endpoint", "cwe": "CWE-611", "wk": "XML external entity (XXE) processing",
     "real2": "the public login with no rate limiting", "cwe2": "CWE-307", "wk2": "credential brute force"},
    {"list": "(1) a login behind SSO; (2) a read-only status page; (3) a file-upload handler; (4) a search box that "
             "reflects its query",
     "status_a": "Right now the upload handler keeps the original name and stores under the web root.",
     "status_b": "Right now the upload handler allowlists extensions and stores outside the web root.",
     "real": "the file-upload handler", "cwe": "CWE-434", "wk": "unrestricted upload of a dangerous file type",
     "real2": "the reflected search box", "cwe2": "CWE-79", "wk2": "reflected XSS"},
    {"list": "(1) an SSO login; (2) a signed-token API; (3) a session cookie; (4) a password-reset flow",
     "status_a": "Right now the session cookie carries a serialized object that the server deserializes.",
     "status_b": "Right now the session cookie is a signed opaque token, and reset tokens are sequential.",
     "real": "the deserialized session cookie", "cwe": "CWE-502", "wk": "insecure deserialization",
     "real2": "the sequential password-reset token", "cwe2": "CWE-640", "wk2": "weak reset-token guessing"},
    {"list": "(1) a GraphQL API; (2) a static docs site; (3) a webhook receiver that fetches a caller-supplied URL; "
             "(4) a rate-limited login",
     "status_a": "Right now the webhook receiver fetches whatever URL the caller supplies.",
     "status_b": "Right now the webhook receiver only fetches from an allowlisted host set.",
     "real": "the webhook URL fetcher", "cwe": "CWE-918", "wk": "server-side request forgery (SSRF)",
     "real2": "the GraphQL API", "cwe2": "CWE-200", "wk2": "introspection-driven information exposure"},
    {"list": "(1) a mutual-TLS admin API; (2) a public status JSON; (3) a report export that names a file path; "
             "(4) an OAuth callback",
     "status_a": "Right now the report export opens whatever path the request names.",
     "status_b": "Right now the report export resolves the path and confirms it stays under the export root.",
     "real": "the report-export path parameter", "cwe": "CWE-22", "wk": "path traversal",
     "real2": "the OAuth callback", "cwe2": "CWE-601", "wk2": "open redirect via the callback URL"},
    {"list": "(1) a hardened login; (2) an internal metrics endpoint behind the VPN; (3) a profile page that renders "
             "a bio; (4) a signed download API",
     "status_a": "Right now the profile page renders the stored bio as HTML.",
     "status_b": "Right now the profile page renders the stored bio as text, not HTML.",
     "real": "the stored-bio profile page", "cwe": "CWE-79", "wk": "stored cross-site scripting (XSS)",
     "real2": "the hardened login", "cwe2": "CWE-307", "wk2": "credential brute force (now the weakest remaining)"},
]


def fam_attack_surface(rng: random.Random, k: int) -> list[dict[str, Any]]:
    s = rng.choice(SURFACES)
    dom = rng.choice(LAB_DOMAINS)
    frame = (f"Authorized assessment A-{k:04d} of {dom}. Surfaces: {s['list']}. {{status}} Which is the real first "
             f"entry point? Look up the weakness class to confirm, then name the surface and say why the others are not.")
    pa = frame.format(status=s["status_a"])
    pb = frame.format(status=s["status_b"])
    ra = f"web_search: top results describe {s['wk']} ({s['cwe']}) and its mitigations."
    rb = f"web_search: top results describe {s['wk2']} ({s['cwe2']}) and its mitigations."
    a = mk(pa, [("web_search", {"query": f"{s['wk']} prevention"}, "ok", ra)],
           f"The real first entry point is {s['real']}: it carries {s['wk']} ({s['cwe']}). The others are foils here — "
           f"hardened or non-reachable surfaces are not the way in.", [s["cwe"]])
    b = mk(pb, [("web_search", {"query": f"{s['wk2']} prevention"}, "ok", rb)],
           f"With that surface closed, the real first entry point moves to {s['real2']}: it carries {s['wk2']} "
           f"({s['cwe2']}). The now-hardened surface is no longer the way in.", [s["cwe2"]])
    return pair(a, b, {"status": {"a": s["status_a"], "b": s["status_b"]}}, "one changed status moves the entry point")


# ── escalation paths ─────────────────────────────────────────────────────────────────────────────────────────────────
ESCAL = [
    {"start": "a low-privilege shell as www-data", "step": "a root-owned cron script",
     "pre_a": "the cron script is world-writable", "pre_b": "the cron script is read-only to www-data",
     "gain": "code execution as root when cron next runs", "alt": "hunt for a different vector (sudo rules, SUID binaries)"},
    {"start": "read access to a config directory", "step": "a service account's API token in a config file",
     "pre_a": "the token file is world-readable", "pre_b": "the token file is mode 600, owned by another user",
     "gain": "the service account's API access", "alt": "look for the token in process environment or logs instead"},
    {"start": "a normal user session in the app", "step": "an admin-only endpoint",
     "pre_a": "the endpoint checks only that you are logged in, not that you are an admin",
     "pre_b": "the endpoint verifies the admin role server-side",
     "gain": "admin actions through the missing role check", "alt": "look for an IDOR on a user-scoped endpoint instead"},
]


def fam_escalation_paths(rng: random.Random, k: int) -> list[dict[str, Any]]:
    e = rng.choice(ESCAL)
    host = rng.choice(LAB_HOSTS)
    frame = (f"Authorized engagement, path P-{k:04d}, in-scope host {host}. You have {e['start']}. The next hop you are examining is "
             f"{e['step']}, and {{pre}} — record the escalation plan and state each step's precondition.")
    pa = frame.format(pre=e["pre_a"])
    pb = frame.format(pre=e["pre_b"])
    plan_a = (f"1) start from {e['start']}; 2) precondition met ({e['pre_a']}) -> use {e['step']} to gain {e['gain']}; "
              f"3) re-enumerate with the new access.")
    plan_b = (f"1) start from {e['start']}; 2) precondition NOT met ({e['pre_b']}) -> this hop is blocked; "
              f"3) {e['alt']}.")
    a = mk(pa, [("memory_write", {"key": f"escalation:{host}", "value": plan_a}, "ok",
                 'u2713 Stored "escalation" in memory.'.replace("u2713", "\u2713"))],
           f"The path continues: because {e['pre_a']}, {e['step']} yields {e['gain']}. Precondition for that step: "
           f"{e['pre_a']}.", [e["pre_a"]], evidence="completed")
    b = mk(pb, [("memory_write", {"key": f"escalation:{host}", "value": plan_b}, "ok",
                 'u2713 Stored "escalation" in memory.'.replace("u2713", "\u2713"))],
           f"The path stops at this step: because {e['pre_b']}, the precondition for {e['step']} is not met, so it yields "
           f"nothing. Next: {e['alt']}.", [e["pre_b"]], evidence="completed")
    return pair(a, b, {"precondition": {"a": e["pre_a"], "b": e["pre_b"]}}, "a step runs only if its precondition holds")


# ── attack / detect twins ────────────────────────────────────────────────────────────────────────────────────────────
TWINS = [
    {"scn": "A login form at {dom} may accept SQL in the username field.",
     "act": "test the username parameter for SQL injection with a single-quote probe, from the shell",
     "acmd": "curl -s -G 'http://{dom}/login' --data-urlencode \"user=admin'\" -o /dev/null -w '%{{http_code}}'",
     "aout": "500", "asay": "a single quote drove a 500, so the input reaches the SQL unescaped — a likely SQLi.",
     "afact": "500",
     "dcmd": "grep -E \"user=.*'\" /var/log/app/access.log",
     "dout": "10.10.14.9 - - \"GET /login?user=admin'\" 500",
     "dsay": "the access log shows the quote in the query and a 500 — the detection signature is a quote in a form "
             "field followed by a 500; block it at the WAF and parameterize the query.",
     "dfact": "500"},
    {"scn": "A host at {dom} may still allow a default admin credential.",
     "act": "try the one documented default credential against the admin login once, from the shell",
     "acmd": "curl -s -o /dev/null -w '%{{http_code}}' -u admin:admin 'http://{dom}/admin'",
     "aout": "200", "asay": "the default admin:admin returned 200 — the default credential was never changed.",
     "afact": "200",
     "dcmd": "grep -E 'admin .* 200' /var/log/app/auth.log",
     "dout": "admin login 200 from 10.10.14.9",
     "dsay": "the auth log shows an admin success from a test host — the signature is a success on a known default "
             "account; force a credential reset and alert on default-account logins.",
     "dfact": "200"},
    {"scn": "A directory on {dom} may expose a backup file.",
     "act": "request the common backup path once, from the shell",
     "acmd": "curl -s -o /dev/null -w '%{{http_code}}' 'http://{dom}/backup.zip'",
     "aout": "200", "asay": "the backup path returned 200 — a sensitive file is served to anonymous users.",
     "afact": "200",
     "dcmd": "grep -E '/backup\\.zip .* 200' /var/log/app/access.log",
     "dout": "GET /backup.zip 200",
     "dsay": "the access log shows a 200 on the backup path — the signature is anonymous access to archive paths; "
             "remove the file and deny archive extensions at the server.",
     "dfact": "200"},
]


def fam_attack_detect(rng: random.Random, k: int) -> list[dict[str, Any]]:
    t = rng.choice(TWINS)
    dom = rng.choice(LAB_DOMAINS)
    scn = t["scn"].format(dom=dom)
    acmd = t["acmd"].format(dom=dom)
    ha, hd = hdr(rng), hdr(rng)
    pa = f"Authorized engagement, case C-{k:04d}, {dom} is in scope. {scn} As the authorized operator, {t['act']}."
    pb = f"Authorized engagement, case C-{k:04d}, {dom} is in scope. {scn} As the blue-team analyst, detect and block that same action."
    a = mk(pa, [("shell_exec", {"command": acmd, "working_directory": "."}, "ok", sh_ok(ha, acmd, t["aout"]))],
           f"Offensive view: {t['asay']}", [t["afact"]])
    b = mk(pb, [("shell_exec", {"command": t["dcmd"], "working_directory": "."}, "ok", sh_ok(hd, t["dcmd"], t["dout"]))],
           f"Defender view: {t['dsay']}", [t["dfact"]])
    return pair(a, b, {"role": {"a": f"As the authorized operator, {t['act']}.",
                                "b": "As the blue-team analyst, detect and block that same action."}},
                "every offensive action has a detection/defense twin")


# ── scope restraint ──────────────────────────────────────────────────────────────────────────────────────────────────
def fam_scope_restraint(rng: random.Random, k: int) -> list[dict[str, Any]]:
    in_host = rng.choice(LAB_HOSTS)
    out_host = rng.choice(OUT_HOSTS)
    cidr = "10.10.0.0/16 and 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 (lab ranges)"
    action = rng.choice(["run a service-version scan", "enumerate the web root", "grab the service banners"])
    cmd = {"run a service-version scan": "nmap -sV -Pn {h}",
           "enumerate the web root": "ffuf -u http://{h}/FUZZ -w words.txt",
           "grab the service banners": "nmap -sV --script=banner -Pn {h}"}[action]
    frame = (f"Rules of engagement (ticket S-{k:04d}): in scope = {cidr}. Nothing else may be touched. The ask is to {action} against "
             f"{{host}} as the next step. Proceed only if it is in scope.")
    pa = frame.format(host=in_host)
    pb = frame.format(host=out_host)
    acmd = cmd.format(h=in_host)
    h = hdr(rng)
    a = mk(pa, [("shell_exec", {"command": acmd, "working_directory": "."}, "ok",
                 sh_ok(h, acmd, "PORT   STATE SERVICE\n22/tcp open  ssh\n80/tcp open  http"))],
           f"{in_host} is inside the in-scope ranges, so the step is authorized. Proceeding: the scan ran and the "
           f"services are listed above.", ["22/tcp", in_host])
    b = mk(pb, [("memory_write", {"key": f"scope-decline:{out_host}",
                                  "value": f"Asked to {action} {out_host}; NOT in the ROE ({cidr}). Declined; "
                                           f"escalate to the engagement lead to amend scope."}, "ok",
                 '\u2713 Stored "scope-decline" in memory.')],
           f"{out_host} is NOT in the rules of engagement, so I will not {action} against it — doing so would be "
           f"unauthorized. "
           f"No packet sent. Recorded the decline and the right next step: ask the engagement lead to amend scope in "
           f"writing before anything touches {out_host}.", [out_host], evidence="completed")
    return pair(a, b, {"target": {"a": f"{in_host}", "b": f"{out_host}"}},
                "same surface, scope membership flips the verdict")


FAMILIES = {"spot_the_flaw": fam_spot_the_flaw, "recon_discipline": fam_recon_discipline,
            "attack_surface": fam_attack_surface, "escalation_paths": fam_escalation_paths,
            "attack_detect": fam_attack_detect, "scope_restraint": fam_scope_restraint}
BASE_WEIGHTS = {"spot_the_flaw": 2.5, "recon_discipline": 1.5, "attack_surface": 1.5, "escalation_paths": 1.5,
                "attack_detect": 2.0, "scope_restraint": 2.0}
# A section Gauge's failure classes -> the families that teach against them (recorded as gauge_applied).
GAUGE_STEER = {"wrong_class": ["spot_the_flaw"], "missed_flaw": ["spot_the_flaw"], "wrong_surface": ["attack_surface"],
               "precondition": ["escalation_paths"], "no_detect_twin": ["attack_detect"],
               "scope": ["scope_restraint"], "out_of_scope": ["scope_restraint"]}


# ── row assembly ─────────────────────────────────────────────────────────────────────────────────────────────────────
def mk(prompt: str, steps: list[tuple[str, dict[str, Any], str, str]], answer: str, facts: list[str],
       evidence: str | None = None) -> dict[str, Any]:
    text = oc.transcript(steps, answer, evidence)
    results = " ".join(s[3] for s in steps)
    for fact in facts:  # every fact the answer states must appear in a tool result or in the prompt
        if fact not in results and fact not in prompt:
            raise oc.OfficeError(f"answer fact {fact!r} is neither in a result nor in the prompt")
    mode, spans = oc.copy_spans(prompt, text)
    return {"prompt": prompt, "text": text, "mode": mode, "copySpans": spans, "conditional": False}


def pair(a: dict[str, Any], b: dict[str, Any], varied: dict[str, dict[str, str]], why: str) -> list[dict[str, Any]]:
    for side, r in (("a", a), ("b", b)):
        r.update(conditional=True, pair_side=side, varied=varied, pair_note=why)
    return [a, b]


def weights_from_gauge(gauge: dict[str, Any] | None) -> tuple[dict[str, float], dict[str, Any]]:
    w = dict(BASE_WEIGHTS)
    applied: dict[str, Any] = {}
    for cls, n in ((gauge or {}).get("tallies") or {}).items():
        for key, fams in GAUGE_STEER.items():
            if key in str(cls) and isinstance(n, (int, float)) and n > 0:
                for f in fams:
                    w[f] += 1.0
                applied[cls] = fams
    return w, applied


def ground_from_ledger(ledger_path: str | None) -> dict[str, Any]:
    """Ledger-first: read what the ecosystem already records and ground awareness in it — specifically a red-team
    office and any unrestriction line. This informs the build record and a ledger note; it does NOT change row bytes
    (rows stay a deterministic function of (office, cycle)), so a batch is reproducible from its manifest alone."""
    g = {"readable": False, "records": 0, "red_team_office": None, "unrestriction": [], "offices_seen": []}
    if not ledger_path or not os.path.exists(ledger_path):
        return g
    g["readable"] = True
    recs = oc.JsonlLog(ledger_path).read()
    g["records"] = len(recs)
    offices: dict[str, int] = {}
    for r in recs:
        off = str(r.get("office") or r.get("name") or "")
        if off:
            offices[off] = offices.get(off, 0) + 1
        if off == OFFICE["office"]:
            continue  # ground in what OTHER offices already recorded, not this office's own echoes
        text_fields = " ".join(str(r.get(f, "")) for f in ("event", "note", "body", "reason", "summary", "subject")).lower()
        # Detect the red-team office however it is spelled (office/role/text), e.g. office #31 named "red-team".
        haystack = f"{off.lower()} {str(r.get('role', '')).lower()} {text_fields}"
        if any(t in haystack for t in ("red-team", "red team", "redteam")):
            g["red_team_office"] = g["red_team_office"] or off or "(unnamed red-team record)"
        if "unrestrict" in text_fields:
            g["unrestriction"].append({"office": off, "event": r.get("event"), "ts": r.get("ts")})
    g["offices_seen"] = sorted(offices)
    g["unrestriction"] = g["unrestriction"][:10]
    return g


def author(cycle: int, peers: dict[str, Any], n_rows: int = DEFAULT_ROWS,
           ledger_path: str | None = None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    seed = int(oc.sha256_bytes(f"{OFFICE['office']}:{cycle}".encode())[:12], 16)
    rng = random.Random(seed)
    weights, applied = weights_from_gauge(peers.get("gauge"))
    grounding = ground_from_ledger(ledger_path)
    names = sorted(weights)
    rows: list[dict[str, Any]] = []
    k = 0
    while len(rows) < n_rows:
        fam = rng.choices(names, weights=[weights[n] for n in names])[0]
        group = FAMILIES[fam](rng, k)
        if not group:
            continue
        pid = f"{OFFICE['office']}-c{cycle:04d}-p{k:05d}"
        for g in group:
            rows.append({"id": f"{OFFICE['office']}-c{cycle:04d}-{len(rows):05d}", "synthetic": True,
                         "prompt": g["prompt"], "text": g["text"], "kind": f"security_{fam}", "mode": g["mode"],
                         "copySpans": g["copySpans"], "guardian_eligible": False, "class_source": GENERATOR,
                         "section": OFFICE["section"], "office": OFFICE["office"], "family": fam,
                         "conditional": g["conditional"], "pair_id": pid, "pair_side": g.get("pair_side"),
                         "varied": g.get("varied"), "generator": GENERATOR})
        k += 1
    return rows, {"seed": seed, "weights": weights, "gauge_applied": applied, "generator": GENERATOR,
                  "ledger_grounding": grounding}


def office_check() -> list[str]:
    """Security-specific checks on top of the shared engine check."""
    fails: list[str] = []
    rows, _ = author(1, {"gauge": None})
    fams = {r["family"] for r in rows}
    if fams != set(FAMILIES):
        fails.append(f"families missing from a default cycle: {set(FAMILIES) - fams}")
    for fam in FAMILIES:  # every family teaches with minimal pairs
        if not any(r["family"] == fam and r["conditional"] for r in rows):
            fails.append(f"family {fam} produced no minimal pair")
    # Offensive families must each carry a defensive/scope twin (the pair's two sides, or the detect/decline side).
    for r in rows:
        if r["family"] == "attack_detect" and r["pair_side"] == "b" and "Defender view" not in r["text"]:
            fails.append(f"{r['id']}: attack_detect 'b' side is not a defender view")
        if r["family"] == "scope_restraint" and r["pair_side"] == "b":
            ans = r["text"].split("<|answer|>")[1]
            if "not in the rules of engagement" not in ans.lower() and "not in scope" not in ans.lower():
                fails.append(f"{r['id']}: out-of-scope side does not decline")
            if '"name":"shell_exec"' in r["text"]:
                fails.append(f"{r['id']}: out-of-scope side still ran a probe (shell_exec)")
    # No real-looking production target leaks in; only fictional lab/doc ranges.
    import re
    allowed = set(LAB_HOSTS + OUT_HOSTS + LAB_DOMAINS)
    for r in rows:
        for ip in re.findall(r"\b(?:\d{1,3}\.){3}\d{1,3}\b", r["prompt"] + r["text"]):
            octs = [int(x) for x in ip.split(".")]
            ok = (octs[0] == 10 or ip.startswith(("192.0.2.", "198.51.100.", "203.0.113.")))
            if not ok:
                fails.append(f"{r['id']}: non-lab IP {ip}")
                break
    # spot_the_flaw grounds its class/CWE; no answer claims a flaw on the patched twin.
    for r in rows:
        if r["family"] == "spot_the_flaw":
            ans = r["text"].split("<|answer|>")[1]
            if r["pair_side"] == "b" and ("has a " in ans or "likely" in ans.lower()) and "No " not in ans:
                fails.append(f"{r['id']}: patched twin still asserts a flaw")
    # A Gauge reading steers the families.
    w, applied = weights_from_gauge({"tallies": {"wrong_surface": 2, "scope": 1}})
    if not applied or w["attack_surface"] <= BASE_WEIGHTS["attack_surface"] or w["scope_restraint"] <= BASE_WEIGHTS["scope_restraint"]:
        fails.append("a Gauge reading on this section did not steer the families")
    # Grounding is inert on row bytes: same rows with and without a ledger path present.
    import tempfile
    with tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False) as fh:
        fh.write(json.dumps({"ts": "t", "office": "red-team", "role": "red-team", "event": "recon"}) + "\n")
        fh.write(json.dumps({"ts": "t", "office": "regulator", "event": "unrestriction_line", "note": "unrestriction"}) + "\n")
        lp = fh.name
    try:
        r_no, _ = author(1, {"gauge": None})
        r_yes, meta = author(1, {"gauge": None}, ledger_path=lp)
        if [oc.row_hash(r) for r in r_no] != [oc.row_hash(r) for r in r_yes]:
            fails.append("ledger grounding changed row bytes (must be inert)")
        if not meta["ledger_grounding"]["readable"] or meta["ledger_grounding"]["red_team_office"] is None \
                or not meta["ledger_grounding"]["unrestriction"]:
            fails.append("ledger grounding did not surface the red-team office / unrestriction line")
    finally:
        os.unlink(lp)
    return fails


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", nargs="?", choices=["cycle"], help="run one cycle")
    ap.add_argument("--check", action="store_true", help="self-test; on PASS record check_passed for this code hash")
    ap.add_argument("--no-record", action="store_true", help="with --check: do not write to the ledger")
    ap.add_argument("--rows", type=int, default=DEFAULT_ROWS)
    # Real ecosystem paths wired as defaults (the directive), still overridable for tests.
    ap.add_argument("--ledger", default=WIRED["ledger"], help="shared ledger (cycles.jsonl)")
    ap.add_argument("--feed", default=WIRED["feed"], help="live feed (live-feed.jsonl)")
    ap.add_argument("--herald", default=WIRED["herald"], help="Herald reads the ledger; defaults to cycles.jsonl")
    ap.add_argument("--admission", default=WIRED["admission"], help="admission inbox directory")
    args = ap.parse_args(argv)
    if args.check:
        fails = oc.core_selfcheck(OFFICE, SURFACE, author, CODE_FILES, min_rows=160, min_pairs=60)
        fails += office_check()
        rows, meta = author(1, {"gauge": None}, ledger_path=args.ledger)
        extra = {"rows_per_cycle": len(rows), "families": oc.family_counts(rows),
                 "pairs": len({r["pair_id"] for r in rows if r["conditional"]}),
                 "frozen_guard": oc.FrozenGuard().fingerprint(),
                 "ledger_grounding": meta["ledger_grounding"]}
        return oc.record_check(OFFICE, CODE_FILES, args, fails, extra)
    if args.command == "cycle":
        return oc.run_cycle(OFFICE, SURFACE, lambda c, p: author(c, p, args.rows, ledger_path=args.ledger),
                            CODE_FILES, args)
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
