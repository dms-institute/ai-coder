// AI Coder extras, loaded by the web app's index.html (installed by apply-extras.sh).
// 1. Smaller text in the message box.
// 2. /continue, temporary chats (/temp, /save) and asking with or without other chats (/context).
// 2b. Mobile: swipe right to open the chats menu, swipe left to close it. On phones, Enter makes a
//    new line and only the send button sends.
// 3. Hands-free voice: listens, transcribes with the app's own voice input, sends when you stop
//    say the send keyword (default "send prompt"), reads the reply aloud, then listens again.
//    The headphones button next to the mic turns it on and off; right-click or long-press it to
//    change the keyword. Tap the status pill to stop.
(() => {
  if (window.__aicoderExtras) return;
  window.__aicoderExtras = true;

  // ---------- 1. message box text size ----------
  const style = document.createElement("style");
  style.textContent = `
    [data-composer-rich-text], [data-composer-rich-text] [contenteditable], [data-composer-rich-text] p,
    [data-composer-rich-text] [data-placeholder]::before { font-size: 13.5px !important; line-height: 1.45 !important; }
    .aic-hf-pill { position: fixed; left: 50%; top: calc(env(safe-area-inset-top) + 10px); transform: translateX(-50%);
      z-index: 2147483000; display: flex; align-items: center; gap: 8px; padding: 7px 14px; border-radius: 999px;
      font: 600 13px/1.2 system-ui, sans-serif; color: #fff; background: rgba(20,20,20,.88); box-shadow: 0 4px 18px rgba(0,0,0,.25);
      cursor: pointer; user-select: none; -webkit-user-select: none; }
    .aic-hf-dot { width: 9px; height: 9px; border-radius: 50%; background: #9ca3af; }
    .aic-hf-pill[data-state=listening] .aic-hf-dot { background: #ef4444; animation: aic-pulse 1.2s infinite; }
    .aic-hf-pill[data-state=speaking] .aic-hf-dot { background: #22c55e; animation: aic-pulse 1.2s infinite; }
    .aic-hf-pill[data-state=waiting] .aic-hf-dot, .aic-hf-pill[data-state=transcribing] .aic-hf-dot { background: #60a5fa; }
    @keyframes aic-pulse { 50% { opacity: .35; } }
    .aic-hf-controls { display:flex; gap:8px; }
    .aic-hf-controls button { min-height:44px; padding:8px 12px; border-radius:8px; cursor:pointer; }
    .aic-hf-main { background:#fff; color:#171717; font:700 16px system-ui; }
    .aic-hf-main:disabled { opacity:.55; cursor:default; }
    .aic-hf-exit { color:white; background:#444; font:600 14px system-ui; }
    @media (max-width:767px) {
      .aic-hf-pill { top:auto; bottom:calc(env(safe-area-inset-bottom) + 16px); width:min(440px,calc(100% - 24px)); box-sizing:border-box; padding:16px; align-items:stretch; flex-direction:column; border-radius:16px; }
      .aic-hf-dot { display:none; }
      .aic-hf-text { font-size:17px; text-align:center; }
      .aic-hf-main { flex:1; min-height:64px !important; font-size:21px; }
      .aic-hf-exit { min-width:74px; }
    }
    /* Mobile sidebar: the top row (Account / Refresh app) takes space, so let the sidebar body shrink
       instead of staying full-height; otherwise the footer (Settings, Usage) is pushed off-screen. */
    [data-mobile="true"][data-sidebar="sidebar"] > div.h-full { height: auto !important; flex: 1 1 0 !important; min-height: 0 !important; }
    .aic-hf-button { cursor: pointer; }
    .aic-hf-button[aria-pressed=true] { color: #22c55e; }
    [data-slot="composer-shell"]:has(.aic-gemini-mic) button:is([aria-label="Start voice input"], [aria-label="Finish voice input"], [aria-label="Cancel voice input"]),
    :has(> .aic-gemini-mic) > button[aria-label="Start voice input"] { display: none !important; }
    .aic-mic-permission { position: fixed; inset: auto 12px calc(env(safe-area-inset-bottom) + 24px); z-index: 2147483000; max-width: 420px; margin-inline: auto; padding: 12px; border-radius: 10px; color: white; background: #222; font: 14px/1.4 system-ui; }
    .aic-mic-permission button { min-height: 44px; margin: 6px 8px 0 0; padding: 0 12px; color: #111; background: #fff; border-radius: 6px; cursor: pointer; }
  `;
  document.head.appendChild(style);

  const isMobile = () => window.matchMedia("(max-width: 767px)").matches;
  const visible = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden";
  };
  const byLabel = (label) =>
    [...document.querySelectorAll(`button[aria-label="${label}"]`)].find((el) => visible(el)) ?? null;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (check, timeoutMs, stillActive = () => true) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end && stillActive()) {
      const value = check();
      if (value) return value;
      await sleep(150);
    }
    return null;
  };

  // ---------- 2. swipe to open / close the chats menu ----------
  const mobileSidebar = () => document.querySelector('[data-mobile="true"][data-sidebar="sidebar"]');
  const sidebarOpen = () => {
    const el = mobileSidebar();
    if (!el) return false;
    if (el.hasAttribute("data-closed")) return false;
    if (el.hasAttribute("data-open")) return true;
    const rect = el.getBoundingClientRect();
    return visible(el) && rect.right > 40;
  };
  const scrollsHorizontally = (el, dx) => {
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowX;
      if ((overflow === "auto" || overflow === "scroll") && node.scrollWidth > node.clientWidth + 2) {
        // Let it scroll unless it is already at the edge the swipe pulls toward.
        if (dx > 0 ? node.scrollLeft > 0 : node.scrollLeft + node.clientWidth < node.scrollWidth - 1) return true;
      }
    }
    return false;
  };
  let touch = null;
  document.addEventListener(
    "touchstart",
    (event) => {
      touch = null;
      if (!isMobile() || event.touches.length !== 1) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, canvas, pre, .xterm, [role="slider"], [data-no-swipe]')) return;
      const point = event.touches[0];
      touch = { x: point.clientX, y: point.clientY, time: Date.now(), target };
    },
    { passive: true, capture: true },
  );
  document.addEventListener(
    "touchend",
    (event) => {
      const start = touch;
      touch = null;
      if (!start || event.changedTouches.length !== 1) return;
      const point = event.changedTouches[0];
      const dx = point.clientX - start.x;
      const dy = point.clientY - start.y;
      if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6 || Date.now() - start.time > 700) return;
      if (start.target && scrollsHorizontally(start.target, dx)) return;
      if (dx > 0 && !sidebarOpen()) {
        byLabel("Toggle main sidebar")?.click();
      } else if (dx < 0 && sidebarOpen()) {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
        setTimeout(() => {
          if (sidebarOpen()) {
            const backdrop = document.querySelector("[data-backdrop], [data-slot=sheet-backdrop], [data-slot=sheet-overlay]");
            if (backdrop) backdrop.click();
            else byLabel("Toggle main sidebar")?.click();
          }
        }, 250);
      }
    },
    { passive: true, capture: true },
  );

  // ---------- 2a. /continue: turn on auto-continue for this chat ----------
  // Typing /continue and sending it flips the same switch as right-click > Enable auto-continue
  // (the patched app exposes it as window.aicSetAutoContinue), instead of sending it to the agent.
  const slashComposerText = (node) => (node?.closest?.("form") ?? document).querySelector("[data-composer-rich-text]")?.textContent?.trim() ?? "";
  const clearComposer = (node) => {
    const box = (node?.closest?.("form") ?? document).querySelector("[data-composer-rich-text] [contenteditable=true], [data-composer-rich-text][contenteditable=true]");
    if (!box) return;
    box.focus();
    document.execCommand("selectAll");
    document.execCommand("delete");
  };
  const continueToast = (text) => {
    const note = document.createElement("div");
    note.textContent = text;
    note.style.cssText = "position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:99999;background:#111;color:#fff;padding:8px 14px;border-radius:8px;font:13px system-ui;box-shadow:0 4px 16px rgba(0,0,0,.3)";
    document.body.appendChild(note);
    setTimeout(() => note.remove(), 2600);
  };
  const handleSlashContinue = (node, event) => {
    const match = slashComposerText(node).match(/^\/continue(?:\s+(on|off))?$/i);
    if (!match) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    const route = chatPage();
    if (route?.kind !== "chat") {
      continueToast("Send your first message before enabling auto-continue");
      return true;
    }
    const on = match[1]?.toLowerCase() !== "off";
    clearComposer(node);
    Promise.resolve()
      .then(() => window.aicSetAutoContinue(route, on))
      .then((result) => continueToast(result?._tag !== "Success" ? "Couldn't change auto-continue" : on ? "Auto-continue on for this chat" : "Auto-continue off for this chat"))
      .catch(() => continueToast("Couldn't change auto-continue"));
    return true;
  };
  // ---------- 2e. Temporary chats, and asking with or without your other chats ----------
  // New chat: tap "Temporary" at the top right (or send /temp) before the first message. The chat gets
  // the "Temporary" tag and is deleted as soon as you leave it (another chat, another page, or closing
  // the tab: then it's deleted the next time AI Coder opens, or after 10 idle minutes by any device).
  // "Save chat" at the top right, right-click > Save as normal chat, or /save keeps it. Normal chats
  // can't be made temporary.
  // Chat context modes: auto = the agent decides; on = it checks your other chats first;
  // off = it answers from this chat only. Both normal and temporary chats default to on.
  // /context on|off|auto also works.
  // The on and off modes append an instruction to each message you send.
  const TEMP_TAG = "Temporary";
  const ORPHAN_MS = 10 * 60 * 1000; // temporary chats left open in a closed tab or on another device
  const leftKey = "aic:temp-left";
  const leftChats = () => { try { return new Set(JSON.parse(kv.get(leftKey) ?? "[]")); } catch { return new Set(); } };
  const markLeft = (threadId, left) => { const set = leftChats(); left ? set.add(threadId) : set.delete(threadId); kv.set(leftKey, set.size ? JSON.stringify([...set]) : null); };
  const CONTEXT_NOTE = {
    on: " ⟦aic-context:on⟧ (For this message, first check my other recent AI Coder chats for relevant context, using the T3 chat list, search and read tools if you have them.)",
    off: " ⟦aic-context:off⟧ (For this message, answer using only this chat. Don't look up my other AI Coder chats or saved memories.)",
  };
  const CONTEXT_SHOWN = { on: "", off: " · without other chats" };
  const CONTEXT_PATTERN = /\s*⟦aic-context:(on|off)⟧\s*\([^)]*\)/g;
  const AUTO_CONTINUE_NOTE = " ⟦aic-auto-continue⟧ End with AUTO-CONTINUE on its own line only if another turn can take a concrete step without me. Omit the marker if finished, blocked on my input, or repeating a status update.";
  const kv = {
    get: (key) => { try { return localStorage.getItem(key); } catch { return null; } },
    set: (key, value) => { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch {} },
  };
  const chatPage = () => {
    const parts = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (parts[0] === "draft" && parts[1]) return { kind: "draft", key: "draft:" + parts[1] };
    if (parts.length === 2 && /^[0-9a-f-]{36}$/.test(parts[0]) && parts[0] !== parts[1]) return { kind: "chat", key: parts[1], environmentId: parts[0], threadId: parts[1] };
    return null;
  };
  // The chat list comes from the server (/api/orchestration/shell), so this works with the sidebar closed.
  const chatList = { threads: [], at: 0, loading: null };
  const loadChats = (fresh) => {
    if (!fresh && Date.now() - chatList.at < 20_000) return Promise.resolve(chatList.threads);
    chatList.loading ??= fetch("/api/orchestration/shell", { credentials: "same-origin", headers: { "x-t3-orchestration-protocol": "2" } })
      .then((reply) => (reply.ok ? reply.json() : Promise.reject(new Error(String(reply.status)))))
      .then((shell) => { chatList.threads = shell.threads ?? []; chatList.at = Date.now(); updateTemporaryButton(true); return chatList.threads; })
      .catch(() => { chatList.at = Date.now(); return chatList.threads; })
      .finally(() => { chatList.loading = null; });
    return chatList.loading;
  };
  const findChat = (threadId) => chatList.threads.find((chat) => chat.id === threadId) ?? null;
  window.addEventListener("aic:auto-continue-changed", ({ detail }) => {
    const chat = findChat(detail.threadId);
    if (chat) {
      const tags = new Set(chat.tags ?? []);
      if (detail.tagged) tags.add("Auto-continue");
      else tags.delete("Auto-continue");
      chat.tags = [...tags];
    }
    void loadChats(true);
  });
  const isTemporary = (route) =>
    route?.kind === "draft" ? kv.get("aic:temp:" + route.key) === "1" : route?.kind === "chat" && (findChat(route.threadId)?.tags ?? []).includes(TEMP_TAG);
  const contextMode = (route) => kv.get("aic:ctx:" + route?.key) ?? "on";
  const setTemporaryTag = async (route, on) => {
    try {
      await serverRpc("orchestration.dispatchCommand", { type: "thread.tag.set", commandId: newId(), threadId: route.threadId, tag: TEMP_TAG, tagged: on });
      // Settled chats can drop out of the chat list, where cleanup can't see them, so temporary chats don't auto-settle.
      await serverRpc("orchestration.dispatchCommand", { type: "thread.auto-settle.set", commandId: newId(), threadId: route.threadId, enabled: !on }).catch(() => {});
      await loadChats(true);
      return true;
    } catch { return false; }
  };
  const toggleTemporary = async (route, on) => {
    if (route.kind === "draft") { kv.set("aic:temp:" + route.key, on ? "1" : null); updateTemporaryButton(true); return; }
    const ok = await setTemporaryTag(route, on);
    continueToast(ok ? (on ? "Temporary chat: deleted when you leave it" : "Saved as a normal chat") : "Couldn't change this chat. Try again.");
    updateTemporaryButton(true);
  };

  // A new chat lives at /draft/<id> until its first message; then it moves to /<environment>/<chat>.
  let lastDraftSend = null;
  let lastRouteKey = null;
  let lastRoute = null;
  const followDraft = () => {
    const route = chatPage();
    const key = route?.key ?? null;
    if (key === lastRouteKey) return;
    // Leaving a temporary chat deletes it.
    if (lastRoute?.kind === "chat" && isTemporary(lastRoute)) { markLeft(lastRoute.threadId, true); sweepTemporaryChats(); }
    lastRoute = route;
    const sent = lastDraftSend;
    lastRouteKey = key;
    if (!sent || route?.kind !== "chat" || Date.now() - sent.at > 120000) return;
    lastDraftSend = null;
    const ctx = kv.get("aic:ctx:" + sent.key);
    if (ctx) { kv.set("aic:ctx:" + route.key, ctx); kv.set("aic:ctx:" + sent.key, null); }
    if (kv.get("aic:temp:" + sent.key) !== "1") return;
    kv.set("aic:temp:" + sent.key, null);
    let tries = 0;
    const tag = async () => {
      if (await setTemporaryTag(route, true)) return;
      if (++tries < 30) setTimeout(tag, 1500);
      else continueToast("Couldn't mark the chat as temporary");
    };
    tag();
  };

  const chip = (label, title, onClick, active) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = title;
    button.style.cssText =
      "border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:999px;padding:2px 9px;cursor:pointer;line-height:18px;" +
      (active ? "background:color-mix(in srgb,#a855f7 22%,transparent);" : "background:color-mix(in srgb,var(--background,#fff) 85%,transparent);") +
      "color:inherit";
    button.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); onClick(); });
    return button;
  };
  // Top right of the chat header: "Temporary" on a new chat; "Temporary · Save" on a temporary chat.
  // Normal chats show nothing there (they can't be made temporary).
  const tempButton = document.createElement("div");
  tempButton.className = "aic-temp-button";
  tempButton.style.cssText = "position:fixed;z-index:40;display:none;gap:6px;align-items:center;font:12px system-ui";
  let tempButtonState = "";
  const renderTempButton = (route, temporary, force) => {
    const header = route && (route.kind === "draft" || temporary) ? [...document.querySelectorAll("header")].find((el) => visible(el) && el.getBoundingClientRect().top < 80) : null;
    if (!header) { tempButton.style.display = "none"; return; }
    if (!tempButton.isConnected) document.body.appendChild(tempButton);
    const box = header.getBoundingClientRect();
    const rightButtons = [...header.querySelectorAll("button")].filter((b) => visible(b) && b.getBoundingClientRect().left > box.left + box.width / 2);
    const edge = rightButtons.length ? Math.min(...rightButtons.map((b) => b.getBoundingClientRect().left)) : box.right;
    tempButton.style.right = Math.max(8, window.innerWidth - edge + 8) + "px";
    tempButton.style.top = Math.round(box.top + box.height / 2 - 12) + "px";
    tempButton.style.color = getComputedStyle(header).color;
    tempButton.style.display = "flex";
    const state = [route.key, temporary].join("|");
    if (!force && state === tempButtonState) return;
    tempButtonState = state;
    tempButton.replaceChildren();
    if (route.kind === "draft") {
      tempButton.append(chip("Temporary" + (temporary ? ": on" : ""), temporary ? "This chat will be deleted when you leave it. Click to make it a normal chat." : "Make this new chat temporary: it's deleted when you leave it (you can still save it first).", () => toggleTemporary(route, !temporary), temporary));
    } else {
      const note = document.createElement("span");
      note.textContent = "Temporary";
      note.title = "Deleted when you leave this chat. Save it to keep it.";
      note.style.opacity = ".75";
      tempButton.append(note, chip("Save chat", "Keep this as a normal chat", () => toggleTemporary(route, false), false));
    }
  };
  const updateTemporaryButton = (force) => {
    const route = chatPage();
    const form = document.querySelector("[data-composer-rich-text]")?.closest("form");
    if (!route || !form || !visible(form)) { tempButton.style.display = "none"; return; }
    renderTempButton(route, isTemporary(route), force);
  };

  // Typing /temp, /save or /context <on|off|auto> and sending it changes the chat instead of sending.
  const handleChatModeCommand = (node, event) => {
    const text = slashComposerText(node).toLowerCase();
    const route = chatPage();
    if (!route) return false;
    const command = text.match(/^\/(temp|temporary|save|context)(?:\s+(on|off|auto))?$/);
    if (!command) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    clearComposer(node);
    if (command[1] === "context") {
      const mode = command[2] ?? "on";
      kv.set("aic:ctx:" + route.key, mode);
      continueToast("Other chats: " + mode);
    } else {
      const on = command[1] !== "save" && command[2] !== "off";
      if (on && route.kind !== "draft") { continueToast("Only a new chat can be temporary"); return true; }
      if (!on && route.kind !== "draft" && !isTemporary(route)) { continueToast("This chat is already a normal chat"); return true; }
      toggleTemporary(route, on);
      if (route.kind === "draft") continueToast(on ? "This new chat will be temporary" : "This new chat will be saved");
    }
    updateTemporaryButton(true);
    return true;
  };

  // Adds the "other chats" note to the end of the message, then sends it.
  let resending = false;
  const beforeSend = (node, event) => {
    if (resending) return;
    if (handleSlashContinue(node, event) || handleChatModeCommand(node, event)) return;
    const route = chatPage();
    if (!route) return;
    const text = slashComposerText(node);
    if (route.kind === "draft" && text) lastDraftSend = { key: route.key, at: Date.now() };
    if (!text || text.startsWith("/")) return;
    const context = text.includes("⟦aic-context:") ? "" : CONTEXT_NOTE[contextMode(route)] ?? "";
    const autoContinue = route.kind === "chat" && (findChat(route.threadId)?.tags ?? []).includes("Auto-continue")
      && !text.includes("⟦aic-auto-continue⟧") ? AUTO_CONTINUE_NOTE : "";
    if (!context && !autoContinue) return;
    const form = node.closest("form") ?? document.querySelector("[data-composer-rich-text]")?.closest("form");
    const box = form?.querySelector("[data-composer-rich-text] [contenteditable=true], [data-composer-rich-text][contenteditable=true]");
    const send = form?.querySelector('button[aria-label="Send message"]') ?? form?.querySelector('button[type="submit"]');
    if (!box || !send) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    box.focus();
    const selection = window.getSelection();
    selection.selectAllChildren(box);
    selection.collapseToEnd();
    document.execCommand("insertText", false, context + autoContinue);
    setTimeout(() => {
      resending = true;
      try { send.click(); } finally { resending = false; }
    }, 60);
  };
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      if (!(event.target instanceof Element) || !event.target.closest("[data-composer-rich-text]")) return;
      if (touchOnly()) return; // phones send with the button
      beforeSend(event.target, event);
    },
    { capture: true },
  );
  window.addEventListener(
    "click",
    (event) => {
      const button = event.target instanceof Element ? event.target.closest('button[aria-label="Send message"], button[type="submit"]') : null;
      if (button && button.closest("form")?.querySelector("[data-composer-rich-text]")) beforeSend(button, event);
    },
    { capture: true },
  );

  // Hide the on instruction in the conversation and show a short label for off.
  const tidyContextNotes = (root) => {
    if (!root || (root.nodeType !== 1 && root.nodeType !== 3)) return;
    const fix = (textNode) => {
      const value = textNode.nodeValue;
      if (textNode.parentElement?.closest("[data-composer-rich-text]")) return;
      const tidy = value.replace(CONTEXT_PATTERN, (_, mode) => CONTEXT_SHOWN[mode]).replaceAll(AUTO_CONTINUE_NOTE, "");
      if (tidy !== value) textNode.nodeValue = tidy;
    };
    if (root.nodeType === 3) { fix(root); return; }
    if (!root.textContent.includes("⟦aic-")) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) fix(walker.currentNode);
  };
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "characterData") tidyContextNotes(mutation.target);
      else mutation.addedNodes.forEach(tidyContextNotes);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  setTimeout(() => tidyContextNotes(document.body), 1500);

  // Deletes temporary chats you left. Ones left open in a closed tab or on another device go after
  // 10 idle minutes (not while they're running).
  const millis = (value) => (typeof value === "string" ? Date.parse(value) || 0 : typeof value === "number" ? value : 0);
  let sweeping = false;
  const sweepTemporaryChats = async () => {
    if (sweeping) return;
    sweeping = true;
    try {
      const current = chatPage();
      const left = leftChats();
      const chats = await loadChats(left.size > 0);
      let deleted = false;
      for (const id of left) if (!chats.some((chat) => chat.id === id && (chat.tags ?? []).includes(TEMP_TAG))) markLeft(id, false);
      for (const chat of chats) {
        if (!(chat.tags ?? []).includes(TEMP_TAG) || chat.deletedAt) continue;
        if (current?.threadId === chat.id) { if (left.has(chat.id)) markLeft(chat.id, false); continue; }
        if (!left.has(chat.id)) {
          if (chat.activeRunId || chat.activityRunStatus) continue;
          const lastUsed = Math.max(
            millis(chat.createdAt), millis(chat.latestUserMessageAt), millis(chat.latestRunCompletedAt),
            millis(chat.lastVisitedAt), millis(chat.updatedAt),
          );
          if (!lastUsed || Date.now() - lastUsed < ORPHAN_MS) continue;
        }
        try {
          await serverRpc("orchestration.dispatchCommand", { type: "thread.delete", commandId: newId(), threadId: chat.id });
          markLeft(chat.id, false);
          deleted = true;
        } catch (error) { console.warn("[aicoder] temporary chat cleanup (will retry):", error); }
      }
      if (deleted) await loadChats(true);
    } finally { sweeping = false; }
  };
  // Closing or reloading the tab on a temporary chat: delete it next time (unless you come back to it).
  window.addEventListener("pagehide", () => { const route = chatPage(); if (route?.kind === "chat" && isTemporary(route)) markLeft(route.threadId, true); });
  setTimeout(sweepTemporaryChats, 5000);
  setInterval(sweepTemporaryChats, 15 * 1000);
  setInterval(() => { followDraft(); updateTemporaryButton(false); if (chatPage()?.kind === "chat") loadChats(false); }, 500);
  window.addEventListener("resize", () => updateTemporaryButton(true));

  // ---------- 2b. phones: Enter makes a new line; the send button sends ----------
  // Computers keep the app's own setting (Settings → "Choose when Enter sends a prompt…").
  const touchOnly = () =>
    window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(any-pointer: fine)").matches;
  const inComposer = (node) => node instanceof Element && node.closest("[data-composer-rich-text]");
  const menuOpen = () =>
    [...document.querySelectorAll('[role="listbox"], [role="menu"]')].some((el) => visible(el));
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (!touchOnly() || !inComposer(event.target) || menuOpen()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      document.execCommand("insertLineBreak");
    },
    { capture: true },
  );
  // Show a return key, not "send", on the phone keyboard.
  const setEnterHint = () => {
    if (!touchOnly()) return;
    document.querySelectorAll("[data-composer-rich-text] [contenteditable=true], [data-composer-rich-text][contenteditable=true]").forEach((el) => {
      if (el.getAttribute("enterkeyhint") !== "enter") el.setAttribute("enterkeyhint", "enter");
    });
  };

  const hideAutomaticDividerSetting = () => {
    const toggle = document.querySelector('[aria-label="Dividers between chats"]');
    const row = toggle?.closest('[data-slot="settings-row"]') ?? toggle?.parentElement?.parentElement;
    if (row) row.hidden = true;
  };

  // ---------- 2d. Settings switch: finish-up prompt after a steer (server: steer-followup.py) ----------
  const steerEndpoint = () =>
    /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && location.port === "3773"
      ? "http://127.0.0.1:3779/"
      : "/_account/steer-followup";
  let steerControlState = "unknown"; // unknown | loading | available | unavailable
  const addSteerControl = () => {
    if (steerControlState === "unavailable" || document.querySelector(".aic-steer-control")) return;
    const row = [...document.querySelectorAll('[data-slot="settings-row"]')].find((el) =>
      /Queue follow-ups while the agent runs/.test(el.textContent ?? ""),
    );
    if (!row || steerControlState === "loading") return;
    steerControlState = "loading";
    fetch(steerEndpoint(), { credentials: "same-origin" })
      .then((reply) => (reply.ok ? reply.json() : Promise.reject(reply.status)))
      .then(({ enabled }) => {
        steerControlState = "available";
        if (document.querySelector(".aic-steer-control") || !row.isConnected) return;
        const control = document.createElement("div");
        control.className = "aic-steer-control";
        control.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:16px;padding:10px 16px;font-size:14px";
        control.innerHTML = `<div><div style="font-weight:500">Finish what's left after a steer</div>
          <div style="font-size:12.5px;opacity:.7">When a turn you steered finishes, automatically ask the agent to finish whatever wasn't done yet. Works even with the app closed.</div></div>
          <input type="checkbox" role="switch" aria-label="Finish what's left after a steer" style="width:18px;height:18px;flex-shrink:0;cursor:pointer">`;
        const box = control.querySelector("input");
        box.checked = enabled;
        box.addEventListener("change", () => {
          box.disabled = true;
          fetch(steerEndpoint(), {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ enabled: box.checked }),
          })
            .then((reply) => reply.json())
            .then((result) => (box.checked = result.enabled))
            .catch(() => (box.checked = !box.checked))
            .finally(() => (box.disabled = false));
        });
        row.insertAdjacentElement("afterend", control);
      })
      .catch(() => {
        steerControlState = "unavailable";
      });
  };

  // ---------- 2d2. project settings: change a project's folder ----------
  // Settings → Projects → <project> gets a "Folder" row under Name. Changing it sends the server's own
  // project.update with a new workspaceRoot; the server refuses folders that don't exist or that
  // another project already uses. The page then reloads on the project's new address.
  const newId = () =>
    crypto.randomUUID?.() ??
    "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
      (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
  const projectFolderTarget = () => {
    if (location.pathname !== "/settings/projects") return null;
    const key = new URLSearchParams(location.search).get("project");
    const split = key?.indexOf(":") ?? -1;
    return split > 0 ? { environmentId: key.slice(0, split), root: key.slice(split + 1) } : null;
  };
  const addProjectFolderControl = () => {
    const target = projectFolderTarget();
    const existing = document.querySelector(".aic-project-folder");
    if (existing && (!target || existing.dataset.root !== target.root || !existing.isConnected)) existing.remove();
    const styleSource = () => [...document.querySelectorAll('[data-slot="settings-row"]:not(.aic-project-folder) button')]
      .find((button) => /^(Archive|Unarchive|Choose icon)$/.test(button.textContent.trim()));
    const placed = document.querySelector(".aic-project-folder .aic-folder-change");
    if (placed && !placed.className.includes(" ") && styleSource()) placed.className = `${styleSource().className} aic-folder-change`;
    if (!target || document.querySelector(".aic-project-folder")) return;
    const nameRow = document.querySelector('input[aria-label="Project name"]')?.closest('[data-slot="settings-row"]');
    if (!nameRow) return;
    const row = nameRow.cloneNode(true);
    row.classList.add("aic-project-folder");
    row.dataset.root = target.root;
    row.querySelector("h3").textContent = "Folder";
    const help = row.querySelector("p");
    help.textContent = "Where this project's files live on this PC. Chats are kept; new turns run in the new folder, which must already exist.";
    const status = document.createElement("p");
    status.className = help.className;
    status.setAttribute("role", "status");
    help.after(status);
    const input = row.querySelector("input");
    input.removeAttribute("id");
    // The Name box can be briefly disabled while the page loads; don't copy that state.
    for (const el of row.querySelectorAll("[disabled], [data-disabled], [aria-disabled]")) {
      el.removeAttribute("disabled");
      el.removeAttribute("data-disabled");
      el.removeAttribute("aria-disabled");
    }
    input.disabled = false;
    input.setAttribute("aria-label", "Project folder");
    input.value = target.root;
    input.spellcheck = false;
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("autocomplete", "off");
    const inputBox = input.closest('[data-slot="input-control"]');
    inputBox?.classList.replace("sm:w-64", "sm:w-96");
    const change = document.createElement("button");
    change.type = "button";
    change.className = `${styleSource()?.className ?? ""} aic-folder-change`.trim();
    change.textContent = "Change";
    change.disabled = true;
    inputBox?.after(change);
    const wanted = () => input.value.trim().replace(/(.)\/+$/, "$1");
    input.addEventListener("input", () => {
      change.disabled = !wanted().startsWith("/") || wanted() === target.root;
      status.textContent = wanted() && !wanted().startsWith("/") ? "Use a full path starting with /, for example /home/you/Projects/my-app." : "";
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !change.disabled) change.click();
      if (event.key === "Escape") { input.value = target.root; input.dispatchEvent(new Event("input")); }
    });
    change.addEventListener("click", async () => {
      const root = wanted();
      change.disabled = true;
      input.disabled = true;
      status.textContent = "Changing…";
      try {
        const { projects } = await (await fetch("/api/projects", { credentials: "same-origin" })).json();
        const project = projects.find((p) => p.workspaceRoot === target.root && !p.deletedAt);
        if (!project) throw new Error("Couldn't find this project on the server. Reload the page and try again.");
        const reply = await fetch("/api/projects/mutate", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "project.update", commandId: newId(), projectId: project.id, workspaceRoot: root }),
        });
        if (!reply.ok) throw new Error(`Couldn't move it to ${root}. Check that the folder exists on this PC and isn't already another project's folder.`);
        const updated = await reply.json();
        status.textContent = "Changed. Reloading…";
        const url = new URL(location.href);
        url.searchParams.set("project", `${target.environmentId}:${updated.workspaceRoot ?? root}`);
        location.assign(url);
      } catch (error) {
        status.textContent = error.message;
        change.disabled = false;
        input.disabled = false;
      }
    });
    nameRow.insertAdjacentElement("afterend", row);
    input.scrollLeft = input.scrollWidth; // show the end of a long path (the folder's own name)
    input.title = target.root;
  };

  // ---------- 2d2b. chats whose folder is gone: move the chat to another folder ----------
  // When the open chat's folder no longer exists (an unplugged drive, a deleted or renamed folder),
  // a notice above the message box offers "Move chat…". Picking another project (or typing a folder)
  // sends the server's own thread.metadata.update with a new worktreePath, so the chat's next turns
  // run there. The server keeps the chat listed under its old project; only the folder changes.
  const moveChat = { key: "", checking: false, shell: null, shellAt: 0, missing: null };
  const chatRoute = () => {
    const parts = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    return parts.length === 2 && /^[0-9a-f-]{36}$/.test(parts[0]) && parts[0] !== parts[1] ? { environmentId: parts[0], threadId: parts[1] } : null;
  };
  const loadShell = async (fresh) => {
    if (!fresh && moveChat.shell && Date.now() - moveChat.shellAt < 30_000) return moveChat.shell;
    const reply = await fetch("/api/orchestration/shell", { credentials: "same-origin", headers: { "x-t3-orchestration-protocol": "2" } });
    if (!reply.ok) throw new Error(`Couldn't read your chats (${reply.status}).`);
    moveChat.shell = await reply.json();
    moveChat.shellAt = Date.now();
    return moveChat.shell;
  };
  // One request over the server's own command socket, the same channel the app uses.
  const serverRpc = async (tag, payload) => {
    let ticket = "";
    try {
      const t = await fetch("/api/auth/websocket-ticket/rpc", { method: "POST", credentials: "same-origin" });
      if (t.ok) ticket = (await t.json()).ticket ?? "";
    } catch {}
    const url = new URL("/ws", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("orchestrationProtocol", "2");
    if (ticket) url.searchParams.set("wsTicket", ticket);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => { ws.close(); reject(new Error("The server didn't answer. Try again.")); }, 15_000);
      ws.onopen = () => ws.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] }));
      ws.onmessage = (event) => {
        let message;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        if (message._tag !== "Exit" || message.requestId !== "1") return;
        clearTimeout(timer);
        ws.close();
        if (message.exit?._tag === "Success") resolve(message.exit.value);
        else {
          const cause = message.exit?.cause?.[0];
          reject(new Error(cause?.error?.message ?? cause?.defect ?? "The server refused the change."));
        }
      };
      ws.onerror = () => { clearTimeout(timer); reject(new Error("Couldn't reach the server.")); };
    });
  };
  const foldersExist = async (paths) => {
    const { entries } = await serverRpc("filesystem.getMetadata", { paths });
    return paths.map((_, i) => entries?.[i]?.kind === "directory");
  };
  const removeMoveNotice = () => document.querySelector(".aic-move-chat")?.remove();
  const checkChatFolder = async () => {
    const route = chatRoute();
    const key = route ? `${route.environmentId}/${route.threadId}` : "";
    if (key !== moveChat.key) {
      moveChat.key = key;
      moveChat.missing = null;
      removeMoveNotice();
      if (!route) return;
      moveChat.checking = true;
      try {
        const shell = await loadShell(false);
        const thread = shell.threads.find((t) => t.id === route.threadId);
        const project = thread && shell.projects.find((p) => p.id === thread.projectId);
        const folder = thread?.worktreePath ?? project?.workspaceRoot;
        if (folder && moveChat.key === key) {
          const [exists] = await foldersExist([folder]);
          if (!exists && moveChat.key === key) moveChat.missing = { route, thread, project, folder };
        }
      } catch (error) {
        console.warn("[aicoder] chat folder check:", error);
      } finally {
        moveChat.checking = false;
      }
    }
    if (moveChat.missing && moveChat.key === key) placeMoveNotice();
  };
  const placeMoveNotice = () => {
    const composer = document.querySelector('[data-slot="composer-shell"]');
    if (!composer || document.querySelector(".aic-move-chat")?.isConnected) return;
    const { thread, folder } = moveChat.missing;
    const box = document.createElement("div");
    box.className = "aic-move-chat";
    box.innerHTML = `<div class="aic-mc-row"><div class="aic-mc-text"><b>This chat's folder is missing.</b> <span class="aic-mc-path"></span></div>
      <button type="button" class="aic-mc-open">Move chat…</button></div>
      <div class="aic-mc-panel" hidden>
        <label class="aic-mc-label">Run this chat in:</label>
        <select class="aic-mc-select"></select>
        <input class="aic-mc-input" type="text" placeholder="/home/you/Projects/…" spellcheck="false" autocapitalize="off" autocomplete="off" hidden>
        <div class="aic-mc-actions"><button type="button" class="aic-mc-go" disabled>Move</button><button type="button" class="aic-mc-cancel">Cancel</button></div>
        <p class="aic-mc-note">Only this chat moves. It stays listed under its current project; new messages run in the folder you pick. To move every chat in the project, change the project's folder in Settings → Projects instead.</p>
        <p class="aic-mc-status" role="status"></p>
      </div>`;
    box.querySelector(".aic-mc-path").textContent = folder;
    box.querySelector(".aic-mc-path").title = folder;
    const panel = box.querySelector(".aic-mc-panel");
    const select = box.querySelector(".aic-mc-select");
    const input = box.querySelector(".aic-mc-input");
    const go = box.querySelector(".aic-mc-go");
    const status = box.querySelector(".aic-mc-status");
    const chosen = () => (select.value === "__other" ? input.value.trim().replace(/(.)\/+$/, "$1") : select.value);
    const refresh = () => {
      input.hidden = select.value !== "__other";
      go.disabled = !chosen().startsWith("/") || chosen() === folder;
    };
    box.querySelector(".aic-mc-open").addEventListener("click", async () => {
      panel.hidden = !panel.hidden;
      if (panel.hidden || select.options.length) return;
      status.textContent = "Finding folders…";
      try {
        const shell = await loadShell(true);
        const projects = shell.projects.filter((p) => !p.deletedAt && !p.archivedAt && p.workspaceRoot && p.workspaceRoot !== folder);
        const exists = projects.length ? await foldersExist(projects.map((p) => p.workspaceRoot)) : [];
        const usable = projects.filter((_, i) => exists[i]).sort((a, b) => a.title.localeCompare(b.title));
        // Suggest the same folder name under ~/Projects first when another project already uses it.
        const leaf = folder.split("/").filter(Boolean).pop()?.toLowerCase();
        usable.sort((a, b) => (b.workspaceRoot.split("/").pop().toLowerCase() === leaf) - (a.workspaceRoot.split("/").pop().toLowerCase() === leaf));
        select.replaceChildren(
          ...usable.map((p) => new Option(`${p.title} — ${p.workspaceRoot}`, p.workspaceRoot)),
          new Option("Another folder…", "__other"),
        );
        status.textContent = usable.length ? "" : "No other project folders exist right now; type a folder instead.";
        refresh();
        if (select.value === "__other") input.focus();
      } catch (error) {
        status.textContent = error.message;
      }
    });
    select.addEventListener("change", () => { refresh(); if (!input.hidden) input.focus(); });
    input.addEventListener("input", refresh);
    input.addEventListener("keydown", (event) => { if (event.key === "Enter" && !go.disabled) go.click(); });
    box.querySelector(".aic-mc-cancel").addEventListener("click", () => { panel.hidden = true; });
    go.addEventListener("click", async () => {
      const target = chosen();
      go.disabled = true;
      status.textContent = "Moving…";
      try {
        const [exists] = await foldersExist([target]);
        if (!exists) throw new Error(`${target} doesn't exist on this PC.`);
        await serverRpc("orchestration.dispatchCommand", {
          type: "thread.metadata.update",
          commandId: newId(),
          threadId: thread.id,
          worktreePath: target,
        });
        moveChat.missing = null;
        moveChat.shellAt = 0;
        box.classList.add("aic-mc-done");
        box.replaceChildren(Object.assign(document.createElement("div"), { className: "aic-mc-text", textContent: `Moved. This chat now runs in ${target}.` }));
        setTimeout(() => box.remove(), 6000);
      } catch (error) {
        status.textContent = error.message;
        refresh();
      }
    });
    composer.insertAdjacentElement("beforebegin", box);
  };
  const moveChatStyle = document.createElement("style");
  moveChatStyle.textContent = `
    .aic-move-chat { margin: 0 auto 8px; width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px;
      border: 1px solid color-mix(in srgb, #f59e0b 55%, transparent); background: color-mix(in srgb, #f59e0b 12%, transparent);
      font: 13px/1.4 system-ui, sans-serif; color: inherit; }
    .aic-move-chat.aic-mc-done { border-color: color-mix(in srgb, #22c55e 55%, transparent); background: color-mix(in srgb, #22c55e 12%, transparent); }
    .aic-mc-row { display: flex; align-items: center; gap: 10px; }
    .aic-mc-text { flex: 1; min-width: 0; }
    .aic-mc-path { opacity: .75; font-family: ui-monospace, monospace; font-size: 12px; overflow-wrap: anywhere; }
    .aic-move-chat button { min-height: 32px; padding: 0 12px; border-radius: 6px; cursor: pointer; font: 600 13px system-ui, sans-serif;
      border: 1px solid color-mix(in srgb, currentColor 25%, transparent); background: transparent; color: inherit; white-space: nowrap; }
    .aic-move-chat .aic-mc-open, .aic-move-chat .aic-mc-go { background: #171717; color: #fafafa; border-color: transparent; }
    html.dark .aic-move-chat .aic-mc-open, html.dark .aic-move-chat .aic-mc-go { background: #f5f5f5; color: #171717; }
    .aic-move-chat button:disabled { opacity: .5; cursor: default; }
    .aic-mc-panel { margin-top: 10px; display: grid; gap: 8px; }
    .aic-mc-select, .aic-mc-input { width: 100%; box-sizing: border-box; min-height: 34px; padding: 4px 8px; border-radius: 6px;
      border: 1px solid color-mix(in srgb, currentColor 25%, transparent); background: transparent; color: inherit; font: 13px system-ui, sans-serif; }
    .aic-mc-select option { color: #171717; }
    .aic-mc-actions { display: flex; gap: 8px; }
    .aic-mc-note, .aic-mc-status { margin: 0; font-size: 12px; opacity: .75; }
    .aic-mc-status:empty { display: none; }
  `;
  document.head.appendChild(moveChatStyle);

  // ---------- 2d3. providers: one-click sign-in for accounts that aren't signed in ----------
  // Next to "Not authenticated" on a Claude or Codex account, a button asks the gateway to open
  // `aicoder-login <account>` in a terminal on this PC; the sign-in page then opens in its browser.
  // On the local address (no gateway in between) it shows the command to run instead.
  const onGateway = location.hostname.endsWith("dmsinstitute.org");
  let providerAccounts = null; // null = not loaded, [] = none / not available
  const loadProviderAccounts = () => {
    if (providerAccounts !== null) return;
    providerAccounts = [];
    if (!onGateway) return;
    fetch("/_account/provider-login", { credentials: "same-origin" })
      .then((reply) => (reply.ok ? reply.json() : { accounts: [] }))
      .then((data) => { providerAccounts = data.accounts ?? []; })
      .catch(() => {});
  };
  const addProviderSignIn = () => {
    if (location.pathname !== "/settings/providers") return;
    loadProviderAccounts();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trimStart().startsWith("Not authenticated")) continue;
      const status = node.parentElement;
      if (!status || status.parentElement?.querySelector(":scope > .aic-provider-signin")) continue;
      // The account card is the nearest ancestor whose lines include one account's display name.
      let card = status;
      let account = null;
      for (let up = 0; up < 6 && card && !account; up++, card = card.parentElement) {
        const lines = card.innerText?.split("\n").map((l) => l.trim()) ?? [];
        account = providerAccounts?.find((a) => lines.includes(a.displayName)) ?? null;
      }
      const box = document.createElement("div");
      box.className = "aic-provider-signin";
      box.style.cssText = "display:flex;align-items:center;gap:10px;margin-top:6px;font-size:12.5px";
      if (onGateway && account) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Sign in on this PC";
        button.style.cssText = "min-height:32px;padding:0 12px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit;font:inherit;cursor:pointer";
        const note = document.createElement("span");
        note.style.opacity = ".75";
        button.addEventListener("click", async () => {
          button.disabled = true;
          note.textContent = "Opening…";
          try {
            const reply = await fetch("/_account/provider-login", {
              method: "POST", credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ account: account.id }),
            });
            if (!reply.ok) throw new Error();
            note.textContent = "A terminal opened on the PC and the sign-in page in its browser. Finish there, then press Refresh provider status.";
          } catch {
            note.textContent = `Couldn't open it. On the PC, run: aicoder-login ${account.id}`;
            button.disabled = false;
          }
        });
        box.append(button, note);
      } else {
        box.innerHTML = `<span style="opacity:.75">To sign it in, run <code>aicoder-login${account ? ` ${account.id}` : ""}</code> in a terminal on this PC.</span>`;
      }
      status.insertAdjacentElement("afterend", box);
    }
  };

  // ---------- 2e. update notice: reload when a new version is installed ----------
  let loadedBuild = document.currentScript?.dataset.build ?? null;
  let newestBuild = null;
  let reloading = false;
  let lastBuildCheck = 0;
  const reloadUpdatedBuild = () => {
    if (reloading) return;
    reloading = true;
    const url = new URL(location.href);
    url.searchParams.set("aicoder-update", (newestBuild ?? "manual") + "-" + Date.now());
    location.replace(url.href);
  };
  const currentUrl = new URL(location.href);
  if (currentUrl.searchParams.has("aicoder-update")) {
    // Just reloaded for an update: whatever is installed now counts as loaded (see checkBuild), so
    // one click covers everything up to that click and the notice can't come straight back.
    loadedBuild = null;
    currentUrl.searchParams.delete("aicoder-update");
    history.replaceState(history.state, "", currentUrl.href);
  }
  const checkBuild = async () => {
    lastBuildCheck = Date.now();
    try {
      const reply = await fetch(`/aicoder-build.txt?t=${Date.now()}`, { cache: "no-store", credentials: "same-origin" });
      if (!reply.ok) return;
      const build = (await reply.text()).trim();
      if (!/^[0-9a-f]{16}$/.test(build)) return;
      if (loadedBuild === null) loadedBuild = build;
      else if (build !== loadedBuild) {
        newestBuild = build;
        showUpdateNotice();
      }
    } catch {}
  };
  const composerBusy = () => composerText().length > 0 || hf.active;
  const placeUpdateNotice = (notice) => {
    const composer = document.querySelector('[data-slot="composer-shell"]');
    if (isMobile() && composer?.parentElement && visible(composer)) {
      notice.style.position = "relative";
      notice.style.left = "auto";
      notice.style.bottom = "auto";
      notice.style.transform = "none";
      notice.style.margin = "0 auto 8px";
      if (notice.nextElementSibling !== composer) composer.before(notice);
    } else if (!notice.isConnected) {
      document.body.appendChild(notice);
    }
  };
  const showUpdateNotice = () => {
    // Nothing typed and the tab hidden: just reload, so the next look shows the new version.
    if (!isMobile() && document.visibilityState === "hidden" && !composerBusy()) return reloadUpdatedBuild();
    if (document.querySelector(".aic-update")) return;
    const notice = document.createElement("div");
    notice.className = "aic-update";
    notice.setAttribute("role", "status");
    notice.style.cssText =
      "position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom) + 16px);transform:translateX(-50%);z-index:2147483000;display:flex;gap:12px;align-items:center;padding:10px 14px;border-radius:12px;background:#111;color:#fff;font:500 14px/1.3 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.3);max-width:calc(100vw - 32px)";
    notice.innerHTML =
      '<span>AI Coder was updated.</span><button type="button" style="font:inherit;font-weight:600;min-height:44px;padding:6px 12px;border:0;border-radius:8px;background:#fff;color:#111;cursor:pointer">Reload</button><button type="button" aria-label="Later" style="font:inherit;padding:6px 8px;border:0;background:none;color:#aaa;cursor:pointer">Later</button>';
    const [reload, later] = notice.querySelectorAll("button");
    reload.addEventListener("click", reloadUpdatedBuild);
    later.addEventListener("click", () => notice.remove());
    placeUpdateNotice(notice);
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkBuild();
    else if (!isMobile() && document.querySelector(".aic-update") && !composerBusy()) reloadUpdatedBuild();
  });
  window.addEventListener("pageshow", checkBuild);
  window.addEventListener("online", checkBuild);
  window.addEventListener("focus", checkBuild);
  // Firefox on mobile can suspend timers without firing a visibility event.
  document.addEventListener("pointerdown", () => {
    if (Date.now() - lastBuildCheck > 10_000) checkBuild();
  }, { capture: true, passive: true });
  const addMobileRefresh = () => {
    if (!isMobile()) return;
    const sidebar = document.querySelector('[data-mobile="true"][data-sidebar="sidebar"]')
      ?? document.querySelector("[data-app-sidebar]");
    if (!sidebar || sidebar.querySelector(".aic-mobile-refresh")) return;
    // Top row: Account (the gateway's page with Sign out; only exists on the public address) + Refresh.
    const row = document.createElement("div");
    row.className = "aic-mobile-top";
    row.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin:4px 8px;flex:none";
    const buttonStyle = "min-height:44px;padding:0 10px;display:inline-flex;align-items:center;font:inherit;color:var(--sidebar-foreground);text-decoration:none;cursor:pointer";
    if (location.hostname.endsWith("dmsinstitute.org")) {
      const account = document.createElement("a");
      account.className = "aic-mobile-account";
      account.href = "/_account/home";
      account.textContent = "Account";
      account.style.cssText = buttonStyle;
      row.append(account);
    }
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "aic-mobile-refresh";
    refresh.textContent = "Refresh app";
    refresh.style.cssText = buttonStyle + ";margin-left:auto";
    refresh.addEventListener("click", reloadUpdatedBuild);
    row.append(refresh);
    sidebar.prepend(row);
  };
  setInterval(checkBuild, 60_000);
  setTimeout(checkBuild, 3000);

  // ---------- 3. hands-free voice ----------
  const HEADPHONES =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/></svg>';
  const hf = { active: false, run: 0, stream: null, audio: null, pill: null, skip: null, sendNow: false, route: null };
  const DEFAULT_KEYWORD = "send prompt";
  const sendKeyword = () => {
    try {
      const stored = localStorage.getItem("aicoder:handsfree-keyword");
      return stored === null ? DEFAULT_KEYWORD : stored.trim();
    } catch {
      return DEFAULT_KEYWORD;
    }
  };
  const STATES = {
    get listening() {
      const keyword = sendKeyword();
      return keyword ? `Listening… say "${keyword}" to send` : "Listening… sends when you pause";
    },
    transcribing: "Transcribing…",
    waiting: "Waiting for the reply…",
    speaking: "Reading the reply…",
  };

  const setState = (state) => {
    if (!hf.pill) {
      hf.pill = document.createElement("div");
      hf.pill.className = "aic-hf-pill";
      hf.pill.innerHTML = '<span class="aic-hf-dot"></span><span class="aic-hf-text" role="status"></span><div class="aic-hf-controls"><button type="button" class="aic-hf-main"></button><button type="button" class="aic-hf-exit">Exit</button></div>';
      hf.pill.querySelector(".aic-hf-main").addEventListener("click", () => {
        if (hf.pill.dataset.state === "speaking") hf.skip?.();
        else if (hf.pill.dataset.state === "listening") hf.sendNow = true;
      });
      hf.pill.querySelector(".aic-hf-exit").addEventListener("click", stopHandsFree);
      document.body.appendChild(hf.pill);
    }
    hf.pill.dataset.state = state;
    hf.pill.querySelector(".aic-hf-text").textContent = STATES[state] ?? state;
    const action = hf.pill.querySelector(".aic-hf-main");
    action.textContent = state === "listening" ? "Send what I said" :
      state === "speaking" ? "Skip reply" : state === "transcribing" ? "Transcribing…" : "Please wait…";
    action.disabled = state !== "listening" && state !== "speaking";
  };

  /** The text before the keyword when it ends with the keyword (any punctuation or case), else null. */
  const beforeKeyword = (text, keyword) => {
    const words = keyword.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (words.length === 0) return text;
    const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const match = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped.join("[^\\p{L}\\p{N}]+")}[^\\p{L}\\p{N}]*$`, "iu").exec(text);
    if (!match) return null;
    return text.slice(0, match.index).replace(/[\s,.;:!?-]+$/u, "").trim();
  };
  /** Replaces the message box text, the way typing would, so the app sees the change. */
  const setComposerText = async (text) => {
    const root = document.querySelector("[data-composer-rich-text]");
    const editor = root?.matches("[contenteditable=true]") ? root : root?.querySelector("[contenteditable=true]");
    if (!editor) return false;
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (text) document.execCommand("insertText", false, text);
    else document.execCommand("delete");
    await sleep(150);
    return true;
  };
  const composerText = () => document.querySelector("[data-composer-rich-text]")?.innerText.trim() ?? "";
  // Gemini runs through the owner gateway. The native recorder remains available separately.
  const geminiEndpoint = "/_account/gemini-voice";
  const geminiVoiceIcon = (recording, busy) => {
    const shape = recording
      ? '<rect x="6" y="6" width="12" height="12" rx="2"/>'
      : busy ? '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'
      : '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/>';
    return '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + shape + '</svg>';
  };
  let geminiAvailable = false;
  let geminiRecording = null;
  let geminiButton = null;
  const geminiVoiceLabel = (label) => {
    if (!geminiAvailable || !geminiButton?.isConnected) return byLabel(label);
    if (label === "Start voice input") return geminiRecording ? null : geminiButton;
    if (label === "Finish voice input") return geminiRecording?.recorder?.state === "recording" ? geminiButton : null;
    if (label === "Cancel voice input" && geminiRecording) return { click: cancelGeminiVoice };
    return null;
  };
  function cancelGeminiVoice() {
    const current = geminiRecording;
    if (!current) return;
    geminiRecording = null;
    clearTimeout(current.limit);
    current.abort.abort();
    current.stream?.getTracks().forEach(track => track.stop());
    refreshGeminiButton();
  }
  function refreshGeminiButton() {
    if (!geminiButton) return;
    const label = geminiRecording?.recorder?.state === "recording" ? "Finish Gemini dictation" :
      geminiRecording ? "Transcribing with Gemini…" : "Start Gemini dictation";
    geminiButton.setAttribute("aria-label", label);
    geminiButton.title = label;
    geminiButton.innerHTML = geminiVoiceIcon(
      geminiRecording?.recorder?.state === "recording", Boolean(geminiRecording),
    );
    geminiButton.disabled = Boolean(geminiRecording && geminiRecording.recorder?.state !== "recording");
  }
  const wavFromRecording = async (blob) => {
    const context = new (window.AudioContext || window.webkitAudioContext)();
    try {
      const audio = await context.decodeAudioData(await blob.arrayBuffer());
      const channel = audio.getChannelData(0);
      const rate = 16000;
      const length = Math.round(channel.length * rate / audio.sampleRate);
      const wav = new DataView(new ArrayBuffer(44 + length * 2));
      const four = (offset, value) => [...value].forEach((c, i) => wav.setUint8(offset + i, c.charCodeAt(0)));
      four(0, "RIFF"); wav.setUint32(4, 36 + length * 2, true); four(8, "WAVE");
      four(12, "fmt "); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true);
      wav.setUint16(22, 1, true); wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true);
      wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); four(36, "data");
      wav.setUint32(40, length * 2, true);
      for (let i = 0; i < length; i++) {
        const sample = channel[Math.min(channel.length - 1, Math.floor(i * audio.sampleRate / rate))];
        wav.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample)) * 32767, true);
      }
      return wav.buffer;
    } finally {
      await context.close();
    }
  };
  const showMicPermissionRetry = (retry) => {
    document.querySelector(".aic-mic-permission")?.remove();
    const notice = document.createElement("div");
    notice.className = "aic-mic-permission";
    notice.setAttribute("role", "alert");
    notice.innerHTML = '<p>Allow microphone access. If Firefox doesn’t ask again, clear the microphone block in the site permissions next to the address bar. On mobile, also allow the mic for Firefox in your device settings.</p><button type="button">Try again</button><button type="button">Dismiss</button>';
    const [tryAgain, dismiss] = notice.querySelectorAll("button");
    tryAgain.addEventListener("click", () => {
      notice.remove();
      retry();
    });
    dismiss.addEventListener("click", () => notice.remove());
    document.body.appendChild(notice);
  };
  const readGeminiTranscript = async (response) => {
    const type = response.headers.get("content-type") ?? "";
    let result;
    if (type.toLowerCase().includes("application/json")) {
      result = await response.json().catch(() => null);
    }
    if (response.ok && typeof result?.text === "string") return result.text;
    if (response.redirected || response.status === 401 || response.status === 403) {
      throw new Error("Sign in to AI Coder again, then retry dictation.");
    }
    if (!response.ok && typeof result?.error === "string") throw new Error(result.error);
    if (response.status >= 500) {
      throw new Error("AI Coder couldn't reach the transcription service. Try again in a moment.");
    }
    throw new Error("AI Coder received an unexpected transcription response. Reload the app and retry.");
  };
  const toggleGeminiVoice = async () => {
    if (geminiRecording) {
      if (geminiRecording.recorder?.state === "recording") geminiRecording.recorder.stop();
      refreshGeminiButton();
      return;
    }
    document.querySelector(".aic-mic-permission")?.remove();
    const current = { abort: new AbortController(), url: location.pathname };
    geminiRecording = current;
    refreshGeminiButton();
    const fail = (error) => {
      if (current.abort.signal.aborted) return;
      if (hf.active) stopHandsFree();
      setState(error?.message || "Gemini dictation failed");
      setTimeout(() => { if (!hf.active) hf.pill?.remove(); if (!hf.active) hf.pill = null; }, 4500);
    };
    try {
      current.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (current.abort.signal.aborted) return current.stream.getTracks().forEach(track => track.stop());
      const chunks = [];
      const recorder = current.recorder = new MediaRecorder(current.stream);
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => { fail(new Error("Could not record audio.")); cancelGeminiVoice(); };
      recorder.onstop = async () => {
        clearTimeout(current.limit);
        current.stream.getTracks().forEach(track => track.stop());
        if (current.abort.signal.aborted || location.pathname !== current.url) {
          if (geminiRecording === current) cancelGeminiVoice();
          return;
        }
        try {
          const audio = await wavFromRecording(new Blob(chunks, { type: recorder.mimeType }));
          const response = await fetch(geminiEndpoint, {
            method: "POST", headers: { "content-type": "audio/wav", accept: "application/json" }, body: audio,
            credentials: "same-origin", signal: current.abort.signal,
          }).catch(error => {
            if (current.abort.signal.aborted) throw error;
            throw new Error("Couldn't upload the recording. Check your connection and try again.");
          });
          const text = await readGeminiTranscript(response);
          if (text && !current.abort.signal.aborted && location.pathname === current.url) {
            const draft = composerText();
            await setComposerText(draft ? draft + " " + text : text);
          }
        } catch (error) {
          fail(error);
        } finally {
          if (geminiRecording === current) cancelGeminiVoice();
        }
      };
      recorder.start();
      current.limit = setTimeout(() => { if (recorder.state === "recording") recorder.stop(); refreshGeminiButton(); }, 180_000);
      refreshGeminiButton();
    } catch (error) {
      if (current.abort.signal.aborted) return;
      if (error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError") {
        const wasHandsFree = hf.active;
        if (wasHandsFree) stopHandsFree();
        if (geminiRecording === current) cancelGeminiVoice();
        showMicPermissionRetry(wasHandsFree ? startHandsFree : toggleGeminiVoice);
        return;
      }
      fail(error);
      if (geminiRecording === current) cancelGeminiVoice();
    }
  };
  const addGeminiMic = () => {
    if (!geminiAvailable || geminiButton?.isConnected) return;
    const anchor = byLabel("Start voice input") ?? byLabel("Send");
    if (!anchor) return;
    geminiButton = document.createElement("button");
    geminiButton.type = "button";
    geminiButton.className = "aic-gemini-mic";
    geminiButton.style.cssText = "display:inline-grid;place-items:center;min-width:32px;min-height:32px;flex-shrink:0;color:inherit;cursor:pointer";
    geminiButton.addEventListener("click", toggleGeminiVoice);
    anchor.insertAdjacentElement("beforebegin", geminiButton);
    refreshGeminiButton();
  };
  fetch(geminiEndpoint, { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(status => {
    geminiAvailable = status?.available === true && typeof MediaRecorder !== "undefined";
    if (geminiAvailable) { addGeminiMic(); addButton(); }
  }).catch(() => {});

  const working = () => Boolean(byLabel("Stop generation") || byLabel("Stopping"));
  const voiceRecording = () => Boolean(geminiVoiceLabel("Finish voice input") || geminiVoiceLabel("Cancel voice input"));
  const startVoiceInputButton = () => {
    const button = geminiVoiceLabel("Start voice input");
    return button && !button.disabled ? button : null;
  };
  const assistantIds = () =>
    new Set([...document.querySelectorAll('[data-message-role="assistant"]')].map((el) => el.getAttribute("data-message-id")));

  const microphoneLevel = async (alive) => {
    const geminiStream = geminiAvailable && geminiButton?.isConnected ? geminiRecording?.stream : null;
    if (!geminiStream && geminiAvailable && geminiButton?.isConnected) return 0;
    if (!geminiStream && !hf.stream) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (!alive()) { stream.getTracks().forEach(track => track.stop()); return 0; }
      hf.stream = stream;
    }
    const stream = geminiStream ?? hf.stream;
    if (hf.audio?.stream !== stream) {
      hf.audio?.context.close().catch(() => {});
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      const context = new AudioContextClass();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      hf.audio = { stream, context, analyser, buffer: new Float32Array(analyser.fftSize) };
    }
    if (hf.audio.context.state === "suspended") await hf.audio.context.resume();
    if (!alive() || !hf.audio) return 0;
    const { analyser, buffer } = hf.audio;
    analyser.getFloatTimeDomainData(buffer);
    let sum = 0;
    for (const sample of buffer) sum += sample * sample;
    return Math.sqrt(sum / buffer.length);
  };

  /** Resolves once you have spoken and then stayed quiet for a moment. */
  const waitForUtterance = async (alive) => {
    let noise = 0.01;
    let spokeMs = 0;
    let quietSince = 0;
    let started = false;
    const begun = Date.now();
    while (alive()) {
      if (hf.sendNow) return true;
      const level = await microphoneLevel(alive);
      if (!started) noise = noise * 0.95 + level * 0.05;
      const threshold = Math.max(0.02, noise * 3);
      if (level > threshold) {
        spokeMs += 100;
        quietSince = 0;
        if (spokeMs >= 300) started = true;
      } else if (started) {
        quietSince ||= Date.now();
        if (Date.now() - quietSince > 1600) return true;
      }
      if (started && Date.now() - begun > 180_000) return true;
      await sleep(100);
    }
    return false;
  };

  const readableText = (elements) =>
    elements
      .map((el) => {
        const copy = el.cloneNode(true);
        copy.querySelectorAll("pre").forEach((pre) => pre.replaceWith(document.createTextNode(" (code block) ")));
        copy.querySelectorAll("button, svg, [aria-hidden=true]").forEach((node) => node.remove());
        return copy.innerText;
      })
      .join("\n")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/[#*_>|]+/g, " ")
      .replace(/https?:\/\/\S+/g, "link")
      .replace(/\s+/g, " ")
      .trim();

  const speak = (text, alive) =>
    new Promise((resolve) => {
      const synth = window.speechSynthesis;
      if (!synth || !text) return resolve();
      // Short chunks: some browsers stop long utterances partway.
      const chunks = text.match(/[^.!?]+[.!?]*\s*/g)?.reduce((list, sentence) => {
        const last = list.at(-1);
        if (last && last.length + sentence.length < 220) list[list.length - 1] = last + sentence;
        else list.push(sentence);
        return list;
      }, []) ?? [text];
      let index = 0;
      const done = () => {
        hf.skip = null;
        synth.cancel();
        resolve();
      };
      hf.skip = done;
      const next = () => {
        if (!alive() || index >= chunks.length) return done();
        const utterance = new SpeechSynthesisUtterance(chunks[index++]);
        utterance.rate = Number(localStorage.getItem("aicoder:handsfree-rate") ?? "1.05");
        utterance.onend = next;
        utterance.onerror = next;
        synth.speak(utterance);
      };
      next();
    });

  const loop = async (run) => {
    const alive = () => hf.active && hf.run === run && hf.route === location.pathname;
    while (alive()) {
      // Start the next recording only after the agent has finished.
      if (working()) {
        setState("waiting");
        await waitFor(() => !working(), 30 * 60_000, alive);
        continue;
      }
      const previousDraft = composerText();
      hf.sendNow = false;
      setState("Starting microphone…");
      if (!geminiVoiceLabel("Finish voice input")) {
        // On the first pass, click within the headphones tap so the browser can
        // grant mic permission using the same interaction as the native button.
        const start = startVoiceInputButton() ?? (await waitFor(startVoiceInputButton, 10_000, alive));
        if (!alive()) break;
        if (!start) {
          setState("Open a chat to use hands-free mode");
          await sleep(1500);
          continue;
        }
        start.click();
        if (!(await waitFor(() => geminiVoiceLabel("Finish voice input"), 45_000, alive))) {
          if (!alive()) break;
          if (alive()) setState("The mic didn't start. Check the browser’s microphone permission.");
          await sleep(4000);
          if (alive()) stopHandsFree();
          break;
        }
      }
      setState("listening");
      if (!(await waitForUtterance(alive)) || !alive()) break;
      const sendByTap = hf.sendNow;
      geminiVoiceLabel("Finish voice input")?.click();
      setState("transcribing");
      const finished = await waitFor(() => !voiceRecording(), 60_000, alive);
      if (!finished || !alive()) break;
      const text = composerText();
      if (!alive()) break;
      if (!text || (!sendByTap && text === previousDraft)) continue;
      const keyword = sendKeyword();
      if (keyword) {
        // Keep listening and adding to the message until it ends with the keyword.
        const message = beforeKeyword(text, keyword);
        if (message === null && !sendByTap) continue;
        if (message !== null) {
          await setComposerText(message);
          if (!message) continue;
        }
      }

      const before = assistantIds();
      const send = await waitFor(() => {
        const button = byLabel("Send");
        return button && !button.disabled ? button : null;
      }, 5000, alive);
      if (!send) continue;
      send.click();
      setState("waiting");
      await waitFor(working, 20_000, alive);
      await waitFor(() => !working(), 60 * 60_000, alive);
      await sleep(900);
      if (!alive()) break;
      const replies = [...document.querySelectorAll('[data-message-role="assistant"]')].filter(
        (el) => !before.has(el.getAttribute("data-message-id")),
      );
      const reply = readableText(replies);
      if (reply) {
        setState("speaking");
        await speak(reply, alive);
      }
    }
  };

  const startHandsFree = () => {
    if (hf.active) return;
    hf.active = true;
    hf.route = location.pathname;
    const run = ++hf.run;
    setState("Starting microphone…");
    // Unlock speech on mobile browsers, which only allow it after a tap.
    try {
      window.speechSynthesis?.speak(new SpeechSynthesisUtterance(""));
    } catch {}
    updateButtons();
    loop(run).catch((error) => {
      if (hf.run !== run) return;
      console.error("hands-free", error);
      stopHandsFree();
      if (error?.name === "NotAllowedError") showMicPermissionRetry(startHandsFree);
    }).finally(() => {
      if (hf.run === run) stopHandsFree();
    });
  };
  const stopHandsFree = () => {
    hf.active = false;
    hf.run += 1;
    hf.skip?.();
    window.speechSynthesis?.cancel();
    geminiVoiceLabel("Cancel voice input")?.click();
    hf.stream?.getTracks().forEach((track) => track.stop());
    hf.audio?.context.close().catch(() => {});
    hf.stream = null;
    hf.audio = null;
    hf.pill?.remove();
    hf.pill = null;
    updateButtons();
  };

  const updateButtons = () => {
    document.querySelectorAll(".aic-hf-button").forEach((button) => {
      button.setAttribute("aria-pressed", String(hf.active));
      const keyword = sendKeyword();
      button.title = hf.active
        ? "Turn off hands-free voice"
        : `Hands-free voice: talk, ${keyword ? `say "${keyword}" to send` : "it sends when you pause"}, replies are read aloud. Right-click or long-press to change the keyword.`;
    });
  };
  const addButton = () => {
    const mic = (geminiAvailable && geminiButton?.isConnected ? geminiButton : null) ?? geminiVoiceLabel("Start voice input") ?? geminiVoiceLabel("Finish voice input") ?? geminiVoiceLabel("Cancel voice input");
    if (!mic || mic.parentElement?.querySelector(".aic-hf-button") || document.querySelector(".aic-hf-button")?.isConnected) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `${mic.className} aic-hf-button`;
    button.setAttribute("aria-label", "Hands-free voice");
    button.innerHTML = HEADPHONES;
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const answer = window.prompt('Word or phrase that sends your message in hands-free mode (leave empty to send whenever you pause):', sendKeyword());
      if (answer === null) return;
      try {
        localStorage.setItem("aicoder:handsfree-keyword", answer.trim());
      } catch {}
      if (hf.active && hf.pill?.dataset.state === "listening") setState("listening");
      updateButtons();
    });
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (hf.active) stopHandsFree();
      else startHandsFree();
    });
    mic.insertAdjacentElement("beforebegin", button);
    updateButtons();
  };
  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (hf.active && hf.route !== location.pathname) stopHandsFree();
      addGeminiMic();
      addButton();
      addMobileRefresh();
      const updateNotice = document.querySelector(".aic-update");
      if (updateNotice) placeUpdateNotice(updateNotice);
      setEnterHint();
      hideAutomaticDividerSetting();
      addSteerControl();
      addProjectFolderControl();
      checkChatFolder();
      addProviderSignIn();
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
})();

// ---------- Personal / Work switch (chats menu header, in line with the [|<] button) ----------
// Work is a separate AI Coder server with its own chats (~/.t3-work). On aicoder.dmsinstitute.org the
// gateway switches with /_account/profile; on this PC it's localhost:3773 (Personal) and :3781 (Work).
(() => {
  if (window.__aicoderProfileSwitch) return;
  window.__aicoderProfileSwitch = true;
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  let profile = null; // "personal" | "work" | null (switch not available)
  let busy = false;

  const detect = async () => {
    if (local) {
      if (location.port === "3781") return "work";
      if (location.port === "3773") return "personal";
      return null;
    }
    try {
      const reply = await fetch("/_account/profile", { credentials: "same-origin", cache: "no-store" });
      if (!reply.ok) return null;
      const result = await reply.json();
      return result.available ? result.profile : null;
    } catch {
      return null;
    }
  };

  const switchTo = async (next) => {
    if (busy || next === profile) return;
    busy = true;
    render();
    try {
      if (!local) {
        location.href = `/_account/profile?to=${next}`;
        return;
      }
      if (next === "personal") {
        location.href = `http://${location.hostname}:3773/`;
        return;
      }
      const reply = await fetch("http://127.0.0.1:3779/work/open", { method: "POST" });
      const result = await reply.json();
      if (!reply.ok || !result.url) throw new Error(result.error || "Work didn't start");
      location.href = result.url;
    } catch (error) {
      busy = false;
      render();
      alert(`Couldn't open Work: ${error.message}`);
    }
  };

  const style = document.createElement("style");
  style.textContent = `
    .aic-profile { display:inline-flex; align-items:center; gap:1px; padding:2px; margin-left:auto; border-radius:7px;
      border:1px solid color-mix(in oklab, currentColor 18%, transparent); font:500 11px/1 system-ui,sans-serif; flex-shrink:0;
      position:relative; z-index:20; vertical-align:middle; }
    .aic-profile button { font:inherit; padding:3px 5px; border:0; border-radius:5px; background:none; color:inherit; opacity:.65; cursor:pointer; }
    .aic-profile button:hover { opacity:1; }
    .aic-profile button[aria-pressed=true] { opacity:1; background:color-mix(in oklab, currentColor 14%, transparent); }
    .aic-profile button[data-p=work][aria-pressed=true] { background:#d97706; color:#fff; }
    .aic-profile[data-busy=true] { opacity:.5; pointer-events:none; }
  `;
  document.head.appendChild(style);

  const element = document.createElement("div");
  element.className = "aic-profile";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Personal or Work chats");
  element.innerHTML = '<button type="button" data-p="personal">Personal</button><button type="button" data-p="work">Work</button>';
  element.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-p]");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    switchTo(button.dataset.p);
  });

  function render() {
    element.dataset.busy = String(busy);
    element.querySelectorAll("button").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.p === profile));
    });
    element.title = profile === "work" ? "Work chats (separate from Personal)" : "Personal chats";
  }

  const isShown = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const place = () => {
    if (profile === null) return;
    // In the chats menu's header row, in line with the [|<] sidebar button, at the right end.
    const sidebars = [...document.querySelectorAll('[data-sidebar="sidebar"]')].filter(isShown);
    let anchor = null;
    for (const sidebar of sidebars) {
      anchor =
        [...sidebar.querySelectorAll('a[aria-label="T3 Code home"]')].find(isShown) ??
        [...sidebar.querySelectorAll('button[aria-label="Toggle main sidebar"]')].find(isShown) ??
        null;
      if (anchor) break;
    }
    if (!anchor) return;
    // Climb to the full-width header row, then sit at its right end.
    const sidebar = anchor.closest('[data-sidebar="sidebar"]');
    const fullWidth = sidebar.getBoundingClientRect().width * 0.8;
    let row = anchor.parentElement;
    while (row && row !== sidebar) {
      const style = getComputedStyle(row);
      if (style.display.includes("flex") && !style.flexDirection.startsWith("column") && row.getBoundingClientRect().width >= fullWidth) break;
      row = row.parentElement;
    }
    if (!row || row === sidebar) {
      if (element.previousElementSibling !== anchor) anchor.insertAdjacentElement("afterend", element);
      return;
    }
    if (row.lastElementChild !== element) row.appendChild(element);
  };

  detect().then((result) => {
    profile = result;
    if (profile === null) return;
    if (profile === "work") document.documentElement.dataset.aicProfile = "work";
    render();
    place();
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        place();
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener("resize", place);
  });
})();

