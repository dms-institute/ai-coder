# Setting up AI Coder

AI Coder is a web app for running coding agents (Claude Code, Codex, Gemini and others) and keeping your chats in one place. It runs **on your own computer**, with your own agent accounts. The website **https://aicoder.dmsinstitute.org** is the front door: it signs you in and connects you to your computer from any device: laptop, phone or tablet.

Your chats, files and agent logins stay on your computer. The website only passes the connection through.

> **If you're a coding agent setting this up for someone:** follow the steps in order. Run every command in the user's normal account, never with `sudo`, except the optional linger step, and only if they agree. Ask the user for the two things only they can do: create the account and copy the connector key. Then check that the setup worked using the commands under "Check that it works".

## What you need

- A computer running **Linux on x86_64** with systemd. Ubuntu, Debian, Fedora, Arch and similar all work. macOS and Windows aren't supported yet. On Windows, WSL2 with systemd turned on works.
- `curl`, `tar` and `python3`, which most Linux systems already have.
- About **600 MB** of free disk space.
- At least one coding agent installed and signed in on that computer, for example:
  - **Claude Code:** `curl -fsSL https://claude.ai/install.sh | bash`, then run `claude` once and sign in.
  - **Codex:** `npm install -g @openai/codex`, then run `codex` once and sign in.

  You can also add agents and sign in later from AI Coder's settings.

## 1. Create your account

Go to **https://aicoder.dmsinstitute.org** and choose **Create an account**. Pick a username and password, or use **Sign up with Google** if it's offered.

## 2. Get your connector key

After signing in you'll see your account page. Click **Get my connector key**. It shows a command like this, which contains your key:

```bash
curl -fsSL https://aicoder.dmsinstitute.org/connect.sh | AICODER_KEY=aic_XXXXXXXX bash
```

The key is shown **only once**. Treat it like a password: anyone with it could connect their own computer in place of yours. If you lose it, click **Make a new connector key**; the old one stops working.

## 3. Run the command on your computer

Paste the command into a terminal on the computer where your agents are installed. It:

1. Downloads AI Coder, about 180 MB, into `~/.aicoder`.
2. Downloads `cloudflared` if you don't have it. It makes a secure outbound connection, so no port forwarding or firewall changes are needed.
3. Installs two background services for your user: `aicoder-server` and `aicoder-connector`. They start now and every time you log in.
4. Connects your computer to your account.

When it prints **"Done"**, open https://aicoder.dmsinstitute.org on any device and sign in. Your AI Coder opens.

## 4. Optional: keep it running while you're logged out

By default your services stop when you log out of the computer. To keep them running, which is useful for a home server or desktop, run this once:

```bash
sudo loginctl enable-linger $USER
```

## Check that it works

```bash
~/.aicoder/bin/aicoder-connect status
```

It should show:

- the AI Coder server as `active`
- the connection as `active`
- a line `connected as https://….trycloudflare.com`

Your account page on the website shows a green **"Your computer is connected"**.

## Everyday use

- **Open it:** go to https://aicoder.dmsinstitute.org and sign in. You stay signed in for 30 days on each device.
- **Updates:** they're automatic. When a new version is out, the connector downloads it and restarts AI Coder.
- **Restart:** `~/.aicoder/bin/aicoder-connect restart`
- **Logs:** these are in `~/.aicoder/`:
  - `server.log`
  - `connector.log`
  - `tunnel.log`
- **Sign out or switch accounts:** use the **Sign out** button on your account page, or go to https://aicoder.dmsinstitute.org/_account/logout.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Your computer isn't connected" | Make sure the computer is on and you're logged in, or that linger is on. Run `~/.aicoder/bin/aicoder-connect restart`, then check `~/.aicoder/connector.log`. |
| "that connector key isn't valid" | Make a new key on your account page and run the install command again with it. |
| "Your computer is still getting ready" | The connector just started or reconnected. Wait 15–30 seconds and click **Open AI Coder** again. |
| No agents show up in AI Coder | Install and sign in to an agent on the computer, then run `aicoder-connect restart`. If the agent isn't in `~/.local/bin`, `/usr/local/bin` or `/usr/bin`, set its path in AI Coder's provider settings. |
| `systemd user services aren't available` | You're in a session without systemd, such as a plain container or SSH without a user session. Log in normally, or turn on systemd in WSL. |

## Uninstall

```bash
~/.aicoder/bin/aicoder-connect uninstall
```

This stops and removes the services. Your chats stay in `~/.aicoder/data`; delete that folder to remove them too.

## Privacy and security

- AI Coder and your agents run only on your computer, as your user. Agents can read and change files and run commands there, just as they would in a terminal.
- Your connection passes through aicoder.dmsinstitute.org and Cloudflare, encrypted between your browser, the site and Cloudflare. The site stores your username, a hash of your password, a hash of your connector key, and your computer's current tunnel address. It doesn't store your chats.
- AI Coder also has its own sign-in. The website handles it for you with one-time tokens, so nobody else who signs in to the website can open your AI Coder.
