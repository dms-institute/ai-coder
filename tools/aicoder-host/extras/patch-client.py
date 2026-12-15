#!/usr/bin/env python3
"""Builds a patched copy of the AI Coder web app's assets without touching the originals.

The built files are cached by browsers for a year, so patched files must live at new URLs. This copies
client/assets to client/assets-p<N> (hard links, so unchanged files take no extra space), applies the
patches below to the copy, points every asset path at the new folder, and switches index.html over.
Run it after installing a new build (apply-extras.sh calls it). Old folders stay for open tabs.
"""
import os
import re
import shutil
import sys
from pathlib import Path

# (file name prefix, exact text, replacement, why)
SIDEBAR_APPEARANCE = r"""
const aiCoderChatAppearance = (() => {
  const colorKey = "aicoder:chat-colors:v1";
  const colors = {Red:"#ef4444", Orange:"#f97316", Yellow:"#eab308", Green:"#22c55e", Blue:"#3b82f6", Purple:"#a855f7", Pink:"#ec4899"};
  const read = key => {
    try { const value = JSON.parse(localStorage.getItem(key)); return Array.isArray(value) ? value : []; }
    catch { return []; }
  };
  const chatColors = new Map(read(colorKey).filter(entry => Array.isArray(entry) && typeof entry[0] === "string" && Object.hasOwn(colors,entry[1])));
  const save = (key, entries) => {
    try { localStorage.setItem(key, JSON.stringify([...entries])); } catch {}
  };
  const style = document.createElement("style");
  document.head.appendChild(style);
  const selector = key => 'li[data-thread-item="' + CSS.escape(key) + '"]';
  const paint = () => {
    let css = "[data-thread-dividers]>li[data-thread-item]+li[data-thread-item]:before{content:none!important}";
    css += '[data-testid="sidebar-chat-group"]{margin-top:.85rem;border-top:2px solid color-mix(in srgb,var(--sidebar-foreground) 45%,transparent)}';
    for (const [key,name] of chatColors) css += selector(key) + " [data-sidebar-row]{box-shadow:inset 3px 0 " + colors[name] + "}";
    style.textContent = css;
  };
  paint();
  return {
    menu(key) {
      return [
        {id:"aic-chat-color",label:"Chat color",children:[
          ...Object.keys(colors).map(name => ({id:"aic-chat-color:"+name,label:name,checked:chatColors.get(key)===name})),
          {id:"aic-chat-color:clear",label:"Clear color",disabled:!chatColors.has(key)},
        ]},
      ];
    },
    setColor(key, name) {
      if (name === "clear") chatColors.delete(key);
      else if (Object.hasOwn(colors,name)) chatColors.set(key,name);
      save(colorKey, chatColors);
      paint();
    },
  };
})();
"""

