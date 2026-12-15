#!/bin/bash
# Separate AI Coder accounts: each person gets their own server with their own chats, settings,
# provider sign-ins and home folder, at https://aicoder-<name>.dmsinstitute.org.
#
#   aicoder-user.sh add <name> [--no-domain]   create and start it, print a sign-in link
#   aicoder-user.sh link <name>                print a new one-time sign-in link
#   aicoder-user.sh list                       show accounts
#   aicoder-user.sh remove <name>              stop it and remove its address (keeps its data)
#
# Every account runs as the same Linux user, so agents in one account could still read files
# elsewhere on this PC by full path. Give accounts only to people you trust with this computer.
set -euo pipefail
ROOT=$HOME/.t3/aicoder-users
MAIN_VERSIONS=$HOME/.t3/runtime/versions
CF_TOKEN_FILE=${CF_TOKEN_FILE:?set CF_TOKEN_FILE to the Cloudflare API token file}
CF_ACCOUNT=${CF_ACCOUNT:?set CF_ACCOUNT}
CF_TUNNEL=${CF_TUNNEL:?set CF_TUNNEL}
CF_ZONE=${CF_ZONE:?set CF_ZONE}
DOMAIN=dmsinstitute.org
FIRST_PORT=3780

die() { echo "error: $*" >&2; exit 1; }
cf() { curl -s -H "Authorization: Bearer $(cat "$CF_TOKEN_FILE")" -H 'Content-Type: application/json' "$@"; }
unit() { echo "aicoder-user-$1.service"; }
host_of() { echo "aicoder-$1.$DOMAIN"; }
check_name() { [[ $1 =~ ^[a-z][a-z0-9-]{0,30}$ ]] || die "name must be lowercase letters, digits or dashes"; }

# Hardlinked copy of the newest installed build, so the main server's cleanup never removes it.
runtime() {
  local version; version=$(ls "$MAIN_VERSIONS" | sort -V | tail -1)
  [ -n "$version" ] || die "no AI Coder build installed"
  local target=$ROOT/runtime/$version
  if [ ! -x "$target/t3" ]; then
    mkdir -p "$ROOT/runtime"
    cp -al "$MAIN_VERSIONS/$version" "$target.tmp" && mv "$target.tmp" "$target"
  fi
  echo "$target"
}

