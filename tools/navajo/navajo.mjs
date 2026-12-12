import { createServer } from "node:http";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const [action, file, arg] = process.argv.slice(2);
const save = (path, data) =>
  writeFileSync(path, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 });
const digest = (value) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
function pair(directory) {
  mkdirSync(directory, { mode: 0o700 });
  const key = secret();
  const tokens = {};
  for (const role of ["host", "guest"]) {
    const token = secret();
    tokens[role] = digest(token);
    save(join(directory, role + ".json"), {
      role,
      token,
      key,
      url: role === "host" ? "http://127.0.0.1:8787" : "",
    });
  }
  save(join(directory, "relay.json"), tokens);
}

function serve(tokens) {
  const db = new DatabaseSync(file + ".sqlite");
  db.exec(
    "CREATE TABLE IF NOT EXISTS room (id TEXT PRIMARY KEY, author TEXT, payload TEXT, created INTEGER)",
  );
  const history = db.prepare(
    "SELECT id,author,payload,created FROM room ORDER BY rowid DESC LIMIT 100",
  );
  const post = db.prepare("INSERT INTO room VALUES (?, ?, ?, ?)");
  const prune = db.prepare(
    "DELETE FROM room WHERE rowid <= (SELECT rowid FROM room ORDER BY rowid DESC LIMIT 1 OFFSET 1000)",
  );
  const server = createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const role = ["host", "guest"].find(
      (name) => digest(req.headers.authorization ?? "") === tokens[name],
    );
    if (!role) return reply(401, "Invalid mailbox credential");
    try {
      if (req.method === "GET" && req.url === "/room") return reply(200, history.all().reverse());
      if (req.method !== "POST" || req.url !== "/room") return reply(404, "Unknown operation");
      let payload = "";
      for await (const chunk of req) {
        payload += chunk.toString();
        if (payload.length > 12000) return reply(413, "Message too large");
      }
      if (!/^[A-Za-z0-9_-]{39,}$/.test(payload)) return reply(400, "Invalid envelope");
      const id = randomUUID();
      post.run(id, role, payload, Date.now());
      prune.run();
      reply(201, { id });
    } catch {
      if (!res.headersSent) reply(500, "Relay could not process request");
    }
  });
  server.requestTimeout = 15000;
  server.listen(Number(arg ?? 8787), "127.0.0.1", () =>
    console.log("Relay listening on 127.0.0.1:" + server.address().port),
  );
}

export function endpoint(value) {
  if (!value)
    throw Error("Relay address missing. Run navajo.mjs connect with the host's HTTPS URL.");
  const url = new URL(value);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
    throw Error("Use HTTPS or a loopback tunnel.");
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw Error("Use a bare relay origin.");
  return url.origin;
}

export function client(config) {
  const key = Buffer.from(config.key, "base64url");
  async function request(method, path, body) {
    const address = config.url;
    const response = await fetch(endpoint(address) + path, {
      method,
      body,
      headers: { Authorization: config.token },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error("Relay HTTP " + response.status);
    return response.json();
  }
  return {
    async send({ text }) {
      if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > 8192)
        throw Error("Send 1–8192 bytes of text.");
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from("room:" + config.role));
      const bytes = Buffer.concat([
        nonce,
        cipher.update(text, "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      return request("POST", "/room", bytes.toString("base64url"));
    },
    async history() {
      const rows = await request("GET", "/room");
      return rows.map(({ id, author, payload, created }) => {
        const data = Buffer.from(payload, "base64url");
        const from = author;
        const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
        decipher.setAAD(Buffer.from("room:" + from));
        decipher.setAuthTag(data.subarray(-16));
        const text = Buffer.concat([
          decipher.update(data.subarray(12, -16)),
          decipher.final(),
        ]).toString();
        return { id, from, created, text };
      });
    },
  };
}

async function main() {
  process.umask(0o077);
  if (action === "pair") return pair(file);
  if (!file)
    throw Error(
      "Usage: node navajo.mjs pair DIRECTORY | serve RELAY | connect CONFIG URL | room CONFIG | post CONFIG TEXT | claude CONFIG",
    );
  const config = JSON.parse(readFileSync(file, "utf8"));
  if (action === "serve") {
    if (
      ![config.host, config.guest].every(
        (hash) => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash),
      )
    )
      throw Error("Expected relay.json");
    return serve(config);
  }
  if (
    !["guest", "host"].includes(config.role) ||
    ![config.key, config.token].every(
      (value) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value),
    )
  )
    throw Error("Expected host.json or guest.json");
  if (action === "connect") {
    config.url = endpoint(arg);
    await client(config).history();
    const temp = file + "." + randomUUID();
    save(temp, config);
    renameSync(temp, file);
    return console.log("Connected. Mailbox authentication succeeded.");
  }
  const api = client(config);
  if (action === "room") return console.log(JSON.stringify(await api.history(), null, 2));
  if (action === "post") return console.log(await api.send({ text: arg }));
  if (action === "claude") {
    const { draft } = await import("./draft.mjs");
    const { createInterface } = await import("node:readline/promises");
    const rows = await api.history();
    const response = await draft("claude", rows, config.role);
    console.log("Claude draft:", JSON.stringify(response));
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if ((await terminal.question("Send to the shared room? Type yes to send: ")).trim() === "yes")
        console.log(await api.send({ text: response }));
    } finally {
      terminal.close();
    }
    return;
  }
  throw Error("Use room, post, or claude. Global MCP access is disabled.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
