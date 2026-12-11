/*
 * QuickMark popup logic
 */

const PREF_KEY = 'qm_includeHeader';
const PREVIEW_LIMIT = 1200;

const els = {
  article: document.getElementById('btn-article'),
  selection: document.getElementById('btn-selection'),
  toggle: document.getElementById('toggle-header'),
  hint: document.getElementById('selection-hint'),
  status: document.getElementById('status'),
  result: document.getElementById('result'),
  words: document.getElementById('stat-words'),
  chars: document.getElementById('stat-chars'),
  preview: document.getElementById('preview')
};

const ERROR_MESSAGES = {
  NO_SELECTION: 'Select some text on the page first.',
  NO_CONTENT: "Couldn't find readable content on this page.",
  RESTRICTED: "Chrome doesn't allow extensions on this page.",
  CLIPBOARD: 'Could not access the clipboard. Please try again.',
  EXCEPTION: 'Something went wrong while converting this page.',
  UNKNOWN: 'Something went wrong. Please reload the page and try again.'
};

let activeTab = null;
let statusTimer = null;

/* ---------------- Preferences ---------------- */

function loadPreference() {
  const saved = localStorage.getItem(PREF_KEY);
  els.toggle.checked = saved === null ? true : saved === 'true';
}

function savePreference() {
  const value = els.toggle.checked;
  localStorage.setItem(PREF_KEY, String(value));
  // Shared with the context menu if the optional "storage" permission is added.
  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.set({ includeHeader: value }).catch(() => {});
  }
}

/* ---------------- UI helpers ---------------- */

function showStatus(type, message) {
  clearTimeout(statusTimer);
  els.status.hidden = true;
  els.status.className = `status ${type}`;
  els.status.textContent = message;
  // Re-trigger the entrance animation.
  void els.status.offsetWidth;
  els.status.hidden = false;
  if (type === 'success') {
    statusTimer = setTimeout(() => { els.status.hidden = true; }, 4000);
  }
}

function setBusy(button, busy) {
  els.article.disabled = busy;
  els.selection.disabled = busy;
  button.classList.toggle('loading', busy);
}

function showResult(result) {
  els.words.textContent = result.words.toLocaleString();
  els.chars.textContent = result.chars.toLocaleString();
  const text = result.markdown;
  els.preview.textContent = text.length > PREVIEW_LIMIT ? `${text.slice(0, PREVIEW_LIMIT)}\n…` : text;
  els.result.hidden = false;
  els.preview.scrollTop = 0;
}

function isRestrictedUrl(url) {
  if (!url) return true;
  return /^(chrome|chrome-extension|edge|brave|opera|vivaldi|about|devtools|view-source|chrome-search):/i.test(url)
    || /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url);
}

/* ---------------- Page interaction ---------------- */

async function injectAndRun(func, args = []) {
  const target = { tabId: activeTab.id };
  await chrome.scripting.executeScript({ target, files: ['content.js'] });
  const [injection] = await chrome.scripting.executeScript({ target, func, args });
  return injection ? injection.result : null;
}

async function convert(mode, button) {
  if (!activeTab || isRestrictedUrl(activeTab.url)) {
    showStatus('error', ERROR_MESSAGES.RESTRICTED);
    return;
  }

  setBusy(button, true);
  try {
    const result = await injectAndRun(
      (opts) => window.__quickmark.run(opts),
      [{ mode, includeHeader: els.toggle.checked, copyInPage: false }]
    );

    if (!result || !result.ok) {
      const code = result && result.error ? result.error : 'UNKNOWN';
      showStatus('error', ERROR_MESSAGES[code] || ERROR_MESSAGES.UNKNOWN);
      return;
    }

    await navigator.clipboard.writeText(result.markdown);
    showStatus('success', 'Copied to clipboard!');
    showResult(result);
  } catch (err) {
    const message = String(err && err.message ? err.message : err);
    const restricted = /cannot access|cannot be scripted|extensions gallery|file:\/\//i.test(message);
    showStatus('error', restricted ? ERROR_MESSAGES.RESTRICTED : ERROR_MESSAGES.UNKNOWN);
    console.error('[QuickMark]', err);
  } finally {
    setBusy(button, false);
  }
}

async function checkSelection() {
  try {
    const has = await injectAndRun(() => window.__quickmark.hasSelection());
    els.hint.hidden = !!has;
  } catch (_) {
    els.hint.hidden = true;
  }
}

/* ---------------- Init ---------------- */

async function init() {
  loadPreference();
  els.toggle.addEventListener('change', savePreference);
  els.article.addEventListener('click', () => convert('article', els.article));
  els.selection.addEventListener('click', () => convert('selection', els.selection));

  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!activeTab || isRestrictedUrl(activeTab.url)) {
    els.article.disabled = true;
    els.selection.disabled = true;
    showStatus('error', ERROR_MESSAGES.RESTRICTED);
    return;
  }

  checkSelection();
}

init();
