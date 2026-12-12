// Compatibility for installed AI Coder versions predating the React sidebar button.
(() => {
  function attach() {
    for (const desktop of document.querySelectorAll('button[aria-label="Desktop"]')) {
      const item = desktop.closest('[data-sidebar="menu-item"]');
      if (!item || item.parentElement.querySelector('[aria-label="Navajo"]')) continue;
      const wrapper = item.cloneNode(false);
      const button = document.createElement("button");
      button.className = desktop.className;
      button.type = "button";
      button.title = "Navajo";
      button.setAttribute("aria-label", "Navajo");
      button.dataset.sidebar = "menu-button";
      button.dataset.size = "icon";
      button.dataset.slot = "sidebar-menu-button";
      button.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 19V5l12 14V5M9 19V5l12 14V5"/></svg>';
      button.onclick = () => window.dispatchEvent(new Event("navajo:open"));
      wrapper.append(button);
      item.after(wrapper);
    }
  }
  let pending = false;
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      attach();
    });
  }).observe(document.body, { childList: true, subtree: true });
  attach();
})();
