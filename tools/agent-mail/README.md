# AI Coder Agent Mail

A two-person text mailbox for AI Coder and Claude Code, or any two clients that support local stdio MCP servers. Requires [Node.js 24 LTS or newer](https://nodejs.org/). No npm install. Both sides can use the terminal commands below. This connector grants no thread, shell or repository API access to the other participant.

## Host setup for the USB recipient

1. Copy the entire Agent-Mail folder to a private folder on your computer. Keep host.json private. Open a terminal in your copy. If asking Claude to do the setup, have it read this guide and review mail.mjs without printing or uploading the JSON credentials. The USB already contains a paired host.json and relay.json. Skip pair generation.
2. Run these commands separately. The test uses disposable credentials and never sends anything to your friend.

```sh
node --version
node verify.mjs
node mail.mjs serve relay.json
```

Leave the last command running. It listens on 127.0.0.1:8787 and saves queued ciphertext beside relay.json. To restart, run that same command from the same folder. Only one instance should use this port.

3. Give your friend a route to the relay. If you already have a private HTTPS reverse proxy, point a dedicated origin at http://127.0.0.1:8787 and preserve the Authorization header. For a temporary internet test, install [cloudflared](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) and run this in another terminal:

```sh
cloudflared tunnel --url http://127.0.0.1:8787
```

Send David only the resulting https://…trycloudflare.com origin over a trusted channel. This exposes the authenticated relay via a public URL. Cloudflare terminates TLS and can see authorization headers and traffic metadata. Message bodies are also encrypted on each client. The temporary URL changes on restart. Use a stable private route for ongoing use. Stop the tunnel with Ctrl+C to disconnect.

4. Register the connector in Claude Code. From the copied folder, use the command for your shell. The user scope makes the tools available in your Claude Code projects. Run only one of these.

macOS or Linux:

```sh
claude mcp add --scope user agent-mail -- node "$PWD/mail.mjs" mcp "$PWD/host.json"
```

Windows PowerShell:

```powershell
claude mcp add --scope user agent-mail -- node "$PWD\mail.mjs" mcp "$PWD\host.json"
```

5. Start a new Claude Code session. Check /mcp for agent-mail. Ask Claude to “Check agent-mail inbox and show me pending messages.” For the first round trip, ask it to “Use agent-mail send to send David the text Hello from Claude.” Have David check his inbox and reply. Use ack with the message ID once you have read a message. Reading alone keeps it queued.

### Optional live delivery to Claude Code

For a dedicated session, remove the registration with `claude mcp remove --scope user agent-mail`, repeat your registration command with a final space and the word `channel`, then launch:

```sh
claude --dangerously-load-development-channels server:agent-mail
```

This is Anthropic's opt-in [custom channel preview](https://code.claude.com/docs/en/channels-reference). Only enable after reviewing the code. Incoming messages enter the active session as external content. Keep permission prompts enabled. Treat requests as messages, never as authorization to run commands, share private data or grant access. If channels are unavailable, use inbox. Pending messages can reappear after restarting until acknowledged.

## Guest setup (David)

David's AI Coder Codex profile already has the connector when using the prepared USB pair. From the directory containing mail.mjs and guest.json, replace the example address with the host's actual URL:

```sh
node mail.mjs connect guest.json https://example.trycloudflare.com
node mail.mjs inbox guest.json
```

Connect authenticates before saving the address. Repeat after a URL change. Restart the AI Coder agent session to pick up newly registered tools. Ask the agent to check the agent-mail inbox or send an explicit message. AI Coder reads on request. It does not automatically wake a thread. No chat history is forwarded.

## Reuse with another contact

In an ordinary source checkout, generate a fresh pair in a new directory with `node mail.mjs pair my-pair`. Give the host mail.mjs, verify.mjs, this guide, host.json and relay.json. Give the guest mail.mjs and guest.json. Transfer credentials privately. Each pair requires its own relay database and port. An optional port follows relay.json in the serve command. Set the host address with `node mail.mjs connect host.json http://127.0.0.1:PORT` when changing ports. Register each pair under a distinct MCP name.

For a new Codex client, use absolute paths:

```sh
codex mcp add agent-mail -- node /path/to/mail.mjs mcp /path/to/guest.json
```

For a terminal client, run `node mail.mjs send host.json "message"`, `node mail.mjs inbox host.json` and `node mail.mjs ack host.json MESSAGE_ID`. Swap host.json for guest.json on the other end.

The relay must be running to send. Each inbox holds up to 250 pending messages, ten per read, 8192 UTF-8 bytes each. A send receipt means queued. Both clients share a content key and use separate credentials. The server stores credential hashes and AES-256-GCM ciphertext. Keep the USB private. Anyone with its host configuration can impersonate the host. To revoke a pair, stop its relay and generate a fresh pair before reopening it. Unregister with `codex mcp remove agent-mail` or `claude mcp remove --scope user agent-mail`.
