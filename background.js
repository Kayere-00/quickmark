/*
 * QuickMark background service worker (Manifest V3)
 * - Registers the "Copy selection as Markdown" context menu item.
 * - On click, injects content.js into the tab (allowed by activeTab, because
 *   clicking a context menu item is a user gesture) and copies the result.
 */

const MENU_ID = 'quickmark-copy-selection';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'Copy selection as Markdown',
      contexts: ['selection']
    });
  });
});

/**
 * Reads the "Include Page Title & Source URL" preference.
 * The popup stores it in chrome.storage when that API is available
 * (only if you add the optional "storage" permission). Otherwise the
 * default (true) is used, so the extension still works with the four
 * minimal permissions.
 */
async function getIncludeHeader() {
  try {
    if (chrome.storage && chrome.storage.local) {
      const { includeHeader } = await chrome.storage.local.get('includeHeader');
      return includeHeader !== false;
    }
  } catch (_) {
    /* fall through to default */
  }
  return true;
}

async function runInTab(target, options) {
  await chrome.scripting.executeScript({ target, files: ['content.js'] });
  const [injection] = await chrome.scripting.executeScript({
    target,
    func: (opts) => window.__quickmark.run(opts),
    args: [options]
  });
  return injection ? injection.result : null;
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab || tab.id === undefined) return;

  const options = {
    mode: 'selection',
    includeHeader: await getIncludeHeader(),
    copyInPage: true,
    toast: true,
    fallbackText: info.selectionText || ''
  };

  // Try the frame where the user right-clicked first, then the main frame.
  const targets = [];
  if (typeof info.frameId === 'number' && info.frameId !== 0) {
    targets.push({ tabId: tab.id, frameIds: [info.frameId] });
  }
  targets.push({ tabId: tab.id });

  for (const target of targets) {
    try {
      const result = await runInTab(target, options);
      if (result) return;
    } catch (err) {
      console.warn('[QuickMark] Could not run on this frame/page:', err && err.message);
    }
  }
});
