#!/usr/bin/env python3
"""Keeps chats with auto-continue turned on going, so you don't have to type "." to nudge them.

Turn it on per chat: right-click the chat > Enable auto-continue (adds the "Auto-continue" tag).
Follow-up turns require the agent to explicitly request one with a final AUTO-CONTINUE line, OR
automatically activate if any chat's assistant ends a turn promising to show/report results once a
background step finishes (e.g. "rendering now... I'll show it as soon as it finishes") and stays
idle past DEFERRED_GRACE_SECONDS.
Stop at completion, when user input is needed, or after five consecutive automatic turns per user turn.
Covers Personal (~/.t3) and Work (~/.t3-work). Runs as aicoder-auto-continue.service.
"""
from datetime import datetime, timezone
import json
import re
import socket
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

HOME = Path.home()
UNIT = HOME / ".config/systemd/user/t3code.service"
SPACES = {"personal": (HOME / ".t3", 3773), "work": (HOME / ".t3-work", 3781)}
TAG = "Auto-continue"
POLL_SECONDS = 3
DEFERRED_GRACE_SECONDS = 25
MAX_FOLLOW_UPS = 5
ATTEMPTS = HOME / ".t3/aicoder-users/auto-continue-attempted.json"
AUTO_ENABLED = HOME / ".t3/aicoder-users/auto-continue-auto-enabled.json"
PROMPT_PREFIX = "Keep going: continue the task from where you stopped."
PROMPT = (
    PROMPT_PREFIX + " Take the next concrete step you can perform. End with AUTO-CONTINUE on its "
    "own line only if another turn can make progress without the user. Omit the marker if you are "
    "finished, need input, or would repeat a status update."
)
DEFERRED_PROMPT = (
    PROMPT_PREFIX + " You said you would show or report the result when finished. Check whether "
    "it is done and present the result now. End with AUTO-CONTINUE on its own line only if another "
    "turn can make progress without the user. Omit the marker if you are finished, need input, or "
    "would repeat a status update."
)
DONE = re.compile(r"(?:^|\n)[\s*_`>#-]*(?:ALL|GOAL) DONE[\s*_`.!]*(?:\n|$)")
DEFERRED_PROMISE = re.compile(
    r"\b(?:"
    r"(?:i['’]ll|i will|we['’]ll|we will|will)\s+"
    r"(?:show|display|post|send|share|report|check|inspect|update|push|continue|resume|follow\s+up|reply|let\s+you\s+know)"
    r"[^\n!?]{0,120}?"
    r"(?:when\s+(?:it|that|this|they)\b|once\s+(?:it|that|this|they)\b|as\s+soon\s+as|in\s+a\s+(?:few\s+seconds|moment|minute|bit))"
    r"|"
    r"(?:rendering|building|running|generating|compiling|training|exporting|dialing|working\s+on)\b[^\n!?]{0,120}?"
    r"(?:now|in\s+the\s+background)[^\n]{0,140}?"
    r"(?:i['’]ll|will)\s+(?:show|display|post|send|share|report|inspect|push|update|let\s+you\s+know)"
    r")",
    re.IGNORECASE,
)


def log(message):
    print(time.strftime("%Y-%m-%dT%H:%M:%S"), message, flush=True)


def t3_binary():
    return re.search(r"ExecStart=(\S+/t3) ", UNIT.read_text()).group(1)


def port_open(port):
    with socket.socket() as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def iso(seconds_ago=0):
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() - seconds_ago))


def parse_iso_seconds(value):
    if not value:
        return 0.0
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


ACTIVE = ("preparing", "queued", "starting", "running", "waiting")


def opted_in_chats(db):
    return {
        r[0]
        for r in db.execute(
            """
            select thread_id from orchestration_v2_projection_threads t
            where deleted_at is null and archived_at is null
              and json_extract(t.payload_json, '$.settledOverride') is not 'settled'
              and exists (select 1 from json_each(t.payload_json, '$.tags') where value = ?)
            """,
            (TAG,),
        )
    }


def recent_completed_chats(db, started):
    return [
        r[0]
        for r in db.execute(
            """
            select distinct t.thread_id
            from orchestration_v2_projection_threads t
            join orchestration_v2_projection_runs r on r.thread_id = t.thread_id
            where t.deleted_at is null and t.archived_at is null
              and json_extract(t.payload_json, '$.settledOverride') is not 'settled'
              and r.status = 'completed' and r.completed_at > ?
            """,
            (started,),
        )
    ]


def latest_assistant_text(db, run_id):
    reply = db.execute(
        "select payload_json from orchestration_v2_projection_messages where run_id = ? and role = 'assistant' order by created_at desc limit 1",
        (run_id,),
    ).fetchone()
    try:
        text = json.loads(reply[0]).get("text") if reply else None
        return text if isinstance(text, str) else None
    except (TypeError, ValueError):
        return None


def requested_follow_up(text):
    return bool(
        isinstance(text, str)
        and text.rstrip().split("\n")[-1].strip() == "AUTO-CONTINUE"
        and not DONE.search(text)
    )


