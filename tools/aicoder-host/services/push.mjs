// Web Push for AI Coder (RFC 8030 delivery, RFC 8291 aes128gcm encryption, RFC 8292 VAPID).
// Node built-ins only. Used by gateway.mjs (subscriptions) and notify.mjs (sending).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.join(os.homedir(), ".t3/aicoder-users");
const VAPID_FILE = path.join(ROOT, "vapid.json");
export const SUBSCRIPTIONS_FILE = path.join(ROOT, "push-subscriptions.json");
const SUBJECT = "https://aicoder.dmsinstitute.org";

const b64url = (buffer) => Buffer.from(buffer).toString("base64url");

/** The server's VAPID key pair, created once. */
export function vapidKeys() {
  try {
    const stored = JSON.parse(fs.readFileSync(VAPID_FILE, "utf8"));
    return { publicKey: stored.publicKey, privateKey: crypto.createPrivateKey({ key: stored.privateJwk, format: "jwk" }) };
  } catch {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const jwk = publicKey.export({ format: "jwk" });
    const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
    const stored = { publicKey: b64url(raw), privateJwk: privateKey.export({ format: "jwk" }) };
    fs.writeFileSync(VAPID_FILE, JSON.stringify(stored), { mode: 0o600 });
    return { publicKey: stored.publicKey, privateKey };
  }
}

export function readSubscriptions() {
  try {
    return JSON.parse(fs.readFileSync(SUBSCRIPTIONS_FILE, "utf8"));
  } catch {
    return [];
  }
}
export function writeSubscriptions(list) {
  fs.writeFileSync(`${SUBSCRIPTIONS_FILE}.tmp`, JSON.stringify(list, null, 2), { mode: 0o600 });
  fs.renameSync(`${SUBSCRIPTIONS_FILE}.tmp`, SUBSCRIPTIONS_FILE);
}

function vapidHeader(endpoint, keys) {
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64url(
    JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT }),
  );
  const signature = crypto.sign("sha256", Buffer.from(`${header}.${claims}`), { key: keys.privateKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64url(signature)}, k=${keys.publicKey}`;
}

/** Encrypts one record for the browser's push subscription (RFC 8291). */
function encrypt(subscription, plaintext) {
  const uaPublic = Buffer.from(subscription.keys.p256dh, "base64url");
  const authSecret = Buffer.from(subscription.keys.auth, "base64url");
  const ecdh = crypto.createECDH("prime256v1");
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** Sends one notification. Resolves to the push service's HTTP status (404/410 mean the subscription is gone). */
export async function sendPush(subscription, message, keys = vapidKeys()) {
  const body = encrypt(subscription, Buffer.from(JSON.stringify(message)));
  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      authorization: vapidHeader(subscription.endpoint, keys),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "86400",
      urgency: "high",
    },
    body,
  });
  return response.status;
}

/** The tag AI Coder's own desktop notifications use (FNV-1a 64 of "env:thread"), so the two merge. */
export function notificationTag(environmentId, threadId) {
  let hash = 14695981039346656037n;
  const text = `${environmentId}:${threadId}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * 1099511628211n) & 18446744073709551615n;
  }
  return hash.toString(16).padStart(16, "0");
}
