// Open the side panel when the toolbar icon is clicked.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

// Messages from the "scrape this page?" prompt shown on facebook.com.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tab = sender.tab;
  if (!tab) return;

  if (msg.type === "promptCheck") {
    // Don't prompt if the panel is already open in this window.
    chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })
      .then((ctx) => reply({ panelOpen: ctx.some((c) => c.windowId === tab.windowId) }))
      .catch(() => reply({ panelOpen: false }));
    return true;
  }

  if (msg.type === "promptScrape") {
    // Remember the request so the panel starts scraping this tab once it loads.
    chrome.storage.session.set({ autoStart: tab.id });
    // open() must run right away to keep the click's user gesture.
    chrome.sidePanel.open({ windowId: tab.windowId })
      .then(() => reply({ ok: true }))
      .catch(() => { chrome.storage.session.remove("autoStart"); reply({ ok: false }); });
    return true;
  }
});
