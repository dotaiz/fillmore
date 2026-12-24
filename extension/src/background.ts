// The side panel does all the work. The worker makes the toolbar button open
// it, and keeps stored data (profile, resume, AI key) out of reach of content
// scripts: only the extension's own pages may read chrome.storage.

function setUp(): void {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
}

chrome.runtime.onInstalled.addListener(setUp);
chrome.runtime.onStartup.addListener(setUp);
