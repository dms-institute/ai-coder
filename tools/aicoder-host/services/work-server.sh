#!/bin/bash
# AI Coder "Work" space: a second server with its own database and settings (~/.t3-work),
# always on the same build as the main (Personal) server. Started on demand by the gateway or the
# Personal/Work switch; stopped after 30 idle minutes by aicoder-work-idle.timer.
set -euo pipefail
RUNTIME=$(sed -n 's|^ExecStart=\(.*\)/t3 .*|\1|p' "$HOME/.config/systemd/user/t3code.service" | head -1)
export T3CODE_HOME=$HOME/.t3-work
exec "$RUNTIME/t3" serve --mode web --host 127.0.0.1 --port 3781 --base-dir "$T3CODE_HOME" --no-browser
