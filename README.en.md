# Mindwrite · 导图写作

[简体中文（主页）](README.md) | **English** · [Quick Install](#quick-install) · [Privacy & Limitations](#privacy--known-limitations)

[![Release](https://img.shields.io/github/v/release/oOMickey/dsh-mindwrite?style=flat-square&label=release)](https://github.com/oOMickey/dsh-mindwrite/releases/latest)
![DSH >=0.2.2-rc.3 <0.3.0](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.3%20%3C0.3.0-2f6f4f?style=flat-square)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

Write long-form documents in **DeepSeek Harness (DSH)**: theses and papers, research reports, project proposals, and work summaries. Organize chapters in a mind map or outline, review AI edits inline in full text, and export clean Word or Markdown files.

<sub>Independent community plugin compatible with DeepSeek Harness (DSH). Not affiliated with, authorized, or endorsed by DeepSeek.</sub>

![Inline full-text review with redlines and the 1/2 review bar](docs/screenshots/review-placeholder.png)

## Quick Install

- **Host compatibility**: DSH `>=0.2.2-rc.3 <0.3.0` (verified on Linux Web `0.2.2-rc.3`; Windows x64 Desktop is a compatibility target).
- **Runtime**: DSH Desktop bundles its own runtime; Web/CLI requires Node.js `>=24.9.0`. Word import/export dependencies are bundled.

> [!IMPORTANT]
> Mindwrite is distributed **only** through this repository's [GitHub Releases](https://github.com/oOMickey/dsh-mindwrite/releases). **The npm package of the same name is not published by us.**

1. In DSH, open **Plugins → Add Plugin** and paste this `.tgz` URL into **Package name or URL**:

```text
https://github.com/oOMickey/dsh-mindwrite/releases/download/v0.8.9/dsh-mindwrite-0.8.9.tgz
```

2. Click **Install**, enable the plugin, and **reload** when prompted.
3. Open a session linked to a workspace folder, launch **Mindwrite** in the **right sidebar**, and set session permission to **workspace writes** before saving or exporting.

> Paste the URL ending in `.tgz`, not the repository URL. The repository contains source only, so DSH would attempt to build it on install and may fail.

<details>
<summary>Offline install (if DSH cannot reach GitHub)</summary>

1. Download [`dsh-mindwrite-0.8.9.tgz`](https://github.com/oOMickey/dsh-mindwrite/releases/tag/v0.8.9) in your browser and **do not extract it**.
2. In **Plugins → Add Plugin**, paste the **full absolute path** to the `.tgz` file (for example `D:\Downloads\dsh-mindwrite-0.8.9.tgz`) and remove any surrounding quotation marks.
3. Click **Install**, enable the plugin, and reload.

</details>

## Key Features

- **Start & structure**: Empty drafts offer four starting options: let AI draft an outline, write Chapter 1 yourself, paste an outline, or import Word / Markdown (recognizing numbered headings and title document-type keywords with an import report; switch document types directly from the top bar). Mind-map cards show chapter summaries, double-click to edit, snap to the nearest slot when dragged, and support `Ctrl+V` pasting with undo. Expand or collapse the map and outline to a chosen level (collapsed branches show pending and selected counts; full text always displays the complete document), right-click multi-selected nodes for batch actions, and delete directly with undo.
- **Unified selection & AI workflow**: At any width, left-drag empty space in the mind map to **marquee-select** cards, and hold `Space` + drag or right-drag to pan (touch and pen drag to pan; use **Select by chapter** to multi-select). Across map, outline, and full text, clicking replaces the selection (including a single paragraph in full text), `Ctrl` (`⌘` on macOS) toggles, and `Shift` selects a range; clicking empty space, dragging an empty box, or panning keeps the selection, and only `Esc` or **Clear** resets it. Side by side, six writing actions (shown for all document types) sit above the DSH input box to append a prompt for you to send, alongside read-only Q&A. In fullscreen, a unified bottom AI panel handles scoping, prompting, generation (with timer and **Cancel**), review, and summary. Whole-document actions always require confirmation.
- **Inline review in full text**: Edits appear directly in place in full text, with verification prompts when citations, numbers, or units change and **Final preview** for clean reading. Dedicated AI writing guidance supports papers and research reports. Accept, edit inline and accept, or discard item by item—or accept/discard by chapter—with undo after adoption, or continue revising a pending suggestion. Exports contain only accepted text.
- **Six document types, checks & export**: Supports thesis outlines, reports, plans, speeches/articles, notices, and policies across four numbering schemes. Preview numbering and layout before switching, check empty sections, numbering, and references, and export Word (`.docx`), a three-column comparison table, or Markdown.

See the [v0.8.9 release notes](https://github.com/oOMickey/dsh-mindwrite/releases/tag/v0.8.9) and [CHANGELOG.md](https://github.com/oOMickey/dsh-mindwrite/blob/main/CHANGELOG.md) for full details.

Two interface styles—Typography First and Soft Cards—with light and dark themes:

| Mind Map & Bottom AI Panel | Outline View |
| --- | --- |
| ![Mind map with two selected sections, bottom AI panel, input box, and six writing actions](docs/screenshots/selection-placeholder.png) | ![Outline view expanding chapters and paragraphs](docs/screenshots/outline-placeholder.png) |

For the complete step-by-step workflow, numbering reference, and backup recovery instructions, see the [Chinese guide (中文主页)](README.md).

## Privacy & Known Limitations

> [!NOTE]
> **Privacy & model scope**: Mindwrite has **no telemetry** and does not report data anywhere. DSH sends all AI requests. A selection limits which blocks may be modified, while the model configured in DSH may still receive the full map including body text.

- **Concurrent saves**: On DSH `0.2.2-rc.3`, a brief window remains between the final version check and file replacement. An external editor saving the same file during that window can be overwritten, and even a successful read-back may not warn. Avoid saving the same document from two editors simultaneously.
- **Word import & pagination**: Import treats the source as accepting all tracked changes. Simple tables convert to `Column: value` lines; raw XML for complex tables is stored in writing notes. Images, footnotes, comments, and complex table layouts are not restored—keep your original Word file. Exported pagination depends on local fonts; Windows font rendering and line breaks are still being verified on physical devices.
- **Windows display & interaction**: Display scaling, Chinese IME candidate windows, and small icons such as the More button on Windows are still being verified on physical devices.
- **Bottom panel at medium widths**: When the plugin area is about 800 px wide, the bottom AI panel partly covers the map's level and layout controls (bottom left) and zoom controls (bottom right). Widening the window avoids it.
- **Local backups**: Uncommitted drafts recover on reopen, and verified backups are written to `.mindwrite/backups/` before the first overwrite or adoption. When moving a draft, keep its filename and copy `.mindwrite/` alongside it. Recovery details are in [CHANGELOG.md](https://github.com/oOMickey/dsh-mindwrite/blob/main/CHANGELOG.md).

## Build from Source

<details>
<summary>Show source build commands (Node.js 24 & npm 11)</summary>

Checked with Node.js `24.22.1` and npm `11.19.1` at the repository root:

```sh
npm ci
npm run typecheck
npm run build
npm pack
```

Automated tests are run locally by the maintainer and are not included in the public repository. For testing the generated `.tgz` in an isolated DSH profile, see [CONTRIBUTING.md](https://github.com/oOMickey/dsh-mindwrite/blob/main/CONTRIBUTING.md).

</details>

## Changelog & License

- Release history and backup recovery procedures: [CHANGELOG.md](https://github.com/oOMickey/dsh-mindwrite/blob/main/CHANGELOG.md) · [GitHub Releases](https://github.com/oOMickey/dsh-mindwrite/releases)
- Licensed under [MIT](LICENSE). Bundled dependency notices: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