// ---------- Push notifications on this device (Settings, under "Notifications") ----------
// Chat done, needs your input, out of usage: sent by the server (notify.mjs), so they arrive even with
// the app closed. Works on aicoder.dmsinstitute.org (phones and computers).
(() => {
  if (window.__aicoderPush) return;
  window.__aicoderPush = true;
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const onGateway = !/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  let available = null; // the owner's account on the gateway

  const post = async (url, body) => {
    const reply = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const result = await reply.json().catch(() => ({}));
    if (!reply.ok) throw new Error(result.error || `HTTP ${reply.status}`);
    return result;
  };
  const keyBytes = (base64url) => {
    const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((base64url.length + 3) % 4);
    return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  };
  const currentSubscription = async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    return registration ? registration.pushManager.getSubscription() : null;
  };
  const turnOn = async () => {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") throw new Error("Notifications are blocked for this site. Allow them in the browser's site settings.");
    await navigator.serviceWorker.register("/aicoder-sw.js", { scope: "/" });
    const registration = await navigator.serviceWorker.ready;
    const { publicKey } = await (await fetch("/_account/push/key", { credentials: "same-origin" })).json();
    let subscription = await registration.pushManager.getSubscription();
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    await post("/_account/push/subscribe", { subscription: subscription.toJSON(), device: navigator.userAgent });
  };
  const turnOff = async () => {
    const subscription = await currentSubscription();
    if (!subscription) return;
    await post("/_account/push/unsubscribe", { endpoint: subscription.endpoint }).catch(() => {});
    await subscription.unsubscribe();
  };

  const row = document.createElement("div");
  row.className = "aic-push-row";
  row.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 16px;padding:10px 16px;font-size:14px";
  row.innerHTML = `<div style="min-width:200px;flex:1"><div style="font-weight:500">Notifications on this device</div>
    <div data-k="info" style="font-size:12.5px;opacity:.7">When a chat is done, needs your input, or runs out of usage, even with AI Coder closed.</div></div>
    <div style="display:flex;gap:8px"><button type="button" data-k="test" style="display:none">Send test</button><button type="button" data-k="toggle">Turn on</button></div>`;
  row.querySelectorAll("button").forEach((button) => {
    button.style.cssText += ";font:inherit;font-size:13px;padding:5px 12px;border-radius:7px;border:1px solid color-mix(in oklab, currentColor 25%, transparent);background:none;color:inherit;cursor:pointer";
  });
  const info = row.querySelector('[data-k="info"]');
  const toggle = row.querySelector('[data-k="toggle"]');
  const test = row.querySelector('[data-k="test"]');
  const refresh = async () => {
    if (!onGateway) {
      info.textContent = "Open AI Coder at aicoder.dmsinstitute.org to turn on notifications for this device.";
      toggle.style.display = "none";
      return;
    }
    if (!supported) {
      info.textContent = /iPhone|iPad/.test(navigator.userAgent)
        ? "On iPhone: Share → Add to Home Screen, open AI Coder from there, then turn this on."
        : "This browser doesn't support push notifications.";
      toggle.style.display = "none";
      return;
    }
    const on = Boolean(await currentSubscription()) && Notification.permission === "granted";
    toggle.textContent = on ? "Turn off" : "Turn on";
    test.style.display = on ? "" : "none";
  };
  toggle.addEventListener("click", async () => {
    toggle.disabled = true;
    try {
      if (toggle.textContent === "Turn off") await turnOff();
      else await turnOn();
    } catch (error) {
      alert(error.message);
    }
    toggle.disabled = false;
    refresh();
  });
  test.addEventListener("click", async () => {
    test.disabled = true;
    try {
      const subscription = await currentSubscription();
      await post("/_account/push/test", { endpoint: subscription.endpoint });
    } catch (error) {
      alert(`Test failed: ${error.message}`);
    }
    test.disabled = false;
  });

  const place = () => {
    if (available === false) return;
    const anchor = [...document.querySelectorAll('[data-slot="settings-row"]')].find((el) => /^\s*Notifications/.test(el.textContent ?? ""));
    if (!anchor || anchor.nextElementSibling === row) return;
    anchor.insertAdjacentElement("afterend", row);
    refresh();
  };

  (async () => {
    if (onGateway) {
      try {
        available = (await fetch("/_account/push/key", { credentials: "same-origin" })).ok;
      } catch {
        available = false;
      }
      // Keep this device's subscription registered with the server.
      if (available && supported && Notification.permission === "granted") {
        const subscription = await currentSubscription().catch(() => null);
        if (subscription) post("/_account/push/subscribe", { subscription: subscription.toJSON(), device: navigator.userAgent }).catch(() => {});
      }
    }
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        place();
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
    place();
  })();
})();

