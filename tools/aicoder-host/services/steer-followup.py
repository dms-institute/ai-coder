#!/usr/bin/env python3
"""After a steered run finishes, ask the agent to finish whatever is left.

A steer is a message you send into a run that is already going; the run then holds more than one of
your messages. When such a run completes (not failed or stopped), and nothing newer is waiting in that
chat, this sends "Finish whatever wasn't finished yet…" so the original task isn't dropped after
the steer. It reads AI Coder's database read-only and sends through the `t3 thread send` CLI.
Runs as the user service aicoder-steer-followup.service.

On/off: "enabled" in steer-followup.json (default on). The AI Coder Settings switch changes it through
the gateway (/_account/steer-followup) or, on this PC, through http://127.0.0.1:3779.
"""
from datetime import datetime, timedelta, timezone
import json
import os
import re
import sqlite3
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOME = Path.home()
# One process per space. Defaults are Personal; the Work copy (aicoder-steer-followup-work.service)
# sets these, shares Personal's on/off switch, and runs no control endpoint.
T3_HOME = Path(os.environ.get("AICODER_T3_HOME", HOME / ".t3"))
DB = T3_HOME / "userdata/statev2.sqlite"
STATE = Path(os.environ.get("AICODER_STATE", HOME / ".t3/aicoder-users/steer-followup.json"))
SWITCH_STATE = HOME / ".t3/aicoder-users/steer-followup.json"
UNIT = HOME / ".config/systemd/user/t3code.service"
PROMPT = (
    "Finish whatever wasn't finished yet from before my last message. "
    "Check the original request and the steer, complete anything left, and verify it. "
    "If everything is already done, say so briefly."
)
STREAM_CLOSED = "The provider event stream closed unexpectedly."
AUTO_CONTINUE_TAG = "Auto-continue"
RECOVERY_PROMPT = "The previous provider stream disconnected. Continue where you left off. Check progress before repeating any actions."
POLL_SECONDS = 10
CONTROL_PORT = int(os.environ.get("AICODER_CONTROL_PORT", "3779"))
LOCAL_ORIGINS = {"http://localhost:3773", "http://127.0.0.1:3773", "http://localhost:3781", "http://127.0.0.1:3781"}
lock = threading.Lock()


def log(message):
    print(time.strftime("%Y-%m-%dT%H:%M:%S"), message, flush=True)


def t3_binary():
    match = re.search(r"ExecStart=(\S+/t3) ", UNIT.read_text())
    return match.group(1)


def load_state():
    try:
        return json.loads(STATE.read_text())
    except (OSError, ValueError):
        return {}


def save_state(state):
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state))
    tmp.replace(STATE)


def enabled():
    with lock:
        try:
            return json.loads(SWITCH_STATE.read_text()).get("enabled", True)
        except (OSError, ValueError):
            return True


def set_enabled(value):
    with lock:
        state = load_state()
        state["enabled"] = bool(value)
        save_state(state)


def port_open(port):
    import socket
    with socket.socket() as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def open_work(origin):
    """Starts the Work server if needed and returns a one-time sign-in link for it."""
    if not port_open(3781):
        subprocess.run(["/usr/bin/systemctl", "--user", "start", "aicoder-work.service"], timeout=30)
        for _ in range(90):
            if port_open(3781):
                break
            time.sleep(0.5)
        else:
            return 503, {"error": "Work didn't start"}
    work_home = str(HOME / ".t3-work")
    result = subprocess.run(
        [t3_binary(), "auth", "pairing", "create", "--base-dir", work_home, "--ttl", "5m", "--label", "Work switch (this PC)", "--json"],
        env={**os.environ, "T3CODE_HOME": work_home},
        capture_output=True,
        text=True,
        timeout=60,
    )
    try:
        out = result.stdout
        token = json.loads(out[out.index("{"):])["credential"]
    except (ValueError, KeyError):
        return 500, {"error": "could not sign in to Work"}
    host = "localhost" if "localhost" in origin else "127.0.0.1"
    return 200, {"url": f"http://{host}:3781/pair#token={token}"}


