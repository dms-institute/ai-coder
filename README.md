# AI Coder

Run Claude Code, Codex, and other coding agents on your own machine and use them from a browser. AI Coder is an [MIT-licensed](LICENSE) fork of [T3 Code v0.1.10](https://github.com/pingdotgg/t3code/tree/v0.1.10).

Part of the [Dynamical Motif Systems Institute (DMSI)](https://dmsinstitute.org). New contributors: see [START_HERE.md](START_HERE.md).

You can set which account or model a chat tries next when it hits a usage limit, group chats in the sidebar, and hide Git controls. For chats tied to a world model, you can require replies in Formal English Language (FEL). The browser can also show and control a supported Linux desktop. When an agent asks to use one of your open terminals, you can review the request before granting access.

## Exploratory QA

Open your app’s project in AI Coder, select an agent with Browser access, and send this command in chat with your deployed URL.

```text
/explore-qa https://app.example.com
```

The agent reads the project to map screens and actions, then tries buttons and forms in an Incognito Browser tab. It saves the map and report under `qa-runs/`. The report includes steps to reproduce failures and lists what the agent tried, skipped, or couldn’t reach.

Use a staging URL and disposable test data for flows that need to save or change data. See the [Exploratory QA guide](docs/user/composer.md#exploratory-qa).

## Build and run

Install [Vite+](docs/operations/development.md#first-checkout). It uses the Node version pinned in `package.json` (26.13.1).

```sh
git clone https://github.com/dms-institute/ai-coder.git
cd ai-coder
vp i
vp run --filter t3 build
node apps/server/dist/bin.mjs serve --base-dir "$HOME/.ai-coder" --host 127.0.0.1 --port 3774
```

Open the pairing link printed by the server. Install and sign in to a [supported agent](docs/user/install.md#providers) to start a chat.

The [T3 Code docs](docs/README.md) cover provider setup and remote access. See the [fork notes](FORK.md) for settings and implementation details.