// Local run timing is an activity estimate. Google applies its own quota accounting.
(() => {
  if (location.hostname !== "aicoder.dmsinstitute.org") return;
  async function showActivity() {
    if (location.pathname !== "/usage") return;
    const cardLayout = "md:grid-cols-[11rem_minmax(0,1fr)]";
    const nativeCard = [...document.getElementsByClassName(cardLayout)]
      .find(card => !card.closest("#aic-gemini-activity"));
    const container = nativeCard?.parentElement;
    if (!container || container.querySelector("#aic-gemini-activity")) return;
    const box = document.createElement("section");
    box.id = "aic-gemini-activity";
    box.setAttribute("aria-label", "Gemini activity estimates");
    box.hidden = true;
    container.append(box);
    try {
      const reply = await fetch("/_account/gemini-activity", { cache: "no-store" });
      if (!reply.ok) return;
      const { accounts } = await reply.json();
      for (const account of accounts) {
        const group = document.createElement("div");
        group.className = nativeCard.className;
        const title = document.createElement("h3");
        title.className = "font-medium";
        title.textContent = account.id.replace("_", " ");
        const bars = document.createElement("div");
        bars.className = "@container/pool grid min-w-0 grid-cols-2 gap-1";
        group.append(title, bars);
        for (const [label, elapsed, budgetSeconds] of [
          ["5-hour estimate", account.fiveHours, 5 * 3600 * 0.4],
          ["7-day estimate", account.sevenDays, 7 * 86400 * 0.4],
        ]) {
          const row = document.createElement("div");
          row.className = "grid gap-1";
          const available = Math.max(0, Math.floor(100 * (1 - elapsed / budgetSeconds)));
          const caption = document.createElement("span");
          caption.className = "text-xs text-muted-foreground";
          caption.textContent = label;
          const track = document.createElement("div");
          track.className = "relative h-5 min-w-0 overflow-hidden rounded-md bg-muted @2xl/pool:h-8";
          track.setAttribute("role", "meter");
          track.setAttribute("aria-label", title.textContent + " " + label);
          track.setAttribute("aria-valuemin", "0");
          track.setAttribute("aria-valuemax", "100");
          track.setAttribute("aria-valuenow", String(available));
          track.setAttribute("aria-valuetext", available + "% estimated available");
          const fill = document.createElement("div");
          fill.className = "absolute inset-y-0 left-0 rounded-md bg-primary opacity-35";
          fill.style.width = available + "%";
          const value = document.createElement("span");
          value.className = "absolute inset-0 flex items-center justify-center rounded-md text-3xs leading-none font-semibold text-foreground/80 tabular-nums @2xl/pool:justify-start @2xl/pool:px-2 @2xl/pool:text-xs";
          value.textContent = available + "%";
          value.setAttribute("aria-hidden", "true");
          track.append(fill, value);
          row.append(caption, track);
          bars.append(row);
        }
        box.append(group);
      }
      const note = document.createElement("p");
      note.className = "text-muted-foreground";
      note.textContent = "Estimated availability starts at 100% and falls with recorded run time. Parallel runs count separately. Google quota remaining is unavailable.";
      box.append(note);
      box.className = "contents";
      box.hidden = false;
    } catch {
      box.remove();
    }
  }
  setInterval(showActivity, 1500);
})();