class Control(BaseHTTPRequestHandler):
    """Tiny on/off endpoint for AI Coder opened on this PC (localhost:3773)."""

    def _reply(self, code, body):
        origin = self.headers.get("Origin", "")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        if origin in LOCAL_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "content-type")
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def do_OPTIONS(self):
        self._reply(204, {})

    def do_GET(self):
        self._reply(200, {"enabled": enabled()})

    def do_POST(self):
        origin = self.headers.get("Origin")
        if origin is not None and origin not in LOCAL_ORIGINS:
            return self._reply(403, {"error": "forbidden"})
        if self.path == "/work/open":
            # The Personal/Work switch on localhost: start Work if needed and sign this browser in.
            if origin is None:
                return self._reply(403, {"error": "forbidden"})
            return self._reply(*open_work(origin))
        length = min(int(self.headers.get("Content-Length") or 0), 1000)
        try:
            set_enabled(json.loads(self.rfile.read(length) or b"{}").get("enabled", True))
        except ValueError:
            return self._reply(400, {"error": "bad json"})
        log(f"turned {'on' if enabled() else 'off'}")
        self._reply(200, {"enabled": enabled()})

    def log_message(self, *args):
        pass


def connect():
    return sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=10)


def steered_runs(db, since):
    """Completed runs since `since` that hold two or more messages you wrote."""
    return db.execute(
        """
        select r.run_id, r.thread_id, r.ordinal, r.completed_at
        from orchestration_v2_projection_runs r
        where r.status = 'completed' and r.completed_at > ?
          and (select count(*) from orchestration_v2_projection_messages m
               where m.run_id = r.run_id and m.role = 'user'
                 and json_extract(m.payload_json, '$.createdBy') = 'user') >= 2
        order by r.completed_at
        """,
        (since,),
    ).fetchall()


def chat_has_moved_on(db, thread_id, ordinal, completed_at):
    """True when a newer run exists or a message arrived after the run finished."""
    newer = db.execute(
        "select 1 from orchestration_v2_projection_runs where thread_id = ? and ordinal > ? limit 1",
        (thread_id, ordinal),
    ).fetchone()
    later = db.execute(
        "select 1 from orchestration_v2_projection_messages where thread_id = ? and role = 'user' and created_at > ? limit 1",
        (thread_id, completed_at),
    ).fetchone()
    return newer is not None or later is not None


def memory_ready():
    try:
        available = next(int(line.split()[1]) for line in Path("/proc/meminfo").read_text().splitlines()
                         if line.startswith("MemAvailable:"))
        pressure = Path("/proc/pressure/memory").read_text().splitlines()[0].split()[1]
        return available >= 2 * 1024 * 1024 and float(pressure.split("=")[1]) < 5
    except (OSError, ValueError, IndexError, StopIteration):
        return False


def disconnected_runs(db, since):
    return db.execute("""
        select r.run_id, r.thread_id, r.ordinal, r.completed_at
        from orchestration_v2_projection_runs r
        join orchestration_v2_projection_threads t on t.thread_id = r.thread_id
        where r.status = 'failed' and r.completed_at > ?
          and t.deleted_at is null and t.archived_at is null
          and json_extract(t.payload_json, '$.settledOverride') is not 'settled'
          and exists (select 1 from json_each(t.payload_json, '$.tags') where value = ?)
          and exists (
              select 1 from orchestration_v2_projection_turn_items i
              where i.run_id = r.run_id and i.type = 'error'
                and i.node_id is json_extract(r.payload_json, '$.rootNodeId')
                and instr(json_extract(i.payload_json, '$.failure.message'), ?) = 1
          )
          and not exists (
              select 1 from orchestration_v2_projection_messages m
              where m.run_id = r.run_id and m.role = 'user'
                and json_extract(m.payload_json, '$.text') = ?
          )
          and not exists (
              select 1 from orchestration_v2_projection_runtime_requests q
              where q.thread_id = r.thread_id and q.status = 'pending'
          )
        order by r.completed_at
    """, (since, AUTO_CONTINUE_TAG, STREAM_CLOSED, RECOVERY_PROMPT)).fetchall()


