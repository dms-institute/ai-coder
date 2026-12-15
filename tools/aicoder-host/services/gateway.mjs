// AI Coder accounts gateway (aicoder.dmsinstitute.org).
//
// People sign in with a username + password, or with Google when config.google is set. The owner
// account opens the AI Coder server on this PC (port 3773). Everyone else runs AI Coder on their own
// computer: the connector from /connect.sh keeps a Cloudflare quick tunnel open and reports its URL
// here, and this gateway proxies the signed-in browser to it. Nothing of theirs runs on this PC.
// See public/setup.md. No dependencies: Node built-ins only.
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { DatabaseSync } from "node:sqlite";
import { readSubscriptions, sendPush, vapidKeys, writeSubscriptions } from "./push.mjs";
import { geminiVoice } from "./gemini-voice.mjs";
import { createSharesManager } from "./shares.mjs";

const ROOT = process.env.AICODER_ROOT ?? path.join(os.homedir(), ".t3/aicoder-users");
const SCRIPT_ROOT = path.join(os.homedir(), ".t3/aicoder-users");
const PUBLIC_DIR = path.join(SCRIPT_ROOT, "public");
const CONFIG_FILE = path.join(ROOT, "config.json");
const ACCOUNTS_FILE = path.join(ROOT, "accounts.json");
const SESSIONS_FILE = path.join(ROOT, "sessions.json");
const MAIN = { port: 3773, baseDir: path.join(os.homedir(), ".t3") };
// Owner's "Work" space: a second server with its own database (work-server.sh), started on demand.
const WORK = { port: 3781, baseDir: path.join(os.homedir(), ".t3-work"), unit: "aicoder-work.service" };
const PROFILE_COOKIE = "aic_profile";
// The Work server's own cookies are stored under this prefix so both spaces stay signed in side by side.
const WORK_COOKIE_PREFIX = "aicw_";
const VERSIONS_DIR = path.join(os.homedir(), ".t3/runtime/versions");
const CLOUDFLARED_DIR = path.join(os.homedir(), ".t3/tools/cloudflared");
const COOKIE = "aic_session";
const OAUTH_COOKIE = "aic_oauth";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const DEVICE_ONLINE_MS = 60_000;
const PAIRING_POOL = 3;
const TUNNEL_URL = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};
const writeJson = (file, value) => {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
};

const config = readJson(CONFIG_FILE, {});
const listenPort = config.port ?? 3772;
const publicUrl = (config.publicUrl ?? "https://aicoder.dmsinstitute.org").replace(/\/$/, "");
const maxAccounts = config.maxAccounts ?? 200;
const google = config.google?.clientId && config.google?.clientSecret ? config.google : null;
let accounts = readJson(ACCOUNTS_FILE, {});
let sessions = readJson(SESSIONS_FILE, {});
const saveAccounts = () => writeJson(ACCOUNTS_FILE, accounts);
/** One-time sign-in tokens each connected computer hands over ahead of time, per account. */
const pairingPools = new Map();

// ---------- passwords, keys and sessions ----------
const hashPassword = (password, salt) =>
  crypto.scryptSync(password, Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1 }).toString("hex");
const checkPassword = (account, password) => {
  if (!account.hash) return false;
  const actual = Buffer.from(hashPassword(password, account.salt), "hex");
  const expected = Buffer.from(account.hash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const newSession = (username) => {
  const token = crypto.randomBytes(32).toString("base64url");
  sessions[sha256(token)] = { username, expires: Date.now() + SESSION_MS };
  for (const [key, value] of Object.entries(sessions)) if (value.expires < Date.now()) delete sessions[key];
  writeJson(SESSIONS_FILE, sessions);
  return token;
};
const newGuestSession = (share) => {
  const token = crypto.randomBytes(32).toString("base64url");
  const maxExp = Date.now() + SESSION_MS;
  const expires = share.expiresAt ? Math.min(maxExp, share.expiresAt) : maxExp;
  sessions[sha256(token)] = { kind: "guest", shareId: share.id, inviter: share.inviter, expires };
  for (const [key, value] of Object.entries(sessions)) if (value.expires < Date.now()) delete sessions[key];
  writeJson(SESSIONS_FILE, sessions);
  return token;
};
const revokeGuestSessions = (shareId) => {
  let changed = false;
  for (const [key, value] of Object.entries(sessions)) {
    if (value.kind === "guest" && value.shareId === shareId) {
      delete sessions[key];
      changed = true;
    }
  }
  if (changed) writeJson(SESSIONS_FILE, sessions);
};
const cookies = (req) =>
  Object.fromEntries(
    (req.headers.cookie ?? "")
      .split(";")
      .map((part) => part.trim().split("="))
      .filter((pair) => pair.length >= 2)
      .map(([key, ...rest]) => [key, rest.join("=")]),
  );
const sessionUser = (req) => {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  const session = sessions[sha256(token)];
  if (!session || session.kind === "guest" || session.expires < Date.now() || !accounts[session.username]) return null;
  // Sliding expiry: using AI Coder keeps you signed in; only 30 days without a visit signs you out.
  if (session.expires - Date.now() < SESSION_MS - 60 * 60 * 1000) {
    session.expires = Date.now() + SESSION_MS;
    writeJson(SESSIONS_FILE, sessions);
  }
  return session.username;
};
const sessionGuest = (req) => {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  const session = sessions[sha256(token)];
  if (!session || session.kind !== "guest" || session.expires < Date.now()) return null;
  const share = shares.getShare(session.shareId);
  if (!share) return null;
  return { share, session };
};
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60; // the browser keeps it; the server's sliding expiry decides
const sessionCookie = (token) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`;
/** Re-sends a valid session cookie so browsers holding an older, shorter cookie keep it. */
const refreshedCookie = (req) => (sessionUser(req) || sessionGuest(req) ? sessionCookie(cookies(req)[COOKIE]) : null);
const accountForKey = (req) => {
  const match = /^Bearer\s+(\S+)$/.exec(req.headers.authorization ?? "");
  if (!match) return null;
  const hash = sha256(match[1]);
  return Object.keys(accounts).find((name) => accounts[name].connectorKeyHash === hash) ?? null;
};

// Slows down guessing: 10 failures per address per 15 minutes.
const failures = new Map();
const clientIp = (req) => req.headers["cf-connecting-ip"] ?? req.socket.remoteAddress ?? "?";
const tooManyFailures = (ip) => {
  const entry = failures.get(ip);
  return entry !== undefined && entry.count >= 10 && Date.now() - entry.first < 15 * 60 * 1000;
};
const recordFailure = (ip) => {
  const entry = failures.get(ip);
  if (!entry || Date.now() - entry.first > 15 * 60 * 1000) failures.set(ip, { count: 1, first: Date.now() });
  else entry.count += 1;
};

// ---------- where an account's AI Coder lives ----------
const run = (file, args, env = {}) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { env: { ...process.env, ...env }, timeout: 120_000 }, (error, stdout, stderr) =>
      error ? reject(new Error(`${stderr || stdout || error.message}`.trim())) : resolve(stdout),
    ),
  );
const latestInstalled = () => fs.readdirSync(VERSIONS_DIR).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
/** The installed build plus its extras stamp, so self-hosted copies also update when only the extras change. */
const latestVersion = () => {
  const version = latestInstalled();
  try {
    const stamp = fs.readFileSync(path.join(VERSIONS_DIR, version, "client/aicoder-build.txt"), "utf8").trim();
    return /^[0-9a-f]{16}$/.test(stamp) ? `${version}+${stamp.slice(0, 8)}` : version;
  } catch {
    return version;
  }
};
const mainRuntime = () => {
  const unit = fs.readFileSync(path.join(os.homedir(), ".config/systemd/user/t3code.service"), "utf8");
  return /ExecStart=(\S+)\/t3 /.exec(unit)[1];
};
/** Older accounts hosted on this PC by aicoder-user.sh. */
const hostedEnv = (username) => {
  try {
    const text = fs.readFileSync(path.join(SCRIPT_ROOT, username, "account.env"), "utf8");
    return Object.fromEntries(text.split("\n").filter(Boolean).map((line) => line.split("=")));
  } catch {
    return null;
  }
};
const deviceOnline = (account) =>
  account.device?.url !== undefined && Date.now() - account.device.lastSeen < DEVICE_ONLINE_MS;
/** { kind: "local", port, baseDir, runtime } | { kind: "remote", url } | null */
const profileOf = (req) => (req && cookies(req)[PROFILE_COOKIE] === "work" ? "work" : "personal");
const target = (username, req = null) => {
  const account = accounts[username];
  if (!account) return null;
  if (account.owner && profileOf(req) === "work")
    return { kind: "local", port: WORK.port, baseDir: WORK.baseDir, runtime: mainRuntime(), profile: "work" };
  if (account.owner) return { kind: "local", port: MAIN.port, baseDir: MAIN.baseDir, runtime: mainRuntime() };
  const env = hostedEnv(username);
  if (env) return { kind: "local", port: Number(env.PORT), baseDir: path.join(SCRIPT_ROOT, username), runtime: env.RUNTIME };
  if (deviceOnline(account)) return { kind: "remote", url: new URL(account.device.url) };
  return null;
};

// ---------- proxying ----------
const STRIPPED = /^(cf-|cdn-loop$|x-forwarded-|x-real-ip$|true-client-ip$)/;
const GUEST_COOKIE_PREFIX = "aicg_";
const serverCookiePrefix = (server) =>
  server.cookiePrefix ?? (server.profile === "work" ? WORK_COOKIE_PREFIX : "");
const upstreamHeaders = (req, server) => {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (STRIPPED.test(key)) continue;
    headers[key] = value;
  }
  const prefix = serverCookiePrefix(server);
  const cookie = (req.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${COOKIE}=`) && !part.startsWith(`${OAUTH_COOKIE}=`) && !part.startsWith(`${PROFILE_COOKIE}=`))
    .flatMap((part) => {
      if (prefix) return part.startsWith(prefix) ? [part.slice(prefix.length)] : [];
      if (part.startsWith(WORK_COOKIE_PREFIX) || part.startsWith(GUEST_COOKIE_PREFIX)) return [];
      return [part];
    })
    .join("; ");
  if (cookie) headers.cookie = cookie;
  else delete headers.cookie;
  if (server.kind === "remote") {
    headers.host = server.url.host;
    if (headers.origin) headers.origin = server.url.origin;
    if (headers.referer) headers.referer = headers.referer.replace(publicUrl, server.url.origin);
  }
  return headers;
};
const downstreamHeaders = (headers, server) => {
  const result = { ...headers };
  const prefix = serverCookiePrefix(server);
  if (prefix && result["set-cookie"]) {
    result["set-cookie"] = [result["set-cookie"]].flat().map((c) => prefix + c.trimStart());
  }
  if (server.kind === "remote") {
    if (typeof result.location === "string") result.location = result.location.replace(server.url.origin, "");
    if (result["set-cookie"]) result["set-cookie"] = result["set-cookie"].map((c) => c.replace(/;\s*Domain=[^;]*/i, ""));
  }
  return result;
};
const requestUpstream = (server, options, callback) =>
  server.kind === "remote"
    ? https.request({ host: server.url.hostname, port: 443, servername: server.url.hostname, ...options }, callback)
    : http.request({ host: "127.0.0.1", port: server.port, ...options }, callback);

