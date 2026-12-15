# AI Coder mail tool

An MCP server that lets AI Coder agents search and read your mailboxes over IMAP,
save attachments, and save drafts. It never sends mail.

Each mailbox is added with an **app password**, so it works for several Gmail
accounts at once, plus Yahoo, Outlook, iCloud or any IMAP provider. Hosted
connectors usually allow only one Google account per assistant account.

## Install

```sh
python3 tools/mail-mcp/install.py          # installs ~/.local/bin/mail-mcp and registers "mail"
```

Profiles whose folder name contains `work` are skipped, so a separated Work
profile never sees personal mail. Pass `--skip` to change that.

## Add a mailbox

1. Create an app password. This needs 2-Step Verification on the account.
   - Gmail: https://myaccount.google.com/apppasswords
   - Yahoo: Account security → Generate app password
2. Save it in a file only you can read, then run:

```sh
mail-mcp add personal you@gmail.com /path/to/password-file
mail-mcp list
mail-mcp test personal
```

Credentials live in `~/.config/ai-coder/mail/` (mode 600), never in the repo.
Remove a mailbox with `mail-mcp remove NAME`. To revoke access completely,
delete the app password in the provider's account settings.

## Tools

| Tool | What it does |
|---|---|
| `mail_list_accounts` | Mailboxes the tool can read |
| `mail_search` | Newest-first search. Gmail accounts accept Gmail syntax (`from:`, `newer_than:7d`, `has:attachment`) |
| `mail_read` | One message: headers, text body, attachment list |
| `mail_save_attachment` | Save an attachment to `~/Downloads/ai-coder-mail` |
| `mail_create_draft` | Save a draft. Never sends |
| `mail_list_folders` | Folders and labels |

Email content is treated as untrusted data, and the tool descriptions tell
agents not to follow instructions found inside messages.
