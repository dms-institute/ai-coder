#!/bin/bash
# Turns on "Sign in with Google" for AI Coder (aicoder.dmsinstitute.org).
# Asks for the Google OAuth client ID and secret, saves them in config.json (backed up first),
# restarts the gateway, and checks that the Google button now shows on the sign-in page.
set -euo pipefail
DIR=$HOME/.t3/aicoder-users
CONFIG=$DIR/config.json

read -rp "Google OAuth client ID: " client_id
read -rsp "Google OAuth client secret (hidden): " client_secret
echo
[[ $client_id == *.apps.googleusercontent.com ]] || { echo "That doesn't look like a client ID (it ends in .apps.googleusercontent.com)." >&2; exit 1; }
[[ -n $client_secret ]] || { echo "The secret is empty." >&2; exit 1; }

cp -p "$CONFIG" "$CONFIG.bak.$(date +%s)"
CLIENT_ID=$client_id CLIENT_SECRET=$client_secret python3 -I - "$CONFIG" <<'EOF'
import json, os, sys
path = sys.argv[1]
config = json.load(open(path))
config["google"] = {"clientId": os.environ["CLIENT_ID"], "clientSecret": os.environ["CLIENT_SECRET"]}
tmp = path + ".tmp"
with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
    json.dump(config, f, indent=2)
os.replace(tmp, path)
EOF

systemctl --user restart aicoder-gateway.service
sleep 2
if curl -s http://127.0.0.1:3772/_account/login | grep -q '/_account/google'; then
  echo "Done: 'Sign in with Google' is on at https://aicoder.dmsinstitute.org/_account/login"
else
  echo "Saved, but the Google button isn't showing yet. Check $DIR/gateway.log" >&2
  exit 1
fi