def has_deferred_promise(text):
    if not isinstance(text, str) or DONE.search(text):
        return False
    stripped = text.rstrip()
    if not stripped:
        return False
    last_line = stripped.split("\n")[-1].strip()
    if last_line.endswith("?"):
        return False
    # Ignore quoted examples and inline/fenced code so discussing the rule doesn't self-trigger.
    cleaned = re.sub(r"```[\s\S]*?```|`[^`\n]+`|[\"“][^\"”\n]{1,200}[\"”]", " ", stripped)
    return bool(DEFERRED_PROMISE.search(cleaned))


def follow_up_count(db, thread_id):
    """Count automatic prompts since the last human message, even across account switches."""
    return db.execute(
        """
        select count(*) from orchestration_v2_projection_messages m
        where m.thread_id = ? and m.role = 'user'
          and instr(json_extract(m.payload_json, '$.text'), ?) = 1
          and m.created_at > coalesce((
              select max(u.created_at) from orchestration_v2_projection_messages u
              where u.thread_id = m.thread_id and u.role = 'user'
                and json_extract(u.payload_json, '$.createdBy') = 'user'
                and coalesce(instr(json_extract(u.payload_json, '$.text'), ?), 0) != 1
          ), '')
        """,
        (thread_id, PROMPT_PREFIX, PROMPT_PREFIX),
    ).fetchone()[0]


def needs_continue(db, thread_id, started, is_opted_in):
    """Check whether the latest turn should be continued.

    Returns (run_id, reason) where reason is 'explicit' or 'deferred', or (None, None).
    It doesn't pre-queue during the turn: a queued message is pinned to the model the chat had when it
    was queued, so after an account switch it would run on the account that just failed.
    """
    if db.execute(
        f"select 1 from orchestration_v2_projection_runs where thread_id = ? and status in ({','.join('?' * len(ACTIVE))}) limit 1",
        (thread_id, *ACTIVE),
    ).fetchone():
        return None, None  # a turn is running or already queued
    run = db.execute(
        "select run_id, status, completed_at from orchestration_v2_projection_runs where thread_id = ? order by ordinal desc limit 1",
        (thread_id,),
    ).fetchone()
    if not run:
        return None, None
    run_id, status, completed_at = run
    if status != "completed" or (completed_at or "") <= started:
        return None, None
    text = latest_assistant_text(db, run_id)
    reason = None
    if is_opted_in and requested_follow_up(text):
        reason = "explicit"
    elif has_deferred_promise(text):
        age = time.time() - parse_iso_seconds(completed_at)
        if age < DEFERRED_GRACE_SECONDS:
            return None, None  # give genuine background-task wakeups time to fire on their own
        reason = "deferred"
    if not reason:
        return None, None
    if db.execute(
        "select 1 from orchestration_v2_projection_runtime_requests where thread_id = ? and status = 'pending' limit 1",
        (thread_id,),
    ).fetchone():
        return None, None  # it is waiting on your answer
    if follow_up_count(db, thread_id) < MAX_FOLLOW_UPS:
        return run_id, reason
    return None, None


def send(name, home, thread_id, run_id, reason="explicit"):
    prompt = DEFERRED_PROMPT if reason == "deferred" else PROMPT
    try:
        result = subprocess.run(
            [t3_binary(), "thread", "send", thread_id, prompt],
            env={"HOME": str(HOME), "PATH": "/usr/bin:/bin", "T3CODE_HOME": str(home)},
            capture_output=True,
            text=True,
            timeout=90,
        )
    except subprocess.TimeoutExpired:
        log(f"{name} {thread_id}: send timed out")
        return
    if result.returncode != 0:
        log(f"{name} {thread_id}: send failed: {(result.stderr or result.stdout).strip()[:300]}")
        return
    log(f"{name} {thread_id}: sent continue ({reason}) after {run_id}")


def load_json_dict(path):
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (FileNotFoundError, ValueError):
        return {}


def save_json_dict(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data))
    tmp.replace(path)


def remember_attempt(attempts, key, run_id):
    # Commit before sending. A timeout or restart can lose an acknowledgement after dispatch.
    updated = {**attempts, key: run_id}
    save_json_dict(ATTEMPTS, updated)
    attempts.update(updated)


def main():
    attempts = load_json_dict(ATTEMPTS)
    auto_enabled = load_json_dict(AUTO_ENABLED)
    started = iso(300)  # also pick up turns that ended just before a restart
    log("continuing auto-continue chats (explicit + deferred-promise auto-enable)")
    while True:
        for name, (home, port) in SPACES.items():
            db_path = home / "userdata/statev2.sqlite"
            if not db_path.exists() or not port_open(port):
                continue
            try:
                with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=10) as db:
                    tagged = opted_in_chats(db)
                    candidates = tagged | set(recent_completed_chats(db, started))
                    for thread_id in candidates:
                        key = f"{name}:{thread_id}"
                        is_opted_in = thread_id in tagged or bool(auto_enabled.get(key))
                        run_id, reason = needs_continue(db, thread_id, started, is_opted_in)
                        if run_id and run_id != attempts.get(key):
                            if reason == "deferred" and not is_opted_in:
                                auto_enabled[key] = True
                                save_json_dict(AUTO_ENABLED, auto_enabled)
                                log(f"{name} {thread_id}: auto-enabled auto-continue on deferred promise")
                            remember_attempt(attempts, key, run_id)
                            send(name, home, thread_id, run_id, reason=reason)
            except Exception as error:  # keep watching through restarts and locked databases
                log(f"{name} error: {error}")
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    sys.exit(main())
