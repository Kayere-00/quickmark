/*
 * QuickMark content script
 * Injected on demand (chrome.scripting) only after a user action, so it never
 * runs in the background on pages. Exposes window.__quickmark.run(options).
 *
 * Contains a small, dependency-free HTML -> Markdown converter and a
 * "readability-style" main-content finder.
 */
(() => {
  if (window.__quickmark) return; // already injected in this page

  /* ------------------------------------------------------------------ */
  /* Configuration                                                       */
  /* ------------------------------------------------------------------ */

  // Never converted, in any mode.
  const ALWAYS_SKIP = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'FRAME', 'FRAMESET',
    'OBJECT', 'EMBED', 'CANVAS', 'SVG', 'MATH', 'AUDIO', 'VIDEO', 'SOURCE',
    'TRACK', 'MAP', 'AREA', 'LINK', 'META', 'BASE', 'HEAD', 'TITLE',
    'FORM', 'INPUT', 'BUTTON', 'SELECT', 'OPTION', 'OPTGROUP', 'TEXTAREA',
    'LABEL', 'DIALOG', 'PROGRESS', 'METER'
  ]);

  // Page chrome removed in "full article" mode.
  const ARTICLE_SKIP = new Set(['NAV', 'ASIDE']);

  const SKIP_ROLES = new Set([
    'navigation', 'banner', 'contentinfo', 'complementary', 'search',
    'dialog', 'alertdialog', 'menu', 'menubar', 'toolbar', 'tablist'
  ]);

  // Class / id fragments that usually mean ads, share bars, comments, etc.
  const JUNK_RE = /(^|[\s_-])(ads?|adv|advert\w*|adsbygoogle|sponsor\w*|promo\w*|banner|share|sharing|social|comments?|disqus|related|recommend\w*|newsletter|subscribe|subscription|signup|paywall|cookie\w*|consent|gdpr|popup|modal|overlay|sidebar|widget|breadcrumbs?|pagination|pager|navbar|nav|menu|masthead|toolbar|outbrain|taboola|teaser|byline-share|print-only)([\s_-]|$)/i;

  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BODY', 'CENTER', 'DETAILS', 'DIV', 'DL',
    'FIELDSET', 'FIGURE', 'FOOTER', 'HEADER', 'HGROUP', 'MAIN', 'NAV',
    'SECTION', 'SUMMARY', 'TBODY', 'THEAD', 'TFOOT', 'TR'
  ]);

  const MAIN_SELECTORS = [
    'article',
    '[itemprop="articleBody"]',
    '[role="main"]',
    'main',
    '.post-content', '.entry-content', '.article-content', '.article-body',
    '.post-body', '.story-body', '.markdown-body', '.content-body',
    '#article', '#content', '#main-content', '#main', '.content', '.post', '.entry'
  ];

  const CODE_TOKEN = '\u0000QMCODE';

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  const textLen = (el) => (el && el.textContent ? el.textContent.replace(/\s+/g, ' ').trim().length : 0);

  function linkDensity(el) {
    const total = textLen(el);
    if (!total) return 1;
    let linked = 0;
    el.querySelectorAll('a').forEach((a) => { linked += textLen(a); });
    return linked / total;
  }

  function isHidden(el) {
    if (!el.isConnected) return false; // detached clones (selection mode)
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
    try {
      const cs = getComputedStyle(el);
      return cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse';
    } catch (_) {
      return false;
    }
  }

  function looksLikeJunk(el) {
    const id = typeof el.id === 'string' ? el.id : '';
    const cls = typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '');
    const sig = `${id} ${cls}`.trim();
    if (!sig || !JUNK_RE.test(sig)) return false;
    // Safety net: never drop a block that is clearly real article text.
    const paragraphs = el.querySelectorAll('p').length;
    if (paragraphs >= 3 && textLen(el) > 800 && linkDensity(el) < 0.3) return false;
    return true;
  }

  function shouldSkip(el, ctx) {
    const tag = el.nodeName.toUpperCase();
    if (ALWAYS_SKIP.has(tag)) return true;
    if (ctx.mode !== 'article') return false; // keep whatever the user selected
    if (el === ctx.root) return false;
    if (ARTICLE_SKIP.has(tag)) return true;
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (SKIP_ROLES.has(role)) return true;
    if ((tag === 'HEADER' || tag === 'FOOTER') && (ctx.root === document.body || role)) return true;
    if (tag === 'FOOTER') return true; // article footers = tags, share bars, etc.
    if (isHidden(el)) return true;
    if (looksLikeJunk(el)) return true;
    return false;
  }

  function escapeText(s) {
    return s
      .replace(/\\/g, '\\\\')
      .replace(/([`*])/g, '\\$1')
      .replace(/(^|[^\p{L}\p{N}])_/gu, '$1\\_')
      .replace(/_(?=[^\p{L}\p{N}]|$)/gu, '\\_')
      .replace(/</g, '&lt;');
  }

  // Prevent a paragraph that starts with "1. " or "# " from turning into a list/heading.
  function escapeLineStart(s) {
    return s.replace(/^(\s*)(#{1,6}\s|>|[-+]\s|(\d+)([.)])\s)/, (m, sp, all, num, punct) =>
      num ? `${sp}${num}\\${punct} ` : `${sp}\\${all}`);
  }

  function longestRun(text, ch) {
    let max = 0;
    let cur = 0;
    for (const c of text) {
      if (c === ch) { cur += 1; if (cur > max) max = cur; } else cur = 0;
    }
    return max;
  }

  function wrapInline(s, marker) {
    if (!s || !s.trim()) return s;
    if (/\n/.test(s.trim())) return s; // block content inside <b>: don't wrap
    const lead = s.match(/^\s*/)[0];
    const trail = s.match(/\s*$/)[0];
    return `${lead}${marker}${s.trim()}${marker}${trail}`;
  }

  function block(s) {
    const t = s.replace(/^[\s]+|[\s]+$/g, '');
    return t ? `\n\n${t}\n\n` : '';
  }

  function absoluteUrl(raw) {
    if (!raw) return '';
    try { return new URL(raw, document.baseURI).href; } catch (_) { return raw; }
  }

  function safeUrl(url) {
    return url.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
  }

  /* ------------------------------------------------------------------ */
  /* HTML -> Markdown converter                                          */
  /* ------------------------------------------------------------------ */

  function children(node, ctx) {
    let out = '';
    for (const child of node.childNodes) {
      let piece = walk(child, ctx);
      if (!piece) continue;
      if (!ctx.pre) {
        if (out === '' || out.endsWith('\n')) piece = piece.replace(/^[ \t]+/, '');
        if (piece.startsWith('\n')) out = out.replace(/[ \t]+$/, '');
      }
      out += piece;
    }
    return out;
  }

  function walk(node, ctx) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (ctx.pre) return node.nodeValue;
      const collapsed = node.nodeValue.replace(/[\s ]+/g, ' ');
      return ctx.code ? collapsed : escapeText(collapsed);
    }
    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return children(node, ctx);
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    if (shouldSkip(node, ctx)) return '';

    const tag = node.nodeName.toUpperCase();
    switch (tag) {
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
        const level = Number(tag[1]);
        const text = children(node, { ...ctx, heading: true }).replace(/\s+/g, ' ').trim();
        return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
      }
      case 'P':
        return block(escapeLineStart(children(node, ctx).replace(/^\s+/, '')));
      case 'BR':
        return ctx.heading || ctx.table ? ' ' : '  \n';
      case 'HR':
        return '\n\n---\n\n';
      case 'STRONG': case 'B':
        return ctx.bold ? children(node, ctx) : wrapInline(children(node, { ...ctx, bold: true }), '**');
      case 'EM': case 'I': case 'CITE': case 'DFN':
        return ctx.italic ? children(node, ctx) : wrapInline(children(node, { ...ctx, italic: true }), '*');
      case 'DEL': case 'S': case 'STRIKE':
        return wrapInline(children(node, ctx), '~~');
      case 'CODE': case 'KBD': case 'SAMP': case 'TT':
        return inlineCode(node.textContent);
      case 'PRE':
        return codeBlock(node, ctx);
      case 'A':
        return link(node, ctx);
      case 'IMG':
        return image(node);
      case 'PICTURE': {
        const img = node.querySelector('img');
        return img ? image(img) : '';
      }
      case 'UL': case 'OL':
        return list(node, ctx);
      case 'LI':
        return block(children(node, ctx)); // stray <li> outside a list
      case 'BLOCKQUOTE':
        return blockquote(node, ctx);
      case 'TABLE':
        return table(node, ctx);
      case 'FIGCAPTION': {
        const cap = children(node, ctx).replace(/\s+/g, ' ').trim();
        return cap ? `\n\n*${cap}*\n\n` : '';
      }
      case 'DT': {
        const term = children(node, ctx).replace(/\s+/g, ' ').trim();
        return term ? `\n\n**${term}**\n` : '';
      }
      case 'DD':
        return block(children(node, ctx));
      default:
        return BLOCK_TAGS.has(tag) ? block(children(node, ctx)) : children(node, ctx);
    }
  }

  function inlineCode(raw) {
    const text = raw.replace(/\r?\n/g, ' ');
    if (!text.trim()) return '';
    const fence = '`'.repeat(longestRun(text, '`') + 1);
    const pad = /^`|`$/.test(text) ? ' ' : '';
    return `${fence}${pad}${text}${pad}${fence}`;
  }

  function preText(node) {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) out += child.nodeValue;
      else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = child.nodeName.toUpperCase();
        if (tag === 'BR') out += '\n';
        else if (ALWAYS_SKIP.has(tag) && tag !== 'SVG') continue;
        else {
          out += preText(child);
          if ((tag === 'DIV' || tag === 'P' || tag === 'TR') && !out.endsWith('\n')) out += '\n';
        }
      }
    }
    return out;
  }

  function detectLanguage(pre) {
    const code = pre.querySelector('code');
    const classes = `${pre.className || ''} ${code ? code.className || '' : ''} ${pre.getAttribute('data-lang') || ''} ${pre.parentElement ? pre.parentElement.className || '' : ''}`;
    const m = classes.match(/(?:^|\s)(?:language|lang|highlight-source|brush)[-:\s]?([\w+#.-]+)/i)
      || (pre.getAttribute('data-lang') ? [null, pre.getAttribute('data-lang')] : null);
    return m && m[1] ? m[1].toLowerCase().replace(/[^\w+#.-]/g, '') : '';
  }

  function codeBlock(pre, ctx) {
    const code = preText(pre).replace(/^\n+/, '').replace(/\s+$/, '');
    if (!code) return '';
    if (ctx.table || ctx.heading) return inlineCode(code); // tables can't hold fenced blocks
    const fence = '`'.repeat(Math.max(3, longestRun(code, '`') + 1));
    const lang = detectLanguage(pre);
    const index = ctx.state.codes.push(`${fence}${lang}\n${code}\n${fence}`) - 1;
    return `\n\n${CODE_TOKEN}${index}\u0000\n\n`;
  }

  function link(a, ctx) {
    const href = (a.getAttribute('href') || '').trim();
    let text = children(a, ctx).replace(/\s*\n+\s*/g, ' ').trim();
    if (!href || /^javascript:/i.test(href)) return text;
    if (href.startsWith('#')) {
      // Heading permalinks like "#", "¶", "🔗" add noise.
      if (!text || /^[#¶§🔗\s]+$/u.test(text.replace(/\\/g, ''))) return '';
      return text;
    }
    const url = absoluteUrl(href);
    if (!text) return '';
    if (ctx.heading) return text; // keep headings clean
    if (text === url || text === href) return `<${url}>`;
    return `[${text}](${safeUrl(url)})`;
  }

  function image(img) {
    const raw = img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src')
      || img.getAttribute('data-lazy-src') || img.getAttribute('data-original') || '';
    const src = absoluteUrl(raw);
    if (!src || src.startsWith('data:')) return '';
    const w = Number(img.getAttribute('width'));
    const h = Number(img.getAttribute('height'));
    if ((w && w <= 2) || (h && h <= 2)) return ''; // tracking pixels
    const alt = (img.getAttribute('alt') || '').replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();
    return `![${alt}](${safeUrl(src)})`;
  }

  function list(listEl, ctx) {
    const ordered = listEl.nodeName.toUpperCase() === 'OL';
    let n = parseInt(listEl.getAttribute('start') || '1', 10);
    if (Number.isNaN(n)) n = 1;
    let out = '';

    for (const item of listEl.children) {
      const tag = item.nodeName.toUpperCase();
      if (tag !== 'LI') {
        // Invalid but common: <ul> directly inside <ul>.
        if (tag === 'UL' || tag === 'OL') {
          const nested = list(item, ctx).trim();
          if (nested) out += `${nested.split('\n').map((l) => (l ? `  ${l}` : '')).join('\n')}\n`;
        }
        continue;
      }
      if (shouldSkip(item, ctx)) continue;

      let prefix = '';
      const box = item.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]');
      if (box) prefix = box.checked || box.hasAttribute('checked') ? '[x] ' : '[ ] ';

      let content = children(item, ctx).replace(/^\s+|\s+$/g, '');
      const loose = item.querySelector(':scope > p') !== null;
      content = loose ? content.replace(/\n{3,}/g, '\n\n') : content.replace(/\n{2,}/g, '\n');
      if (!content && !prefix) continue;

      const marker = ordered ? `${n}. ` : '- ';
      n += 1;
      const pad = ' '.repeat(marker.length);
      const lines = `${prefix}${content}`.split('\n');
      out += `${marker}${lines[0]}\n`;
      for (const line of lines.slice(1)) out += line ? `${pad}${line}\n` : '\n';
      if (loose) out += '\n';
    }
    return out.trim() ? `\n\n${out.replace(/\s+$/, '')}\n\n` : '';
  }

  function blockquote(el, ctx) {
    const inner = cleanupWhitespace(children(el, ctx)).trim();
    if (!inner) return '';
    return `\n\n${inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')}\n\n`;
  }

  function table(tbl, ctx) {
    const rows = Array.from(tbl.rows || []).filter((r) => !shouldSkip(r, ctx));
    if (!rows.length) return '';
    const maxCols = Math.max(...rows.map((r) => r.cells.length));
    // Layout tables (one column) are treated as normal content.
    if (maxCols <= 1) return block(children(tbl, ctx));

    const cellText = (cell) => children(cell, { ...ctx, table: true })
      .replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
    const matrix = rows.map((r) => {
      const cells = Array.from(r.cells).map(cellText);
      while (cells.length < maxCols) cells.push('');
      return cells;
    });
    const header = matrix[0];
    const lines = [
      `| ${header.join(' | ')} |`,
      `| ${header.map(() => '---').join(' | ')} |`,
      ...matrix.slice(1).map((r) => `| ${r.join(' | ')} |`)
    ];
    return `\n\n${lines.join('\n')}\n\n`;
  }

  function cleanupWhitespace(md) {
    return md
      .replace(/[ \t]+\n\n/g, '\n\n')       // useless hard breaks before a blank line
      .replace(/([^ \n])[ \t]\n/g, '$1\n')   // single trailing spaces
      .replace(/\n[ \t]+\n/g, '\n\n')        // whitespace-only lines
      .replace(/\n{3,}/g, '\n\n');
  }

  function restoreCodeBlocks(md, codes) {
    return md.replace(new RegExp(`^(.*?)${CODE_TOKEN}(\\d+)\u0000`, 'gm'), (m, prefix, i) => {
      const cont = prefix.replace(/[^>\s]/g, ' ');
      return codes[Number(i)].split('\n')
        .map((line, idx) => (idx === 0 ? prefix + line : (line ? cont + line : cont.trimEnd())))
        .join('\n');
    });
  }

  function toMarkdown(root, mode) {
    const ctx = { mode, root, state: { codes: [] } };
    const raw = walk(root, ctx);
    const md = cleanupWhitespace(raw).trim();
    return restoreCodeBlocks(md, ctx.state.codes).trim();
  }

  /* ------------------------------------------------------------------ */
  /* Main content detection                                              */
  /* ------------------------------------------------------------------ */

  function findMainContent() {
    const MIN = 400;
    for (const sel of MAIN_SELECTORS) {
      let best = null;
      let bestLen = 0;
      document.querySelectorAll(sel).forEach((el) => {
        if (isHidden(el)) return;
        const len = textLen(el);
        if (len > bestLen) { best = el; bestLen = len; }
      });
      if (best && bestLen >= MIN && linkDensity(best) < 0.5) return best;
    }

    // Fallback: score parents of paragraphs (simplified Readability).
    const scores = new Map();
    document.querySelectorAll('p, pre, td, blockquote').forEach((p) => {
      const len = textLen(p);
      if (len < 25 || isHidden(p)) return;
      const score = 1 + (p.textContent.split(/[,،，]/).length - 1) + Math.min(len / 100, 3);
      const parent = p.parentElement;
      const grand = parent && parent.parentElement;
      if (parent) scores.set(parent, (scores.get(parent) || 0) + score);
      if (grand) scores.set(grand, (scores.get(grand) || 0) + score / 2);
    });
    let best = null;
    let bestScore = 0;
    scores.forEach((score, el) => {
      const adjusted = score * (1 - linkDensity(el));
      if (adjusted > bestScore) { best = el; bestScore = adjusted; }
    });
    return best || document.body;
  }

  function pageTitle(root) {
    const h1 = root && root !== document.body ? root.querySelector('h1') : null;
    const og = document.querySelector('meta[property="og:title"], meta[name="twitter:title"]');
    const candidates = [
      h1 && h1.textContent,
      og && og.getAttribute('content'),
      document.title,
      location.hostname
    ];
    const title = candidates.find((t) => t && t.replace(/[\s#¶§🔗]+/gu, ''));
    return (title || 'Untitled')
      .replace(/\s+/g, ' ')
      .replace(/[\s#¶§🔗]+$/u, '') // heading permalink symbols
      .trim() || 'Untitled';
  }

  /* ------------------------------------------------------------------ */
  /* Selection handling                                                  */
  /* ------------------------------------------------------------------ */

  function selectionFromInput() {
    const el = document.activeElement;
    if (!el || !('selectionStart' in el) || !/^(TEXTAREA|INPUT)$/.test(el.nodeName)) return '';
    try {
      const { selectionStart: s, selectionEnd: e, value } = el;
      return typeof s === 'number' && e > s ? value.slice(s, e) : '';
    } catch (_) {
      return '';
    }
  }

  function buildSelectionContainer(sel) {
    const container = document.createElement('div');
    for (let i = 0; i < sel.rangeCount; i += 1) {
      const range = sel.getRangeAt(i);
      if (range.collapsed) continue;
      const frag = range.cloneContents();
      const common = range.commonAncestorContainer;
      const anc = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
      let wrapper = null;

      const pre = anc && anc.closest('pre');
      const code = anc && anc.closest('code');
      const listEl = anc && anc.closest('ol, ul');
      const tableEl = anc && anc.closest('table');
      const first = frag.firstElementChild;

      if (pre) {
        wrapper = pre.cloneNode(false);
        const innerCode = pre.querySelector('code');
        if (innerCode) {
          const c = innerCode.cloneNode(false);
          c.appendChild(frag);
          wrapper.appendChild(c);
        } else wrapper.appendChild(frag);
      } else if (code) {
        wrapper = code.cloneNode(false);
        wrapper.appendChild(frag);
      } else if (listEl && first && first.nodeName === 'LI') {
        wrapper = listEl.cloneNode(false);
        wrapper.appendChild(frag);
      } else if (tableEl && first && /^(TR|TBODY|THEAD|TD|TH)$/.test(first.nodeName)) {
        wrapper = document.createElement('table');
        if (first.nodeName === 'TD' || first.nodeName === 'TH') {
          const tr = document.createElement('tr');
          tr.appendChild(frag);
          wrapper.appendChild(tr);
        } else wrapper.appendChild(frag);
      }

      if (container.childNodes.length) container.appendChild(document.createElement('hr'));
      container.appendChild(wrapper || frag);
    }
    return container;
  }

  /* ------------------------------------------------------------------ */
  /* Output helpers                                                      */
  /* ------------------------------------------------------------------ */

  function normalizeForCompare(s) {
    return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  function withHeader(md, title, url) {
    let body = md;
    const firstLine = body.split('\n', 1)[0];
    if (/^#\s/.test(firstLine) && normalizeForCompare(firstLine.slice(2)) === normalizeForCompare(title)) {
      body = body.slice(firstLine.length).replace(/^\n+/, '');
    }
    return `# ${title}\n\nSource: <${url}>\n\n---\n\n${body}`.trim();
  }

  function countWords(text) {
    const m = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
    return m ? m.length : 0;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      // Fallback for pages where the async clipboard API is unavailable.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (__) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  function showToast(message, ok) {
    const old = document.getElementById('__quickmark-toast');
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = '__quickmark-toast';
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:20px;bottom:20px;';
    const shadow = host.attachShadow({ mode: 'closed' });
    const color = ok ? '#16a34a' : '#dc2626';
    shadow.innerHTML = `
      <style>
        .t{font:500 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#fff;
           background:${color};padding:10px 14px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.2);
           display:flex;gap:8px;align-items:center;max-width:320px;
           opacity:0;transform:translateY(8px);transition:opacity .2s ease,transform .2s ease}
        .t.show{opacity:1;transform:translateY(0)}
        .icon{font-weight:700}
      </style>
      <div class="t" role="status"><span class="icon">${ok ? '✓' : '!'}</span><span class="m"></span></div>`;
    shadow.querySelector('.m').textContent = message;
    (document.body || document.documentElement).appendChild(host);
    const box = shadow.querySelector('.t');
    requestAnimationFrame(() => box.classList.add('show'));
    setTimeout(() => {
      box.classList.remove('show');
      setTimeout(() => host.remove(), 250);
    }, 2400);
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  async function run(options = {}) {
    const {
      mode = 'article',
      includeHeader = true,
      copyInPage = false,
      toast = false,
      fallbackText = ''
    } = options;

    const url = location.href;
    let markdown = '';
    let title = document.title || location.hostname;

    try {
      if (mode === 'selection') {
        const inputText = selectionFromInput();
        const sel = window.getSelection();
        if (inputText) {
          markdown = inputText.trim();
        } else if (sel && !sel.isCollapsed && sel.rangeCount) {
          markdown = toMarkdown(buildSelectionContainer(sel), 'selection');
          if (!markdown) markdown = sel.toString().trim();
        } else if (fallbackText) {
          markdown = fallbackText.trim();
        }
        if (!markdown) {
          if (toast) showToast('Select some text first.', false);
          return { ok: false, error: 'NO_SELECTION' };
        }
        title = pageTitle(null);
      } else {
        const root = findMainContent();
        title = pageTitle(root);
        markdown = toMarkdown(root, 'article');
        if (!markdown) {
          if (toast) showToast('No readable content found.', false);
          return { ok: false, error: 'NO_CONTENT' };
        }
      }

      if (includeHeader) markdown = withHeader(markdown, title, url);

      const result = {
        ok: true,
        markdown,
        chars: markdown.length,
        words: countWords(markdown),
        title,
        url
      };

      if (copyInPage) {
        const copied = await copyText(markdown);
        if (toast) {
          showToast(copied ? `Copied to clipboard! · ${result.words} words` : 'Could not access the clipboard.', copied);
        }
        if (!copied) return { ok: false, error: 'CLIPBOARD' };
      }
      return result;
    } catch (err) {
      if (toast) showToast('Something went wrong while converting.', false);
      return { ok: false, error: 'EXCEPTION', message: String(err && err.message ? err.message : err) };
    }
  }

  function hasSelection() {
    if (selectionFromInput()) return true;
    const sel = window.getSelection();
    return !!(sel && !sel.isCollapsed && sel.toString().trim());
  }

  window.__quickmark = { run, hasSelection, toMarkdown };
})();