free_port() {
  local port=$FIRST_PORT
  while ss -ltn "( sport = :$port )" | grep -q LISTEN || grep -qs "^PORT=$port$" "$ROOT"/*/account.env; do
    port=$((port + 1))
  done
  echo "$port"
}

tunnel_route() { # add|remove <host> [port]
  python3 -I - "$1" "$2" "${3:-0}" "$CF_TOKEN_FILE" "$CF_ACCOUNT" "$CF_TUNNEL" <<'EOF'
import json, sys, urllib.request
action, host, port, token_file, account, tunnel = sys.argv[1:7]
url = f"https://api.cloudflare.com/client/v4/accounts/{account}/cfd_tunnel/{tunnel}/configurations"
headers = {"Authorization": "Bearer " + open(token_file).read().strip(), "Content-Type": "application/json"}
config = json.load(urllib.request.urlopen(urllib.request.Request(url, headers=headers)))["result"]["config"]
ingress = [rule for rule in config["ingress"] if rule.get("hostname") != host]
if action == "add":
    ingress.insert(len(ingress) - 1, {"hostname": host, "service": f"http://host.docker.internal:{port}", "originRequest": {}})
config["ingress"] = ingress
request = urllib.request.Request(url, data=json.dumps({"config": config}).encode(), headers=headers, method="PUT")
result = json.load(urllib.request.urlopen(request))
if not result["success"]: sys.exit(f"tunnel update failed: {result['errors']}")
EOF
}

dns_add() {
  local name=${1%%.$DOMAIN}
  local existing; existing=$(cf "https://api.cloudflare.com/client/v4/zones/$CF_ZONE/dns_records?name=$1" | python3 -I -c 'import json,sys;print(len(json.load(sys.stdin)["result"]))')
  [ "$existing" != 0 ] && return
  cf -X POST "https://api.cloudflare.com/client/v4/zones/$CF_ZONE/dns_records" \
    --data "{\"type\":\"CNAME\",\"name\":\"$name\",\"content\":\"$CF_TUNNEL.cfargotunnel.com\",\"proxied\":true,\"comment\":\"AI Coder account\"}" |
    python3 -I -c 'import json,sys;d=json.load(sys.stdin);sys.exit(0 if d["success"] else "dns failed: %s" % d["errors"])'
}

dns_remove() {
  for id in $(cf "https://api.cloudflare.com/client/v4/zones/$CF_ZONE/dns_records?name=$1" | python3 -I -c 'import json,sys;print(" ".join(r["id"] for r in json.load(sys.stdin)["result"]))'); do
    cf -X DELETE "https://api.cloudflare.com/client/v4/zones/$CF_ZONE/dns_records/$id" >/dev/null
  done
}

sign_in_link() {
  local name=$1; . "$ROOT/$name/account.env"
  local base=http://localhost:$PORT
  [ "${DOMAIN_ON:-1}" = 1 ] && base=https://$(host_of "$name")
  "$RUNTIME/t3" auth pairing create --base-dir "$ROOT/$name" --ttl 24h --label "$name" --base-url "$base" 2>&1 |
    grep -o 'http[^ ]*pair[^ ]*' || die "could not create a sign-in link"
}

case "${1:-}" in
  add)
    name=${2:-}; check_name "$name"; domain_on=1; [ "${3:-}" = --no-domain ] && domain_on=0
    dir=$ROOT/$name
    [ -e "$dir/account.env" ] && die "account $name already exists (use: link $name)"
    rt=$(runtime); port=$(free_port)
    mkdir -p "$dir/home"
    printf 'PORT=%s\nRUNTIME=%s\nDOMAIN_ON=%s\n' "$port" "$rt" "$domain_on" > "$dir/account.env"
    mkdir -p "$HOME/.config/systemd/user"
    cat > "$HOME/.config/systemd/user/$(unit "$name")" <<EOF
[Unit]
Description=AI Coder account $name

[Service]
Type=simple
WorkingDirectory=$dir/home
Environment=HOME=$dir/home
Environment=T3CODE_HOME=$dir
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$rt/t3 serve --mode web --host $([ "$domain_on" = 1 ] && echo 0.0.0.0 || echo 127.0.0.1) --port $port --base-dir $dir --no-browser
Restart=always
RestartSec=5
CPUWeight=200
StandardOutput=append:$dir/server.log
StandardError=append:$dir/server.log

[Install]
WantedBy=default.target
EOF
    systemctl --user daemon-reload
    systemctl --user enable --now "$(unit "$name")" >/dev/null 2>&1
    for _ in $(seq 60); do
      [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")" = 200 ] && break; sleep 1
    done
    [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")" = 200 ] || die "server did not start; see $dir/server.log"
    if [ "$domain_on" = 1 ]; then tunnel_route add "$(host_of "$name")" "$port"; dns_add "$(host_of "$name")"; fi
    echo "account $name is running on port $port"
    [ "$domain_on" = 1 ] && echo "address: https://$(host_of "$name")"
    echo "one-time sign-in link (24 h): $(sign_in_link "$name")"
    ;;
  link) name=${2:-}; check_name "$name"; [ -e "$ROOT/$name/account.env" ] || die "no account $name"; sign_in_link "$name" ;;
  list)
    for env in "$ROOT"/*/account.env; do
      [ -e "$env" ] || continue
      name=$(basename "$(dirname "$env")"); . "$env"
      echo "$name  port $PORT  $(systemctl --user is-active "$(unit "$name")")  $([ "${DOMAIN_ON:-1}" = 1 ] && echo "https://$(host_of "$name")")"
    done ;;
  remove)
    name=${2:-}; check_name "$name"; [ -e "$ROOT/$name/account.env" ] || die "no account $name"
    . "$ROOT/$name/account.env"
    systemctl --user disable --now "$(unit "$name")" >/dev/null 2>&1 || true
    rm -f "$HOME/.config/systemd/user/$(unit "$name")"; systemctl --user daemon-reload
    if [ "${DOMAIN_ON:-1}" = 1 ]; then tunnel_route remove "$(host_of "$name")"; dns_remove "$(host_of "$name")"; fi
    mv "$ROOT/$name/account.env" "$ROOT/$name/account.env.removed"
    echo "account $name stopped and its address removed; its chats stay in $ROOT/$name" ;;
  *) sed -n '2,12p' "$0"; exit 1 ;;
esac
