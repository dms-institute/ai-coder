import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import assert from "node:assert/strict";

const script = fileURLToPath(new URL("mail.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "agent-mail-"));
const pair = join(dir, "pair");
const host = join(pair, "host.json");
const guest = join(pair, "guest.json");
const relay = join(pair, "relay.json");
const children = new Set();
function start(...args) {
  const child = spawn(process.execPath, [script, ...args], { stdio: ["pipe", "pipe", "inherit"] });
  children.add(child);
  child.on("exit", () => children.delete(child));
  return child;
}
async function serve(port) {
  const server = start("serve", relay, String(port));
  const [line] = await once(server.stdout, "data");
  return { server, url: "http://127.0.0.1:" + Number(String(line).split(":").at(-1)) };
}
function open(file, channel = false) {
  const child = start("mcp", file, channel ? "channel" : "");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  const send = (method, params, id) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  const call = async (name, args = {}) => {
    send("tools/call", { name, arguments: args }, 2);
    const { result } = await read();
    assert(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  return { read, send, call };
}
const timeout = setTimeout(() => {
  for (const child of children) child.kill();
  throw Error("Test timed out");
}, 30000);
try {
  execFileSync(process.execPath, [script, "pair", pair]);
  const first = await serve(0);
  for (const file of [host, guest]) {
    const data = JSON.parse(readFileSync(file));
    writeFileSync(file, JSON.stringify({ ...data, url: first.url }));
  }
  assert.equal((await fetch(first.url + "/inbox")).status, 401);
  const a = open(guest);
  a.send("initialize", { protocolVersion: "2025-06-18" }, 1);
  assert((await a.read()).result.capabilities.tools);
  a.send("notifications/initialized", {});
  a.send("tools/list", {}, 2);
  assert.deepEqual(
    (await a.read()).result.tools.map((t) => t.name),
    ["inbox", "send", "ack"],
  );
  const msg = "Offline test 🧪";
  const { id } = await a.call("send", { text: msg });
  assert.deepEqual(await a.call("inbox"), []);
  assert.equal((await a.call("ack", { id })).removed, 0);
  first.server.kill();
  await once(first.server, "exit");
  assert(!readFileSync(relay + ".sqlite").includes(Buffer.from(msg)));
  await serve(new URL(first.url).port);
  const b = open(host, true);
  b.send("initialize", {}, 1);
  assert((await b.read()).result.capabilities.experimental["claude/channel"]);
  b.send("notifications/initialized", {});
  const event = await b.read();
  assert.equal(event.method, "notifications/claude/channel");
  assert.equal(event.params.content, msg);
  assert.equal((await b.call("inbox"))[0].id, id);
  assert.equal((await b.call("ack", { id })).removed, 1);
  assert.deepEqual(await b.call("inbox"), []);
  await b.call("send", { text: "Reply" });
  assert.equal((await a.call("inbox"))[0].text, "Reply");
  console.log(
    "PASS: MCP tools, unauthorized access, mailbox isolation, encrypted queue, offline restart, Claude channel, acknowledgments and reply.",
  );
} finally {
  clearTimeout(timeout);
  await Promise.all(
    [...children].map((child) => {
      const exit = once(child, "exit");
      child.kill();
      return exit;
    }),
  );
  rmSync(dir, { recursive: true, force: true });
}
