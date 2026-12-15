#!/bin/bash
# Restarts the Personal server once no chat has been running for 2 minutes (checks every 30s, gives up after 12h),
# so server-side patches take effect without cutting off a running chat.
set -u
quiet=0
for i in $(seq 1 1440); do
  active=$(/usr/bin/python3 -I -c '
import sqlite3, os
try:
    db = sqlite3.connect("file:" + os.path.expanduser("~/.t3/userdata/statev2.sqlite") + "?mode=ro", uri=True, timeout=5)
    print(db.execute("select count(*) from orchestration_v2_projection_runs where status in (\"preparing\",\"starting\",\"running\",\"waiting\") or (status=\"queued\" and requested_at > strftime(\"%Y-%m-%dT%H:%M:%fZ\",\"now\",\"-1 hour\"))").fetchone()[0])
except Exception:
    print(1)
')
  if [ "$active" = 0 ]; then quiet=$((quiet+1)); else quiet=0; fi
  if [ $quiet -ge 4 ]; then
    echo "$(date -Is) no chats running for 2 minutes; restarting t3code.service" >> "$HOME/.t3/userdata/logs/restart-when-idle.log"
    systemctl --user restart t3code.service
    exit 0
  fi
  sleep 30
done
echo "$(date -Is) gave up after 12h without an idle moment" >> "$HOME/.t3/userdata/logs/restart-when-idle.log"
