import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import assert from "node:assert/strict";
import { client } from "./navajo.mjs";
import { roomPrompt } from "./draft.mjs";

const script = fileURLToPath(new URL("navajo.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "navajo-"));
const pair = join(dir, "pair");
const relay = join(pair, "relay.json");
const read = (name) => JSON.parse(readFileSync(join(pair, name + ".json")));
let server;
async function start() {
  server = spawn(process.execPath, [script, "serve", relay, "0"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(10000) });
  return "http://127.0.0.1:" + Number(String(line).split(":").at(-1));
}
async function stop() {
  if (server?.exitCode === null && server.signalCode === null) {
    const exit = once(server, "exit");
    server.kill();
    await exit;
  }
}
try {
  execFileSync(process.execPath, [script, "pair", pair]);
  let url = await start();
  assert.equal((await fetch(url + "/room")).status, 401);
  const msg = "Shared draft test 🧪";
  await client({ ...read("guest"), url }).send({ text: msg });
  await stop();
  assert(!readFileSync(relay + ".sqlite").includes(Buffer.from(msg)));
  url = await start();
  const host = client({ ...read("host"), url });
  const guest = client({ ...read("guest"), url });
  assert.equal((await host.history())[0].text, msg);
  await host.send({ text: "Reply" });
  const rows = await guest.history();
  assert.deepEqual(
    rows.map((r) => r.from),
    ["guest", "host"],
  );
  assert.equal(rows[1].text, "Reply");
  assert.deepEqual(await host.history(), rows);
  await assert.rejects(
    client({ ...read("guest"), url, key: Buffer.alloc(32).toString("base64url") }).history(),
  );
  assert(!roomPrompt([{ ...rows[0], private: "SECRET" }], "guest").includes("SECRET"));
  assert.throws(() =>
    execFileSync(process.execPath, [script, "mcp", join(pair, "guest.json")], { stdio: "ignore" }),
  );
  console.log(
    "PASS: two-way room, restart, encryption, access checks, context filtering and disabled global MCP.",
  );
} finally {
  await stop();
  rmSync(dir, { recursive: true, force: true });
}