/** Whether this browser already has an AI Coder sign-in on the server. */
const browserSignedIn = (req, server) =>
  new Promise((resolve) => {
    const upstream = requestUpstream(
      server,
      { method: "GET", path: "/api/auth/session", headers: { ...upstreamHeaders(req, server), accept: "application/json", "accept-encoding": "identity" }, timeout: 8000 },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve(/"authenticated"\s*:\s*true/.test(body)));
      },
    );
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => resolve(false));
    upstream.end();
  });

/** A one-time token that signs this browser in to the account's AI Coder, or null. */
const pairingToken = async (username, server) => {
  if (server.kind === "local") {
    const out = await run(
      path.join(server.runtime, "t3"),
      ["auth", "pairing", "create", "--base-dir", server.baseDir, "--ttl", "5m", "--label", `${username} (aicoder.dmsinstitute.org)`, "--json"],
      { T3CODE_HOME: server.baseDir },
    );
    return JSON.parse(out.slice(out.indexOf("{"))).credential ?? null;
  }
  const pool = (pairingPools.get(username) ?? []).filter((entry) => entry.expires > Date.now());
  const entry = pool.shift();
  pairingPools.set(username, pool);
  return entry?.token ?? null;
};

// ---------- pages ----------
const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const STYLE = `:root{--bg:#f6f6f4;--card:#fff;--text:#1c1c1a;--muted:#6b6b66;--line:#ddddd8;--accent:#2f5bd3;--ok:#18794e;--error:#b42318;--code:#f0f0ec}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1f1f1d;--text:#ecece8;--muted:#9a9a94;--line:#33332f;--accent:#7c9cff;--ok:#4cc38a;--error:#ff8a80;--code:#2a2a27}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;padding:16px}
main{width:100%;max-width:420px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}main.wide{max-width:640px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px}p{margin:0 0 14px;color:var(--muted);font-size:14px}
label{display:block;font-size:13px;color:var(--muted);margin:14px 0 6px}
input{width:100%;font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--text)}
input:focus{outline:2px solid var(--accent);outline-offset:-1px}
.button,button{display:block;width:100%;text-align:center;text-decoration:none;margin-top:18px;padding:11px;border:0;border-radius:8px;background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
.button.secondary,button.secondary{background:transparent;color:var(--text);border:1px solid var(--line)}
button[disabled]{opacity:.6}.or{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:13px;margin:18px 0 0}.or:before,.or:after{content:"";flex:1;border-top:1px solid var(--line)}
.error{color:var(--error);font-size:14px;margin:12px 0 0}.ok{color:var(--ok)}.switch{margin-top:18px;text-align:center;font-size:14px}
a{color:var(--accent)}code,pre{font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--code);border-radius:6px}code{padding:1px 5px}
pre{padding:12px;overflow-x:auto;white-space:pre-wrap;word-break:break-all;margin:0 0 12px}
.status{display:flex;align-items:center;gap:8px;font-weight:600}.dot{width:10px;height:10px;border-radius:50%;background:var(--muted)}.dot.on{background:var(--ok)}
.row{display:flex;gap:10px}.row>*{flex:1}`;
const shell = (body, wide = false) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AI Coder</title><link rel="icon" href="/favicon.ico" sizes="48x48"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><style>${STYLE}</style></head><body><main${wide ? ' class="wide"' : ""}>${body}</main></body></html>`;

const googleButton = (label) =>
  google ? `<a class="button" href="/_account/google">${label}</a><div class="or">or use your username</div>` : "";
const authPage = (mode, message = "", values = {}) =>
  shell(`<h1>${mode === "signup" ? "Create your account" : "Sign in to AI Coder"}</h1>
<p>${mode === "signup" ? "AI Coder runs on your own computer. This site signs you in and connects you to it from any device." : "Open your AI Coder from any device."}</p>
${googleButton(mode === "signup" ? "Sign up with Google" : "Sign in with Google")}
<form method="post" action="/_account/${mode}" onsubmit="this.querySelector('button').disabled=true">
<label for="u">Username</label><input id="u" name="username" autocomplete="username" autocapitalize="none" required value="${escapeHtml(values.username ?? "")}">
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="${mode === "signup" ? "new-password" : "current-password"}" required minlength="${mode === "signup" ? 8 : 1}">
${mode === "signup" && config.inviteCode ? `<label for="i">Invite code</label><input id="i" name="invite" autocomplete="off" required value="${escapeHtml(values.invite ?? "")}">` : ""}
<button type="submit">${mode === "signup" ? "Create account" : "Sign in"}</button>
${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ""}
</form>
<div class="or">or</div>
<a class="button secondary" href="/_account/join">Open shared link / Enter 8-digit code</a>
<div class="switch">${mode === "signup" ? `Have an account? <a href="/_account/login">Sign in</a>` : `New here? <a href="/_account/signup">Create an account</a>`}</div>`);

const homePage = (username, { key = null, message = "" } = {}) => {
  const account = accounts[username];
  const server = target(username);
  const online = server !== null;
  const device = account.device;
  const command = `curl -fsSL ${publicUrl}/connect.sh | AICODER_KEY=${key ?? "<your key>"} bash`;
  const seen = device?.lastSeen ? new Date(device.lastSeen).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "never";
  const setup = account.owner
    ? `<p>Your AI Coder runs on the server this site lives on.</p>`
    : `<h2>Connect your computer</h2>
