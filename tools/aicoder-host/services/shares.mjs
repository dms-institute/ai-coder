// Invite links + 8-digit codes for sharing AI Coder access with other people.
//
// Each share grants access to a chosen subset of the inviter's providers, either in:
//   - Separate context (sharedContext: false): an on-demand isolated T3 server with its own DB,
//     chats, and settings.json containing ONLY the selected providers.
//   - Shared context (sharedContext: true): the inviter's own AI Coder server, with UI-level
//     provider filtering for the guest.
//
// No external dependencies: Node built-ins only.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const GUEST_PORT_START = 3800;
const GUEST_PORT_END = 3999;
const GUEST_IDLE_MS = 30 * 60 * 1000;
const BUILTIN_DRIVERS = [
  "codex",
  "claudeAgent",
  "antigravity",
  "cursor",
  "grok",
  "opencode",
  "fx",
  "kiro",
  "muse",
  "pi",
];

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

export function createSharesManager({
  root,
  publicUrl,
  readJson,
  writeJson,
  portOpen,
  mainBaseDir,
  mainRuntime,
  escapeHtml,
}) {
  const SHARES_FILE = path.join(root, "shares.json");
  const GUESTS_DIR = path.join(root, "guests");

  let store = readJson(SHARES_FILE, { shares: {} });
  if (!store || typeof store !== "object" || !store.shares) store = { shares: {} };
  const save = () => writeJson(SHARES_FILE, store);

  // Active on-demand isolated guest T3 servers: shareId -> { proc, port, baseDir, lastUsed, starting }
  const runningGuests = new Map();

  const isActiveShare = (share) =>
    Boolean(share && !share.revokedAt && (!share.expiresAt || share.expiresAt > Date.now()));

  const normalizeCode = (raw) => String(raw ?? "").replace(/[\s-]+/g, "");
  const formatCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;

  const checkCode = (share, code) => {
    if (!share?.codeHash || !share?.codeSalt || !/^\d{8}$/.test(code)) return false;
    const actual = Buffer.from(sha256(`${share.codeSalt}:${code}`), "hex");
    const expected = Buffer.from(share.codeHash, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  };

  const extractShareId = (input) => {
    const raw = String(input ?? "").trim();
    if (!raw) return "";
    const m = /\/_account\/join\/([A-Za-z0-9_-]+)/.exec(raw);
    if (m) return m[1];
    if (/^[A-Za-z0-9_-]{6,32}$/.test(raw)) return raw;
    return "";
  };

  /** List enabled providers from a local T3 baseDir's settings.json. */
  const listProvidersForBaseDir = (baseDir) => {
    const settings = readJson(path.join(baseDir, "userdata/settings.json"), {});
    const instances = settings.providerInstances ?? {};
    return Object.entries(instances)
      .filter(([, cfg]) => cfg && cfg.enabled !== false)
      .map(([id, cfg]) => ({
        id,
        driver: cfg.driver ?? "unknown",
        displayName: cfg.displayName || id,
      }));
  };

  const getShare = (shareId) => {
    const share = store.shares[shareId];
    return isActiveShare(share) ? share : null;
  };

  const listSharesByInviter = (inviter) =>
    Object.values(store.shares)
      .filter((s) => s.inviter === inviter && !s.revokedAt)
      .sort((a, b) => b.createdAt - a.createdAt);

  const createShare = ({ inviter, label, providers, providerLabels, sharedContext, allowDesktop = false, desktopOnly = false, expiresInMs }) => {
    const id = crypto.randomBytes(9).toString("base64url");
    const code = String(crypto.randomInt(0, 100_000_000)).padStart(8, "0");
    const codeSalt = crypto.randomBytes(16).toString("hex");
    const now = Date.now();
    const share = {
      id,
      inviter,
      label: String(label ?? "").trim().slice(0, 60),
      codeSalt,
      codeHash: sha256(`${codeSalt}:${code}`),
      providers: [...new Set(providers)].filter(Boolean),
      providerLabels: providerLabels ?? {},
      sharedContext: Boolean(sharedContext),
      allowDesktop: Boolean(allowDesktop || desktopOnly),
      desktopOnly: Boolean(desktopOnly),
      createdAt: now,
      expiresAt: expiresInMs ? now + expiresInMs : null,
      revokedAt: null,
      port: null,
      uses: 0,
      lastUsedAt: null,
    };
    store.shares[id] = share;
    save();
    return {
      share,
      code,
      formattedCode: formatCode(code),
      inviteUrl: `${publicUrl}/_account/join/${id}`,
    };
  };

  const verifyJoin = ({ shareIdOrLink, rawCode }) => {
    const code = normalizeCode(rawCode);
    if (!/^\d{8}$/.test(code)) return null;
    const shareId = extractShareId(shareIdOrLink);
    if (shareId) {
      const share = getShare(shareId);
      if (!share || !checkCode(share, code)) return null;
      share.uses = (share.uses ?? 0) + 1;
      share.lastUsedAt = Date.now();
      save();
      return share;
    }
    // If no link/ID was provided, match by the 8-digit code across active shares.
    for (const share of Object.values(store.shares)) {
      if (isActiveShare(share) && checkCode(share, code)) {
        share.uses = (share.uses ?? 0) + 1;
        share.lastUsedAt = Date.now();
        save();
        return share;
      }
    }
    return null;
  };

  const stopGuestServer = (shareId) => {
    const entry = runningGuests.get(shareId);
    if (!entry) return;
    runningGuests.delete(shareId);
    try {
      entry.proc?.kill("SIGTERM");
    } catch {
      // ignore
    }
  };

  const revokeShare = (inviter, shareId) => {
    const share = store.shares[shareId];
    if (!share || share.inviter !== inviter) return false;
    share.revokedAt = Date.now();
    save();
    stopGuestServer(shareId);
    return true;
  };

  const pickFreePort = async () => {
    const used = new Set(
      Object.values(store.shares)
        .filter((s) => !s.revokedAt && s.port)
        .map((s) => s.port),
    );
    for (let port = GUEST_PORT_START; port <= GUEST_PORT_END; port++) {
      if (used.has(port)) continue;
      if (!(await portOpen(port))) return port;
    }
    throw new Error("No free ports available for guest AI Coder server.");
  };

  /** Prepare isolated guest baseDir with ONLY the shared providers enabled. */
  const prepareGuestDir = (share, inviterBaseDir) => {
    const guestDir = path.join(GUESTS_DIR, share.id);
    const userdataDir = path.join(guestDir, "userdata");
    const cachesDir = path.join(guestDir, "caches");
    fs.mkdirSync(userdataDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(cachesDir, { recursive: true, mode: 0o700 });

    // Share the host's installed tools (e.g. antigravity-acp) so guests never have to download them.
    const srcTools = fs.existsSync(path.join(inviterBaseDir, "tools"))
      ? path.join(inviterBaseDir, "tools")
      : path.join(mainBaseDir, "tools");
    const dstTools = path.join(guestDir, "tools");
    if (fs.existsSync(srcTools) && !fs.existsSync(dstTools)) {
      fs.symlinkSync(srcTools, dstTools);
    }

    const inviterSettings = readJson(path.join(inviterBaseDir, "userdata/settings.json"), {});
    const inviterInstances = inviterSettings.providerInstances ?? {};
    const allowed = new Set(share.providers);

    const guestInstances = {};
    // Explicitly disable built-in default drivers unless explicitly shared.
    for (const builtin of BUILTIN_DRIVERS) {
      if (!allowed.has(builtin)) {
        guestInstances[builtin] = { driver: builtin, enabled: false, config: {} };
      }
    }

    for (const id of allowed) {
      const cfg = inviterInstances[id];
      if (!cfg) continue;
      guestInstances[id] = { ...cfg, enabled: true };

      // Seed the provider's capability cache from the host so the model is ready immediately on first open.
      const srcCache = path.join(inviterBaseDir, "caches", `${id}.json`);
      const dstCache = path.join(cachesDir, `${id}.json`);
      if (fs.existsSync(srcCache)) {
        const existingCache = readJson(dstCache, null);
        if (!existingCache || existingCache.installed === false || existingCache.status === "error") {
          try {
            fs.copyFileSync(srcCache, dstCache);
          } catch {}
        }
      }

      // Share ONLY the auth token for Antigravity (never conversations or brain data).
      if (cfg.driver === "antigravity") {
        const hash = sha256(id);
        const srcAcpDir = path.join(
          inviterBaseDir,
          "userdata/providers/antigravity",
          hash,
          "antigravity-acp",
        );
        const srcToken = path.join(srcAcpDir, "antigravity-oauth-token");
        const dstAcpDir = path.join(
          userdataDir,
          "providers/antigravity",
          hash,
          "antigravity-acp",
        );
        fs.mkdirSync(dstAcpDir, { recursive: true, mode: 0o700 });
        const dstToken = path.join(dstAcpDir, "antigravity-oauth-token");
        if (fs.existsSync(srcToken)) {
          try {
            fs.rmSync(dstToken, { force: true });
          } catch {}
          fs.symlinkSync(srcToken, dstToken);
        }
        const srcInstallId = path.join(srcAcpDir, "installation_id");
        const dstInstallId = path.join(dstAcpDir, "installation_id");
        if (fs.existsSync(srcInstallId) && !fs.existsSync(dstInstallId)) {
          try {
            fs.copyFileSync(srcInstallId, dstInstallId);
          } catch {}
        }
      }

      // Share managed Codex auth directory when no explicit homePath is configured.
      if (cfg.driver === "codex" && !cfg.config?.homePath) {
        const srcCodex = path.join(inviterBaseDir, "userdata/providers/codex", id);
        if (fs.existsSync(srcCodex)) {
          const dstParent = path.join(userdataDir, "providers/codex");
          fs.mkdirSync(dstParent, { recursive: true, mode: 0o700 });
          const dstCodex = path.join(dstParent, id);
          if (!fs.existsSync(dstCodex)) {
            fs.symlinkSync(srcCodex, dstCodex);
          }
        }
      }
    }

    const existingGuestSettings = readJson(path.join(userdataDir, "settings.json"), {});
    writeJson(path.join(userdataDir, "settings.json"), {
      ...existingGuestSettings,
      remoteDesktopEnabled: Boolean(share.allowDesktop),
      providerInstances: guestInstances,
    });
    return guestDir;
  };

  /** Start (or reuse) an isolated guest T3 server for a separate-context share. */
  const ensureGuestServer = async (share, inviterBaseDir = mainBaseDir) => {
    const existing = runningGuests.get(share.id);
    if (existing) {
      existing.lastUsed = Date.now();
      if (existing.starting) return existing.starting;
      if (await portOpen(existing.port)) {
        return { kind: "local", port: existing.port, baseDir: existing.baseDir, runtime: mainRuntime(), guestId: share.id };
      }
    }

    const port = share.port && !(await portOpen(share.port)) ? share.port : await pickFreePort();
    if (share.port !== port) {
      share.port = port;
      save();
    }
    const baseDir = prepareGuestDir(share, inviterBaseDir);
    const runtime = mainRuntime();
    const logFd = fs.openSync(path.join(baseDir, "server.log"), "a", 0o600);

    const entry = { proc: null, port, baseDir, lastUsed: Date.now(), starting: null };
    runningGuests.set(share.id, entry);

    entry.starting = (async () => {
      const proc = spawn(
        path.join(runtime, "t3"),
        ["serve", "--mode", "web", "--host", "127.0.0.1", "--port", String(port), "--base-dir", baseDir, "--no-browser"],
        {
          env: { ...process.env, T3CODE_HOME: baseDir },
          stdio: ["ignore", logFd, logFd],
        },
      );
      fs.closeSync(logFd);
      entry.proc = proc;
      proc.on("exit", () => {
        if (runningGuests.get(share.id)?.proc === proc) runningGuests.delete(share.id);
      });

      for (let i = 0; i < 90; i++) {
        if (await portOpen(port)) {
          entry.starting = null;
          return { kind: "local", port, baseDir, runtime, guestId: share.id };
        }
        if (proc.exitCode !== null) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      stopGuestServer(share.id);
      return null;
    })();

    return entry.starting;
  };

  const touchGuest = (shareId) => {
    const entry = runningGuests.get(shareId);
    if (entry) entry.lastUsed = Date.now();
  };

  // Reap idle guest servers every 5 minutes to keep memory usage low.
  const reaper = setInterval(() => {
    const now = Date.now();
    for (const [shareId, entry] of runningGuests.entries()) {
      if (!entry.starting && now - entry.lastUsed > GUEST_IDLE_MS) {
        stopGuestServer(shareId);
      }
    }
  }, 5 * 60 * 1000);
  reaper.unref();

  const stopAllGuests = () => {
    for (const shareId of [...runningGuests.keys()]) stopGuestServer(shareId);
  };
  const handleExitSignal = () => {
    stopAllGuests();
    process.exit(0);
  };
  process.on("SIGTERM", handleExitSignal);
  process.on("SIGINT", handleExitSignal);

  // ---------- HTML views ----------
  const renderSharesPage = (shell, username, { availableProviders, created = null, error = "" }) => {
    const active = listSharesByInviter(username);
    const createdCard = created
      ? `<div style="border:1px solid var(--ok);border-radius:10px;padding:16px;margin:16px 0;background:color-mix(in srgb, var(--ok) 8%, transparent)">
<div class="ok" style="font-weight:600;margin-bottom:8px">Invite created — share both the link and the 8-digit code</div>
<label style="margin-top:6px">Invite link</label>
<pre id="aic-share-url">${escapeHtml(created.inviteUrl)}</pre>
<label style="margin-top:6px">8-digit code (shown once)</label>
<pre id="aic-share-code" style="font-size:20px;font-weight:700;letter-spacing:2px;text-align:center">${escapeHtml(created.formattedCode)}</pre>
<div class="row">
<button type="button" class="secondary" onclick="navigator.clipboard.writeText(document.getElementById('aic-share-url').textContent).then(()=>{this.textContent='Link copied'})">Copy link</button>
<button type="button" class="secondary" onclick="navigator.clipboard.writeText(document.getElementById('aic-share-code').textContent).then(()=>{this.textContent='Code copied'})">Copy code</button>
<button type="button" onclick="navigator.clipboard.writeText('Open '+document.getElementById('aic-share-url').textContent+' and enter code '+document.getElementById('aic-share-code').textContent).then(()=>{this.textContent='Message copied'})">Copy both</button>
</div>
</div>`
      : "";

    const providerChecks = availableProviders.length
      ? availableProviders
          .map(
            (p) =>
              `<label style="display:flex;align-items:center;gap:10px;margin:8px 0;color:var(--text);cursor:pointer">
<input type="checkbox" name="providers" value="${escapeHtml(p.id)}" style="width:auto;margin:0">
<span><b>${escapeHtml(p.displayName)}</b> <span style="color:var(--muted);font-size:12px">(${escapeHtml(p.driver)})</span></span>
</label>`,
          )
          .join("")
      : `<p>No local providers found to pick from — guests will use your connected server's providers.</p>`;

    const activeList = active.length
      ? active
          .map((s) => {
            const provNames = s.providers.map((id) => s.providerLabels?.[id] || id).join(", ") || (s.desktopOnly ? "Desktop only" : "All");
            const ctx = s.sharedContext ? "Shared context" : "Separate private chats";
            const desktopBadge = s.desktopOnly ? " · Remote computer only" : s.allowDesktop ? " · Remote computer enabled" : "";
            const exp = s.expiresAt
              ? `expires ${new Date(s.expiresAt).toISOString().slice(0, 10)}`
              : "no expiry";
            const expired = s.expiresAt && s.expiresAt <= Date.now();
            const link = `${publicUrl}/_account/join/${s.id}`;
            return `<div style="border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:10px 0">
<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
  <div><b>${escapeHtml(s.label || "Untitled invite")}</b>${expired ? ' <span class="error">(expired)</span>' : ""}</div>
  <form method="post" action="/_account/shares/revoke" style="margin:0">
    <input type="hidden" name="id" value="${escapeHtml(s.id)}">
    <button type="submit" class="secondary" style="margin:0;padding:5px 10px;width:auto;font-size:13px">Revoke</button>
  </form>
</div>
<div style="font-size:13px;color:var(--muted);margin-top:4px">${escapeHtml(ctx)}${escapeHtml(desktopBadge)} · ${escapeHtml(provNames)}</div>
<div style="font-size:12px;color:var(--muted);margin-top:4px">Uses: ${s.uses ?? 0} · ${escapeHtml(exp)} · <code>${escapeHtml(link)}</code></div>
</div>`;
          })
          .join("")
      : `<p>No active invites yet.</p>`;

    return shell(
      `<h1>Share &amp; Remote Computer</h1>
<p>Control your laptop remotely from any browser, or create an invite link + 8-digit code for someone else.</p>
<div style="border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:14px 0;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
  <div><b>Your Remote Desktop</b><br><span style="color:var(--muted);font-size:12px">Live screen, mouse, and keyboard control of this laptop right in the browser.</span></div>
  <a class="button" href="/desktop" style="margin:0;width:auto;padding:8px 14px">Open Remote Desktop</a>
</div>
${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ""}
${createdCard}
<h2>Create a new invite</h2>
<form method="post" action="/_account/shares/create">
<label for="lbl">Label (optional)</label>
<input id="lbl" name="label" placeholder="e.g. Alex, Design review, Remote desktop" maxlength="60">
<label>Providers to grant access to</label>
<div style="border:1px solid var(--line);border-radius:8px;padding:8px 12px">${providerChecks}</div>
<label>Remote computer use</label>
<div style="border:1px solid var(--line);border-radius:8px;padding:8px 12px">
  <label style="display:flex;align-items:flex-start;gap:10px;margin:6px 0;color:var(--text);cursor:pointer">
    <input type="checkbox" name="allowDesktop" value="1" style="width:auto;margin-top:3px">
    <span><b>Allow remote computer use</b><br><span style="color:var(--muted);font-size:12px">Lets this guest view and control this laptop's live screen, mouse, and keyboard via /desktop.</span></span>
  </label>
  <label style="display:flex;align-items:flex-start;gap:10px;margin:6px 0;color:var(--text);cursor:pointer">
    <input type="checkbox" name="desktopOnly" value="1" style="width:auto;margin-top:3px">
    <span><b>Open directly in Remote Desktop</b><br><span style="color:var(--muted);font-size:12px">Jumps straight to live computer control after entering the 8-digit code (providers optional).</span></span>
  </label>
</div>
<label>Context</label>
<div style="border:1px solid var(--line);border-radius:8px;padding:8px 12px">
  <label style="display:flex;align-items:flex-start;gap:10px;margin:6px 0;color:var(--text);cursor:pointer">
    <input type="radio" name="context" value="separate" checked style="width:auto;margin-top:3px">
    <span><b>Separate context (private)</b><br><span style="color:var(--muted);font-size:12px">Guest gets their own isolated chats and workspace with only the selected providers.</span></span>
  </label>
  <label style="display:flex;align-items:flex-start;gap:10px;margin:6px 0;color:var(--text);cursor:pointer">
    <input type="radio" name="context" value="shared" style="width:auto;margin-top:3px">
    <span><b>Shared context</b><br><span style="color:var(--muted);font-size:12px">Guest shares your chats and context, limited to the selected providers.</span></span>
  </label>
</div>
<label for="exp">Expires</label>
<select id="exp" name="expires" style="width:100%;font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--text)">
  <option value="24h">In 24 hours</option>
  <option value="7d" selected>In 7 days</option>
  <option value="30d">In 30 days</option>
  <option value="never">Never</option>
</select>
<button type="submit">Generate invite link &amp; 8-digit code</button>
</form>
<h2>Active invites</h2>
${activeList}
<div class="row"><a class="button secondary" href="/">Back to AI Coder</a><a class="button secondary" href="/_account/home">Account</a></div>`,
      true,
    );
  };

  const renderJoinPage = (shell, { shareId = "", share = null, error = "", linkValue = "" } = {}) => {
    const provNames = share
      ? share.providers.map((id) => share.providerLabels?.[id] || id).join(", ") || "Shared providers"
      : "";
    const inviteSummary = share
      ? `<div style="border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:12px 0;font-size:13px">
<div>Invited by <b>${escapeHtml(share.inviter)}</b>${share.label ? ` (${escapeHtml(share.label)})` : ""}</div>
<div style="color:var(--muted);margin-top:4px">${share.sharedContext ? "Shared context" : "Separate private chats"} · ${escapeHtml(provNames)}</div>
</div>`
      : "";

    const linkField = shareId
      ? `<input type="hidden" name="link" value="${escapeHtml(shareId)}">`
      : `<label for="link">Invite link (optional if you have the 8-digit code)</label>
<input id="link" name="link" placeholder="${escapeHtml(publicUrl)}/_account/join/..." value="${escapeHtml(linkValue)}" autocomplete="off">`;

    return shell(
      `<h1>Open shared AI Coder</h1>
<p>${share ? "Enter the 8-digit code you were given to open this shared workspace." : "Paste an invite link or enter the 8-digit code you were given."}</p>
${inviteSummary}
<form method="post" action="/_account/join" onsubmit="this.querySelector('button').disabled=true">
${linkField}
<label for="code">8-digit code</label>
<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="1234-5678" required autofocus style="font-size:18px;letter-spacing:2px;text-align:center">
<button type="submit">Open shared AI Coder</button>
${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ""}
</form>
<div class="switch"><a href="/_account/login">Sign in to your own account instead</a></div>`,
    );
  };

  return {
    getShare,
    listSharesByInviter,
    listProvidersForBaseDir,
    createShare,
    verifyJoin,
    revokeShare,
    ensureGuestServer,
    touchGuest,
    stopGuestServer,
    renderSharesPage,
    renderJoinPage,
  };
}
