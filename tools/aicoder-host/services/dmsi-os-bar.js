(() => {
  if (document.getElementById("dmsi-os-bar")) return;
  const WRAP_ID = "dmsi-os-bar";
  const MENU_ID = "dmsi-os-bar-menu";

  const currentServiceId = (() => {
    if (location.pathname.startsWith("/_franklin")) return "franklin";
    const m = location.pathname.match(/^\/_svc\/([^/]+)/);
    return m ? m[1] : "aicoder";
  })();

  function renderBar() {
    if (document.getElementById(WRAP_ID)) return;
    const wrap = document.createElement("div");
    wrap.id = WRAP_ID;
    wrap.style.cssText =
      "position:fixed;left:12px;bottom:12px;z-index:2147483000;display:inline-flex;align-items:center;" +
      "border-radius:999px;border:1px solid rgba(148,163,184,0.38);background:rgba(15,23,42,0.92);" +
      "backdrop-filter:blur(10px);box-shadow:0 4px 16px rgba(0,0,0,0.4);overflow:hidden;font:600 12px/1.2 system-ui,sans-serif;";

    const home = document.createElement("a");
    home.href = "/";
    home.textContent = "← AI Coder";
    home.title = "Switch back to AI Coder";
    home.style.cssText =
      "padding:6px 10px 6px 12px;color:#38bdf8;text-decoration:none;border-right:1px solid rgba(148,163,184,0.22);";

    const switcher = document.createElement("button");
    switcher.type = "button";
    switcher.textContent = "DMSI OS ▾";
    switcher.title = "Switch between DMSI OS local services";
    switcher.style.cssText =
      "padding:6px 12px 6px 10px;border:0;background:transparent;color:#e2e8f0;font:inherit;cursor:pointer;";

    switcher.addEventListener("click", async () => {
      const existing = document.getElementById(MENU_ID);
      if (existing) { existing.remove(); return; }
      const menu = document.createElement("div");
      menu.id = MENU_ID;
      menu.style.cssText =
        "position:fixed;left:12px;bottom:48px;z-index:2147483001;min-width:240px;padding:8px;" +
        "border-radius:12px;border:1px solid rgba(148,163,184,0.32);background:rgba(15,23,42,0.96);" +
        "color:#e2e8f0;font:12px/1.35 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,0.5);backdrop-filter:blur(10px);";
      menu.innerHTML = `<div style="font-weight:700;padding:4px 6px 6px;color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:.05em">DMSI OS Workspaces</div><div id="dmsi-os-list">Loading…</div>`;
      document.body.appendChild(menu);

      const listEl = menu.querySelector("#dmsi-os-list");
      try {
        const res = await fetch("/_dmsi/services", { credentials: "same-origin" });
        const data = await res.json();
        const items = [
          { id: "aicoder", name: "AI Coder", description: "Primary coding & agent workspace", proxyUrl: "/", online: true },
          ...(data.services || []).filter((s) => !s.apiOnly),
        ];
        listEl.innerHTML = "";
        for (const svc of items) {
          const a = document.createElement("a");
          a.href = svc.proxyUrl || "/";
          a.style.cssText =
            "display:flex;align-items:center;justify-content:space-between;padding:7px 8px;border-radius:8px;" +
            "color:#e2e8f0;text-decoration:none;gap:8px;" +
            (svc.id === currentServiceId ? "background:rgba(56,189,248,0.16);" : "");
          a.addEventListener("mouseenter", () => { a.style.background = "rgba(56,189,248,0.2)"; });
          a.addEventListener("mouseleave", () => { a.style.background = svc.id === currentServiceId ? "rgba(56,189,248,0.16)" : "transparent"; });
          const dot = svc.online ? "#22c55e" : "#64748b";
          a.innerHTML =
            `<span><strong style="display:block;font-size:12px">${svc.name}</strong><span style="color:#94a3b8;font-size:11px">${svc.description || ""}</span></span>` +
            `<span style="width:8px;height:8px;border-radius:50%;background:${dot};flex-shrink:0" title="${svc.online ? "Online" : "Asleep (wakes on click)"}"></span>`;
          listEl.appendChild(a);
        }
      } catch (_e) {
        listEl.textContent = "Could not load DMSI services.";
      }

      const close = (ev) => {
        if (!menu.contains(ev.target) && !wrap.contains(ev.target)) {
          menu.remove();
          document.removeEventListener("click", close);
        }
      };
      setTimeout(() => document.addEventListener("click", close), 0);
    });

    wrap.append(home, switcher);
    document.body.appendChild(wrap);
  }

  if (document.body) renderBar();
  else document.addEventListener("DOMContentLoaded", renderBar);
})();