// ---------- Share links & guest session banner/provider guard ----------
(() => {
  const isPublic = location.hostname === "aicoder.dmsinstitute.org";
  const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && (location.port === "3773" || location.port === "3781");
  if (!isPublic && !isLocal) return;
  if (window.__aicoderShareUi) return;
  window.__aicoderShareUi = true;

  const isShown = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const mountShareButton = (href, openInNewTab) => {
    const link = document.createElement("a");
    link.href = href;
    if (openInNewTab) {
      link.target = "_blank";
      link.rel = "noopener";
    }
    link.className = "aic-share-btn";
    link.setAttribute("aria-label", "Share");
    link.title = "Share — create invite link & 8-digit code";
    link.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>';
    link.style.cssText =
      "display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border-radius:6px;" +
      "color:inherit;text-decoration:none;opacity:.75;flex-shrink:0;cursor:pointer;" +
      "border:1px solid color-mix(in oklab, currentColor 18%, transparent);position:relative;z-index:20;margin-left:auto;";
    link.addEventListener("mouseenter", () => (link.style.opacity = "1"));
    link.addEventListener("mouseleave", () => (link.style.opacity = ".75"));

    const placeShare = () => {
      const prof = [...document.querySelectorAll(".aic-profile")].find(isShown);
      if (prof && prof.parentElement) {
        const row = prof.parentElement;
        row.style.flexWrap = "nowrap";
        row.style.columnGap = "4px";
        prof.style.marginLeft = "0";
        if (prof.previousElementSibling !== link) {
          prof.insertAdjacentElement("beforebegin", link);
        }
        return;
      }
      const sidebars = [...document.querySelectorAll('[data-sidebar="sidebar"]')].filter(isShown);
      let anchor = null;
      for (const sidebar of sidebars) {
        anchor =
          [...sidebar.querySelectorAll('a[aria-label="T3 Code home"]')].find(isShown) ??
          [...sidebar.querySelectorAll('button[aria-label="Toggle main sidebar"]')].find(isShown) ??
          null;
        if (anchor) break;
      }
      if (!anchor) return;
      const sidebar = anchor.closest('[data-sidebar="sidebar"]');
      const fullWidth = sidebar.getBoundingClientRect().width * 0.8;
      let row = anchor.parentElement;
      while (row && row !== sidebar) {
        const st = getComputedStyle(row);
        if (st.display.includes("flex") && !st.flexDirection.startsWith("column") && row.getBoundingClientRect().width >= fullWidth) break;
        row = row.parentElement;
      }
      const target = row && row !== sidebar ? row : anchor.parentElement;
      if (target) {
        target.style.flexWrap = "nowrap";
        target.style.columnGap = "4px";
        if (target.lastElementChild !== link) target.appendChild(link);
      }
    };
    placeShare();
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        placeShare();
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
  };

  if (isLocal) {
    mountShareButton("https://aicoder.dmsinstitute.org/_account/shares", true);
    return;
  }

  fetch("/_account/share-session", { credentials: "same-origin", cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((info) => {
      if (!info) return;

      if (info.canShare) {
        mountShareButton("/_account/shares", false);
      }

      if (info.isGuest) {
        const pill = document.createElement("div");
        pill.id = "aic-guest-pill";
        pill.style.cssText =
          "position:fixed;right:12px;bottom:12px;z-index:9999;display:inline-flex;align-items:center;gap:8px;" +
          "padding:6px 10px;border-radius:999px;font:500 12px/1 system-ui,sans-serif;" +
          "background:var(--card,#1f1f1d);color:var(--foreground,#ecece8);" +
          "border:1px solid color-mix(in oklab, currentColor 20%, transparent);box-shadow:0 4px 14px rgba(0,0,0,.22);";
        const modeText = info.desktopOnly
          ? "Remote computer"
          : info.allowDesktop
            ? (info.sharedContext ? "Shared + Desktop" : "Guest + Desktop")
            : (info.sharedContext ? "Shared context" : "Private guest");
        const text = document.createElement("span");
        text.textContent = `Shared by ${info.inviter} · ${modeText}`;
        if (info.allowDesktop) {
          const desk = document.createElement("a");
          desk.href = "/desktop";
          desk.textContent = "Desktop";
          desk.style.cssText = "color:var(--primary,#7c9cff);text-decoration:none;font-weight:600;";
          pill.append(text, desk);
        } else {
          pill.append(text);
        }
        const leave = document.createElement("a");
        leave.href = "/_account/logout";
        leave.textContent = "Leave";
        leave.style.cssText = "color:var(--primary,#7c9cff);text-decoration:none;font-weight:600;";
        pill.append(leave);
        document.body.appendChild(pill);

        // Keep guests out of provider settings (and /desktop unless allowed) and filter non-allowed providers.
        const allowedNames = new Set(
          [
            ...(info.providers ?? []),
            ...Object.values(info.providerLabels ?? {}),
          ]
            .map((s) => String(s).trim().toLowerCase())
            .filter(Boolean),
        );
        const enforceGuest = () => {
          if (location.pathname.startsWith("/settings/providers")) {
            location.replace("/");
            return;
          }
          if (!info.allowDesktop && location.pathname.startsWith("/desktop")) {
            location.replace("/");
            return;
          }
          if (info.desktopOnly && location.pathname === "/") {
            location.replace("/desktop");
            return;
          }
          if (!info.allowDesktop) {
            for (const btn of document.querySelectorAll('button[aria-label="Desktop"], a[aria-label="Desktop"]')) {
              btn.style.display = "none";
            }
          }
          if (!info.sharedContext || allowedNames.size === 0) return;
          for (const item of document.querySelectorAll('[role="menuitem"], [role="option"], [data-slot="menu-sub-trigger"]')) {
            const txt = (item.textContent || "").trim().toLowerCase();
            if (!txt) continue;
            // Only filter items that look like provider instance headers/triggers containing known provider names.
            const isProviderTrigger =
              item.hasAttribute("data-provider-instance-id") ||
              item.closest('[data-slot="provider-picker"]');
            if (isProviderTrigger) {
              const pid = (item.getAttribute("data-provider-instance-id") || "").toLowerCase();
              const ok = (pid && allowedNames.has(pid)) || [...allowedNames].some((name) => txt.includes(name));
              item.style.display = ok ? "" : "none";
            }
          }
        };
        enforceGuest();
        setInterval(enforceGuest, 1000);
      }
    })
    .catch(() => {});
})();

// ---------- Bottom-left DMSI Local Services & Franklin launcher (passes current AI Coder model) ----------
(() => {
  const WRAP_ID = "aic-dmsi-launcher";
  const MENU_ID = "aic-dmsi-services-menu";

    function inferProvider(providerId, modelText) {
      const hay = `${providerId || ""} ${modelText || ""}`.toLowerCase();
      if (hay.includes("claude") || hay.includes("anthropic") || hay.includes("opus") || hay.includes("sonnet") || hay.includes("haiku")) {
        return "claude-code";
      }
      if (hay.includes("codex") || hay.includes("openai") || hay.includes("gpt") || /\bo[134]\b/.test(hay)) {
        return "codex";
      }
      return "antigravity";
    }

    function readDomModelLabel() {
      const candidates = [...document.querySelectorAll("button")].filter((b) => {
        const t = (b.textContent || "").trim();
        return t.length > 2 && t.length < 48 && /(gemini|claude|gpt|codex|opus|sonnet|haiku|o[134]-)/i.test(t);
      });
      if (!candidates.length) return "";
      candidates.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
      return (candidates[0].textContent || "").trim();
    }

    async function resolveSelectedModel() {
      const domLabel = readDomModelLabel();
      let providerId = "";
      let model = "";
      let effort = "medium";
      try {
        const res = await fetch("/api/orchestration/shell", { credentials: "same-origin" });
        if (res.ok) {
          const data = await res.json();
          const threads = data?.threads || data?.snapshot?.threads || [];
          const m = location.pathname.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
          const tid = m ? m[0] : "";
          const active = (tid && threads.find((t) => (t.id || t.threadId) === tid)) || threads[0];
          if (active) {
            providerId = active.providerInstanceId || active.modelSelection?.provider || "";
            model = active.model || active.modelSelection?.model || "";
            effort = active.modelSelection?.options?.effort || active.effort || "medium";
          }
        }
      } catch (_e) {}
      const chosenModel = model || domLabel;
      const provider = inferProvider(providerId, chosenModel || domLabel);
      return { provider, model: chosenModel, effort };
    }

    function isDirectLocalHost() {
      return location.port === "3773" && (location.hostname === "localhost" || location.hostname === "127.0.0.1");
    }

    function captureActiveThreadContext() {
      const m = location.pathname.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      const threadId = m ? m[0] : "";
      const title = (document.title || "").replace(/\s*[·|—-]\s*AI Coder.*$/i, "").trim();
      const main = document.querySelector("main") || document.body;
      const blocks = [...main.querySelectorAll('[data-message-role], article, [class*="message"], .prose, .markdown')]
        .map((el) => (el.innerText || "").trim())
        .filter((t) => t.length > 15 && t.length < 2500);
      // Deduplicate nested containers and keep the last 6 non-empty turns
      const unique = [];
      for (const b of blocks) {
        if (!unique.some((u) => u.includes(b) || b.includes(u))) unique.push(b);
      }
      const snippet = unique.slice(-6).join("\n---\n").slice(0, 3800);
      return { threadId, title, snippet };
    }

    async function openService(svc) {
      let url = svc.externalUrl
        ? svc.externalUrl
        : isDirectLocalHost()
          ? `http://127.0.0.1:${svc.port}${svc.defaultPath || "/"}`
          : (svc.proxyUrl || (svc.id === "franklin" ? "/_franklin/drones" : `/_svc/${svc.id}${svc.defaultPath || "/"}`));
      if (svc.passAiModel) {
        const { provider, model, effort } = await resolveSelectedModel();
        const { threadId, title, snippet } = captureActiveThreadContext();
        const selectEndpoint = isDirectLocalHost()
          ? `http://127.0.0.1:${svc.port}/api/ai-mode/select`
          : "/_franklin/api/ai-mode/select";
        try {
          await fetch(selectEndpoint, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              provider,
              model,
              effort,
              source_thread_id: threadId,
              source_thread_title: title,
              source_context: snippet,
            }),
          });
        } catch (_e) {}
        const qs = new URLSearchParams({ ai_mode: "1", provider, effort });
        if (model) qs.set("model", model);
        url += (url.includes("?") ? "&" : "?") + qs.toString();
      }
      window.open(url, "_blank", "noopener");
    }

    async function toggleServicesMenu() {
      const existing = document.getElementById(MENU_ID);
      if (existing) { existing.remove(); return; }
      const menu = document.createElement("div");
      menu.id = MENU_ID;
      menu.style.cssText =
        "position:fixed;left:12px;bottom:48px;z-index:9999;min-width:260px;max-width:320px;padding:8px;" +
        "border-radius:12px;border:1px solid rgba(148,163,184,0.3);background:rgba(15,23,42,0.96);" +
        "color:#e2e8f0;font:12px/1.35 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,0.45);backdrop-filter:blur(10px);";
      menu.innerHTML =
        `<div style="font-weight:700;padding:4px 6px 6px;color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:.05em">DMSI Services</div>` +
        `<div id="aic-dmsi-list">Loading…</div>` +
        `<div id="aic-dmsi-planner" style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(148,163,184,0.2)">` +
        `<div style="display:flex;align-items:center;justify-content:space-between;padding:0 4px 5px">` +
        `<span style="font-weight:700;color:#94a3b8;font-size:10px;text-transform:uppercase;letter-spacing:.05em">Today in Planner</span>` +
        `<a href="https://planner.dmsinstitute.org" target="_blank" rel="noopener" style="color:#38bdf8;font-size:11px;text-decoration:none">Open ↗</a>` +
        `</div>` +
        `<div id="aic-planner-items" style="font-size:11px;color:#cbd5e1;padding:0 4px">Loading…</div>` +
        `<form id="aic-planner-add" style="display:flex;gap:4px;margin-top:6px">` +
        `<input id="aic-planner-input" type="text" placeholder="Quick-add task to Planner…" style="flex:1;min-width:0;padding:5px 7px;border-radius:6px;border:1px solid rgba(148,163,184,0.28);background:rgba(30,41,59,0.9);color:#f8fafc;font:11px system-ui,sans-serif;outline:none" />` +
        `<button type="submit" style="padding:5px 8px;border-radius:6px;border:0;background:#38bdf8;color:#0f172a;font:600 11px system-ui,sans-serif;cursor:pointer">Add</button>` +
        `</form></div>`;
      document.body.appendChild(menu);

      let services = [
        { id: "franklin", name: "Franklin Studio", description: "3D CAD & AI Chat Mode", port: 8788, defaultPath: "/drones", passAiModel: true, online: true },
        { id: "planner", name: "DMS Planner", description: "Projects, tasks, calendar & notes", port: 5173, defaultPath: "/", externalUrl: "https://planner.dmsinstitute.org", passAiModel: false, online: true },
      ];
      try {
        const r = await fetch("/_dmsi/services", { credentials: "same-origin" });
        if (r.ok) {
          const d = await r.json();
          if (Array.isArray(d.services) && d.services.length) services = d.services;
        }
      } catch (_e) {}

      const listEl = menu.querySelector("#aic-dmsi-list");
      listEl.innerHTML = "";
      for (const svc of services) {
        if (svc.apiOnly) continue;
        const item = document.createElement("button");
        item.type = "button";
        item.style.cssText =
          "display:flex;align-items:center;justify-content:space-between;width:100%;text-align:left;padding:7px 8px;" +
          "border:0;border-radius:8px;background:transparent;color:#e2e8f0;cursor:pointer;gap:8px;";
        item.addEventListener("mouseenter", () => { item.style.background = "rgba(56,189,248,0.14)"; });
        item.addEventListener("mouseleave", () => { item.style.background = "transparent"; });
        const dot = svc.online ? "#22c55e" : "#64748b";
        item.innerHTML =
          `<span><strong style="display:block;font-size:12px">${svc.name}</strong><span style="color:#94a3b8;font-size:11px">${svc.description || ""}</span></span>` +
          `<span style="width:8px;height:8px;border-radius:50%;background:${dot};flex-shrink:0" title="${svc.online ? "Online" : "Offline"}"></span>`;
        item.addEventListener("click", () => { menu.remove(); openService(svc); });
        listEl.appendChild(item);
      }

      const plannerItemsEl = menu.querySelector("#aic-planner-items");
      const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      const loadPlanner = async () => {
        try {
          const r = await fetch("/_dmsi/planner", { credentials: "same-origin", cache: "no-store" });
          if (!r.ok) {
            plannerItemsEl.textContent = "Open Planner to view today's schedule.";
            return;
          }
          const d = await r.json();
          plannerItemsEl.innerHTML = "";
          const blocks = d.blocks || [];
          if (blocks.length) {
            for (const b of blocks.slice(0, 5)) {
              const row = document.createElement("div");
              row.style.cssText = "display:flex;gap:6px;padding:3px 0;align-items:baseline;";
              row.innerHTML = `<span style="color:#38bdf8;font-size:10px;white-space:nowrap;flex-shrink:0">${fmtTime(b.startTime)}</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${b.title}</span>`;
              plannerItemsEl.appendChild(row);
            }
          } else {
            plannerItemsEl.textContent = "No blocks scheduled today.";
          }
        } catch {
          plannerItemsEl.textContent = "Open Planner to view today's schedule.";
        }
      };
      loadPlanner();

      const addForm = menu.querySelector("#aic-planner-add");
      const addInput = menu.querySelector("#aic-planner-input");
      addForm.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const title = addInput.value.trim();
        if (!title) return;
        addInput.disabled = true;
        try {
          const r = await fetch("/_dmsi/planner", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title }),
          });
          if (r.ok) {
            addInput.value = "";
            addInput.placeholder = "Added ✓";
            setTimeout(() => { addInput.placeholder = "Quick-add task to Planner…"; }, 1500);
            loadPlanner();
          }
        } finally {
          addInput.disabled = false;
        }
      });

      const closeOnClick = (ev) => {
        if (!menu.contains(ev.target) && !document.getElementById(WRAP_ID)?.contains(ev.target)) {
          menu.remove();
          document.removeEventListener("click", closeOnClick);
        }
      };
      setTimeout(() => document.addEventListener("click", closeOnClick), 0);
    }

    const isShown = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    function createLauncher() {
      const wrap = document.createElement("div");
      wrap.id = WRAP_ID;
      wrap.style.cssText =
        "display:inline-flex;align-items:center;height:28px;margin-left:2px;flex-shrink:0;" +
        "border-radius:7px;border:1px solid color-mix(in oklab, currentColor 20%, transparent);" +
        "background:color-mix(in oklab, currentColor 6%, transparent);color:var(--sidebar-foreground,inherit);" +
        "overflow:hidden;position:relative;z-index:20;";

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.title = "Open Franklin Studio AI Chat Mode with the currently selected AI Coder model";
      mainBtn.textContent = "Franklin";
      mainBtn.style.cssText =
        "height:100%;padding:0 7px 0 8px;border:0;background:transparent;color:inherit;opacity:.88;" +
        "font:600 11px/1 system-ui,sans-serif;cursor:pointer;";
      mainBtn.addEventListener("mouseenter", () => { mainBtn.style.opacity = "1"; });
      mainBtn.addEventListener("mouseleave", () => { mainBtn.style.opacity = ".88"; });
      mainBtn.addEventListener("click", async () => {
        mainBtn.textContent = "Opening…";
        try {
          await openService({ id: "franklin", port: 8788, defaultPath: "/drones", passAiModel: true });
        } finally {
          setTimeout(() => { mainBtn.textContent = "Franklin"; }, 800);
        }
      });

      const menuBtn = document.createElement("button");
      menuBtn.type = "button";
      menuBtn.title = "DMSI Local Services (Franklin, Planner, …)";
      menuBtn.textContent = "▾";
      menuBtn.style.cssText =
        "height:100%;padding:0 6px 0 5px;border:0;border-left:1px solid color-mix(in oklab, currentColor 18%, transparent);" +
        "background:transparent;color:inherit;opacity:.7;font:600 10px/1 system-ui,sans-serif;cursor:pointer;";
      menuBtn.addEventListener("mouseenter", () => { menuBtn.style.opacity = "1"; });
      menuBtn.addEventListener("mouseleave", () => { menuBtn.style.opacity = ".7"; });
      menuBtn.addEventListener("click", toggleServicesMenu);

      wrap.append(mainBtn, menuBtn);
      return wrap;
    }

    let wrapEl = null;

    function ensureButton() {
      const sidebars = [...document.querySelectorAll('[data-sidebar="sidebar"]')].filter(isShown);
      let anchor = null;
      for (const sidebar of sidebars) {
        const footer = sidebar.firstElementChild?.lastElementChild;
        if (!footer) continue;
        anchor =
          [...footer.querySelectorAll('button[aria-label="Desktop"], a[aria-label="Desktop"]')].find(isShown) ??
          [...footer.querySelectorAll('button[aria-label="Usage"], a[aria-label="Usage"]')].find(isShown) ??
          [...footer.querySelectorAll('button[aria-label="Settings"], a[aria-label="Settings"]')].find(isShown) ??
          [...footer.querySelectorAll("button, a")].filter((el) => !el.closest(`#${WRAP_ID}`) && isShown(el)).at(-1) ??
          null;
        if (anchor) break;
      }
      if (!anchor) return;
      if (!wrapEl) wrapEl = document.getElementById(WRAP_ID) || createLauncher();
      const item = anchor.closest('[data-sidebar="menu-item"], li') || anchor;
      if (item.nextElementSibling !== wrapEl) {
        item.insertAdjacentElement("afterend", wrapEl);
      }
    }

    ensureButton();
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        ensureButton();
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
})();

