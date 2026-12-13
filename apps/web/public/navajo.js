// The parent owns only the dock and the authenticated gateway transport.
// The sandboxed frame cannot read the chat DOM, cookies or browser storage.
(() => {
  // Cache only the static interface. Every opening creates a fresh room session.
  let template = null;
  let active;
  const style = document.createElement("style");
  style.textContent = `
    body:has(dialog.navajo[open]) #root {width:calc(100% - clamp(340px,31vw,490px))!important}
    dialog.navajo {position:fixed;inset:0 0 0 auto;margin:0;padding:0;width:clamp(340px,31vw,490px);height:100dvh;max-width:100%;max-height:none;background:var(--background,#18181b);color:var(--foreground,#eee);border:0;border-left:1px solid var(--border,#38383d);overflow:hidden;z-index:100}
    @media(max-width:860px){body:has(dialog.navajo[open]) #root{width:100%!important}dialog.navajo{width:100%;z-index:99999}}
    body.navajo-unread button[aria-label="Navajo"] {position:relative}
    body.navajo-unread button[aria-label="Navajo"]::after {content:"";position:absolute;right:3px;top:3px;background:#60a5fa;width:8px;height:8px;border-radius:50%}
  `;
  document.head.append(style);
  const toast = document.createElement("button");
  toast.style.cssText="position:fixed;bottom:24px;right:24px;background:#24252b;color:#fafafa;border:1px solid #484951;box-shadow:0 6px 28px #0004;border-radius:12px;padding:14px 18px;font:500 14px system-ui;cursor:pointer;z-index:100001";
  toast.setAttribute("role","status");
  toast.onclick=()=>window.dispatchEvent(new Event("navajo:open"));
  let room, seen, timer;
  function observe(url,rows){
    if(!rows || !url)return;
    const fresh=rows.filter(r=>r.from!=="guest" && !seen?.has(r.id));
    const notify=room===url && fresh.length;
    room=url;
    seen=new Set(rows.map(r=>r.id));
    if(active?.dialog.open && !document.hidden){
      toast.remove();
      document.body.classList.remove("navajo-unread");
      return;
    }
    if(!notify)return;
    document.body.classList.add("navajo-unread");
    toast.textContent="Navajo · "+(fresh.length===1?"New message":fresh.length+" new messages")+"   ↗";
    document.body.append(toast);
    clearTimeout(timer);
    timer=setTimeout(()=>toast.remove(),9000);
    if(window.Notification?.permission==="granted" && !document.hasFocus()){
      const alert=new Notification("Navajo",{body:"New message in your shared room",tag:"navajo"});
      alert.onclick=()=>{window.focus();toast.click()};
    }
  }
  async function poll(){
    try{
      if(active?.dialog.isConnected)return;
      const controller=new AbortController();
      const {url}=await gateway(controller,"status");
      if(url && !active?.dialog.isConnected){
        const {rows}=await gateway(controller,"history",undefined,url);
        if(!active?.dialog.isConnected)observe(url,rows);
      }
    }catch{}finally{setTimeout(poll,5000)}
  }
  poll();

  async function gateway(controller,action,text,url){
        const response = await fetch("/_account/navajo", {
          method: "POST",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(action === "draft" ? 135000 : 16000)]),
          cache: "no-store",
          referrerPolicy: "origin",
          redirect: "error",
          headers: { "Content-Type": "application/json", "X-Navajo": "room" },
          body: JSON.stringify({ action, text, url }),
        });
        const result = await response.json();
return result;
}
  async function loadTemplate(signal) {
    if (template) return template;
    const page = await fetch("/navajo.html", {
      referrerPolicy: "no-referrer",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    if (!page.ok) throw Error();
    const markup = await page.text();
    if (!markup.includes("<title>Navajo</title>")) throw Error();
    template = markup;
    return markup;
  }
  window.addEventListener("navajo:open", async () => {
    if (active?.dialog.isConnected && active.dialog.open) return;
    active?.dispose();
    const controller = new AbortController();
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Navajo shared room");
    dialog.className="navajo";
    const frame = document.createElement("iframe");
    frame.title = "Navajo shared room";
    frame.sandbox = "allow-scripts";
    frame.referrerPolicy = "no-referrer";
    frame.style.cssText = "width:100%;height:100%;border:0;display:block";
    const channel = new MessageChannel();
    const close = document.createElement("button");
    close.textContent = "Opening Navajo… · Close";
    close.style.cssText = "display:block;margin:2rem auto;padding:12px;cursor:pointer";
    close.onclick = () => dialog.close();
    function dispose() {
      if (active?.dialog === dialog) active = undefined;
      controller.abort();
      channel.port1.close();
      dialog.remove();
    }
    active = {dialog, dispose};
    dialog.onclose = dispose;
    if(window.Notification?.permission==="default" && navigator.userActivation.isActive)
      Notification.requestPermission().catch(()=>{});
    dialog.append(close);
    document.body.append(dialog);
    dialog.show();
    channel.port1.onmessage = async ({ data }) => {
      const { id, action, text, url } = data;
      if (action === "close") return dialog.close();
      try {
        const result=await gateway(controller,action,text,url);
        if(action==="history" && dialog.open)observe(url,result.rows);
        channel.port1.postMessage({ id, result });
      } catch {
        channel.port1.postMessage({
          id,
          result: { error: "Navajo is unavailable. Check your AI Coder connection." },
        });
      }
    };
    try {
      const markup = await loadTemplate(controller.signal);
      if (!dialog.open || controller.signal.aborted) return;
      // Wait for the actual room script, never transfer the port to about:blank.
      const timeout = setTimeout(() => {
        close.textContent = "Unable to start Navajo · Close";
      }, 8000);
      controller.signal.addEventListener("abort", () => clearTimeout(timeout));
      function ready(event) {
        if (event.source !== frame.contentWindow || event.data !== "navajo:ready") return;
        window.removeEventListener("message", ready);
        clearTimeout(timeout);
        close.remove();
        frame.hidden = false;
        frame.contentWindow.postMessage("navajo", "*", [channel.port2]);
      }
      window.addEventListener("message", ready, { signal: controller.signal });
      frame.hidden = true;
      const theme=getComputedStyle(document.documentElement);
      const tokens=["background","foreground","muted","muted-foreground","border","primary","primary-foreground"].map(key=>[key,theme.getPropertyValue("--"+key).trim()]).filter(([,value])=>CSS.supports("color",value)&&!/[<>{};]/.test(value)).map(([key,value])=>"--"+key+":"+value).join(";");
      frame.srcdoc = markup.replace("</head>",()=>"<style>:root{"+tokens+"}</style></head>");
      dialog.append(frame);
    } catch {
      close.textContent = "Unable to load Navajo · Close";
    }
  });
})();
