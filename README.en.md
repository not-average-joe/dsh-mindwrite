# Mindwrite · 导图写作

[简体中文（主页）](README.md) | **English** · [Quick Install](#quick-install) · [Privacy & Limitations](#privacy--known-limitations)

[![Release](https://img.shields.io/github/v/release/not-average-joe/dsh-mindwrite?style=flat-square&label=release)](https://github.com/not-average-joe/dsh-mindwrite/releases/latest)
![DSH >=0.2.2-rc.3 <0.3.0](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.3%20%3C0.3.0-2f6f4f?style=flat-square)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

Write long-form documents in **DeepSeek Harness (DSH)**: theses and papers, research reports, project proposals, and work summaries. Organize chapters in a mind map or outline, review AI edits inline in full text, and export clean Word, PDF, or Markdown files.

<sub>Independent community plugin compatible with DeepSeek Harness (DSH). Not affiliated with, authorized, or endorsed by DeepSeek.</sub>

![Inline full-text review with redlines and the 1/2 review bar](docs/screenshots/review-placeholder.png)

## Quick Install

- **Host compatibility**: DSH `>=0.2.2-rc.3 <0.3.0` (verified on Linux Web `0.2.2-rc.3`; Windows x64 Desktop is a compatibility target).
- **Runtime**: DSH Desktop bundles its own runtime; Web/CLI requires Node.js `>=24.9.0`. Word import/export dependencies are bundled.

> [!IMPORTANT]
> Mindwrite is distributed through **npm (`dsh-mindwrite`)** and this repository's [GitHub Releases](https://github.com/not-average-joe/dsh-mindwrite/releases).

1. In DSH, open **Plugins → Add Plugin** and enter `dsh-mindwrite` into **Package name or URL** (or run `dsh plugin --profile web add dsh-mindwrite` via CLI). You can also paste the prebuilt GitHub Release `.tgz` URL:

```text
https://github.com/not-average-joe/dsh-mindwrite/releases/download/v0.8.14/dsh-mindwrite-0.8.14.tgz
```

2. Click **Install**, enable the plugin, and **reload** when prompted.
3. Open a session linked to a workspace folder, then launch **Mindwrite** from the **right sidebar**, session header toggle, empty-session entry, file-tree context menu, document preview bar, composer document bar, or `/mindwrite` command. Set session permission to **workspace writes** before saving or exporting.

> When installing by URL, paste the link ending in `.tgz`, not the repository URL. The repository contains source only, so DSH would attempt to build it on install and may fail.

<details>
<summary>Offline install (if DSH cannot reach GitHub)</summary>

1. Download [`dsh-mindwrite-0.8.14.tgz`](https://github.com/not-average-joe/dsh-mindwrite/releases/tag/v0.8.14) in your browser and **do not extract it**.
2. In **Plugins → Add Plugin**, paste the **full absolute path** to the `.tgz` file (for example `D:\Downloads\dsh-mindwrite-0.8.14.tgz`) and remove any surrounding quotation marks.
3. Click **Install**, enable the plugin, and reload.

</details>

## Key Features

- **Start & structure**: New or empty drafts open a unified start page with four options—let AI draft an outline, write Chapter 1 yourself, paste an outline, or drag and drop Word / Markdown files to import—plus quick close/reopen from the top bar or move to `.mindwrite/trash/` (leaving source Word/Markdown untouched). Imports default to **Original Import**, keeping original headings and numbering styles editable, continuing the same style for new sections, flagging gaps with one-click renumbering, and allowing a one-way switch to **Smart Structure** (numbered-heading recognition, title keyword detection, and an import report; switch types from the top bar). Mind-map cards use right-angle connectors, brand-blue tiered numbering badges (shared with the outline), chapter summaries, double-click editing, nearest-slot drag snapping, and `Ctrl+V` pasting with undo. Expand or collapse map and outline to a chosen level (drafts over 80 nodes open with top-level chapters expanded; collapsed branches show pending and selected counts; full text always displays the complete document), right-click multi-selected nodes for batch actions, and delete directly with undo.
- **Unified selection & AI workflow**: At any width, left-drag empty space in the mind map to **marquee-select** cards, and hold `Space` + drag or right-drag to pan (touch and pen drag to pan; use **Select by chapter** to multi-select). Across map, outline, and full text, clicking replaces the selection (including a single paragraph in full text), `Ctrl` (`⌘` on macOS) toggles, and `Shift` selects a range; clicking empty space, dragging an empty box, or panning keeps the selection, and only `Esc` or **Clear** resets it. Whatever you select is processed directly: within the selection, AI can rewrite text or split, merge, move, and delete nodes with a creation animation—all structural changes enter pending review as a group. AI read scope adapts automatically (full text for regular drafts; outline and neighboring chapters for very long drafts), while writes stay inside the selection. Side by side, six writing actions (shown for all document types) sit above the DSH input box and send immediately on click along with any instructions you typed, alongside read-only Q&A. In fullscreen, a unified bottom AI panel handles scoping, prompting (presets start immediately on click), generation (with timer and **Cancel**), review, and summary.
- **Inline review in full text**: Edits appear directly in place in full text, with verification prompts when citations, numbers, or units change and **Final preview** for clean reading. Dedicated AI writing guidance supports papers and research reports. Accept, edit inline and accept, or discard item by item, click **Accept all (N)** across batches, or use `…` for chapter actions and discard-all—all with one-step undo after adoption—or continue revising a pending suggestion. Double-click any heading or paragraph in full text to edit it in place and press Enter to save. Exports contain only accepted text.
- **Six document types, checks & export**: Supports thesis outlines, reports, plans, speeches/articles, notices, and policies across four numbering schemes. Preview numbering and layout before switching, check empty sections, numbering, and references, and export from five cards: Word (`.docx`), PDF (via host conversion matching the Word layout), Markdown, a three-column comparison table, or plain-text copy. Original-import Word drafts default to write-back save-as-new Word (clean or native tracked changes, listing any sections that fall back to plugin layout).

See the [v0.8.14 release notes](https://github.com/not-average-joe/dsh-mindwrite/releases/tag/v0.8.14) and [CHANGELOG.md](https://github.com/not-average-joe/dsh-mindwrite/blob/main/CHANGELOG.md) for full details.

Two interface styles—Typography First and Soft Cards—with light and dark themes:

| Mind Map & Bottom AI Panel | Outline View |
| --- | --- |
| ![Mind map with two selected sections, bottom AI panel, input box, and six writing actions](docs/screenshots/selection-placeholder.png) | ![Outline view expanding chapters and paragraphs](docs/screenshots/outline-placeholder.png) |

For the complete step-by-step workflow, numbering reference, and backup recovery instructions, see the [Chinese guide (中文主页)](README.md).

## Privacy & Known Limitations

> [!NOTE]
> **Privacy & model scope**: Mindwrite has **no telemetry** and does not report data anywhere. DSH sends all AI requests. AI read scope adapts automatically: the configured model may read the full text for regular drafts, or the outline, neighboring chapters, and specified reference context for very long drafts; editable scope remains strictly limited to your selection.

- **Concurrent saves**: On DSH `0.2.2-rc.3`, a brief window remains between the final version check and file replacement. An external editor saving the same file during that window can be overwritten, and even a successful read-back may not warn. Avoid saving the same document from two editors simultaneously.
- **Word import & write-back**: Saving back an original-import Word file preserves most formatting, images, footnotes, comments, sections, and untouched tables. Edited table text or complex structural changes fall back to plugin layout and are listed item by item in the export result. Word files uploaded manually via browser require re-selecting the source file on write-back. Keep your original Word file; Windows Word and WPS pagination, font substitution, and revision balloons are still being verified on physical devices.
- **Long-document performance**: Expanding all nodes in very long drafts (roughly 250+ nodes) can still cause lag when switching views or expanding the outline; drafts open with top-level chapters expanded first.
- **Windows display & interaction**: Display scaling, Chinese IME candidate windows, and small icons such as the More button on Windows are still being verified on physical devices.
- **Local backups**: Uncommitted drafts recover on reopen, and verified backups are written to `.mindwrite/backups/` before the first overwrite or adoption. When moving a draft, keep its filename and copy `.mindwrite/` alongside it. Recovery details are in [CHANGELOG.md](https://github.com/not-average-joe/dsh-mindwrite/blob/main/CHANGELOG.md).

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

Automated tests are run locally by the maintainer and are not included in the public repository. For testing the generated `.tgz` in an isolated DSH profile, see [CONTRIBUTING.md](https://github.com/not-average-joe/dsh-mindwrite/blob/main/CONTRIBUTING.md).

</details>

## Changelog & License

- Release history and backup recovery procedures: [CHANGELOG.md](https://github.com/not-average-joe/dsh-mindwrite/blob/main/CHANGELOG.md) · [GitHub Releases](https://github.com/not-average-joe/dsh-mindwrite/releases)
- Licensed under [MIT](LICENSE). Bundled dependency notices: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