<p>AI Coder runs on your own Linux computer, using your own Claude, Codex or other agent logins. Full guide, also written for your coding agent to follow: <a href="/setup.md">setup.md</a>.</p>
${key ? `<p class="ok">Your connector key, shown only once. Run this on your computer:</p><pre>${escapeHtml(command)}</pre>` : `<p>${device ? "Already set up? It reconnects by itself. To set up another computer or replace a lost key:" : "Step 1: get a connector key. Step 2: run the command it gives you on your computer."}</p>
<form method="post" action="/_account/key"><button class="secondary" type="submit">${account.connectorKeyHash ? "Make a new connector key (the old one stops working)" : "Get my connector key"}</button></form>`}`;
  const googleRow = google
    ? account.google
      ? `<p>Google sign-in: linked to ${escapeHtml(account.google.email)}.</p>`
      : `<a class="button secondary" href="/_account/google">Link Google sign-in</a>`
    : "";
  return shell(
    `<h1>AI Coder</h1><p>Signed in as <b>${escapeHtml(username)}</b>.</p>
<div class="status"><span class="dot${online ? " on" : ""}"></span>${account.owner ? "Your AI Coder is ready" : online ? "Your computer is connected" : "Your computer isn't connected"}</div>
${account.owner ? "" : `<p>Last seen: ${seen}${device?.version ? ` · version ${escapeHtml(device.version)}` : ""}</p>`}
${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ""}
${online ? `<a class="button" href="/_account/open">Open AI Coder</a>` : ""}
<div class="row"><a class="button secondary" href="/_account/shares">Share access</a><a class="button secondary" href="/_account/join">Open shared link</a></div>
${setup}
${googleRow}
<div class="row"><a class="button secondary" href="/_account/logout">Sign out</a></div>`,
    true,
  );
};

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(body);
};
const redirect = (res, location, headers = {}) => {
  res.writeHead(303, { location, "cache-control": "no-store", ...headers });
  res.end();
};
const readBody = (req, limit = 20_000) =>
  new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > limit) req.destroy();
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
const readForm = async (req) => Object.fromEntries(new URLSearchParams(await readBody(req)));
const json = (res, status, value) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
};

/** Opens the account's AI Coder: straight in when this browser is signed in to it, else via a one-time token. */
const portOpen = (port) =>
  new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
let workStarting = null;
/** Starts the Work server if it isn't running (it stops itself when idle, to save memory). */
const ensureWork = async () => {
  if (await portOpen(WORK.port)) return true;
  workStarting ??= (async () => {
    try {
      await run("/usr/bin/systemctl", ["--user", "start", WORK.unit]);
    } catch (error) {
      console.error("could not start the Work server", error);
    }
    for (let i = 0; i < 90; i++) {
      if (await portOpen(WORK.port)) return true;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return false;
  })().finally(() => {
    workStarting = null;
  });
  return workStarting;
};

const open = async (req, res, username, headers = {}) => {
  const server = target(username, req);
  if (!server) return redirect(res, "/_account/home", headers);
  if (server.profile === "work" && !(await ensureWork()))
    return send(res, 503, shell(`<h1>Work is starting</h1><p>The Work space didn't start in time. <a href="/">Try again</a>.</p>`), headers);
  if (await browserSignedIn(req, server)) return redirect(res, "/", headers);
  const token = await pairingToken(username, server);
  if (!token) {
    return send(res, 503, homePage(username, { message: "Your computer is still getting ready. Try again in a few seconds." }), headers);
  }
  return redirect(res, `/pair#token=${token}`, headers);
};

const usernameFromEmail = (email) => {
  let base = email.split("@")[0].toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 24) || "user";
  if (base.length < 2) base = `${base}user`;
  let name = base;
  for (let n = 2; accounts[name] || fs.existsSync(path.join(SCRIPT_ROOT, name)); n++) name = `${base}${n}`;
  return name;
};

const handleGeminiVoice = geminiVoice({ root: ROOT, origin: publicUrl, json });
const shares = createSharesManager({
  root: ROOT,
  publicUrl,
  readJson,
  writeJson,
  portOpen,
  mainBaseDir: MAIN.baseDir,
  mainRuntime,
  escapeHtml,
});

const inviterProviders = (username) => {
  const srv = target(username);
  if (srv?.kind === "local" && srv.baseDir) return shares.listProvidersForBaseDir(srv.baseDir);
  return [];
};

const guestTarget = async (share) => {
  const cookiePrefix = `${GUEST_COOKIE_PREFIX}${share.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8)}_`;
  const inviterSrv = target(share.inviter);
  if (share.sharedContext) {
    if (!inviterSrv) return null;
    return { ...inviterSrv, cookiePrefix };
  }
  const baseDir = inviterSrv?.kind === "local" && inviterSrv.baseDir ? inviterSrv.baseDir : MAIN.baseDir;
  const guestSrv = await shares.ensureGuestServer(share, baseDir);
  if (!guestSrv) return null;
  return { ...guestSrv, cookiePrefix };
};

const openGuest = async (req, res, share, headers = {}) => {
  const srv = await guestTarget(share);
  if (!srv) {
    return send(res, 503, shell(`<h1>Shared AI Coder is starting</h1><p>Couldn't reach the shared workspace. <a href="/">Try again</a>.</p>`), headers);
  }
  shares.touchGuest(share.id);
  if (await browserSignedIn(req, srv)) return redirect(res, "/", headers);
  const label = `guest:${share.id}:${share.label || share.inviter}`;
  const token = await pairingToken(label, srv);
  if (!token) {
    return send(res, 503, shell(`<h1>Shared AI Coder is getting ready</h1><p>Try again in a few seconds. <a href="/">Reload</a>.</p>`), headers);
  }
  return redirect(res, `/pair#token=${token}`, headers);
};

