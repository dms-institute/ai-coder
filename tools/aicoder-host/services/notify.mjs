// AI Coder push notifications for the owner's chats (Personal and Work):
//   - a chat finished (and nothing else is queued in it)
//   - a chat needs your input or approval
//   - a run stopped because the account ran out of usage
// Reads each space's database read-only every few seconds and sends Web Push (push.mjs) to every device
// that turned notifications on. Runs as aicoder-notify.service.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { notificationTag, readSubscriptions, sendPush, vapidKeys, writeSubscriptions } from "./push.mjs";

const HOME = os.homedir();
const ROOT = path.join(HOME, ".t3/aicoder-users");
const STATE_FILE = process.env.AICODER_NOTIFY_STATE ?? path.join(ROOT, "notify-state.json");
const POLL_MS = 4000;
const SETTLE_MS = 8000; // a finished chat that starts another turn within this time isn't "done" yet
const ACTIVE = ["preparing", "queued", "starting", "running", "waiting"];
const SPACES = [
  { name: "personal", home: path.join(HOME, ".t3"), url: (env, thread) => `/${env}/${thread}` },
  {
    name: "work",
    home: path.join(HOME, ".t3-work"),
    url: (env, thread) => `/_account/profile?to=work&next=${encodeURIComponent(`/${env}/${thread}`)}`,
    label: "Work · ",
  },
];

const log = (...parts) => console.log(new Date().toISOString(), ...parts);
const nowIso = () => new Date().toISOString();
let state = (() => {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
})();
state.since ??= {};
state.sent ??= [];
for (const space of SPACES) state.since[space.name] ??= nowIso();
const sent = new Set(state.sent);
const saveState = () => {
  state.sent = [...sent].slice(-2000);
  fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state));
  fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
};
saveState();

const ownerName = () => {
  try {
    const accounts = JSON.parse(fs.readFileSync(path.join(ROOT, "accounts.json"), "utf8"));
    return Object.keys(accounts).find((name) => accounts[name].owner) ?? null;
  } catch {
    return null;
  }
};

const keys = vapidKeys();
async function notify(message) {
  const owner = ownerName();
  const subscriptions = readSubscriptions();
  const targets = subscriptions.filter((entry) => entry.username === owner);
  if (targets.length === 0) return;
  const gone = new Set();
  await Promise.all(
    targets.map(async (entry) => {
      try {
        const status = await sendPush(entry, message, keys);
        if (status === 404 || status === 410) gone.add(entry.endpoint);
        else if (status >= 300) log("push failed", status, new URL(entry.endpoint).host);
      } catch (error) {
        log("push error", error.message);
      }
    }),
  );
  if (gone.size > 0) writeSubscriptions(readSubscriptions().filter((entry) => !gone.has(entry.endpoint)));
}

const clip = (text, length = 140) => {
  const flat = String(text ?? "").replace(/```[\s\S]*?```/g, " (code) ").replace(/[#*_`>]+/g, "").replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
};
const resetText = (payload) => {
  const match = /"(?:usageLimitResetAt|resetsAt|resetAt)"\s*:\s*"([^"]+)"/.exec(payload);
  if (!match) return "";
  const date = new Date(match[1]);
  if (Number.isNaN(date.getTime())) return "";
  return ` · resets ${date.toLocaleString("en-US", { timeZone: process.env.TZ || undefined, weekday: "short", hour: "numeric", minute: "2-digit" })}`;
};

function pollSpace(space) {
  const dbPath = path.join(space.home, "userdata/statev2.sqlite");
  if (!fs.existsSync(dbPath)) return [];
  let env = "";
  try {
    env = fs.readFileSync(path.join(space.home, "userdata/environment-id"), "utf8").trim();
  } catch {}
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const messages = [];
  try {
    const thread = (id) => {
      const row = db.prepare("select title, payload_json from orchestration_v2_projection_threads where thread_id = ?").get(id);
      let lineage = {};
      try {
        lineage = JSON.parse(row?.payload_json ?? "{}").lineage ?? {};
      } catch {}
      return { title: row?.title || "Chat", hidden: lineage.relationshipToParent === "subagent" || lineage.sideChat === true };
    };
    const base = (threadId, kind, body) => {
      const info = thread(threadId);
      if (info.hidden) return null;
      return {
        title: `${space.label ?? ""}${info.title}`,
        body,
        kind,
        url: space.url(env, threadId),
        tag: notificationTag(env, threadId),
      };
    };

    // Finished or failed runs, once they've settled.
    const settledBefore = new Date(Date.now() - SETTLE_MS).toISOString();
    const runs = db
      .prepare(
        "select run_id, thread_id, status, completed_at from orchestration_v2_projection_runs where completed_at > ? and completed_at <= ? and status in ('completed','failed') order by completed_at",
      )
      .all(state.since[space.name], settledBefore);
    for (const run of runs) {
      state.since[space.name] = run.completed_at;
      const key = `${space.name}:run:${run.run_id}`;
      if (sent.has(key)) continue;
      sent.add(key);
      const busy = db
        .prepare(`select 1 from orchestration_v2_projection_runs where thread_id = ? and status in (${ACTIVE.map(() => "?").join(",")}) limit 1`)
        .get(run.thread_id, ...ACTIVE);
      if (busy) continue; // another turn is already going; notify when that one ends
      if (run.status === "failed") {
        const limit = db
          .prepare("select payload_json from orchestration_v2_projection_turn_items where run_id = ? and payload_json like '%usage_limit%' limit 1")
          .get(run.run_id);
        if (!limit) continue;
        const message = base(run.thread_id, "usage", `Out of usage${resetText(limit.payload_json)}`);
        if (message) messages.push(message);
        continue;
      }
      const reply = db
        .prepare("select payload_json from orchestration_v2_projection_messages where run_id = ? and role = 'assistant' order by created_at desc limit 1")
        .get(run.run_id);
      let text = "";
      try {
        text = JSON.parse(reply?.payload_json ?? "{}").text ?? "";
      } catch {}
      const message = base(run.thread_id, "done", text ? `Done: ${clip(text)}` : "Done");
      if (message) messages.push(message);
    }

    // Questions and approvals waiting on you.
    const requests = db
      .prepare(
        "select runtime_request_id, thread_id, kind, status from orchestration_v2_projection_runtime_requests where created_at > ? and status not in ('resolved','cancelled','canceled','expired','superseded','rejected')",
      )
      .all(new Date(Date.now() - 24 * 3600 * 1000).toISOString());
    for (const request of requests) {
      const key = `${space.name}:request:${request.runtime_request_id}`;
      if (sent.has(key)) continue;
      sent.add(key);
      const body = /approv|permission/i.test(request.kind ?? "") ? "Needs your approval" : "Needs your input";
      const message = base(request.thread_id, "input", body);
      if (message) messages.push(message);
    }
  } finally {
    db.close();
  }
  return messages;
}

// Requests that were already waiting when this starts aren't news.
for (const space of SPACES) {
  try {
    pollSpace(space);
  } catch {}
}
saveState();
log("watching Personal and Work chats for notifications");

setInterval(async () => {
  for (const space of SPACES) {
    try {
      const messages = pollSpace(space);
      saveState();
      for (const message of messages) {
        log(`notify ${space.name} ${message.kind}: ${message.title}`);
        await notify(message);
      }
    } catch (error) {
      log(`error in ${space.name}:`, error.message);
    }
  }
}, POLL_MS);
