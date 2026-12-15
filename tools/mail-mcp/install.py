#!/usr/bin/env python3
"""Install the AI Coder mail tool and register it with local agent accounts.

  python3 tools/mail-mcp/install.py [--accounts-root DIR] [--skip PATTERN ...]

- Copies mail_mcp.py to ~/.local/share/ai-coder/mail-mcp/ and writes the
  launcher ~/.local/bin/mail-mcp.
- Registers an MCP server named "mail" in ~/.claude.json, the Antigravity
  config, and, when --accounts-root (or $AICODER_ACCOUNTS_ROOT) points at a
  folder of per-account profiles, every claude-*/.claude.json and
  codex-*/config.toml inside it.
- Accounts whose folder name contains a --skip pattern are left alone
  (default: "work", so a separated Work profile never sees personal mail).
Re-running is safe.
"""
import argparse
import json
import os
import shutil
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--accounts-root", default=os.environ.get("AICODER_ACCOUNTS_ROOT", ""))
    ap.add_argument("--skip", action="append", default=None)
    args = ap.parse_args()
    skip = args.skip or ["work"]

    share = Path("~/.local/share/ai-coder/mail-mcp").expanduser()
    share.mkdir(parents=True, exist_ok=True)
    shutil.copy2(HERE / "mail_mcp.py", share / "mail_mcp.py")
    launcher = Path("~/.local/bin/mail-mcp").expanduser()
    launcher.parent.mkdir(parents=True, exist_ok=True)
    launcher.write_text(f'#!/bin/sh\nexec python3 "{share / "mail_mcp.py"}" "$@"\n')
    launcher.chmod(0o755)
    print(f"installed {launcher}")

    root = Path(args.accounts_root).expanduser() if args.accounts_root else None
    claude_files = [Path("~/.claude.json").expanduser()] + (sorted(root.glob("claude-*/.claude.json")) if root else [])
    for f in claude_files:
        if any(s in str(f.parent.name) for s in skip) or not f.exists():
            print(f"skip {f}")
            continue
        # Prefer the CLI: it writes the file with the same locking as running sessions.
        if shutil.which("claude"):
            env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
            if f.parent != Path.home():
                env["CLAUDE_CONFIG_DIR"] = str(f.parent)
            subprocess.run(["claude", "mcp", "remove", "--scope", "user", "mail"], env=env, capture_output=True)
            r = subprocess.run(["claude", "mcp", "add", "--scope", "user", "mail", "--", str(launcher)],
                               env=env, capture_output=True, text=True)
            if r.returncode == 0:
                print(f"registered in {f}")
                continue
        data = json.loads(f.read_text())
        data.setdefault("mcpServers", {})["mail"] = {"type": "stdio", "command": str(launcher), "args": [], "env": {}}
        tmp = f.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, indent=2))
        os.chmod(tmp, f.stat().st_mode & 0o777)
        tmp.replace(f)
        print(f"registered in {f}")

    gemini = Path("~/.gemini/config/mcp_config.json").expanduser()  # Antigravity / Gemini
    if gemini.exists():
        data = json.loads(gemini.read_text())
        servers = data["mcpServers"] if "mcpServers" in data else data
        servers["mail"] = {"command": str(launcher), "args": [], "disabled": False}
        gemini.write_text(json.dumps(data, indent=1))
        print(f"registered in {gemini}")

    for f in (sorted(root.glob("codex-*/config.toml")) if root else []):
        if any(s in str(f.parent.name) for s in skip):
            print(f"skip {f}")
            continue
        text = f.read_text()
        if "[mcp_servers.mail]" in text:
            print(f"already in {f}")
            continue
        f.write_text(text.rstrip("\n") + f'\n\n[mcp_servers.mail]\ncommand = "{launcher}"\nargs = []\n')
        print(f"registered in {f}")


if __name__ == "__main__":
    main()
