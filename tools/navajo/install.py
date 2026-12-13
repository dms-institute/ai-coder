"""Install the room into the AI Coder accounts gateway and its existing client."""
from pathlib import Path
import hashlib
import json
import re
import shutil
import subprocess

home = Path.home()
source = Path(__file__).resolve().parent
public = source.parents[1] / "apps/web/public"
accounts = home / ".t3/aicoder-users"
gateway = accounts / "gateway.mjs"
profile = home / ".local/share/navajo"
profile.mkdir(exist_ok=True, mode=0o700)
if not (profile / "guest.json").is_file():
    raise SystemExit("Place the paired guest.json in ~/.local/share/navajo first.")
for name in ("gateway.mjs", "draft.mjs", "navajo.mjs", "verify.mjs", "README.md"):
    shutil.copyfile(source / name, profile / name)

def replace(path, text):
    tmp = path.with_name(path.stem + ".new" + path.suffix)
    tmp.write_text(text)
    if path.suffix in (".mjs", ".js"):
        subprocess.run(["node", "--check", tmp], check=True)
    tmp.replace(path)

body = gateway.read_text()
if 'p === "/_account/navajo"' not in body:
    marker = '  const signedIn = sessionUser(req);\n  const p = url.pathname;'
    if body.count(marker) != 1:
        raise SystemExit("Gateway account handler has changed. Check the integration point.")
    route = '''
  if (p === "/_account/navajo") {
    const allowed = Boolean(signedIn && accounts[signedIn]?.owner && profileOf(req) === "personal");
    const { navajoRequest } = await import(path.join(os.homedir(), ".local/share/navajo/gateway.mjs"));
    return navajoRequest(req, res, { allowed, origin: publicUrl, json, readBody });
  }'''
    shutil.copyfile(gateway, gateway.with_suffix(".before-navajo.mjs"))
    replace(gateway, body.replace(marker, marker + route))

for client in (home / ".t3/runtime/versions").glob("*/client"):
    index = client / "index.html"
    if not index.exists():
        continue
    html = index.read_text()
    template = (public / "navajo.html").read_text()
    script = (public / "navajo.js").read_text().replace(
        "let template = null;", "let template = " + json.dumps(template) + ";", 1
    )
    if 'src="/navajo.js"' not in html:
        script += "\n" + (source / "installed-sidebar.js").read_text()
        tag = '<script defer src="/navajo.js?v=' + hashlib.sha256(script.encode()).hexdigest()[:16] + '"></script>'
        html = re.sub(r'<script defer src="/navajo.js\?v=[0-9a-f]+"></script>', '', html)
        html = html.replace("</head>", tag + "</head>", 1)
    replace(client / "navajo.js", script)
    replace(client / "navajo.html", (public / "navajo.html").read_text())
    # Match the accounts gateway's build check so existing tabs see this update.
    stamp = r' data-build="[0-9a-f]{16}"'
    if re.search(stamp, html):
        normalized = re.sub(stamp, "", html, count=1)
        build = hashlib.sha256(normalized.encode()).hexdigest()[:16]
        replace(index, re.sub(stamp, f' data-build="{build}"', html, count=1))
        replace(client / "aicoder-build.txt", build + "\n")
    else:
        replace(index, html)