// ---------- account routes ----------
const accountRoutes = async (req, res, url) => {
  const ip = clientIp(req);
  const signedIn = sessionUser(req);
  const guest = signedIn ? null : sessionGuest(req);
  const p = url.pathname;

  if (p === "/_account/share-session") {
    if (guest) {
      const s = guest.share;
      return json(res, 200, {
        isGuest: true,
        canShare: false,
        shareId: s.id,
        inviter: s.inviter,
        label: s.label,
        sharedContext: s.sharedContext,
        allowDesktop: Boolean(s.allowDesktop),
        desktopOnly: Boolean(s.desktopOnly),
        providers: s.providers,
        providerLabels: s.providerLabels ?? {},
      });
    }
    return json(res, 200, { isGuest: false, canShare: Boolean(signedIn) });
  }

  if (p === "/_account/shares") {
    if (!signedIn) return redirect(res, "/_account/login");
    return send(res, 200, shares.renderSharesPage(shell, signedIn, { availableProviders: inviterProviders(signedIn) }));
  }
  if (req.method === "POST" && p === "/_account/shares/create") {
    if (!signedIn) return redirect(res, "/_account/login");
    const params = new URLSearchParams(await readBody(req));
    const availableProviders = inviterProviders(signedIn);
    const chosen = params.getAll("providers").filter((id) => availableProviders.some((item) => item.id === id));
    const sharedContext = params.get("context") === "shared";
    const allowDesktop = params.get("allowDesktop") === "1";
    const desktopOnly = params.get("desktopOnly") === "1";
    if (availableProviders.length > 0 && chosen.length === 0 && !allowDesktop && !desktopOnly) {
      return send(
        res,
        400,
        shares.renderSharesPage(shell, signedIn, {
          availableProviders,
          error: "Select at least one provider (or enable remote computer use).",
        }),
      );
    }
    const inviterSrv = target(signedIn);
    if (!sharedContext && inviterSrv?.kind === "remote") {
      return send(
        res,
        400,
        shares.renderSharesPage(shell, signedIn, {
          availableProviders,
          error: "Separate-context guest servers are only available for local accounts; choose Shared context for a remote computer.",
        }),
      );
    }
    const expMap = { "24h": 24 * 3600e3, "7d": 7 * 86400e3, "30d": 30 * 86400e3, never: null };
    const expiresInMs = expMap[params.get("expires") ?? "7d"] ?? 7 * 86400e3;
    const providerLabels = Object.fromEntries(availableProviders.map((item) => [item.id, item.displayName]));
    const created = shares.createShare({
      inviter: signedIn,
      label: params.get("label") ?? "",
      providers: chosen,
      providerLabels,
      sharedContext,
      allowDesktop,
      desktopOnly,
      expiresInMs,
    });
    return send(res, 200, shares.renderSharesPage(shell, signedIn, { availableProviders, created }));
  }
  if (req.method === "POST" && p === "/_account/shares/revoke") {
    if (!signedIn) return redirect(res, "/_account/login");
    const form = await readForm(req);
    const id = String(form.id ?? "").trim();
    if (id && shares.revokeShare(signedIn, id)) revokeGuestSessions(id);
    return redirect(res, "/_account/shares");
  }

  if (req.method === "GET" && (p === "/_account/join" || p.startsWith("/_account/join/"))) {
    const shareId = p.startsWith("/_account/join/") ? decodeURIComponent(p.slice("/_account/join/".length)) : "";
    const share = shareId ? shares.getShare(shareId) : null;
    if (shareId && !share) {
      return send(res, 404, shares.renderJoinPage(shell, { error: "This invite link is invalid, expired, or has been revoked." }));
    }
    return send(res, 200, shares.renderJoinPage(shell, { shareId, share }));
  }
  if (req.method === "POST" && p === "/_account/join") {
    if (tooManyFailures(ip)) {
      return send(res, 429, shares.renderJoinPage(shell, { error: "Too many attempts. Try again in 15 minutes." }));
    }
    const form = await readForm(req);
    const linkOrId = String(form.link ?? "").trim();
    const rawCode = String(form.code ?? "").trim();
    const share = shares.verifyJoin({ shareIdOrLink: linkOrId, rawCode });
    if (!share) {
      recordFailure(ip);
      const maybeShare = linkOrId ? shares.getShare(linkOrId) : null;
      return send(
        res,
        403,
        shares.renderJoinPage(shell, {
          shareId: maybeShare ? maybeShare.id : "",
          share: maybeShare,
          linkValue: maybeShare ? "" : linkOrId,
          error: "Invalid invite link or 8-digit code.",
        }),
      );
    }
    const headers = { "set-cookie": sessionCookie(newGuestSession(share)) };
    return openGuest(req, res, share, headers);
  }
  if (p === "/_account/navajo") {
    const allowed = Boolean(signedIn && accounts[signedIn]?.owner && profileOf(req) === "personal");
    const { navajoRequest } = await import(path.join(os.homedir(), ".local/share/navajo/gateway.mjs"));
    return navajoRequest(req, res, { allowed, origin: publicUrl, json, readBody });
  }

  if (p === "/_account/gemini-activity") {
    if (!signedIn || !accounts[signedIn]?.owner || profileOf(req) !== "personal") return json(res, 403, {});
    if (req.method !== "GET") return json(res, 405, {});
    res.setHeader("cache-control", "no-store");
    const ids = ["Gemini_d1", "Gemini_d2"];
    const db = new DatabaseSync(path.join(MAIN.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
    try {
      const now = Date.now() / 1000;
      // Start the availability estimate at 100% when this meter was introduced.
      const baseline = Date.parse("2026-12-13T17:41:59.269Z") / 1000;
      const fiveHourStart = Math.max(baseline, now - 5 * 3600);
      const sevenDayStart = Math.max(baseline, now - 7 * 86400);
      const rows = db.prepare(`
        WITH runs AS (
          SELECT provider_instance_id AS id,
                 unixepoch(json_extract(payload_json, '$.startedAt'), 'subsec') AS start,
                 unixepoch(completed_at, 'subsec') AS finish
          FROM orchestration_v2_projection_runs
          WHERE provider_instance_id IN (?, ?) AND completed_at >= ?
        )
        SELECT id,
               SUM(MAX(0, MIN(finish, ?) - MAX(start, ?))) AS fiveHours,
               SUM(MAX(0, MIN(finish, ?) - MAX(start, ?))) AS sevenDays
        FROM runs WHERE finish >= start GROUP BY id
      `).all(...ids, new Date(sevenDayStart * 1000).toISOString(),
             now, fiveHourStart, now, sevenDayStart);
      return json(res, 200, { accounts: ids.map(id => ({
        id, fiveHours: 0, sevenDays: 0, ...rows.find(row => row.id === id),
      })) });
    } finally {
      db.close();
    }
  }
  // Provider sign-in for the owner: list AI Coder's provider accounts, and open `aicoder-login <account>`
  // in a terminal window on this PC (it signs that account in with its own folder and program).
  if (p === "/_account/provider-login") {
    if (!signedIn || !accounts[signedIn]?.owner) return json(res, 403, { error: "Only the owner can sign providers in." });
    const providerAccounts = () => {
      const instances = readJson(path.join(MAIN.baseDir, "userdata/settings.json"), {}).providerInstances ?? {};
      return Object.entries(instances)
        .filter(([, cfg]) => cfg.enabled !== false && ["claudeAgent", "codex"].includes(cfg.driver))
        .map(([id, cfg]) => ({ id, driver: cfg.driver, displayName: cfg.displayName ?? id }));
    };
    if (req.method === "GET") return json(res, 200, { accounts: providerAccounts() });
    if (req.method === "POST") {
      const body = await readBody(req).then((text) => JSON.parse(text || "{}")).catch(() => ({}));
      const account = providerAccounts().find((a) => a.id === body.account);
      if (!account) return json(res, 400, { error: "Unknown provider account." });
      const command = `AICODER_LOGIN_WINDOW=1 ${path.join(os.homedir(), ".local/bin/aicoder-login")} ${account.id}`;
      const child = spawn("uwsm-app", ["--", "xdg-terminal-exec", "--title=AI Coder sign-in", "bash", "-lc", command], { detached: true, stdio: "ignore" });
      child.on("error", (error) => console.error("provider-login: couldn't open a terminal:", error.message));
      child.unref();
      return json(res, 200, { opened: true, account: account.id });
    }
    return json(res, 405, { error: "GET or POST" });
  }
  if (p === "/_account/gemini-voice") {
    try {
      return await handleGeminiVoice(req, res, Boolean(signedIn && accounts[signedIn]?.owner));
    } catch {
      if (!res.headersSent && !res.destroyed) return json(res, 502, { error: "AI Coder couldn't read the recording. Try again." });
      return;
    }
  }

  if (p === "/_account/logout") {
    return redirect(res, "/_account/login", {
      "set-cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      // Clears the AI Coder sign-in kept in this browser too, so the next account starts clean.
      "clear-site-data": '"cookies", "storage"',
    });
  }
  if (req.method === "GET" && (p === "/_account/login" || p === "/_account/signup")) {
    if (signedIn) return redirect(res, "/_account/home");
    return send(res, 200, authPage(p.endsWith("signup") ? "signup" : "login"));
  }
  if (req.method === "GET" && p === "/_account/home") {
    if (!signedIn) return redirect(res, "/_account/login");
    return send(res, 200, homePage(signedIn));
  }
  if (req.method === "GET" && p === "/_account/open") {
    if (!signedIn) return redirect(res, "/_account/login");
    return open(req, res, signedIn);
  }
  if (p === "/_account/profile") {
    // Personal / Work switch (owner only). GET tells the page which space it is in.
    const owner = Boolean(signedIn && accounts[signedIn].owner);
    const to = url.searchParams.get("to");
    if (!to) return json(res, 200, { profile: owner ? profileOf(req) : "personal", available: owner });
    if (!owner) return redirect(res, "/");
    const profile = to === "work" ? "work" : "personal";
    if (profile === "work") await ensureWork();
    const next = url.searchParams.get("next") ?? "/";
    return redirect(res, /^\/[^/\\]/.test(next) || next === "/" ? next : "/", {
      "set-cookie": `${PROFILE_COOKIE}=${profile}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`,
    });
  }
  if (p.startsWith("/_account/push/")) {
    // Push notifications for the owner's chats (sent by notify.mjs): done, needs input, out of usage.
    if (!signedIn || !accounts[signedIn].owner) return json(res, 403, { error: "Only the owner's AI Coder has notifications" });
    if (p === "/_account/push/key") return json(res, 200, { publicKey: vapidKeys().publicKey });
    if (req.method !== "POST") return json(res, 405, { error: "POST only" });
    const body = JSON.parse((await readBody(req, 10_000)) || "{}");
    const endpoint = body.subscription?.endpoint ?? body.endpoint;
    if (typeof endpoint !== "string" || !/^https:\/\//.test(endpoint)) return json(res, 400, { error: "bad subscription" });
    const list = readSubscriptions().filter((entry) => entry.endpoint !== endpoint);
    if (p === "/_account/push/subscribe") {
      const keys = body.subscription?.keys;
      if (typeof keys?.p256dh !== "string" || typeof keys?.auth !== "string") return json(res, 400, { error: "bad subscription" });
      list.push({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, username: signedIn, device: String(body.device ?? "").slice(0, 120), created: new Date().toISOString() });
      writeSubscriptions(list);
      return json(res, 200, { ok: true, devices: list.length });
    }
    if (p === "/_account/push/unsubscribe") {
      writeSubscriptions(list);
      return json(res, 200, { ok: true });
    }
    if (p === "/_account/push/test") {
      const entry = readSubscriptions().find((item) => item.endpoint === endpoint);
      if (!entry) return json(res, 404, { error: "This device isn't subscribed" });
      const status = await sendPush(entry, { title: "AI Coder", body: "Notifications work on this device.", url: "/", test: true }).catch(() => 0);
      return json(res, status >= 200 && status < 300 ? 200 : 502, { status });
    }
    return json(res, 404, { error: "Not found" });
  }
  if (p === "/_account/steer-followup") {
    // On/off for the finish-up prompt after a steer (steer-followup.py); the owner's server only.
    if (!signedIn || !accounts[signedIn].owner) return json(res, 403, { error: "Only the owner's AI Coder has this" });
    const body = req.method === "POST" ? await readBody(req, 1000) : undefined;
    try {
      const reply = await fetch("http://127.0.0.1:3779/", {
        method: req.method === "POST" ? "POST" : "GET",
        headers: { "content-type": "application/json" },
        body,
      });
      return json(res, reply.status, await reply.json());
    } catch {
      return json(res, 503, { error: "The steer follow-up service isn't running" });
    }
  }
  if (req.method === "POST" && p === "/_account/key") {
    if (!signedIn) return redirect(res, "/_account/login");
    const key = `aic_${crypto.randomBytes(24).toString("base64url")}`;
    accounts[signedIn].connectorKeyHash = sha256(key);
    saveAccounts();
    return send(res, 200, homePage(signedIn, { key }));
  }

  // Google sign-in (OpenID Connect, authorization code flow).
  if (p === "/_account/google" && google) {
    const state = crypto.randomBytes(24).toString("base64url");
    const params = new URLSearchParams({
      client_id: google.clientId,
      redirect_uri: `${publicUrl}/_account/google/callback`,
      response_type: "code",
      scope: "openid email profile",
      state,
      prompt: "select_account",
    });
    return redirect(res, `https://accounts.google.com/o/oauth2/v2/auth?${params}`, {
      "set-cookie": `${OAUTH_COOKIE}=${state}; Path=/_account/google; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
    });
  }
  if (p === "/_account/google/callback" && google) {
    const state = url.searchParams.get("state");
    const expected = cookies(req)[OAUTH_COOKIE];
    const clear = { "set-cookie": `${OAUTH_COOKIE}=; Path=/_account/google; HttpOnly; Secure; SameSite=Lax; Max-Age=0` };
    if (!state || !expected || state !== expected || !url.searchParams.get("code")) {
      return send(res, 400, authPage("login", "Google sign-in didn't finish. Try again."), clear);
    }
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: url.searchParams.get("code"),
        client_id: google.clientId,
        client_secret: google.clientSecret,
        redirect_uri: `${publicUrl}/_account/google/callback`,
        grant_type: "authorization_code",
      }),
    });
    const tokens = await tokenResponse.json().catch(() => ({}));
    // The ID token came straight from Google over TLS, so its claims can be read without re-verifying the signature.
    const claims = tokens.id_token ? JSON.parse(Buffer.from(tokens.id_token.split(".")[1], "base64url").toString()) : null;
    if (
      !claims ||
      claims.aud !== google.clientId ||
      !["accounts.google.com", "https://accounts.google.com"].includes(claims.iss) ||
      claims.exp * 1000 < Date.now() ||
      claims.email_verified !== true
    ) {
      return send(res, 400, authPage("login", "Google sign-in didn't work. Try again."), clear);
    }
    const linked = Object.keys(accounts).find((name) => accounts[name].google?.sub === claims.sub);
    let username = linked;
    // An account pre-linked by email (google: { email } with no sub yet) takes the first Google sign-in
    // with that verified address, and from then on is matched by Google's account id like any other.
    if (!username) {
      const email = String(claims.email ?? "").toLowerCase();
      const preLinked = Object.keys(accounts).find(
        (name) => !accounts[name].google?.sub && String(accounts[name].google?.email ?? "").toLowerCase() === email,
      );
      if (preLinked) {
        accounts[preLinked].google = { sub: claims.sub, email: claims.email };
        saveAccounts();
        username = preLinked;
      }
    }
    if (!username && signedIn) {
      accounts[signedIn].google = { sub: claims.sub, email: claims.email };
      saveAccounts();
      return redirect(res, "/_account/home", clear);
    }
    if (!username) {
      if (Object.keys(accounts).length >= maxAccounts)
        return send(res, 503, authPage("login", "No more accounts can be created right now."), clear);
      username = usernameFromEmail(claims.email);
      accounts[username] = { created: new Date().toISOString(), google: { sub: claims.sub, email: claims.email } };
      saveAccounts();
    }
    const signedInHeaders = { "set-cookie": [clear["set-cookie"], sessionCookie(newSession(username))] };
    return target(username) ? open(req, res, username, signedInHeaders) : redirect(res, "/_account/home", signedInHeaders);
  }

  if (req.method !== "POST") return send(res, 404, "Not found");
  const form = await readForm(req);
  const username = String(form.username ?? "").trim().toLowerCase();
  const password = String(form.password ?? "");
  if (tooManyFailures(ip)) return send(res, 429, authPage("login", "Too many attempts. Try again in 15 minutes."));

  if (p === "/_account/login") {
    const account = accounts[username];
    if (!account || !checkPassword(account, password)) {
      recordFailure(ip);
      return send(res, 401, authPage("login", "Wrong username or password.", { username }));
    }
    const cookie = { "set-cookie": sessionCookie(newSession(username)) };
    return target(username) ? open(req, res, username, cookie) : redirect(res, "/_account/home", cookie);
  }

  if (p === "/_account/signup") {
    const values = { username, invite: form.invite };
    if (config.inviteCode) {
      const invite = String(form.invite ?? "");
      const ok = invite.length === config.inviteCode.length && crypto.timingSafeEqual(Buffer.from(invite), Buffer.from(config.inviteCode));
      if (!ok) {
        recordFailure(ip);
        return send(res, 403, authPage("signup", "That invite code isn't right.", { username }));
      }
    }
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(username))
      return send(res, 400, authPage("signup", "Usernames are 2–31 lowercase letters, digits or dashes, starting with a letter.", values));
    if (password.length < 8) return send(res, 400, authPage("signup", "Use at least 8 characters for the password.", values));
    if (accounts[username] || fs.existsSync(path.join(SCRIPT_ROOT, username)))
      return send(res, 409, authPage("signup", "That username is taken.", values));
    if (Object.keys(accounts).length >= maxAccounts)
      return send(res, 503, authPage("signup", "No more accounts can be created right now.", values));
    const salt = crypto.randomBytes(16).toString("hex");
    accounts[username] = { salt, hash: hashPassword(password, salt), created: new Date().toISOString() };
    saveAccounts();
    return redirect(res, "/_account/home", { "set-cookie": sessionCookie(newSession(username)) });
  }
  return send(res, 404, "Not found");
};

// ---------- connector API (used by connect.sh on people's computers) ----------
const apiRoutes = async (req, res, url) => {
  const p = url.pathname;
  if (p === "/_account/api/version") return json(res, 200, { version: latestVersion() });
  const username = accountForKey(req);
  if (!username) return json(res, 401, { error: "Unknown connector key. Make a new one at " + publicUrl + "/_account/home" });

  if (req.method === "POST" && p === "/_account/api/heartbeat") {
    const body = JSON.parse((await readBody(req, 50_000)) || "{}");
    if (typeof body.url !== "string" || !TUNNEL_URL.test(body.url)) return json(res, 400, { error: "url must be a trycloudflare.com tunnel" });
    const account = accounts[username];
    const changed = account.device?.url !== body.url;
    account.device = { url: body.url, lastSeen: Date.now(), version: String(body.version ?? "").slice(0, 40) };
    if (changed) {
      pairingPools.set(username, []);
      saveAccounts();
    }
    const pool = (pairingPools.get(username) ?? []).filter((entry) => entry.expires > Date.now());
    for (const token of Array.isArray(body.pairing) ? body.pairing.slice(0, PAIRING_POOL) : []) {
      if (typeof token === "string" && token.length < 200) pool.push({ token, expires: Date.now() + 25 * 60 * 1000 });
    }
    pairingPools.set(username, pool.slice(-PAIRING_POOL));
    return json(res, 200, { want: Math.max(0, PAIRING_POOL - pool.length), latestVersion: latestVersion() });
  }
  if (req.method === "GET" && p === "/_account/download/runtime") {
    const version = latestVersion();
    const folder = latestInstalled();
    res.writeHead(200, {
      "content-type": "application/gzip",
      "content-disposition": `attachment; filename="aicoder-${version}-linux-x64.tar.gz"`,
      "x-aicoder-version": version,
    });
    const tar = spawn("/usr/bin/tar", ["-C", path.join(VERSIONS_DIR, folder), "--exclude=.install-complete", "-czf", "-", "."]);
    tar.stdout.pipe(res);
    req.on("close", () => tar.kill());
    return;
  }
  if (req.method === "GET" && p === "/_account/download/cloudflared") {
    const version = fs.readdirSync(CLOUDFLARED_DIR).sort().at(-1);
    const file = path.join(CLOUDFLARED_DIR, version, "linux-x64/cloudflared");
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
    return;
  }
  return json(res, 404, { error: "Not found" });
};

// ---------- server ----------
const DMSI_SERVICE_LAST_ACTIVE = new Map();
const DMSI_WAKE_INFLIGHT = new Map();

function readLocalServices() {
  const regPath = path.join(SCRIPT_ROOT, "local-services.json");
  try { return JSON.parse(fs.readFileSync(regPath, "utf8")); } catch { return { title: "DMSI OS Local Services", services: [] }; }
}

const LOCAL_LLM_MODELS = [
  { id: "femto",   name: "Femto Mini 1.0",  sub: "26B MoE · PTQ1_0 · fast + light", path: path.join(os.homedir(), "llm/models/femto-mini-1.0/femto-mini-1.0_26B.gguf") },
  { id: "inkling", name: "Inkling 2 Mini",  sub: "26B MoE · UD-Q2_K_XL",            path: path.join(os.homedir(), "llm/models/inkling-2-mini/Inkling-2-Mini-UD-Q2_K_XL.gguf") },
  { id: "bonsai",  name: "Bonsai 2.5 27B",  sub: "27B Dense · Q2_0",                path: path.join(os.homedir(), "llm/models/bonsai-2.5-27b/Ternary-Bonsai-2.5-27B-Q2_0.gguf") },
];
const LOCAL_LLM_ENV = path.join(os.homedir(), ".config/local-llm.env");

function readLocalLlmEnv() {
  const out = { MODEL: "femto", LLM_CTX: "65536", LLM_SLOTS: "1" };
  try {
    for (const line of fs.readFileSync(LOCAL_LLM_ENV, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)=(.*)$/);
      if (m) out[m[1]] = m[2].trim();
    }
  } catch {}
  return out;
}

function readLlamaProcInfo() {
  try {
    for (const pid of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      let comm = "";
      try { comm = fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim(); } catch { continue; }
      if (comm !== "llama-server") continue;
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
      const st = fs.readFileSync(`/proc/${pid}/status`, "utf8");
      const rssKb = Number((st.match(/^VmRSS:\s+(\d+)/m) || [])[1] || 0);
      const swapKb = Number((st.match(/^VmSwap:\s+(\d+)/m) || [])[1] || 0);
      let activeModel = null;
      for (const m of LOCAL_LLM_MODELS) {
        if (cmd.includes(path.basename(m.path)) || cmd.includes(m.id)) { activeModel = m.id; break; }
      }
      return { pid: Number(pid), rssMb: Math.round(rssKb / 1024), swapMb: Math.round(swapKb / 1024), activeModel };
    }
  } catch {}
  return null;
}

function readAvailRamMb() {
  try {
    const mi = fs.readFileSync("/proc/meminfo", "utf8");
    const kb = Number((mi.match(/^MemAvailable:\s+(\d+)/m) || [])[1] || 0);
    return Math.round(kb / 1024);
  } catch { return 0; }
}

async function getLocalLlmStatus() {
  const online = await probeLocalPort(8080, 200);
  const proc = readLlamaProcInfo();
  const env = readLocalLlmEnv();
  const models = LOCAL_LLM_MODELS.map((m) => {
    let sizeGb = null;
    try { sizeGb = +(fs.statSync(m.path).size / 1073741824).toFixed(1); } catch {}
    return { id: m.id, name: m.name, sub: m.sub, sizeGb, installed: sizeGb !== null };
  }).filter((m) => m.installed);
  return {
    ok: true,
    online,
    starting: !online && Boolean(proc),
    activeModel: proc?.activeModel || (online ? env.MODEL : null),
    configuredModel: env.MODEL,
    ctx: Number(env.LLM_CTX) || 65536,
    slots: Number(env.LLM_SLOTS) || 1,
    rssMb: proc?.rssMb || 0,
    swapMb: proc?.swapMb || 0,
    availRamMb: readAvailRamMb(),
    models,
  };
}

function pkillLlamaServer() {
  return new Promise((resolve) => {
    execFile("pkill", ["-INT", "-x", "llama-server"], { timeout: 5000 }, () => resolve());
  });
}

function readReqJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

function probeLocalPort(port, timeoutMs = 150) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: "127.0.0.1", port }, () => { sock.destroy(); resolve(true); });
    sock.setTimeout(timeoutMs, () => { sock.destroy(); resolve(false); });
    sock.on("error", () => resolve(false));
  });
}

function systemctlUser(action, unit) {
  return new Promise((resolve) => {
    execFile("systemctl", ["--user", action, unit], { timeout: 10000 }, (err) => resolve(!err));
  });
}

async function ensureLocalServiceAwake(svc) {
  DMSI_SERVICE_LAST_ACTIVE.set(svc.id, Date.now());
  if (await probeLocalPort(svc.port)) return true;
  if (!svc.unit) return false;
  if (DMSI_WAKE_INFLIGHT.has(svc.id)) return await DMSI_WAKE_INFLIGHT.get(svc.id);
  const p = (async () => {
    await systemctlUser("start", svc.unit);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (await probeLocalPort(svc.port, 250)) return true;
      await new Promise((r) => setTimeout(r, 350));
    }
    return false;
  })();
  DMSI_WAKE_INFLIGHT.set(svc.id, p);
  try { return await p; } finally { DMSI_WAKE_INFLIGHT.delete(svc.id); }
}

setInterval(async () => {
  const reg = readLocalServices();
  const now = Date.now();
  for (const svc of reg.services || []) {
    if (!svc.unit || !svc.idleSeconds || svc.idleSeconds <= 0) continue;
    const last = DMSI_SERVICE_LAST_ACTIVE.get(svc.id);
    if (!last) continue;
    if (now - last > svc.idleSeconds * 1000 && (await probeLocalPort(svc.port))) {
      await systemctlUser("stop", svc.unit);
      DMSI_SERVICE_LAST_ACTIVE.delete(svc.id);
    }
  }
}, 60000).unref();

const PUBLIC_FILES = { "/setup.md": "text/markdown; charset=utf-8", "/connect.sh": "text/x-shellscript; charset=utf-8", "/aicoder-sw.js": "text/javascript; charset=utf-8" };
const ICON_DIR = path.join(SCRIPT_ROOT, "extras/icons");
const ICONS = { "/favicon.ico": "image/x-icon", "/favicon-16x16.png": "image/png", "/favicon-32x32.png": "image/png", "/apple-touch-icon.png": "image/png", "/icon-192x192.png": "image/png", "/icon-512x512.png": "image/png" };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (PUBLIC_FILES[url.pathname]) {
      res.writeHead(200, { "content-type": PUBLIC_FILES[url.pathname], "cache-control": "no-cache", "service-worker-allowed": "/" });
      return fs.createReadStream(path.join(PUBLIC_DIR, url.pathname.slice(1))).pipe(res);
    }
    if (ICONS[url.pathname] && fs.existsSync(path.join(ICON_DIR, url.pathname.slice(1)))) {
      res.writeHead(200, { "content-type": ICONS[url.pathname], "cache-control": "public, max-age=86400" });
      return fs.createReadStream(path.join(ICON_DIR, url.pathname.slice(1))).pipe(res);
    }
    if (url.pathname.startsWith("/_account/api/") || url.pathname.startsWith("/_account/download/")) return await apiRoutes(req, res, url);
    if (url.pathname.startsWith("/_account/")) return await accountRoutes(req, res, url);
    const username = sessionUser(req);
    if (username && url.pathname === "/_dmsi/os-bar.js") {
      const barPath = path.join(SCRIPT_ROOT, "dmsi-os-bar.js");
      if (!fs.existsSync(barPath)) return send(res, 404, "missing dmsi-os-bar.js");
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" });
      return fs.createReadStream(barPath).pipe(res);
    }
    if (username && url.pathname === "/_dmsi/local-llm") {
      if (req.method === "GET") return json(res, 200, await getLocalLlmStatus());
      if (req.method === "POST") {
        const body = await readReqJson(req);
        const action = String(body.action || "start");
        if (action === "stop") {
          await systemctlUser("stop", "local-llm.service");
          await pkillLlamaServer();
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline && (await probeLocalPort(8080, 150))) {
            await new Promise((r) => setTimeout(r, 250));
          }
          return json(res, 200, await getLocalLlmStatus());
        }
        const env = readLocalLlmEnv();
        const model = LOCAL_LLM_MODELS.some((m) => m.id === body.model) ? body.model : env.MODEL;
        const ctx = Number(body.ctx) > 0 ? Number(body.ctx) : (Number(env.LLM_CTX) || 65536);
        const slots = Number(body.slots) > 0 ? Number(body.slots) : (Number(env.LLM_SLOTS) || 1);
        fs.mkdirSync(path.dirname(LOCAL_LLM_ENV), { recursive: true });
        fs.writeFileSync(LOCAL_LLM_ENV, `MODEL=${model}\nLLM_CTX=${ctx}\nLLM_SLOTS=${slots}\nLLM_NO_SWAP=0\n`);
        await systemctlUser("stop", "local-llm.service");
        await pkillLlamaServer();
        const stopDeadline = Date.now() + 6000;
        while (Date.now() < stopDeadline && (await probeLocalPort(8080, 150))) {
          await new Promise((r) => setTimeout(r, 250));
        }
        await systemctlUser("start", "local-llm.service");
        const startDeadline = Date.now() + 60000;
        while (Date.now() < startDeadline) {
          if (await probeLocalPort(8080, 250)) break;
          await new Promise((r) => setTimeout(r, 400));
        }
        const st = await getLocalLlmStatus();
        return json(res, st.online ? 200 : 503, st);
      }
    }
    if (username && url.pathname === "/_dmsi/services") {
      const reg = readLocalServices();
      const services = await Promise.all((reg.services || []).map(async (s) => ({
        ...s,
        online: s.externalUrl ? true : await probeLocalPort(s.port),
        proxyUrl: s.externalUrl || (s.id === "franklin" ? `/_franklin${s.defaultPath || "/"}` : `/_svc/${s.id}${s.defaultPath || "/"}`),
      })));
      return json(res, 200, { ok: true, title: reg.title || "DMSI OS Local Services", services });
    }
    if (username && url.pathname === "/_dmsi/planner") {
      const tokenPath = path.join(os.homedir(), ".config/dms/planner-api-token");
      const token = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, "utf8").trim() : "";
      const plannerBase = "https://planner.dmsinstitute.org";
      if (!token) return json(res, 503, { ok: false, error: "Planner API token not configured", url: plannerBase });
      const callPlanner = async (tool, args = {}) => {
        const r = await fetch(`${plannerBase}/api/mcp/call`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ tool, arguments: args }),
        });
        if (!r.ok) throw new Error(`Planner ${tool}: ${r.status}`);
        return r.json();
      };
      try {
        if (req.method === "GET") {
          const [tasksRes, blocksRes] = await Promise.all([
            callPlanner("list_tasks", { status: "todo" }),
            fetch(`${plannerBase}/api/planning-blocks`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => (r.ok ? r.json() : [])),
          ]);
          const tasks = Array.isArray(tasksRes?.result) ? tasksRes.result : [];
          const taskById = new Map(tasks.map((t) => [t.id, t]));
          const todayKey = new Date().toLocaleDateString("en-CA");
          const blocks = (Array.isArray(blocksRes) ? blocksRes : [])
            .filter((b) => b.startTime && new Date(b.startTime).toLocaleDateString("en-CA") === todayKey)
            .sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)))
            .map((b) => ({
              id: b.id,
              taskId: b.taskId,
              title: taskById.get(b.taskId)?.title || "Scheduled task",
              startTime: b.startTime,
              endTime: b.endTime,
              status: b.status,
            }));
          const recentTasks = tasks
            .slice()
            .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))
            .slice(0, 6)
            .map((t) => ({ id: t.id, title: t.title, priority: t.priority, dueAt: t.dueAt, estimatedMinutes: t.estimatedMinutes }));
          return json(res, 200, { ok: true, url: plannerBase, blocks, tasks: recentTasks });
        }
        if (req.method === "POST") {
          const body = await readReqJson(req);
          if (body.action === "complete" && body.taskId) {
            const out = await callPlanner("complete_task", { taskId: String(body.taskId) });
            return json(res, 200, { ok: true, result: out?.result ?? null });
          }
          const title = String(body.title || "").trim();
          if (!title) return json(res, 400, { ok: false, error: "Task title required" });
          const out = await callPlanner("create_task", {
            title,
            priority: Number(body.priority) || 3,
            estimatedMinutes: body.estimatedMinutes ? Number(body.estimatedMinutes) : 30,
            dueAt: body.dueAt || new Date().toISOString(),
          });
          return json(res, 200, { ok: true, task: out?.result ?? null });
        }
      } catch (err) {
        return json(res, 502, { ok: false, error: String(err?.message || err), url: plannerBase });
      }
    }
    const dmsiCtrl = username && req.method === "POST" && url.pathname.match(/^\/_dmsi\/services\/([^/]+)\/(wake|sleep)$/);
    if (dmsiCtrl) {
      const [, svcId, action] = dmsiCtrl;
      const svc = (readLocalServices().services || []).find((s) => s.id === svcId);
      if (!svc) return json(res, 404, { ok: false, error: `Unknown service: ${svcId}` });
      if (action === "wake") {
        const ok = await ensureLocalServiceAwake(svc);
        return json(res, ok ? 200 : 503, { ok, id: svcId, online: ok });
      }
      if (svc.unit) await systemctlUser("stop", svc.unit);
      DMSI_SERVICE_LAST_ACTIVE.delete(svcId);
      return json(res, 200, { ok: true, id: svcId, online: await probeLocalPort(svc.port) });
    }
    if (username && (url.pathname === "/_franklin" || url.pathname.startsWith("/_franklin/") || url.pathname.startsWith("/_svc/"))) {
      const reg = readLocalServices();
      let svcId = "franklin";
      let mountPrefix = "/_franklin";
      let stripped = url.pathname.slice("/_franklin".length) || "/drones";
      if (url.pathname.startsWith("/_svc/")) {
        const rest = url.pathname.slice("/_svc/".length);
        const slash = rest.indexOf("/");
        svcId = slash === -1 ? rest : rest.slice(0, slash);
        mountPrefix = `/_svc/${svcId}`;
        stripped = slash === -1 ? "" : rest.slice(slash);
      }
      const svc = (reg.services || []).find((s) => s.id === svcId);
      if (!svc) return send(res, 404, `Unknown DMSI local service: ${svcId}`);
      const awake = await ensureLocalServiceAwake(svc);
      if (!awake) return send(res, 503, `${svc.name} (127.0.0.1:${svc.port}) did not wake in time. Check ${svc.unit || svc.name}.`);
      if (!stripped || stripped === "/") stripped = svc.defaultPath || "/";
      const targetPath = stripped + (url.search || "");
      const headers = { ...req.headers, host: `127.0.0.1:${svc.port}`, "accept-encoding": "identity" };
      delete headers.connection;
      const upstream = http.request(
        { hostname: "127.0.0.1", port: svc.port, path: targetPath, method: req.method, headers },
        (upRes) => {
          const ct = String(upRes.headers["content-type"] || "");
          const isHtml = ct.includes("text/html");
          const isText = svc.rewritePaths && (isHtml || ct.includes("javascript") || ct.includes("text/css"));
          if (!isText) {
            res.writeHead(upRes.statusCode || 502, upRes.headers);
            upRes.pipe(res);
            return;
          }
          const chunks = [];
          upRes.on("data", (c) => chunks.push(c));
          upRes.on("end", () => {
            let text = Buffer.concat(chunks).toString("utf8");
            text = text
              .replace(/(["'`])\/(static|api|drones|print|auto|studio|assets|src|@vite|@react-refresh|node_modules)\b/g, `$1${mountPrefix}/$2`)
              .replace(/from\s+(["'])\/(static|assets|src|@vite|@react-refresh|node_modules)\//g, `from $1${mountPrefix}/$2/`);
            if (isHtml && !text.includes("/_dmsi/os-bar.js")) {
              const tag = '<script src="/_dmsi/os-bar.js" defer></script>';
              text = text.includes("</body>") ? text.replace("</body>", `${tag}</body>`) : text + tag;
            }
            const outHeaders = { ...upRes.headers };
            delete outHeaders["content-length"];
            delete outHeaders["content-encoding"];
            res.writeHead(upRes.statusCode || 200, outHeaders);
            res.end(text);
          });
        },
      );
      upstream.on("error", () => send(res, 502, `${svc.name} (127.0.0.1:${svc.port}) is offline. Start ${svc.unit || svc.name} and retry.`));
      req.pipe(upstream);
      return;
    }
    const guest = username ? null : sessionGuest(req);
    if (guest && !guest.share.allowDesktop && url.pathname.startsWith("/api/desktop-stream")) {
      return json(res, 403, { error: "Remote computer use is not enabled for this share." });
    }
    let upstreamServer = username ? target(username, req) : null;
    if (!upstreamServer && guest) {
      upstreamServer = await guestTarget(guest.share);
      if (upstreamServer) shares.touchGuest(guest.share.id);
    }
    if (upstreamServer?.profile === "work" && !(await ensureWork())) {
      return send(res, 503, shell(`<h1>Work is starting</h1><p>The Work space didn't start in time. <a href="/">Try again</a>.</p>`));
    }
    const wantsPage = req.method === "GET" && (req.headers.accept ?? "").includes("text/html");
    if (upstreamServer && wantsPage && url.pathname !== "/pair" && !(await browserSignedIn(req, upstreamServer))) {
      const refresh = refreshedCookie(req);
      const hdrs = refresh ? { "set-cookie": refresh } : {};
      if (guest) return openGuest(req, res, guest.share, hdrs);
      return open(req, res, username, hdrs);
    }
    if (!upstreamServer) {
      if (wantsPage) return redirect(res, username ? "/_account/home" : guest ? "/_account/join" : "/_account/login");
      return json(res, 401, { error: "Sign in at /_account/login" });
    }
    const upstream = requestUpstream(
      upstreamServer,
      { method: req.method, path: req.url, headers: upstreamHeaders(req, upstreamServer) },
      (upstreamRes) => {
        const headers = downstreamHeaders(upstreamRes.headers, upstreamServer);
        const refresh = wantsPage ? refreshedCookie(req) : null;
        if (refresh) headers["set-cookie"] = [...[headers["set-cookie"] ?? []].flat(), refresh];
        res.writeHead(upstreamRes.statusCode ?? 502, headers);
        upstreamRes.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) send(res, 502, shell(`<h1>Can't reach your AI Coder</h1><p>It may be restarting. <a href="/">Reload</a> in a few seconds, or check <a href="/_account/home">your computer's status</a>.</p>`));
      else res.destroy();
    });
    req.pipe(upstream);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) send(res, 500, authPage("login", "Something went wrong. Try again."));
  }
});

