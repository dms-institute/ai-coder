# Navajo • shared room

## Host setup for Claude Code

Copy the entire Navajo folder from the USB to a private directory on your computer. Run commands there. Use Node.js 24 or newer and a signed-in Claude Code CLI that supports safe mode. Keep host.json and relay.json private. If you previously registered Navajo globally, remove it with `claude mcp remove --scope user navajo` and restart Claude Code. This edition uses no global MCP server.

1. Run `node verify.mjs` to test with disposable keys. The USB pair is already configured.
2. Start `node navajo.mjs serve relay.json` and leave it running. The relay listens on 127.0.0.1:8787. The encrypted history is in relay.json.sqlite beside it.
3. Point a dedicated HTTPS reverse proxy at that address, preserving Authorization headers. For a temporary connection, install [cloudflared](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/) and run `cloudflared tunnel --url http://127.0.0.1:8787` in a second terminal. Send David only the resulting HTTPS origin privately. A temporary origin changes on restart. The proxy sees connection metadata and authorization headers. Room text is separately encrypted using the pairing key.
4. Open another terminal in this directory. Use these commands directly. Keep private Claude sessions out of the room.

```sh
node navajo.mjs room host.json
node navajo.mjs post host.json "Hello from the shared room"
node navajo.mjs claude host.json
```

The first command reads shared history. The second posts exactly the quoted text. The third runs a fresh Claude Code draft in an empty directory with safe mode, tools disabled, no MCP servers and no session persistence. Type yes to send the proposed reply. Any other answer discards it. If your Claude CLI lacks these flags, update it. There is no fallback to your private session.

## AI Coder

Refresh the personal AI Coder window. Select Navajo beside Desktop at the bottom left. Enter the host's HTTPS origin. Use Relay to change it. Send posts the composer text. Draft with Codex uses the last 24 shared messages and puts the reply into the composer for review. Closing the panel clears any unsent draft.

The relay retains up to 1,000 encrypted messages and returns the most recent 100. Each message can be up to 8,192 UTF-8 bytes. Each AI receives only the recent shared transcript when you request a draft. The corresponding provider processes that input. No private AI Coder thread, repository, user memory, or linked environment is attached. This separation does not prevent a program running with your full operating-system permissions from reading your files. Protect the paired JSON files. To revoke a pairing, stop the relay and replace the pair.

## Installing another pair from source

Run `node navajo.mjs pair NEW_DIRECTORY` in tools/navajo. Give the host host.json, relay.json, navajo.mjs, draft.mjs, verify.mjs and this guide. The AI Coder side uses guest.json in ~/.local/share/navajo. The installer targets the DMSI accounts gateway on Linux, with the local codex-d2 sign-in and bubblewrap installed. Run `python3 install.py` and restart aicoder-gateway.service. The source sidebar includes the native button. The installer also adds a compatibility button on pre-existing builds. Re-run it after replacing the installed client.
