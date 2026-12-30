# Markdown preview

A live, GitHub-accurate rendering of your Markdown, with light editing built in.

## Live preview and scroll sync

The preview updates as you type, with editor and preview scroll kept in sync.

## Auto-open

The preview opens automatically in the file's own tab by default (`markcopy.autoPreview`). See [Auto-preview](getting-started.md#auto-preview) for the details.

## GitHub-accurate styling

Styling is GitHub-accurate, for output that pastes cleanly into docs and email.

## Footnotes

`[^note]` references render as numbered links to their definitions, with return links back to the prose. A definition with no reference stays in place as plain text rather than disappearing. Toggle with `markcopy.footnotes` (on by default, turn it off for documents that use literal `[^...]` text).

A long line in a fenced code block wraps to the preview's width rather than scrolling the block sideways, so the whole line is in view. Only the display changes: the line breaks in the source, and what **Copy Code** puts on the clipboard, stay as they are. Turn it off with `markcopy.wrapCode` or **Preferences → Wrap code lines** in the right-click menu.

## Light and dark themes

![The MarkCopy preview and copy menu in a dark VS Code theme](../media/context-menu-dark.png)

The preview follows your VS Code theme, with a polished GitHub-light or GitHub-dark palette, and copied rich text is always light-safe, so it stays readable when pasted into a white document even from a dark preview.

An optional **green-on-black** terminal palette is available too (`markcopy.theme: green`, or **Green on black** under **Preferences > Theme**):

![The green-on-black terminal theme rendering code, a table, and a blockquote](../media/terminal-green.png)

## Mermaid diagrams

Mermaid diagrams (flowchart, sequence, class, state, gantt, pie, and more) follow the light/dark theme, and syntax-highlighted code works out of the box. Configure Mermaid via `markcopy.mermaid`; diagrams keep the classic layout and look unless you set `"layout": "elk"` or `"look": "neo"`.

## Math rendering with KaTeX

Inline `$...$` and display `$$...$$` Markdown math render as equations. Right-click one to copy it as a PNG or restore its original LaTeX source; copying as Markdown also restores the LaTeX rather than the rendered markup. Toggle with `markcopy.math` (on by default, turn it off for docs that use literal dollar signs).

![KaTeX equations and a Mermaid diagram rendered in the dark MarkCopy preview](../media/rendering-dark.png)

## Local images

Local images render in the preview. Relative and absolute paths (`![](media/x.png)`, `![](./diagram.png)`) resolve to the right file, and a name with a space or an accent works when the path is written in angle brackets, as in `![](<my photo.png>)`, or percent-encoded. HTML images such as `<img src="docs/logo.png" width="200">` work too. An image that gives both a width and a height keeps its shape when a narrow pane shrinks it.

Remote images are blocked by default. When a preview reports blocked images, its settings link opens MarkCopy settings. Enable `markcopy.allowRemoteImages` in your user settings to allow HTTPS images in previews and PDF exports. Plain HTTP images are always blocked.

A display equation too long for the pane wraps onto further lines after an `=`, `+`, or similar operator, keeping its display size. One with nowhere to break (a single wide fraction, say), or one using `\tag` or an `align`-style environment, which only KaTeX's display mode supports, scrolls sideways inside its own box instead.

## Edit mode

Flip the lock/pencil pill in the top-right corner of a Markdown preview to edit the raw Markdown of a block in place: click a paragraph, heading, list, table, or quote, edit it in a box with light syntax dimming, and press Ctrl/Cmd+Enter or click away to write it back to the file (Escape cancels). It also works from the keyboard: Tab to a block, then Enter or F2 to edit it. It is an ordinary undoable editor change and the file is not saved for you.

![Edit mode in the MarkCopy preview: one paragraph open in the block editor, with the ** markers around bold text dimmed](../media/edit-mode.png)

![The same edit mode in a dark VS Code theme](../media/edit-mode-dark.png)

## Hidden characters

Some files carry text that no editor or preview draws: Unicode tag characters and variation selectors that spell out words, zero-width characters, bidirectional controls and Hangul fillers. They are used to hide instructions in READMEs and agent rules files, and every copy carries them to wherever you paste, an AI chat included.