def recover_disconnected_run(db, state):
    if not memory_ready():
        return
    now = datetime.now(timezone.utc)
    recent = (now - timedelta(minutes=30)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    for run_id, thread_id, ordinal, completed_at in disconnected_runs(db, max(recent, state["recovery_since"])):
        if run_id in state["recovery_done"] or chat_has_moved_on(db, thread_id, ordinal, completed_at):
            continue
        if not memory_ready():
            return
        opted_in = db.execute("""
            select 1 from orchestration_v2_projection_threads t, json_each(t.payload_json, '$.tags') tag
            where t.thread_id = ? and t.deleted_at is null and t.archived_at is null
              and json_extract(t.payload_json, '$.settledOverride') is not 'settled' and tag.value = ?
        """, (thread_id, AUTO_CONTINUE_TAG)).fetchone()
        if not opted_in:
            continue
        # Persist before sending so even a process restart or uncertain CLI result can't retry twice.
        with lock:
            disk = load_state()
            if "enabled" in disk:
                state["enabled"] = disk["enabled"]
            state["recovery_done"] = (state["recovery_done"] + [run_id])[-500:]
            save_state(state)
        result = subprocess.run(
            [t3_binary(), "thread", "send", "--base-dir", str(T3_HOME), thread_id, RECOVERY_PROMPT],
            capture_output=True, text=True, timeout=60,
        )
        if result.returncode == 0:
            log(f"continued after provider disconnect: {run_id}")
        else:
            log(f"could not continue {run_id}: {(result.stderr or result.stdout).strip()[:300]}")
        return


def main():
    state = load_state()
    # On first start, only act on runs that finish from now on.
    state.setdefault("since", time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()))
    state.setdefault("done", [])
    state.setdefault("recovery_since", datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"))
    state.setdefault("recovery_done", [])
    save_state(state)
    log(f"watching for finished steers since {state['since']}")
    if CONTROL_PORT:
        server = ThreadingHTTPServer(("127.0.0.1", CONTROL_PORT), Control)
        threading.Thread(target=server.serve_forever, daemon=True).start()
    while True:
        try:
            if not DB.exists():  # Work before its first start
                time.sleep(POLL_SECONDS)
                continue
            with connect() as db:
                recover_disconnected_run(db, state)
            if not enabled():
                # Skip steers that finish while it is off.
                with lock:
                    state.update(load_state())
                    state["since"] = max(state.get("since", ""), time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()))
                    save_state(state)
                time.sleep(POLL_SECONDS)
                continue
            with connect() as db:
                for run_id, thread_id, ordinal, completed_at in steered_runs(db, state["since"]):
                    if run_id in state["done"]:
                        continue
                    with lock:
                        state = {**state, **{k: v for k, v in load_state().items() if k == "enabled"}}
                        state["done"] = (state["done"] + [run_id])[-500:]
                        state["since"] = max(state["since"], completed_at)
                        save_state(state)
                    if chat_has_moved_on(db, thread_id, ordinal, completed_at):
                        log(f"skip {run_id}: the chat already moved on")
                        continue
                    result = subprocess.run(
                        [t3_binary(), "thread", "send", thread_id, PROMPT],
                        env={**os.environ, "T3CODE_HOME": str(T3_HOME)},
                        capture_output=True,
                        text=True,
                        timeout=60,
                    )
                    if result.returncode == 0:
                        log(f"sent finish-up prompt to {thread_id} after steered run {run_id}")
                    else:
                        log(f"could not send to {thread_id}: {(result.stderr or result.stdout).strip()[:300]}")
        except Exception as error:  # keep watching through restarts and locked databases
            log(f"error: {error}")
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    sys.exit(main())
