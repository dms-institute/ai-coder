// The parent owns only the modal and the authenticated gateway transport.
// The sandboxed frame cannot read the chat DOM, cookies or browser storage.
(() => {
  let open = false;
  window.addEventListener("navajo:open", async () => {
    if (open) return;
    open = true;
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Navajo shared room");
    dialog.style.cssText =
      "margin:auto;padding:0;border:1px solid #435153;border-radius:18px;width:min(740px,96vw);height:min(780px,93dvh);background:#131a1c;color:#e1ece9;box-shadow:0 0 0 100vmax #040809aa,0 22px 80px #0008;overflow:hidden";
    const frame = document.createElement("iframe");
    frame.title = "Navajo shared room";
    frame.sandbox = "allow-scripts";
    frame.referrerPolicy = "no-referrer";
    frame.style.cssText = "width:100%;height:100%;border:0;display:block";
    const channel = new MessageChannel();
    dialog.onclose = () => {
      open = false;
      channel.port1.close();
      dialog.remove();
    };
    dialog.append(frame);
    document.body.append(dialog);
    dialog.showModal();
    channel.port1.onmessage = async ({ data }) => {
      const { id, action, text, url } = data;
      if (action === "close") return dialog.close();
      try {
        const response = await fetch("/_account/navajo", {
          method: "POST",
          cache: "no-store",
          referrerPolicy: "origin",
          redirect: "error",
          headers: { "Content-Type": "application/json", "X-Navajo": "room" },
          body: JSON.stringify({ action, text, url }),
        });
        const result = await response.json();
        channel.port1.postMessage({ id, result });
      } catch {
        channel.port1.postMessage({
          id,
          result: { error: "Navajo is unavailable. Check your AI Coder connection." },
        });
      }
    };
    try {
      const page = await fetch("/navajo.html", {
        referrerPolicy: "no-referrer",
        cache: "no-store",
      });
      if (!page.ok) throw Error();
      frame.onload = () => frame.contentWindow?.postMessage("navajo", "*", [channel.port2]);
      frame.srcdoc = await page.text();
    } catch {
      const close = document.createElement("button");
      close.textContent = "Unable to load Navajo · Close";
      close.onclick = () => dialog.close();
      dialog.replaceChildren(close);
    }
  });
})();
