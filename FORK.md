# AI Coder fork notes

The fork started from [T3 Code v0.1.10](https://github.com/pingdotgg/t3code/tree/v0.1.10). Build instructions are in the [README](README.md).

## Agent Mail

[Agent Mail](tools/agent-mail/README.md) pairs two MCP clients through a self-hosted text mailbox. Register it with a provider to send, read and acknowledge messages from AI Coder. Claude Code can also receive live channel notifications.

## Switching accounts and models

When a provider reaches its usage limit, a subagent can leave a stale background-work status behind. The provider-switch guard in `Orchestrator.ts` releases that session when the last run failed with `usage_limit`. Fresh-context sends and other failures still go through the background-work check. `ProviderSwitch.integration.test.ts` covers the stuck-session case.

Turn on **Switch accounts on usage limits** under **Settings → Threads → Usage limits** to let a chat continue on another account. `UsageLimitRecoveryWorker` tries an enabled, signed-in account with the same provider driver and model first. If none is available, it tries another provider, using the current model if available or that provider's default. It carries the reasoning level over when the new model supports it.

The worker uses failed runs and usage probes at 100% to identify limited accounts. If a failure has no reset time, the account is treated as limited for an hour. Each limited run gets one switch attempt. A chat already waiting for its reset keeps waiting. The setting is off by default. `UsageLimitRecoveryWorker.test.ts` and `ProjectionStore.test.ts` cover account selection and recovery candidates.

You can also set an explicit fallback order in the same settings. A nonempty list turns switching on. The worker starts after the current provider and model, or at the top if the current selection is absent. It skips disabled, signed-out, and limited accounts. An entry can use another model on the same account. The worker stops at the end of the list. See the user fallback order test in `UsageLimitRecoveryWorker.test.ts`.

## Sidebar and composer

- **Chat groups** and **Dividers between chats** are in **Settings → General**. Both start off. Right-click one or more chats and choose **Move to group**. Group names are stored as synced `group:` thread tags. Ungrouped chats come first. The open chat stays visible when you collapse its group, and project folders take precedence over chat groups in the Boring sidebar. See `chatGroups.test.ts`.
- The open chat has an outline, a tinted background, medium-weight text, and a left accent bar. The theme editor has an **Active chat highlight** setting in both modes. **Selected chats** controls the highlight for multi-selection. The sidebar browser tests cover these states.
- **Hide Git**, also under **Settings → General**, defaults to on. It hides the branch and worktree controls, version control details, pull request badges and lists, and pull request shortcuts and panel options. The agent can still use Git, and its changes are visible in the Diff view. See `hideGit.test.ts`.
- Type a message while an agent is running and the composer shows **Queue** and **Steer** next to each other. The default action is set under **Settings → Chat**. With ACP providers such as Gemini, **Steer** ends the current turn and starts one with the new message. The composer browser tests cover when the second button appears.
- On an Android phone, swipe right inside an open chat to go back to the chat list. On a wide layout, the same gesture opens the hidden sidebar. The Android gesture requires roughly 90 px of horizontal movement or a quick flick. Vertical gestures scroll the chat. iOS uses its full-width back gesture.

## Provider sign-in

**Claude Code.** Choose **Sign in again** in a chat or open the provider in Settings. AI Coder runs `claude auth login` in the app's terminal with the selected account's environment. After sign-in it clears the cached usage and auth status and checks again. `ClaudeAuth.ts` also handles sign-out.

**Claude-compatible coding plans.** Under **Settings → Providers → Add**, pick Z.ai, Kimi, MiniMax, Qwen, Volcengine, or BytePlus. You can also enter another Anthropic-compatible endpoint under Claude. Enter the API key and use **Advanced** to change the endpoint or models. The presets set the base URL, token, model aliases, and provider-specific variables. Fallback treats each custom endpoint as a separate provider. See `claudeCompatiblePlans.test.ts` and `UsageLimitRecoveryWorker.test.ts`.

**Gemini on Linux.** Each Antigravity instance stores Google sign-in in its own profile by running the CLI without access to the desktop keyring. Sign in once for each instance. The usage probe accepts both the profile's token file and a plain OAuth token. See `antigravityAuthSupport.ts` and `antigravityUsageLimits.ts`.

## FEL replies and goals

Choose **FEL replies → Required** in the thread menu. Set the world model folder and the folder containing `fel_response.py` under **Settings → Threads**. The app holds the reply until the checker finishes. If a reply fails, the app shows the errors and quotes the original, then asks the agent to fix it. See `felResponse.test.ts` and `FelRetryWorker.test.ts`.

Set a goal with `/goal <objective>`. After a run completes normally, the app asks the agent to check its work against the objective. A line reading `GOAL DONE` ends the goal. Checks stop after ten attempts. Use `/goal pause`, `/goal resume`, or `/goal clear` to manage the goal. Set it again after a server restart. See `GoalCheckWorker.test.ts`.

## Terminal access

An agent can list terminals opened in the current chat. Reading output or typing a command requires an approval prompt. The prompt shows the agent's reason, the terminal, and the exact text it wants to type. Choose **Deny**, **Allow once**, or **Allow until this shell exits**. A typing grant also covers reading. The shell grant ends when that shell process exits.

Requests expire after three minutes. Closing the prompt denies the request, and requests need a connected window and an approver with `terminal:operate`. To disable requests, go to **Settings → Browser → Agent access**. See `AgentTerminalAccess.test.ts` and `terminalAccess.logic.test.ts`.

## Remote desktop

The **Desktop** page connects to a Linux host running GNOME. Enable remote desktop in server settings to use it. Viewing requires `terminal:read`, and sending input requires `terminal:operate`. Turning the setting off also closes open desktop connections.

`DesktopStream.ts` uses the preview stream's media authentication. The helper starts a Mutter screen capture session over the user's D-Bus session and encodes PipeWire frames with GStreamer. Mutter starts this session without a local consent dialog. The server sends one JPEG at a time and holds the newest frame while it waits for acknowledgment. The server bounds queued input and closes the connection if the queue fills. The capture session ends when the helper exits, releasing held keys and buttons.

The browser supports mouse, keyboard, touch gestures, an on-screen keyboard, and fullscreen. The page also has controls for frame rate, resolution, and JPEG quality.

## T3 Connect

Based on Anthony Ronning's November 2026 T3 Connect audit.

- Every new device key requires approval. Connect sessions lack the `access:write` scope, so manage device access from the host, over LAN or Tailscale, or with `t3 auth approve`.
- The tunnel watcher checks every ingress rule. It stops the connector before re-registering if a rule sends traffic away from the local server. HTTP status responses are allowed.
- RPC WebSocket tickets are bound to the session's proof key. The browser uses the authenticated ticket route.
- T3 Connect traffic is readable by the relay operators. T3's mobile app also computes the eight-character approval code. The switches for activity sharing and the preview tunnel are under **Settings → Connections**.

See `connectSessionScopes.test.ts` and `managedTunnelStartup.test.ts`.

## Diagnostics and updates

AI Coder drops PostHog events and disables T3's relay tracing. You can configure your own OTLP export under **Settings → Diagnostics** or view diagnostics locally. See `AnalyticsService.test.ts`.

Builds with a `-mine.` version suffix use source updates. The update button may show an upstream release. To install it, merge its tag and rebuild.