server.on("upgrade", async (req, socket, head) => {
  try {
    const username = sessionUser(req);
    const guest = username ? null : sessionGuest(req);
    if (guest && !guest.share.allowDesktop && String(req.url || "").startsWith("/api/desktop-stream")) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    let upstreamServer = username ? target(username, req) : null;
    if (!upstreamServer && guest) {
      upstreamServer = await guestTarget(guest.share);
      if (upstreamServer) shares.touchGuest(guest.share.id);
    }
    if (upstreamServer?.profile === "work") ensureWork();
    if (!upstreamServer) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    const onConnect = () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [key, value] of Object.entries(upstreamHeaders(req, upstreamServer))) {
        for (const item of Array.isArray(value) ? value : [value]) lines.push(`${key}: ${item}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    };
    const upstream =
      upstreamServer.kind === "remote"
        ? tls.connect({ host: upstreamServer.url.hostname, port: 443, servername: upstreamServer.url.hostname }, onConnect)
        : net.connect(upstreamServer.port, "127.0.0.1", onConnect);
    const close = () => {
      upstream.destroy();
      socket.destroy();
    };
    upstream.on("error", close);
    socket.on("error", close);
    upstream.on("close", close);
    socket.on("close", close);
  } catch {
    socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
  }
});

server.listen(listenPort, config.host ?? "0.0.0.0", () =>
  console.log(`AI Coder accounts gateway on ${config.host ?? "0.0.0.0"}:${listenPort}${google ? " (Google sign-in on)" : ""}`),
);