When a Markdown or CSV file holds any, a notice appears above the preview, for example "This file has 3 runs of invisible characters (412 characters). 1 spells out hidden text. Copies include them." Open **Show the runs** to see each one with its line and column, what it is made of, and the text it spells when it decodes. Click a line and column to put the editor's cursor there. **Copy without hidden characters** puts the file's text on the clipboard with those characters removed, as plain text. **Dismiss** hides the notice until the set of hidden characters changes.

Ordinary uses are not flagged: emoji sequences, a byte order mark at the start of the file, joiners inside or at the edge of Persian, Arabic and Indic words, the Mongolian vowel separator, single direction marks in right-to-left text, one zero-width space between Thai, Lao, Khmer or Myanmar words, a single invisible math operator between two visible characters (a mixed fraction, the invisible times in `mc²`, the function application in `sin(x)`, a product such as `a` times `b` times `c`; a combining mark on the left is skipped back to its base), while a row of invisible characters, an operator at the start or end of a line or next to a space is flagged (the trade-off: one operator between two letters, as in `say` times `hello`, is not flagged, since it carries at most 2 bits), a Thai word break next to bold or italic markers, and the Hangul fillers that keep a Korean consonant, vowel or trailing consonant letter on its own. Each character is judged on its own, by the visible text around it, so an emoji beside a direction mark keeps both and a clean copy never shows a new warning when you paste it and copy again. Turn the notice off with `markcopy.hiddenText.warn`.

## Auto-scroll

Auto-scroll glides the page for you, hands-free. Press the auto-scroll button in the pill at the top right (after the lock and pencil; it stays lit while on), or right-click the page and choose **Start Auto-scroll**. A puck appears in the bottom-right corner with a large round **Play**/**Pause** button and **-** and **+**, and works exactly as in the [PDF preview](documents.md): **+** is faster downward, **-** faster upward and, past the slowest speed, turns around; hold either to keep stepping; right-click the puck for Small, Medium, Large or Extra large. **Space** pauses and resumes, the **Up** and **Down** arrow keys and **+** / **-** change the speed, and **Escape** stops. Scrolling by hand is carried on from, and it stops by itself at the end or the top, announcing it to screen readers. Editing the file while it runs does not stop it: the page is held still while the preview redraws, then it carries on from wherever the page is, and it waits while a block editor is open. For about 0.2 seconds after a redraw it does not stop at an apparent end or top, because the page can be briefly shorter. While it is playing, scrolling that document's source does not move the preview (the preview leads); paused, the source leads again, and scroll sync for other documents is unaffected. Space leaves a focused button, link or disclosure summary to do its own job. Auto-scroll waits (for up to about 2 seconds) while an image near the end is still loading rather than reporting the end too early, and Escape on the puck returns focus to the toolbar button. The speed and size are remembered per preview while it stays open (hide and show the tab), not shared with the PDF preview or kept after the tab is closed.

## Comments

Select some text, right-click and choose **Add Comment**. A panel opens beside the page (below it when the pane is narrow) with a note field already focused: type, then press Enter to save or Escape to cancel. The commented text is marked in yellow with a dotted underline, so it never looks like a selection, and the comment you are on is stronger, with a solid underline. Click a comment in the panel to scroll to its text, or click coloured text to select its comment. The selected comment has a **Done** checkbox, **Edit** (change the text in place: Enter saves, Escape cancels) and **Delete**; **Restore** brings back the last deleted one. **Show Comments** and **Hide Comments** in the right-click menu open and close the panel, and **Copy as Markdown** in it writes and copies the list.

A comment is kept in a file beside the document, `notes.md.review.yaml` for `notes.md`, in the same OK Studio review format that video, image and audio notes use (`media: text`), so [okstudio-video-kit](https://github.com/owenpkent/okstudio-video-kit) and other tools can read it. It holds the text you selected as the page shows it (not the Markdown source), a little text on each side, and the source lines. MarkCopy also writes `notes.md.review.md` beside it after every change. A document with a comments file opens with the panel showing.

Comments are found again by their text, so they follow the words when you edit the document. If the words are gone, the comment moves to **Text not found** at the end of the panel and keeps its data. Only the selection menu item is offered inside the rendered document: not on viewer chrome, in a text field or when a block is being edited. Comments need a saved file, so an untitled document or one on a read-only file system has none. Highlighting needs a VS Code whose webview supports the CSS Custom Highlight API; without it the panel still works but the page is not coloured.

## Search Google for a selection

Select some text and right-click for **Search Google for "…"**, which opens the search in your browser.

[Back to the user guide](README.md)
