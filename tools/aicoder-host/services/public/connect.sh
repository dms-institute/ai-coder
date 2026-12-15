#!/usr/bin/env bash
# AI Coder connector. Installs AI Coder on this computer and connects it to your account at
# https://aicoder.dmsinstitute.org, so you can open it from any device.
#
#   curl -fsSL https://aicoder.dmsinstitute.org/connect.sh | AICODER_KEY=<your key> bash
#
# Commands (after install: ~/.aicoder/bin/aicoder-connect <command>):
#   install     install or update, then start (default)
#   status      show whether AI Coder is running and connected
#   restart     restart AI Coder and the connection
#   uninstall   stop and remove the services (keeps your chats in ~/.aicoder/data)
#   run         the connection loop the background service runs (not for direct use)
#
# Needs: Linux x86_64 with systemd, curl, tar, python3. Everything goes in ~/.aicoder; no sudo.
set -euo pipefail

BASE_URL=${AICODER_URL:-https://aicoder.dmsinstitute.org}
HOME_DIR=${AICODER_HOME:-$HOME/.aicoder}
BIN=$HOME_DIR/bin
DATA=$HOME_DIR/data
RUNTIMES=$HOME_DIR/runtime
KEY_FILE=$HOME_DIR/connector.key
PORT_FILE=$HOME_DIR/port
UNITS=$HOME/.config/systemd/user

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
key() { cat "$KEY_FILE"; }
api() { curl -fsS --max-time 30 -H "Authorization: Bearer $(key)" "$@"; }
# Large downloads: no overall time limit, but give up if it stalls for a minute.
fetch() { curl -fsS --speed-limit 1024 --speed-time 60 -H "Authorization: Bearer $(key)" "$@"; }
json_get() { python3 -c 'import json,sys; d=json.load(sys.stdin); v=d.get(sys.argv[1]); print("" if v is None else v)' "$1"; }
current_version() { [ -L "$RUNTIMES/current" ] && basename "$(readlink -f "$RUNTIMES/current")" || true; }
port() { cat "$PORT_FILE"; }

free_port() {
  local p=3773
  while (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; do p=$((p + 1)); done
  echo "$p"
}

install_runtime() {
  local latest; latest=$(curl -fsS --max-time 30 "$BASE_URL/_account/api/version" | json_get version)
  [ -n "$latest" ] || die "could not reach $BASE_URL"
  if [ "$(current_version)" = "$latest" ]; then return 1; fi
  say "Downloading AI Coder $latest (about 180 MB)…"
  local tmp="$RUNTIMES/.download-$latest"
  rm -rf "$tmp" && mkdir -p "$tmp"
  fetch "$BASE_URL/_account/download/runtime" | tar -xzf - -C "$tmp" || die "download failed"
  [ -x "$tmp/t3" ] || die "download is incomplete"
  rm -rf "${RUNTIMES:?}/$latest" && mv "$tmp" "$RUNTIMES/$latest"
  ln -sfn "$RUNTIMES/$latest" "$RUNTIMES/current"
  # Keep the previous version only.
  ls -1 "$RUNTIMES" | grep -v -e '^current$' -e "^$latest$" | sort -V | head -n -1 | while read -r old; do rm -rf "${RUNTIMES:?}/$old"; done
  return 0
}

install_cloudflared() {
  if [ -x "$BIN/cloudflared" ]; then return; fi
  if command -v cloudflared >/dev/null 2>&1; then ln -sf "$(command -v cloudflared)" "$BIN/cloudflared"; return; fi
  say "Downloading cloudflared…"
  fetch "$BASE_URL/_account/download/cloudflared" -o "$BIN/cloudflared.tmp" || die "cloudflared download failed"
  chmod +x "$BIN/cloudflared.tmp" && mv "$BIN/cloudflared.tmp" "$BIN/cloudflared"
}

write_units() {
  mkdir -p "$UNITS"
  cat > "$UNITS/aicoder-server.service" <<EOF
[Unit]
Description=AI Coder server

[Service]
Type=simple
WorkingDirectory=%h
Environment=T3CODE_HOME=$DATA
Environment=PATH=$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$RUNTIMES/current/t3 serve --mode web --host 127.0.0.1 --port $(port) --base-dir $DATA --no-browser
Restart=always
RestartSec=5
StandardOutput=append:$HOME_DIR/server.log
StandardError=append:$HOME_DIR/server.log

[Install]
WantedBy=default.target
EOF
  cat > "$UNITS/aicoder-connector.service" <<EOF
[Unit]
Description=AI Coder connection to $BASE_URL
After=aicoder-server.service network-online.target

[Service]
Type=simple
Environment=AICODER_URL=$BASE_URL
Environment=AICODER_HOME=$HOME_DIR
ExecStart=$BIN/aicoder-connect run
Restart=always
RestartSec=10
StandardOutput=append:$HOME_DIR/connector.log
StandardError=append:$HOME_DIR/connector.log

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
}

cmd_install() {
  [ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] || die "AI Coder currently runs on Linux x86_64 only"
  for tool in curl tar python3 systemctl; do command -v "$tool" >/dev/null || die "$tool is required"; done
  systemctl --user show-environment >/dev/null 2>&1 || die "systemd user services aren't available in this session"
  mkdir -p "$BIN" "$DATA" "$RUNTIMES"
  chmod 700 "$HOME_DIR"
  if [ -n "${AICODER_KEY:-}" ]; then (umask 077; printf '%s' "$AICODER_KEY" > "$KEY_FILE"); fi
  [ -s "$KEY_FILE" ] || die "no connector key. Get one at $BASE_URL/_account/home, then run: curl -fsSL $BASE_URL/connect.sh | AICODER_KEY=<key> bash"
  # Check the key before downloading anything.
  local check; check=$(curl -sS --max-time 30 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $(key)" "$BASE_URL/_account/download/nothing")
  [ "$check" != 401 ] || die "that connector key isn't valid. Make a new one at $BASE_URL/_account/home"
  curl -fsS --max-time 30 "$BASE_URL/connect.sh" -o "$BIN/aicoder-connect.tmp" && chmod +x "$BIN/aicoder-connect.tmp" && mv "$BIN/aicoder-connect.tmp" "$BIN/aicoder-connect"
  [ -s "$PORT_FILE" ] || free_port > "$PORT_FILE"
  install_runtime || say "AI Coder $(current_version) is up to date."
  install_cloudflared
  write_units
  systemctl --user enable aicoder-server.service aicoder-connector.service >/dev/null 2>&1
  systemctl --user restart aicoder-server.service aicoder-connector.service
  say "Waiting for AI Coder to start…"
  for _ in $(seq 60); do curl -fsS -o /dev/null "http://127.0.0.1:$(port)/" 2>/dev/null && break; sleep 1; done
  curl -fsS -o /dev/null "http://127.0.0.1:$(port)/" || die "AI Coder didn't start. See $HOME_DIR/server.log"
  say "Connecting to $BASE_URL…"
  for _ in $(seq 60); do grep -q 'connected as' "$HOME_DIR/connector.log" 2>/dev/null && break; sleep 1; done
  if grep -q 'connected as' "$HOME_DIR/connector.log" 2>/dev/null; then
    say "Done. Open $BASE_URL and sign in — your AI Coder is there."
  else
    say "AI Coder is running but not connected yet. Check: $BIN/aicoder-connect status"
  fi
  if ! loginctl show-user "$USER" 2>/dev/null | grep -q '^Linger=yes'; then
    echo
    echo "Optional: to keep AI Coder running while you're logged out, run once: sudo loginctl enable-linger $USER"
  fi
}

cmd_run() {
  [ -s "$KEY_FILE" ] || die "no connector key"
  local log="$HOME_DIR/tunnel.log" url="" announced=""
  : > "$log"
  "$BIN/cloudflared" tunnel --no-autoupdate --url "http://127.0.0.1:$(port)" >"$log" 2>&1 &
  local tunnel=$!
  trap 'kill $tunnel 2>/dev/null' EXIT
  for _ in $(seq 60); do
    url=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$log" | head -1 || true)
    [ -n "$url" ] && break
    kill -0 "$tunnel" 2>/dev/null || die "cloudflared stopped: $(tail -3 "$log")"
    sleep 1
  done
  [ -n "$url" ] || die "no tunnel address from cloudflared"
  local pairing="[]"
  while kill -0 "$tunnel" 2>/dev/null; do
    local version; version=$(current_version)
    local body; body=$(python3 -c 'import json,sys; print(json.dumps({"url":sys.argv[1],"version":sys.argv[2],"pairing":json.loads(sys.argv[3])}))' "$url" "$version" "$pairing")
    local reply
    if reply=$(api -X POST -H 'content-type: application/json' --data "$body" "$BASE_URL/_account/api/heartbeat" 2>&1); then
      pairing="[]"
      [ "$announced" = "$url" ] || { echo "$(date -Is) connected as $url"; announced=$url; }
      local want latest; want=$(printf '%s' "$reply" | json_get want); latest=$(printf '%s' "$reply" | json_get latestVersion)
      if [ "${want:-0}" -gt 0 ]; then
        # One-time sign-in tokens, so a browser signed in to your account can open this AI Coder.
        local tokens=() t
        for _ in $(seq "$want"); do
          t=$("$RUNTIMES/current/t3" auth pairing create --base-dir "$DATA" --ttl 30m --label "aicoder.dmsinstitute.org" --json 2>/dev/null | python3 -c 'import json,sys; s=sys.stdin.read(); print(json.loads(s[s.index("{"):]).get("credential",""))' || true)
          [ -n "$t" ] && tokens+=("$t")
        done
        pairing=$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1:]))' "${tokens[@]}")
        continue
      fi
      if [ -n "$latest" ] && [ "$latest" != "$version" ]; then
        echo "$(date -Is) updating AI Coder $version -> $latest"
        if install_runtime; then systemctl --user restart aicoder-server.service; fi
      fi
    else
      echo "$(date -Is) heartbeat failed: $reply"
      case $reply in *401*) die "connector key no longer valid; run the install command again with a new key";; esac
    fi
    sleep 15
  done
  die "cloudflared stopped: $(tail -3 "$log")"
}

cmd_status() {
  printf 'AI Coder %s on port %s: %s\n' "$(current_version)" "$(port 2>/dev/null || echo '?')" "$(systemctl --user is-active aicoder-server.service 2>/dev/null || true)"
  printf 'Connection: %s\n' "$(systemctl --user is-active aicoder-connector.service 2>/dev/null || true)"
  grep -E 'connected as|failed|error|updating' "$HOME_DIR/connector.log" 2>/dev/null | tail -3 || true
}

cmd_uninstall() {
  systemctl --user disable --now aicoder-connector.service aicoder-server.service >/dev/null 2>&1 || true
  rm -f "$UNITS/aicoder-connector.service" "$UNITS/aicoder-server.service"
  systemctl --user daemon-reload
  rm -rf "$RUNTIMES" "$BIN" "$KEY_FILE"
  say "Removed. Your chats and settings are still in $DATA; delete that folder to remove them too."
}

case "${1:-install}" in
  install) cmd_install ;;
  run) cmd_run ;;
  status) cmd_status ;;
  restart) systemctl --user restart aicoder-server.service aicoder-connector.service && cmd_status ;;
  uninstall) cmd_uninstall ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