PATCHES = [
    (
        "usageLimits-",
        "driver:n.driver,displayName:n.email?null:T(n),email:n.email",
        'driver:n.driver,displayName:e.id==="local-subscriptions"?'
        '({"codex_example-instance-id":"ChatGPT - 3",'
        '"Gemini_d1":"Gemini d1","Gemini_d2":"Gemini d2"}[n.id]??null):n.email?null:T(n),email:n.email',
        "Usage limits: label the local subscription bars with their AI Coder account names",
    ),
    (
        "_chat.desktop-",
        't.type===`info`&&t.screen?d(t.screen)',
        't.type===`info`&&t.screen?(d(t.screen),t.screen.viewOnly===!0&&l({kind:`live`,canOperate:!1}))',
        "Desktop: label Hyprland capture as view only and disable input controls",
    ),
    (
        "_chat-",
        't[47]!==d?(ie=s?(0,$.jsxs)($.Fragment,',
        't[47]!==d?(ie=s&&!s.isScratch?(0,$.jsxs)($.Fragment,',
        "Chat header: omit the project breadcrumb and slash for projectless chats",
    ),
    (
        "main-",
        " before:absolute before:inset-y-1 before:left-0 before:w-1 before:rounded-full before:bg-primary before:content-['']",
        "",
        "Sidebar: remove the active chat stripe so chat colors stay visible",
    ),
    (
        "main-",
        "r.contextMenu.show(gL({canOperate:",
        'r.contextMenu.show(gL({appearanceKey:a,autoContinue:(s.source.tags??[]).includes("Auto-continue"),temporary:(s.source.tags??[]).includes("Temporary"),canOperate:',
        "Sidebar: identify the chat and its auto-continue and temporary settings",
    ),
    (
        "main-",
        '{id:`rename`,label:`Rename thread`,icon:`pencil`,separatorBefore:!0}',
        '...e.appearanceKey?aiCoderChatAppearance.menu(e.appearanceKey):[],'
        '...e.canOperate&&e.appearanceKey?[{id:"aic-auto-continue",label:e.autoContinue?"Disable auto-continue":"Enable auto-continue",icon:"repeat"}]:[],'
        '...e.canOperate&&e.appearanceKey&&e.temporary?[{id:"aic-save-temporary",label:"Save as normal chat",icon:"circle-check"}]:[],'
        '{id:`rename`,label:`Rename thread`,icon:`pencil`,separatorBefore:!0}',
        "Sidebar: add color and auto-continue actions to the chat context menu",
    ),
    (
        "main-",
        'if(x.value.startsWith(`chat-group:`)){',
        'if(x.value.startsWith(`aic-chat-color:`)){aiCoderChatAppearance.setColor(a,x.value.slice(15));return}'
        'if(x.value==="aic-auto-continue"){'
        'const result=await setThreadAutoContinue(e,!(s.source.tags??[]).includes("Auto-continue"));'
        'if(result._tag==="Failure"&&!br(result)){'
        'const error=xn(result);Y.add(Ju({type:"error",title:"Failed to update auto-continue",description:error instanceof Error?error.message:"An error occurred."}))}'
        'return}'
        'if(x.value==="aic-save-temporary"){'
        'const result=await window.aicSetTag(e,"Temporary",!1);'
        'if(result._tag==="Failure"&&!br(result)){'
        'const error=xn(result);Y.add(Ju({type:"error",title:"Failed to save the chat",description:error instanceof Error?error.message:"An error occurred."}))}'
        'return}'
        'if(x.value.startsWith(`chat-group:`)){',
        "Sidebar: handle the color, auto-continue and save-temporary actions",
    ),
    (
        "main-",
        "setThreadChatGroup:xe,setThreadFelReplies:Ce",
        'setThreadChatGroup:xe,setThreadAutoContinue:(window.aicSetTag=(thread,tag,tagged)=>b({environmentId:thread.environmentId,'
        'input:{threadId:thread.threadId,tag,tagged}}),'
        'window.aicSetAutoContinue=async(thread,tagged)=>{'
        'const result=await window.aicSetTag(thread,"Auto-continue",tagged);'
        'if(result._tag==="Success")window.dispatchEvent(new CustomEvent("aic:auto-continue-changed",'
        '{detail:{threadId:thread.threadId,tagged}}));return result}),setThreadFelReplies:Ce',
        "Sidebar: save auto-continue and temporary using the chat tag mutation (window.aicSetTag)",
    ),
    (
        "main-",
        "setThreadChatGroup:A,setThreadFelReplies:j",
        "setThreadChatGroup:A,setThreadAutoContinue,setThreadFelReplies:j",
        "Sidebar: expose the auto-continue mutation to the context menu",
    ),
    (
        "SettingsPanels-",
        "children:[Ae,Ie,Ve,Ke,Xe,tt]",
        "children:[Ae,Ve,Ke,Xe,tt]",
        "Settings: move automatic switching from global settings to each chat",
    ),
    (
        "SettingsPanels-",
        "Automatically resume threads when their usage limits reset. You can cancel auto-resume in each thread.",
        "Resume chats with auto-continue enabled when their usage limits reset. You can cancel a scheduled resume in each chat.",
        "Settings: describe the scope of resuming after a reset",
    ),
    (
        "SettingsPanels-",
        "Setting an order turns switching on, even with the switch above off.",
        "This order only applies to chats with auto-continue enabled. Right-click a chat in the sidebar to enable it.",
        "Settings: describe how to enable provider switching for a chat",
    ),
    (
        "main-",
        "function gL(e){",
        SIDEBAR_APPEARANCE + "function gL(e){",
        "Sidebar: style chat groups and saved chat colors",
    ),
    (
        "toast-",
        "function st(){return ot()?R(at,Ce):null}",
        'function st(){if(!ot())return null;'
        'try{const marker="aicoder:working-section-default-off:v1";'
        'if(localStorage.getItem(marker)===null){'
        'const saved=JSON.parse(localStorage.getItem(at)??"null");'
        'if(saved?.sidebarWorkingShelfEnabled===true){'
        'saved.sidebarWorkingShelfEnabled=false;localStorage.setItem(at,JSON.stringify(saved))}'
        'localStorage.setItem(marker,"1")}'
        'const groupsMarker="aicoder:chat-groups-on:v1";'
        'if(localStorage.getItem(groupsMarker)===null){'
        'const saved=JSON.parse(localStorage.getItem(at)??"null");'
        'if(saved?.sidebarChatGroupsEnabled===false){'
        'saved.sidebarChatGroupsEnabled=true;localStorage.setItem(at,JSON.stringify(saved))}'
        'localStorage.setItem(groupsMarker,"1")}}catch{}return R(at,Ce)}',
        "Sidebar: migrate saved Working and Chat groups preferences once per browser",
    ),
    (
        "utils-",
        "sidebarChatGroupsEnabled:F.pipe(V(k(!1)))",
        "sidebarChatGroupsEnabled:F.pipe(V(k(!0)))",
        "Sidebar: enable named chat groups by default",
    ),
    (
        "utils-",
        "sidebarWorkingShelfEnabled:F.pipe(V(k(!0)))",
        "sidebarWorkingShelfEnabled:F.pipe(V(k(!1)))",
        "Sidebar: keep running chats in the regular list by default",
    ),
    (
        "main-",
        "b=s?t_(f):o?Hg(f,u.returnedAt):cd(f)",
        "b=t_(f)",
        "Sidebar: order active chats by the last message you sent",
    ),
    (
        "_chat-",
        "function oA(e){let t=()=>Ol.close(i)",
        "function oA(e){return;let t=()=>Ol.close(i)",
        'Remove the "Enjoying T3 Code? Give us a star on GitHub" pop-up',
    ),
    (
        "runtime-",
        "function bg(e){return e.stageLabel.trim().toLowerCase()===`latest`?e.baseName:`${e.baseName} (${e.stageLabel})`}",
        "function bg(e){return e.baseName}",
        'Drop the "(Beta)" stage label from the app name and tab title',
    ),
]


