#!/bin/bash
# Stops the Work server after 30 minutes with no browser connected and no agent running, to free memory.
# Run every 5 minutes by aicoder-work-idle.timer. It starts again on demand when you switch to Work.
set -u
IDLE_FILE=$HOME/.t3-work/.idle-since
LIMIT=$((30 * 60))
systemctl --user is-active -q aicoder-work.service || { rm -f "$IDLE_FILE"; exit 0; }
connections=$(ss -Htn state established '( sport = :3781 )' | wc -l)
active=$(/usr/bin/python3 -I -c '
import sqlite3, os
try:
    db = sqlite3.connect("file:" + os.path.expanduser("~/.t3-work/userdata/statev2.sqlite") + "?mode=ro", uri=True, timeout=5)
    print(db.execute("select count(*) from orchestration_v2_projection_runs where status in (\"preparing\",\"queued\",\"starting\",\"running\",\"waiting\")").fetchone()[0])
except Exception:
    print(1)
')
if [ "$connections" -gt 0 ] || [ "$active" != 0 ]; then rm -f "$IDLE_FILE"; exit 0; fi
now=$(date +%s)
[ -f "$IDLE_FILE" ] || { echo "$now" > "$IDLE_FILE"; exit 0; }
if [ $((now - $(cat "$IDLE_FILE"))) -ge $LIMIT ]; then
  rm -f "$IDLE_FILE"
  echo "$(date -Is) Work idle for 30 minutes; stopping it to free memory" >> "$HOME/.t3-work/server.log"
  systemctl --user stop aicoder-work.service
fi
