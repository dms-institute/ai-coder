# AI Coder host setup

What runs around the AI Coder server on the host PC, as installed under `~/.t3/aicoder-users` and
`~/.config/systemd/user`. Keys, accounts, logs and state files stay on the host and are not here.

## Server patches (`extras/patch-*.py`)

Same-length edits applied to an installed `t3` binary by `extras/apply-extras.sh` each time the
server starts. The source on this branch now contains the same changes, so a build from it no
longer needs them:

| Patch | Source change |
| --- | --- |
| `patch-goal-limit.py` | `/goal` checks have no limit (`GoalCheckWorker.ts`) |
| `patch-auto-continue.py` | Only chats tagged `Auto-continue` switch accounts or auto-resume (`UsageLimitRecoveryWorker.ts`, `ProjectionStore.ts`) |
| `patch-switch-any-error.py` | Account errors (`provider_error`) switch accounts like usage limits (`ProjectionStore.ts`, `Orchestrator.ts`) |
| `patch-handoff-no-reread.py` | The provider-switch handoff note tells agents not to re-read omitted items (`handoffBudget.ts`, `ContextHandoffDelivery.ts`) |

## Web add-on (`extras/`)

- `aicoder-extras.js` is loaded by `index.html`. It adds temporary chats, `/continue`, the
  other-chats context note, swipe gestures, hands-free voice, the Personal/Work switch and more.
  The numbered comments at the top list every section.
- `patch-client.py` copies the built web assets to `assets-p<N>` and patches them (context menu
  items, usage-limit labels, desktop view-only mode). Its account-label map is an example.
- `apply-extras.sh` installs all of the above into every installed runtime.

## Services (`services/`, `systemd/`)

| File | Unit | What it does |
| --- | --- | --- |
| `gateway.mjs` | `aicoder-gateway` | Public sign-in gateway: accounts, Personal/Work routing, voice and push endpoints |
| `aicoder-user.sh` | | Creates a self-hosted account for another person (needs `CF_*` variables) |
| `auto-continue.py` | `aicoder-auto-continue` | Sends "Keep going" to `Auto-continue` chats after each turn |
| `steer-followup.py` | `aicoder-steer-followup(-work)` | "Finish what's left after a steer", and the local Work opener |
| `notify.mjs`, `push.mjs`, `public/aicoder-sw.js` | `aicoder-notify` | Web Push for done, needs input and out of usage |
| `gemini-voice.mjs` | (gateway) | Voice transcription: local Whisper first, Gemini as fallback |
| `../local-voice/server.py` | `local-voice` | faster-whisper `base.en` on 127.0.0.1:8081, unloads after 10 idle minutes |
| `work-server.sh`, `work-idle.sh` | `aicoder-work`, `aicoder-work-idle` | Separate Work space on port 3781, started on demand, stopped when idle |
| `systemd/aicoder-work.service.d/sandbox.conf` | | Hides Personal data from Work. Work agents can't use `sudo` under it |
| `restart-when-idle.sh` | | Restarts the server once no chat has run for 2 minutes |
| `usage-bridge.mjs` | `aicoder-usage-bridge` | Reports a ChatGPT account's usage (`AICODER_USAGE_CODEX_ID`, `AICODER_USAGE_CODEX_HOME`) |
| `shares.mjs`, `hyprland-desktop.py`, `dmsi-os-bar.js` | | Chat sharing, Hyprland desktop capture, DMSI OS bar |
| | `aicoder-tunnel` | Cloudflare tunnel connector (`tunnel.env` stays on the host) |
