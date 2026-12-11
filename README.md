# QuickMark: Clean Webpage to Markdown

Copy any article, or just the text you selected, as **clean Markdown**, without ads, menus or clutter. One click, straight to your clipboard.

![QuickMark screenshot](docs/screenshot.png)

## Features

- **Copy Full Article as Markdown:** finds the main content of the page and removes navigation, headers, footers, sidebars, ads, share bars, comments and scripts.
- **Copy Selected Text as Markdown:** converts only what you highlighted, keeping lists, code blocks and tables intact.
- **Right-click menu:** select text, right-click, then choose **Copy selection as Markdown**.
- **Optional header:** adds the page title and source URL at the top (on by default).
- **Instant feedback:** confirmation message, word and character count, and a preview of the result.
- **Clean output:** headings, bold and italic text, links, images, nested lists, task lists, inline code, fenced code blocks with language detection, blockquotes and tables.
- **Light and dark mode.**

## Privacy

QuickMark runs **entirely in your browser**:

- It only reads a page when you click its icon or menu item.
- It sends no data anywhere and has no analytics.
- It loads no remote code.

## Permissions

| Permission | Why |
|---|---|
| `activeTab` | Read the current tab only after you click the extension. |
| `scripting` | Run the converter on that tab when you ask. |
| `contextMenus` | Add the right-click "Copy selection as Markdown" item. |
| `clipboardWrite` | Copy the Markdown to your clipboard. |

## Install from source

1. Download this repository (**Code → Download ZIP**) and unzip it.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder (the one with `manifest.json`).
5. Pin QuickMark from the puzzle-piece menu.

Chrome doesn't allow extensions on its own pages (`chrome://…`) or on the Chrome Web Store, so test on a normal website.

## Project structure

```
├── manifest.json    Manifest V3 configuration
├── background.js    Service worker: right-click menu
├── content.js       Main-content finder + HTML-to-Markdown converter (no dependencies)
├── popup.html       Popup layout
├── popup.css        Popup styles
├── popup.js         Popup logic
├── icons/           Extension icons (16, 32, 48, 128 px)
└── docs/            Screenshots
```

Built with plain JavaScript, HTML and CSS. No frameworks, build step or external libraries.

## License

[MIT](LICENSE) © 2026 Sekou Mohamed Mara
