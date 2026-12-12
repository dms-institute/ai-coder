import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { client, endpoint } from "./navajo.mjs";
import { draft } from "./draft.mjs";

let drafting = false;
export async function navajoRequest(
  req,
  res,
  { allowed, origin, json, readBody, file = join(homedir(), ".local/share/navajo/guest.json") },
) {
  if (
    !allowed ||
    req.method !== "POST" ||
    req.headers.origin !== origin ||
    req.headers["content-type"] !== "application/json" ||
    req.headers["x-navajo"] !== "room"
  )
    return json(res, 403, { error: "Use Navajo in your personal AI Coder account." });
  try {
    const data = JSON.parse(await readBody(req, 16000));
    const config = JSON.parse(readFileSync(file, "utf8"));
    if (data.action === "status") return json(res, 200, { url: config.url });
    if (data.action === "connect") {
      const address = endpoint(data.url);
      if (!address.startsWith("https://")) throw Error("Enter the host's HTTPS address.");
      config.url = address;
      await client(config).history();
      const temp = file + "." + randomUUID();
      writeFileSync(temp, JSON.stringify(config), { flag: "wx", mode: 0o600 });
      renameSync(temp, file);
      return json(res, 200, { url: address });
    }
    if (data.url !== config.url || !config.url) throw Error("Check the relay address.");
    const room = client(config);
    if (data.action === "send") return json(res, 200, await room.send({ text: data.text }));
    if (data.action === "history") return json(res, 200, { rows: await room.history() });
    if (data.action === "draft") {
      if (drafting) throw Error("A draft is already in progress.");
      drafting = true;
      try {
        return json(res, 200, { text: await draft("codex", await room.history(), config.role) });
      } finally {
        drafting = false;
      }
    }
    return json(res, 400, { error: "Unknown operation." });
  } catch (error) {
    const message =
      /^(Relay HTTP|Enter the host|Check the relay|Send |A draft|Isolated |Use a bare|Use HTTPS)/.test(
        error.message,
      )
        ? error.message
        : "Cannot reach or verify this room. Check the relay and pairing.";
    return json(res, 400, { error: message });
  }
}