// ---------- Bottom-left Local AI (llama.cpp) 1-click controller ----------
(() => {
  const BTN_ID = "aic-local-ai-btn";
  const POP_ID = "aic-local-ai-pop";
  let lastStatus = null;
  let busy = false;
  let btnEl = null;
  let dotEl = null;
  let labelEl = null;

  const isShown = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  function updateDot(st) {
    if (!dotEl || !labelEl) return;
    if (busy || st?.starting) {
      dotEl.style.background = "#f59e0b";
      labelEl.textContent = "AI…";
    } else if (st?.online) {
      dotEl.style.background = "#22c55e";
      labelEl.textContent = "AI";
    } else {
      dotEl.style.background = "#64748b";
      labelEl.textContent = "AI";
    }
  }

  async function fetchStatus() {
    try {
      const r = await fetch("/_dmsi/local-llm", { credentials: "same-origin" });
      if (r.ok) {
        lastStatus = await r.json();
        updateDot(lastStatus);
        return lastStatus;
      }
    } catch (_e) {}
    return lastStatus;
  }

  async function sendAction(payload, popEl) {
    if (busy) return;
    busy = true;
    updateDot(lastStatus);
    if (popEl) renderPopoverContent(popEl, lastStatus, payload.action === "stop" ? "Stopping Local AI…" : `Starting ${payload.model || "local model"} (loading into RAM)…`);
    try {
      const r = await fetch("/_dmsi/local-llm", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (r.ok || r.status === 503) {
        lastStatus = await r.json();
      }
    } catch (_e) {}
    busy = false;
    updateDot(lastStatus);
    if (popEl && document.body.contains(popEl)) renderPopoverContent(popEl, lastStatus);
  }

  function renderPopoverContent(pop, st, busyMsg) {
    pop.innerHTML = "";
    const hdr = document.createElement("div");
    hdr.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:4px 6px 8px;border-bottom:1px solid rgba(148,163,184,0.18);margin-bottom:6px;";
    const title = document.createElement("span");
    title.style.cssText = "font-weight:700;color:#e2e8f0;font-size:12px;";
    title.textContent = "Local AI";
    const meta = document.createElement("span");
    meta.style.cssText = "font-size:11px;color:#94a3b8;";
    if (busyMsg) {
      meta.textContent = "Working…";
      meta.style.color = "#fbbf24";
    } else if (st?.online) {
      const gb = (st.rssMb / 1024).toFixed(1);
      meta.textContent = `Online · ${gb} GB RAM` + (st.swapMb ? ` · ${st.swapMb} MB swap` : " · 0 swap");
      meta.style.color = "#4ade80";
    } else if (st) {
      meta.textContent = `Offline · ${(st.availRamMb / 1024).toFixed(1)} GB free`;
    } else {
      meta.textContent = "Checking…";
    }
    hdr.append(title, meta);
    pop.appendChild(hdr);

    if (busyMsg) {
      const msg = document.createElement("div");
      msg.style.cssText = "padding:12px 8px;color:#cbd5e1;font-size:12px;text-align:center;";
      msg.textContent = busyMsg;
      pop.appendChild(msg);
      return;
    }

    const models = st?.models || [
      { id: "femto", name: "Femto Mini 1.0", sub: "26B MoE · PTQ1_0", sizeGb: 5.8 },
    ];
    for (const m of models) {
      const active = Boolean(st?.online && st?.activeModel === m.id);
      const row = document.createElement("button");
      row.type = "button";
      row.disabled = busy;
      row.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;width:100%;text-align:left;padding:7px 8px;margin-bottom:3px;" +
        "border:1px solid " + (active ? "rgba(34,197,94,0.45)" : "transparent") + ";border-radius:8px;" +
        "background:" + (active ? "rgba(34,197,94,0.12)" : "transparent") + ";color:#e2e8f0;cursor:pointer;gap:8px;";
      row.addEventListener("mouseenter", () => { if (!active) row.style.background = "rgba(56,189,248,0.14)"; });
      row.addEventListener("mouseleave", () => { if (!active) row.style.background = "transparent"; });
      const left = document.createElement("span");
      left.innerHTML = `<strong style="display:block;font-size:12px">${m.name} <span style="font-weight:500;color:#94a3b8">(${m.sizeGb} GB)</span></strong><span style="color:#94a3b8;font-size:11px">${m.sub || ""}</span>`;
      const pill = document.createElement("span");
      pill.style.cssText = "font-size:11px;font-weight:600;padding:2px 7px;border-radius:999px;flex-shrink:0;" +
        (active ? "background:rgba(34,197,94,0.22);color:#4ade80;" : "background:rgba(148,163,184,0.16);color:#cbd5e1;");
      pill.textContent = active ? "Running" : (st?.online ? "Switch" : "Start");
      row.append(left, pill);
      row.addEventListener("click", () => sendAction({ action: "start", model: m.id }, pop));
      pop.appendChild(row);
    }

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid rgba(148,163,184,0.18);";
    if (st?.online || st?.starting) {
      const stopBtn = document.createElement("button");
      stopBtn.type = "button";
      stopBtn.textContent = "Stop (free RAM)";
      stopBtn.style.cssText =
        "flex:1;padding:6px 8px;border-radius:7px;border:1px solid rgba(248,113,113,0.4);background:rgba(239,68,68,0.14);" +
        "color:#fca5a5;font:600 11px/1 system-ui,sans-serif;cursor:pointer;";
      stopBtn.addEventListener("click", () => sendAction({ action: "stop" }, pop));
      actions.appendChild(stopBtn);
    }
    const uiBtn = document.createElement("button");
    uiBtn.type = "button";
    uiBtn.textContent = "Chat UI ↗";
    uiBtn.style.cssText =
      "padding:6px 9px;border-radius:7px;border:1px solid rgba(148,163,184,0.28);background:transparent;" +
      "color:#cbd5e1;font:600 11px/1 system-ui,sans-serif;cursor:pointer;";
    uiBtn.addEventListener("click", () => {
      const isLocal = location.hostname === "127.0.0.1" || location.hostname === "localhost";
      window.open(isLocal ? "http://127.0.0.1:8080/" : "/_svc/local-llm/", "_blank", "noopener");
    });
    actions.appendChild(uiBtn);
    pop.appendChild(actions);

    const hint = document.createElement("div");
    hint.style.cssText = "margin-top:7px;font-size:11px;color:#94a3b8;line-height:1.35;padding:0 2px;";
    hint.innerHTML = 'Then pick <strong style="color:#e2e8f0">Local LLM + tools</strong> in the model picker.';
    pop.appendChild(hint);
  }

  async function togglePopover() {
    const existing = document.getElementById(POP_ID);
    if (existing) { existing.remove(); return; }
    const pop = document.createElement("div");
    pop.id = POP_ID;
    pop.style.cssText =
      "position:fixed;left:12px;bottom:48px;z-index:9999;min-width:270px;max-width:320px;padding:8px;" +
      "border-radius:12px;border:1px solid rgba(148,163,184,0.3);background:rgba(15,23,42,0.97);" +
      "color:#e2e8f0;font:12px/1.35 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,0.5);backdrop-filter:blur(10px);";
    renderPopoverContent(pop, lastStatus);
    document.body.appendChild(pop);
    const st = await fetchStatus();
    if (document.body.contains(pop) && !busy) renderPopoverContent(pop, st);

    const close = (ev) => {
      if (!pop.contains(ev.target) && !document.getElementById(BTN_ID)?.contains(ev.target)) {
        pop.remove();
        document.removeEventListener("click", close);
      }
    };
    setTimeout(() => document.addEventListener("click", close), 0);
  }

  function createButton() {
    const btn = document.createElement("button");
    btn.id = BTN_ID;
    btn.type = "button";
    btn.title = "Local AI — start, switch, or stop your local AI server (RAM-pinned)";
    btn.style.cssText =
      "display:inline-flex;align-items:center;gap:4px;height:24px;margin-left:3px;padding:0 6px;flex-shrink:0;" +
      "border-radius:6px;border:1px solid color-mix(in oklab, currentColor 20%, transparent);" +
      "background:color-mix(in oklab, currentColor 6%, transparent);color:var(--sidebar-foreground,inherit);" +
      "font:600 10px/1 system-ui,sans-serif;cursor:pointer;opacity:.88;";
    btn.addEventListener("mouseenter", () => { btn.style.opacity = "1"; });
    btn.addEventListener("mouseleave", () => { btn.style.opacity = ".88"; });
    dotEl = document.createElement("span");
    dotEl.style.cssText = "width:6px;height:6px;border-radius:50%;background:#64748b;flex-shrink:0;";
    labelEl = document.createElement("span");
    labelEl.textContent = "AI";
    btn.append(dotEl, labelEl);
    btn.addEventListener("click", togglePopover);
    updateDot(lastStatus);
    return btn;
  }

  function ensureLocalBtn() {
    const anchor = document.getElementById("aic-dmsi-launcher");
    if (!anchor || !isShown(anchor)) return;
    if (!btnEl) btnEl = document.getElementById(BTN_ID) || createButton();
    if (anchor.nextElementSibling !== btnEl) {
      anchor.insertAdjacentElement("afterend", btnEl);
    }
  }

  ensureLocalBtn();
  fetchStatus();
  setInterval(fetchStatus, 20000);
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      ensureLocalBtn();
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
