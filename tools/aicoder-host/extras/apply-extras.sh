#!/bin/bash
# Installs the AI Coder extras into every installed runtime: the add-on script, the "AI" icons and
# the patched app files (patch-client.py). Safe to run again; run it after installing a new build.
set -euo pipefail
DIR=$(dirname "$(readlink -f "$0")")
for client in "$HOME"/.t3/runtime/versions/*/client; do
  [ -f "$client/index.html" ] || continue
  /usr/bin/python3 -I "$DIR/patch-goal-limit.py" "${client%/client}/t3" || echo "patch-goal-limit.py: skipped (a build from current source already has this change)"
  /usr/bin/python3 -I "$DIR/patch-auto-continue.py" "${client%/client}/t3" || echo "patch-auto-continue.py: skipped (a build from current source already has this change)"
  /usr/bin/python3 -I "$DIR/patch-switch-any-error.py" "${client%/client}/t3" || echo "patch-switch-any-error.py: skipped (a build from current source already has this change)"
  /usr/bin/python3 -I "$DIR/patch-handoff-no-reread.py" "${client%/client}/t3" || echo "patch-handoff-no-reread.py: skipped (a build from current source already has this change)"
  cp "$DIR/aicoder-extras.js" "$client/aicoder-extras.js.tmp" && mv "$client/aicoder-extras.js.tmp" "$client/aicoder-extras.js"
  for icon in "$DIR"/icons/*; do cp "$icon" "$client/.icon.tmp" && mv "$client/.icon.tmp" "$client/$(basename "$icon")"; done
  if [ "${1:-}" = --repatch ] || ! ls -d "$client"/assets-p* >/dev/null 2>&1; then /usr/bin/python3 -I "$DIR/patch-client.py" "$client"; fi
  extras_hash=$(sha256sum "$client/aicoder-extras.js" | cut -c1-16)
  /usr/bin/python3 -I - "$client/index.html" "$extras_hash" <<'PYHTML'
import hashlib
import json
import re
import sys
from pathlib import Path
index = Path(sys.argv[1])
html = index.read_text()
branding = "ai-coder-2"
for resource in ("manifest.webmanifest", "apple-touch-icon.png", "favicon.ico"):
    html = re.sub(r'(?<=href=")/' + re.escape(resource) + r'(?:\?[^"]*)?(?=")',
                  f"/{resource}?v={branding}", html)
# Sharp tab icons: a vector favicon first, then large PNGs, then the .ico fallback.
icon_links = (
    f'<link rel="icon" type="image/svg+xml" href="/favicon.svg?v={branding}" />\n'
    f'    <link rel="icon" type="image/png" sizes="192x192" href="/icon-192x192.png?v={branding}" />\n'
    f'    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png?v={branding}" />\n'
    f'    <link rel="icon" href="/favicon.ico?v={branding}" sizes="any" />'
)
html = re.sub(r'[ \t]*<link rel="icon"[^>]*>\n?', '', html)
html = re.sub(r'([ \t]*)(<link rel="apple-touch-icon")', lambda m: m.group(1) + icon_links + "\n" + m.group(1) + m.group(2), html, count=1)
manifest = index.with_name("manifest.webmanifest")
if manifest.is_file():
    data = json.loads(manifest.read_text())
    data.update(name="AI Coder", short_name="AI Coder")
    data["icons"] = [
        {"src": f"/{name}.png?v={branding}", "sizes": size, "type": "image/png", "purpose": "any"}
        for name, size in (("icon-192x192", "192x192"), ("icon-512x512", "512x512"))
    ]
    tmp = manifest.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    tmp.replace(manifest)

tag = f'<script src="/aicoder-extras.js?v={sys.argv[2]}" defer></script>'
# Drop every earlier tag, whatever its version: a leftover one runs first with an old build stamp,
# and the "AI Coder was updated" notice then comes back after every reload.
html = re.sub(r'[ \t]*<script\b[^>]*\bsrc="/aicoder-extras\.js[^"]*"[^>]*></script>\n?', "", html)
updated = html.replace("</head>", f"    {tag}\n  </head>", 1)
# Hash the normalized HTML so the embedded stamp does not change the hash on restart.
build = hashlib.sha256(updated.encode()).hexdigest()[:16]
updated = updated.replace(tag, tag.replace(" defer>", f' data-build="{build}" defer>'), 1)
if updated != index.read_text():
    tmp = index.with_suffix(".html.tmp")
    tmp.write_text(updated)
    tmp.replace(index)
stamp = index.with_name("aicoder-build.txt")
tmp = stamp.with_suffix(".txt.tmp")
tmp.write_text(build + "\n")
tmp.replace(stamp)
PYHTML
  echo "extras installed in $client"
done