def patch_client(client: Path) -> None:
    source = client / "assets"
    # Builds from DMSI/ai-coder main already contain these changes in source; patching them again
    # could hit an unrelated minified name, so leave such builds alone.
    if any("aic-save-temporary" in p.read_text(encoding="utf-8", errors="ignore")
           for p in source.glob("*.js")):
        print(f"{client}: build already includes the AI Coder web changes; not patching")
        return
    index = client / "index.html"
    html = index.read_text()
    existing = sorted(p.name for p in client.glob("assets-p*") if p.is_dir())
    number = max([int(n[len("assets-p"):]) for n in existing if n[len("assets-p"):].isdigit()] + [0]) + 1
    target_name = f"assets-p{number}"
    target = client / target_name
    tmp = client / f".{target_name}.tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(source, tmp, copy_function=os.link)
    names = set(os.listdir(source))
    reference = re.compile(r'(["`\'/(])assets/([A-Za-z0-9._-]+)')

    def retarget(text: str) -> str:
        return reference.sub(lambda m: f"{m.group(1)}{target_name}/{m.group(2)}" if m.group(2) in names else m.group(0), text)

    applied = {why: False for _, _, _, why in PATCHES}
    for path in tmp.iterdir():
        if path.suffix not in (".js", ".css", ".mjs"):
            continue
        text = path.read_text(encoding="utf-8", errors="surrogateescape")
        new = retarget(text)
        for prefix, old, replacement, why in PATCHES:
            if path.name.startswith(prefix) and old in new:
                new = new.replace(old, replacement)
                applied[why] = True
        if new != text:
            # A new file, so the hard-linked original is left alone.
            path.unlink()
            path.write_text(new, encoding="utf-8", errors="surrogateescape")
    for why, ok in applied.items():
        print(("applied: " if ok else "NOT FOUND (skipped): ") + why)
    tmp.rename(target)
    new_html = re.sub(r'(["\'/])assets(?:-p\d+)?/', lambda m: f"{m.group(1)}{target_name}/", html)
    new_html = re.sub(r"<title>([^<]*?) \((?:Alpha|Beta|Dev|Nightly)\)</title>", r"<title>\1</title>", new_html)
    (client / "index.html.tmp").write_text(new_html)
    (client / "index.html.tmp").replace(index)
    # Keep the newest previous copy for tabs that are still open; remove older ones.
    for old in existing[:-1]:
        shutil.rmtree(client / old, ignore_errors=True)
    print(f"{client}: now serving {target_name}")


if __name__ == "__main__":
    for arg in sys.argv[1:] or [str(p) for p in Path.home().glob(".t3/runtime/versions/*/client")]:
        patch_client(Path(arg))
