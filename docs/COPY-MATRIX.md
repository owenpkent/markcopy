# Copy Matrix

Every action the preview's right-click menu can offer, the clipboard flavor it writes, and where it pastes cleanly. The menu is adaptive: only the rows relevant to what you clicked appear, plus the always-available document actions. (The STL viewer has a short menu of its own; see [3D models](#3d-models-stl-3mf-glb-step-stp-obj-gcode-gco). The video player has its own short menu; see [Video](#video-mov--mp4--m4v). The LaTeX preview offers exactly the PDF preview's menu, since it renders through that same viewer; see [A page in the LaTeX preview](#a-page-in-the-latex-preview).)

The top level is short: it names whatever you clicked ("Copy Email Address", "Copy Link", "Copy Selection", "Copy Code", "Copy Table", "Copy Diagram", "Copy Equation", or "Copy Block") and copies it in its most useful format. Every other format for that element lives one level down, in the **Copy as** submenu. Precedence when more than one element could apply is Link > Selection > Code > a grid cell whose own text is a recognized email address or URL > Table > Diagram > Equation > Block. An ordinary grid cell, with no recognized address of its own, remains behind "Copy Table" and is reachable under **Copy as** > **Cell Text**. Thus a selection inside a table still gets "Copy Selection" at the top, not "Copy Table", and a link takes the top from both: right-clicking one names a single element, where a selection names a range that may not have been aimed at anything.

## When you right-click a...

### Link or email address

Top level:

| Action             | Clipboard flavor                     | Pastes well into                        |
| ------------------ | ------------------------------------ | --------------------------------------- |
| Copy Email Address | `text/plain` (the bare address)      | A To: field, a contact record, a form   |
| Copy Link          | `text/plain` (the target as written) | A browser bar, a chat, another document |

Copy as:

| Format       | Clipboard flavor                | Pastes well into                                    |
| ------------ | ------------------------------- | --------------------------------------------------- |
| Link Address | `text/plain` (`mailto:...`)     | An `href`, another Markdown link                    |
| Link Text    | `text/plain` (the words shown)  | Anywhere the label rather than the target is wanted |
| Markdown     | `text/plain` (`[text](target)`) | Any editor, chat, another `.md` file                |

One row or the other, by what the link points at: a `mailto:` gets **Copy Email Address**, which strips the `mailto:` and any `?subject=` the link carries, and everything else gets **Copy Link**. **Link Address** appears only for a `mailto:`, where the address and the href are different strings; **Link Text** only when the link's words differ from its target, which they do not for an address the renderer autolinked out of the prose.

A link's target is copied as the document wrote it, not as the webview resolved it, so a relative link comes out as `./notes.md` rather than as a `vscode-webview://` URL that means nothing outside the window.

### Text selection (any highlighted text)

Top level:

| Action         | Clipboard flavor           | Pastes well into                         |
| -------------- | -------------------------- | ---------------------------------------- |
| Copy Selection | `text/html` + `text/plain` | Word, Outlook, Gmail, Google Docs, Slack |

Copy as:

| Format   | Clipboard flavor               | Pastes well into                     |
| -------- | ------------------------------ | ------------------------------------ |
| Markdown | `text/plain` (Markdown source) | Any editor, chat, another `.md` file |

A selection also adds a **Search Google for "..."** row (the first 30 characters of the selection are shown), which opens the search in your browser and writes nothing to the clipboard.

This takes over from "Copy Table" / "Copy Block" below whenever there's an active selection. If the selection sits inside a table, the **Copy as** submenu splits into headed sections, one for the selection, one for the table it's in and, when the clicked cell has text, one for the cell (for example `SELECTION > Markdown`, `TABLE > Rich Text, Markdown, CSV, TSV, PNG` and `CELL > Cell Text`), so every format for both contexts stays reachable.

### Code block

| Action    | Clipboard flavor          | Pastes well into       |
| --------- | ------------------------- | ---------------------- |
| Copy Code | `text/plain` (no styling) | Any editor or terminal |

The plain-text code is copied verbatim, without the syntax-highlight markup, so it drops straight into an editor. Code has only the one format, so there's no **Copy as** submenu for it.

### Table

Top level:

| Action     | Clipboard flavor           | Pastes well into           |
| ---------- | -------------------------- | -------------------------- |
| Copy Table | `text/html` + `text/plain` | Word, Google Docs, Outlook |

Copy as:

| Format   | Clipboard flavor                         | Pastes well into                       |
| -------- | ---------------------------------------- | -------------------------------------- |
| Markdown | `text/plain` (GFM table)                 | Any editor, chat, another `.md` file   |
| CSV      | `text/plain` (comma-separated, RFC 4180) | Excel, Google Sheets, any CSV importer |
| TSV      | `text/plain` (tab-separated)             | Excel, Google Sheets (as real cells)   |
| PNG      | `image/png`                              | Slides, chat, anywhere an image works  |

This applies to the CSV/TSV/`.tab` grid too: a previewed `.csv`, `.tsv`, or `.tab` renders as a real table, so it offers exactly the same actions. Its row-number gutter is viewer chrome (marked `data-mc-ignore`) and is left out of every format, rich text and PNG included, so what you copy is the data in the file. Grid cell text is copied verbatim, so leading and trailing spaces inside a field survive; a Markdown table's cell whitespace is incidental to rendering and is still trimmed.

A single cell is reachable too. **Copy as** carries a `CELL` section holding **Cell Text**, the clicked cell's own text; and when that text contains an email address or a URL, the menu leads with **Copy Email Address** / **Copy Link** for it instead of **Copy Table**. Nothing linkifies a grid, so an address in a `.csv` or a spreadsheet is plain characters with no link to right-click, and this is the only route to it that isn't a careful drag across part of a cell. An ordinary cell leaves **Copy Table** at the top where it has always been.

An editable CSV or TSV grid also has **Insert** and **Delete** submenus for rows and columns, which copy nothing. A grid you have resized gets one more non-copy row, **Reset Column Widths**, which restores the automatic column sizing.

While a CSV cell is open for editing, the copy rows are replaced by ones that act on the text being typed: **Copy Selection** (when part of the value is selected), **Copy Cell** (the whole value, dropped when the selection already is the whole value), **Paste**, and **Select All**, with **Cut** above them when something is selected. An empty editor offers only **Paste**.

Over any other text field (a note, a comment, the Markdown block editor, a zoom or page number box), the menu is **Cut**, **Copy**, **Paste** and **Select All**, as plain text.

### Mermaid diagram

Top level:

| Action       | Clipboard flavor | Pastes well into   |
| ------------ | ---------------- | ------------------ |
| Copy Diagram | `image/png`      | Slides, docs, chat |

Copy as:

| Format | Clipboard flavor          | Pastes well into             |
| ------ | ------------------------- | ---------------------------- |
| SVG    | `text/plain` (SVG markup) | A file, vector editors, HTML |

### Equation (KaTeX)

Top level:

| Action        | Clipboard flavor | Pastes well into   |
| ------------- | ---------------- | ------------------ |
| Copy Equation | `image/png`      | Slides, docs, chat |

Copy as:

| Format | Clipboard flavor                | Pastes well into                               |
| ------ | ------------------------------- | ---------------------------------------------- |
| LaTeX  | `text/plain` (original `$...$`) | Any editor, chat, another `.md` or `.tex` file |

### Any other block (paragraph, heading, list, blockquote), with no text selected

Top level:

| Action     | Clipboard flavor           | Pastes well into                  |
| ---------- | -------------------------- | --------------------------------- |
| Copy Block | `text/html` + `text/plain` | Word, Outlook, Gmail, Google Docs |

Copy as:

| Format   | Clipboard flavor               | Pastes well into                     |
| -------- | ------------------------------ | ------------------------------------ |
| Markdown | `text/plain` (Markdown source) | Any editor, chat, another `.md` file |
| PNG      | `image/png`                    | Slides, chat, docs                   |

If text is selected, right-clicking gets you "Copy Selection" (and its **Copy as > Markdown**) instead (see above), not these.

### A page in the PDF preview

Opening a `.pdf` uses the MarkCopy PDF preview. Right-click a page for:

Top level:

| Action             | Clipboard flavor | Pastes well into                                    |
| ------------------ | ---------------- | --------------------------------------------------- |
| Copy Selection     | `text/plain`     | Any editor or document (only when text is selected) |
| Copy Page N as PNG | `image/png`      | Slides, chat, docs (only over a rendered page)      |

Copy as:

| Format      | Clipboard flavor         | Pastes well into       |
| ----------- | ------------------------ | ---------------------- |
| Page N Text | `text/plain`             | Any editor or document |
| All Text    | `text/plain` (all pages) | Any editor or document |

Each page has a real pdf.js text layer (transparent, selectable spans over the canvas), so **Copy Selection** copies whatever you highlight directly on the page; earlier builds had no selectable text on the canvas, so this action had nothing to select.

### A page in the LaTeX preview

Opening a `.tex`, `.ltx`, or `.latex` file compiles it to a PDF and shows that PDF in this exact same viewer, so every action and clipboard flavor above under [A page in the PDF preview](#a-page-in-the-pdf-preview) applies unchanged: **Copy Selection**, **Copy Page N as PNG**, **Copy as** for page or all text, and **Add Comment Here**. The one addition is **Recompile LaTeX**, which reruns the compile rather than copying anything, and is offered only here, never on a plain `.pdf`.

### Open in Default App

Every preview's menu has **Open in Default App** directly above the Reveal row. It copies nothing: it hands the file to the operating system's default application for its type, and the webview sends no path, so the host always opens its own document. This covers the Markdown, CSV, Excel, PowerPoint, Word, PDF, and LaTeX previews, the Blender file page, and the image, GIF, video, audio, and 3D viewers. The executable and package info previews are the exceptions: the default app for an executable is the executable, and for a package it is an installer (or, for a `.jar` or an AppImage, the file itself), so they have no such row. A document that is not a file on disk (untitled, remote, virtual) shows a status bar note instead, as Reveal does. In the LaTeX preview the row reads **Open PDF in Default App** and opens the compiled PDF, not the `.tex` source; it is greyed out until the first compile succeeds.

### Always available

| Action              | Output                     | Goes to                           |
| ------------------- | -------------------------- | --------------------------------- |
| Copy Whole Document | `text/html` + `text/plain` | Word, Outlook, Gmail, Google Docs |
| Save as PDF…        | A `.pdf` file              | Wherever you save it              |
| Save as Word…       | A `.docx` file             | Wherever you save it              |
| Save as PowerPoint… | A `.pptx` file             | Wherever you save it              |

Once the file is saved, a dialog offers to open it or show its folder. `markcopy.export.openAfter`, or **Preferences** > **After Export**, can open it straight away (default app or VS Code) or only save it instead.

All four are also available without the preview focused, via the Command Palette: **MarkCopy: Copy Whole Document as Rich Text**, **MarkCopy: Save as PDF**, **MarkCopy: Save as Word Document**, and **MarkCopy: Save as PowerPoint**. Save as PDF assembles a standalone page (with the preview's CSS, KaTeX fonts, and local images inlined) and has a headless Chrome, Edge, or Chromium render it to the file you chose, so equations, diagrams, and highlighted code all carry over and the text stays selectable. There is no print dialog and no header or footer on the pages. With no such browser installed it falls back to opening the page in your default browser to print by hand (Ctrl/Cmd+P, then **Save as PDF**).

**Save as Word writes a `.docx` in memory and needs nothing installed.** Where Save as PDF preserves the _look_ of the page, this preserves its _structure_, which is the part assistive software reads: headings become the built-in Heading 1-6 styles (so they carry an outline level and fill the Navigation Pane), a table's header row is marked as one, lists are real Word numbering, and images retain their supplied alt text (MarkCopy cannot invent alt text an image never had). Mermaid diagrams and equations are rasterized with their source as the alt text, so neither is silent. The export reports how many images had no alt text, since that is the one defect that quietly costs a document its audibility. See [Save as Word](guide/export.md#save-as-word).

**Save as PowerPoint writes a `.pptx` in memory and needs nothing installed either.** Like Save as Word, it ships structure rather than a picture: headings become slide titles (a thematic break, `---`, also starts a new slide), lists are real bulleted paragraphs at their indent level, a table's header row is marked, images carry their alt text as the shape description, and links stay clickable. It differs from the docx export in one respect a page never has to worry about: a slide is a fixed canvas, not a flowing page, so content that overflows one is left overflowing rather than silently repaginated into a second slide, which would scramble a deliberate build. The export reports missing alt text the same way Save as Word does, plus images it could not embed and slides that likely ran past the bottom edge. See [Save as PowerPoint](guide/export.md#save-as-powerpoint).

### Comments panel (Markdown)

**Copy as Markdown** in the comments panel puts every comment on the clipboard as `text/plain`, written by the host, and saves the same text as `<name>.review.md` beside the document.

### Hidden characters notice (Markdown and CSV)

When the file holds invisible Unicode characters that nothing legitimate explains (tag characters, variation selectors, zero-width and bidirectional controls, Hangul fillers), a notice sits above the preview. It is outside the rendered content, so no copy action below includes it.

| Action                         | Output                                                                  | Goes to                                              |
| ------------------------------ | ----------------------------------------------------------------------- | ---------------------------------------------------- |
| Copy without hidden characters | `text/plain`: the document's source text, with those characters removed | Any plain-text target: a chat, an editor, a terminal |

- It copies the **source** (Markdown or CSV text as it is in the editor right now), not the rendered preview, and it is plain text only. It is written by the host with `vscode.env.clipboard.writeText`.
- Only the characters the notice flags are removed. Ordinary emoji sequences, a byte order mark at the start, joiners in Persian, Arabic and Indic text, and direction marks in right-to-left prose stay.
- Every other copy action is unchanged and still carries whatever invisible characters the file holds.

## Notes

- **Rich text always includes a plain-text fallback.** Every `text/html` write also sets `text/plain`, so a target that cannot take HTML still gets readable content.
- **Rich text is inline-styled.** Styles are baked into `style` attributes so formatting survives Gmail and Outlook, which discard `<style>` blocks and external CSS.
- **CSV and TSV both offered.** TSV pastes as individual cells in Excel and Google Sheets most reliably (nothing to confuse it, since cell text rarely contains tabs). CSV is there for importers and tools that expect commas; it follows RFC 4180, quoting any field that contains a comma, quote, or newline.
- **PNG copy needs clipboard image support.** It uses the async Clipboard API with a `ClipboardItem`. If the host blocks image writes you get a toast saying so, never a silent failure.
- **Selection vs block Markdown.** "Copy Selection > Markdown" converts exactly the selected HTML back to Markdown (Turndown), so partial paragraphs and multi-block selections come through faithfully, though delimiters may be normalized (for example `*` for emphasis). An empty table in the selection (`<table></table>`) is left out, and the rest of the selection still copies. "Copy Block > Markdown" instead returns the verbatim source of the whole block. A slide has no source, so there the slide is converted as it is on screen, and a slide with nothing on it says "Nothing to copy".
- **The newest copy wins, among the copies the page makes.** In the Markdown, CSV, spreadsheet, Word, PowerPoint and file information previews, a copy from the right-click menu or the keyboard that is still waiting (on a large picture, say) when a newer one of those starts gives way to it and says nothing, up to the moment its own clipboard write begins. A copy that fails says "Copy failed". Copies the host writes are outside this: **Copy without hidden characters** on the hidden-character notice and **Copy as Markdown** in the comments panel go to the clipboard directly, so an older copy that finishes after one of them can still replace it.
- **Everything else (Preferences, Theme, sync scroll, and so on) lives under the "Preferences" submenu**, not in this matrix; see the [user guide](guide/settings.md#settings-without-leaving-the-preview) and [Architecture](ARCHITECTURE.md#context-menu) for those.

## Spreadsheet sheets (.xlsx / .xlsm)

A sheet renders as the CSV grid's markup, so every row in the CSV grid section above applies to it unchanged: the same **Copy as** flavors, the same right-click targets, the same exclusion of the row-number gutter from what lands on the clipboard.

Three differences are worth stating explicitly.

- **The header row is chrome, not data.** A CSV grid's header is the file's own first row, so it copies. A sheet's header is the column letters A, B, C, which label the grid rather than being part of it, so the whole row is marked `data-mc-ignore` and drops out of every copy. What you copy is the cells, starting at the sheet's first row.
- **Cells copy as displayed, not as stored.** A date copies as `2023-03-15`, not as the serial `45000`, and a percentage as `15.3%`, not `0.153`. That is what the reader is looking at, and what a spreadsheet or document receiving the paste will interpret correctly.
- **Copy Whole Document, Save as PDF, Save as Word, and Save as PowerPoint cover the active sheet only.** All four serialize what is on screen, and the preview shows one sheet at a time. Switch tabs and repeat for another sheet.

**Copy as Markdown** deserves a note of its own, because a sheet needs reshaping that a Markdown table does not. A GFM table cannot be headerless, and a sheet is one once its column letters are stripped: Turndown's table rule sees no header, declines the table, and returns the raw HTML. So `prepareTableForMarkdown` (`src/webview/table.ts`) promotes the first body row to the header and pads it out to the widest row, which matters when row 1 is a merged title spanning the sheet.

There is no cell editing, so no equivalent of the CSV grid's writeback: the document behind a sheet is a binary workbook, and MarkCopy never writes to it.

## Slides in the PowerPoint preview (.pptx / .pptm)

A slide is a right-click block, so it offers exactly the same rows as [any other block](#any-other-block-paragraph-heading-list-blockquote-with-no-text-selected) above: **Copy Block** (`text/html` + `text/plain`) at the top level, and **Copy as** > **Markdown** and **PNG**. A deck has no Markdown source, so **Copy as** > **Markdown** converts the slide as it is on screen, speaker notes included and the slide number left out. A table on the slide is reshaped the same way as when it is copied by itself: merged cells expanded, pipes escaped, and each row kept on one line. If the pictures on the slide come to more than one copy can hold (256 million characters once written out, counting every use of each), it says so and copies nothing. A table on a slide offers the full [table](#table) menu instead of the plain-block one: **Copy Table** at the top level, and **Copy as** > **Markdown**, **CSV**, **TSV**, and **PNG**, exactly as a Markdown table does.

Three differences are worth stating explicitly, and they run the opposite way from the spreadsheet preview above:

- **The whole deck is one copy surface, not slide-by-slide.** Each slide is its own block and carries its own menu, but there is no tab strip to switch between: the deck renders as one scrollable column, so Copy Whole Document, Save as PDF, Save as Word, and Save as PowerPoint all take every rendered slide in one go. A spreadsheet's equivalents cover the active sheet only; a deck's cover the whole thing, because that is the point of previewing one at all.
- **Speaker notes come along.** With `markcopy.pptx.showNotes` on (the default), each slide's notes render as part of that slide's block, so copying a slide copies its notes with it.
- **Charts, SmartArt, OLE objects, and embedded media copy as their placeholder**, since that is what is actually on the slide: a labelled box naming what the object is, never a blank. There is no route to the chart or the video itself, since the preview never rendered one.

`markcopy.pptx.maxSlides` caps what there is to copy, the same way `markcopy.csv.maxRows` caps a grid: a deck past the cap has slides the preview never rendered, and Copy Whole Document and the three exports see only what rendered. There is no cell editing and no writeback, as with the spreadsheet preview: the document behind a deck is a binary presentation, and MarkCopy never writes to it (the export commands write a new file, never the one you opened).

## Word documents (.docx / .docm)

The document is one scrollable column of ordinary semantic HTML, and most rows of the Markdown preview apply. The exception is the plain [block](#any-other-block-paragraph-heading-list-blockquote-with-no-text-selected) menu: there is no **Copy Block**, so on a paragraph, heading, list or quote with nothing selected the menu starts at **Copy Whole Document**. A selection offers **Copy Selection** and **Copy as** > **Markdown** (produced from the HTML), a code block offers **Copy Code**, a table offers the full [table](#table) menu (CSV, TSV, PNG; a row that starts after skipped grid columns keeps its empty leading cells, so values stay in their columns), and a link offers **Copy Link**. **Search Google** appears on a selection, as everywhere.

Differences worth stating:

- **Copy Whole Document as Rich Text, Save as PDF, Save as Word, and Save as PowerPoint take the whole document.** There is no tab strip and nothing is paged. A document past the 50,000-paragraph cap has content the preview never rendered, and the copies see only what rendered.
- **What you copy is the final text.** Deleted tracked changes are not in the preview, so they are not on the clipboard. Footnote back arrows are chrome and are left out of every copy.
- **A chart copies as a table.** A chart is drawn as a table of its saved values, so **Copy Table** offers Rich Text, Markdown, CSV, TSV, and PNG, as for any other table.
- **Headers, footers, and comments are left out.** The page header and footer, comment markers, the Comments section, and the comment highlight are chrome: every copy and export drops them and keeps the commented text. A selection copied as Markdown drops them too, and so does **Copy Selection**: its plain-text flavor is rebuilt without them (keeping paragraph breaks and a tab between table cells) whenever the selection contains any. Text boxes are content and are copied.
- **Equations are math blocks.** A Word equation is converted to LaTeX and rendered like Markdown math, so the [Equation](#equation-katex) actions (**Copy Equation** as a PNG, **Copy as** > **LaTeX**) apply to it, and **Copy as** > **Markdown** writes `$...$` or `$$...$$`. Turning `markcopy.math` off shows the LaTeX as code instead. Save as Word from the preview writes the equation as an image.
- **Unsupported content copies as its placeholder.** An EMF or WMF picture, a linked picture, and one past the image budget are labelled boxes, not images.
- **Save as Word from a Word preview** offers a file name based on the source, so check the destination before saving over the original.
- There is no editing and no writeback: MarkCopy never writes to the document.

## Executable info (.exe, .dll, ...)

The page is ordinary semantic HTML in the shared shell, like the Word preview: headings and tables, so a selection offers **Copy Selection** and **Copy as** > **Markdown**, a table (Version, File, Permissions and protections, Sections, Imports, Exports) offers the full [table](#table) menu (**Copy Table** as rich text, **Copy as** > Markdown, CSV, TSV, PNG), and **Search Google** appears on a selection, as everywhere. It covers `.exe`, `.dll`, `.sys`, `.ocx`, `.scr`, `.cpl` and `.efi`.

Differences worth stating:

- **The page has to be read first.** Until **Read this file** is pressed (or **MarkCopy: Read This File** is run, or `markcopy.fileInfo.confirm` is off), the page is only the file's name and size and the button, and there is nothing to copy but those.
- **Copy Whole Document as Rich Text, Save as PDF, Save as Word, and Save as PowerPoint take the whole page.** What you copy is what rendered: a table the reader capped (the first 100 export names, for one) is copied as shown.
- **The SHA-256 and every other value are text.** Select a cell and **Copy Selection**, or copy the File table as CSV or TSV.
- **The icon is a picture like any other.** It is the one image on the page, sent the way a Word document's pictures are, so it is part of a whole-document copy and of the exports.
- **There is no Open in Default App row.** The default app for an executable is the file itself, so the row is removed from this preview's menu and the host ignores the message. **Reveal in file manager** is still there.
- **Strings from the file are cleaned before they are shown**, so control and bidirectional-override characters are not in any copy.
- There is no editing and no writeback: MarkCopy never writes to the file, and never runs it.

## Package info (.deb, .rpm, .msi, .dmg, .pkg, .apk, .jar, ...)

The page is ordinary semantic HTML in the shared shell, like the executable page: headings and tables, so a selection offers **Copy Selection** and **Copy as** > **Markdown**, any table on it (dependencies, files, partitions, components, requirements, permissions, sections, contents, and the File table) offers the full [table](#table) menu (**Copy Table** as rich text, **Copy as** > Markdown, CSV, TSV, PNG), and **Search Google** appears on a selection, as everywhere. It covers `.deb`, `.udeb`, `.rpm`, `.msi`, `.dmg`, `.pkg`, `.apk`, `.jar`, `.war`, `.ear`, `.vsix`, `.whl`, `.nupkg`, `.snupkg`, `.so`, `.dylib`, `.elf`, `.ko`, `*.so.*`, `.AppImage`, `.7z`, `.rar`, `.gpg`, `.pgp`, `.age`, `.kdbx`, `.p12` and `.pfx`. `.pem`, `.key` and `.asc` files get the same page through **Reopen Editor With**, and a LUKS volume through **MarkCopy: Open as Package Info**. Which tables appear depends on the format.

Differences worth stating:

- **The page has to be read first.** Until **Read this file** is pressed (or **MarkCopy: Read This File** is run, or `markcopy.fileInfo.confirm` is off), the page is only the file's name and size and the button, and there is nothing to copy but those.
- **Copy Whole Document as Rich Text, Save as PDF, Save as Word, and Save as PowerPoint take the whole page.** What you copy is what rendered: a list the reader capped (a file list, say) is copied as shown, with its "first N of M" line.
- **The SHA-256 and every other value are text.** Select a cell and **Copy Selection**, or copy the File table as CSV or TSV.
- **There is no Open in Default App row.** The default app for a package is an installer, and for a `.jar` or an AppImage it is the file itself, so the row is removed from this preview's menu and the host ignores the message. **Reveal in file manager** is still there.
- **Strings from the file are cleaned before they are shown**, so control and bidirectional-override characters are not in any copy.
- **Scripts are not on the page, so they are not in a copy.** The page says only that they exist.
- There is no editing and no writeback: MarkCopy never writes to the file, and never installs or runs it.

## Blender file info (.blend)

The page is ordinary semantic HTML in the shared shell, like the executable page: headings and tables, so a selection offers **Copy Selection** and **Copy as** > **Markdown**, a table (File, Scenes, Contents, Meshes, Linked libraries, File paths) offers the full [table](#table) menu (**Copy Table** as rich text, **Copy as** > Markdown, CSV, TSV, PNG), and **Search Google** appears on a selection, as everywhere. It covers `.blend` files.

Differences worth stating:

- **The page has to be read first.** Until **Read this file** is pressed (or **MarkCopy: Read This File** is run, or `markcopy.fileInfo.confirm` is off), the page is only the file's name and size and the button, and there is nothing to copy but those.
- **Copy Whole Document as Rich Text, Save as PDF, Save as Word, and Save as PowerPoint take the whole page.** What you copy is what rendered: a list the reader capped (the first 200 names of a type, say) is copied as shown, with its "and N more" line.
- **The SHA-256 and every other value are text.** Select a cell and **Copy Selection**, or copy the File table as CSV or TSV.
- **The thumbnail is a picture like any other.** It is the one image on the page, sent the way the executable's icon is, so it is part of a whole-document copy and of the exports.
- **Open in Default App is offered, unlike the executable and package pages.** It opens the file in Blender. **Reveal in file manager** is there too.
- There is no editing and no writeback: MarkCopy never writes to the file, and never starts Blender to read it.
- **View in 3D is not a copy action.** The button (shown when a Blender is installed and the workspace is trusted) has Blender export a GLB, kept in a temporary folder until you remove it with **MarkCopy: Delete Exported 3D Models from Blender Files**, and opens it in the 3D preview, which has its own menu (see [3D models](#3d-models-stl-3mf-glb-step-stp-obj-gcode-gco)); nothing is placed on the clipboard by the button.

## 3D models (.stl, .3mf, .glb, .step, .stp, .obj, .gcode, .gco)

The 3D viewer (which opens `.stl`, `.3mf`, `.glb`, `.step`, `.stp`, `.obj`, `.gcode` and `.gco`) has one thing worth putting on a clipboard: the model as you are looking at it. The rest is the file's name, path and measurements, plus camera presets.

| Action                             | Clipboard flavor | Pastes cleanly into                                                                                                                                                                            |
| ---------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Copy View as PNG**               | `image/png`      | Word, Outlook, Gmail, Google Docs, Slack, image editors                                                                                                                                        |
| **Save View as PNG…**              | (writes a file)  | Anywhere, via a save dialog                                                                                                                                                                    |
| **Copy as > File Name**            | `text/plain`     | Anywhere                                                                                                                                                                                       |
| **Copy as > Full Path**            | `text/plain`     | A terminal, a script, another editor                                                                                                                                                           |
| **Copy as > Dimensions**           | `text/plain`     | Anywhere (the file's own `X × Y × Z`, two decimals, as the overlay; 3MF and STEP add the unit, e.g. `mm`; a GLB and an OBJ have none; a GLB is shown turned Z-up, an OBJ Y-up unless switched) |
| **Copy as > Triangle Count**       | `text/plain`     | Anywhere (a plain integer, no thousands separators)                                                                                                                                            |
| **Copy parts list**                | `text/plain`     | Anywhere that takes Markdown tables (GitHub, Notion, Obsidian, a Markdown preview); `                                                                                                          | Part | Assembly | Qty | Triangles | `, one row per distinct part |
| **Copy Section as PNG**            | `image/png`      | Word, Outlook, Gmail, Google Docs, Slack, image editors (only while a section is open)                                                                                                         |
| **Copy as > Section Measurements** | `text/plain`     | Anywhere (only while a section is open; layout below)                                                                                                                                          |
| **Copy as > Print Summary**        | `text/plain`     | Anywhere (a sliced `.gcode.3mf` or a plain G-code file only; replaces Dimensions and Triangle Count)                                                                                           |

Notes:

- **The view is the canvas as it is on screen**, at the canvas's pixel size, with the viewport background (so the theme shows). The grid and wireframe appear if they are on. **Save View as PNG…** proposes `part.png` for `part.stl` or `part.3mf`.
- **Copy Section as PNG** is the flat section drawing on the viewport background, not the 3D view. It is at the top of the menu while the section is open.
- **Section Measurements** is laid out like a slicing script's output: a header line `part.stl, Z = 12.00` (`Z = 12.00 mm` for a 3MF or STEP file), then `Y = 0.00: -8.85 -6.35 6.35 8.85 (spans 2.50 | 12.70 | 2.50)` and the same for the vertical line. It measures where the crosshair is, or through the middle of the model when nothing is pointed at. With a comparison running, each model gets its own report.
- **Print Summary** is the overlay's lines for a sliced print or a G-code file (`Sliced print` or `G-code`, time, weight and filament (sliced prints only), layer and move counts, extents, grid and bed) with the file name.
- **Copy parts list** writes a Markdown table of the model's parts with the columns `| Part | Assembly | Qty | Triangles |`. Assembly is the path of assemblies above the part joined by `/` (empty at the top level). Parts with the same name, path and triangle count are one row with their quantity, and Triangles is one part's. Names are written as literal text: ASCII Markdown punctuation is backslash-escaped, `<`, `>` and `&` become HTML entities (the preview renders HTML), and newlines are folded to spaces, so `<M6>` or `**Retainer**` renders as typed and a name cannot break the table. Rows are keyed on the assembly path as a list, so an assembly named `Machine / Arm` is not merged with Machine > Arm. It is in the viewer's own clipboard path (the same `copy` event as File Name), so it sends nothing to the host and needs no entry in the host's message allow-list. It is offered for every model, listing every part whether or not it is hidden, and not for a sliced print.
- **Both view actions and Dimensions and Triangle Count are greyed out until a model has loaded.** File Name and Full Path work even when the file was refused.
- **View** holds Fit View, the camera presets (Front, Back, Left, Right, Top, Bottom, Isometric), Wireframe, Section and Grid checkboxes that mirror the toolbar buttons, Print Bed, and Up Axis (STL, STEP and OBJ only). **Parts**, at the top level beside View, opens and closes the parts panel, and is absent for a one-part model. **Compare with** lists nearby models to overlay. **Preferences > Theme** writes `markcopy.theme`. **Open in Default App** and **Reveal in File Explorer** (Finder on macOS) act on the file.
- **A right-drag pans and does not open the menu.** Only a right click that stays within a few pixels does. The menu key and Shift+F10 open it too.

**Copy Whole Document as Rich Text**, **Save as PDF**, **Save as Word**, and **Save as PowerPoint** do not apply: all four serialize a rendered HTML document, and the 3D viewer renders into a WebGL canvas instead of one.

## Video (.mov / .mp4 / .m4v)

The video player's menu is short, because there are only two things in a video worth putting on a clipboard: the frame you are looking at, and, when a `<stem>.review.yaml` file sits beside it, the review notes.

| Action                             | Clipboard flavor                  | Pastes cleanly into                                     |
| ---------------------------------- | --------------------------------- | ------------------------------------------------------- |
| **Copy Frame as PNG**              | `image/png`                       | Word, Outlook, Gmail, Google Docs, Slack, image editors |
| **Save Frame as PNG…**             | (writes a file)                   | Anywhere, via a save dialog                             |
| **Copy as Markdown** (notes panel) | `text/plain` (also writes a file) | A chat, an issue, an editor, an agent in the folder     |
| **Copy as > File Name**            | `text/plain`                      | Anywhere                                                |
| **Copy as > Full Path**            | `text/plain`                      | A terminal, a script, another editor                    |

Notes:

- **The frame is copied at the video's own resolution**, not the size it happens to be displayed at. A 4K clip in a narrow pane still yields a 3840x2160 PNG.
- **The saved file carries the timecode**, as `clip-1m23.400s.png` beside the video, milliseconds included so two grabs a few frames apart do not overwrite each other. Colons cannot appear in a Windows filename, so this is not the timecode the player displays.
- **Copy as Markdown is plain text only**, written by the host with `vscode.env.clipboard.writeText` rather than from the page, so there is no rich flavor and no image support to depend on. It also saves the same text as `<stem>.review.md` beside the video without a dialog (a temporary file, then a rename), then shows "Copied 3 notes, saved clip.review.md". The same file is also rewritten after every note edit in the panel (add, delete, restore), so it always matches the notes file. It is a button on the notes panel, not a right-click menu entry, and is disabled while there is no notes file, so it never creates a file for a video without notes. A notes file that is invalid or another version is refused with an error and nothing is written. The format is the okstudio-video-kit's `export_markdown`, the one Marker desktop writes: a `# Review notes: clip.mp4` heading, a status line, then a heading per note with its timecode (`## n1  00:00:01:00 to 00:00:03:00  note`) and its text.
- **Nudge with `,` and `.`** to land on the frame you want before grabbing it: roughly a frame at 30fps, or exactly one frame at the video's real rate in review mode.
- **PNG copy needs clipboard image support**, exactly as it does elsewhere in this matrix, and it additionally needs the frame to be readable back off the canvas. If the host serves the file without CORS headers the player still plays it, and the frame actions say they are unavailable rather than failing silently.

**Copy Whole Document as Rich Text**, **Save as PDF**, **Save as Word**, and **Save as PowerPoint** do not apply here either: there is no HTML document to serialize, only a `<video>` element.

## Audio (.mp3 / .wav / .ogg / .oga / .opus / .flac / .m4a / .aac)

The audio player's right-click menu has a **Copy** submenu with three actions; **Copy details** is also a button in the details panel. The notes panel's copy is there only once Audio Notes are on.

| Action           | Clipboard flavor                    | Pastes cleanly into                |
| ---------------- | ----------------------------------- | ---------------------------------- |
| Copy details     | `text/plain` (Markdown bullet list) | Chat, an issue, a notes file, docs |
| Copy > File Name | `text/plain`                        | Anywhere                           |
| Copy > Full Path | `text/plain`                        | A terminal, a file dialog, chat    |

Copy details writes `## file name`, then `- **Label:** value` lines for the details rows, then `### Tags` and the tag lines only when the file has tags and **Show Tags** is on (it is off by default, so the tags are left out until it is turned on). A multi-line tag value is joined onto one line. It is copied from the page (`navigator.clipboard`), not the host.

| Action                             | Clipboard flavor                  | Pastes cleanly into                                 |
| ---------------------------------- | --------------------------------- | --------------------------------------------------- |
| **Copy as Markdown** (notes panel) | `text/plain` (also writes a file) | A chat, an issue, an editor, an agent in the folder |

Notes:

- **Copy as Markdown is plain text only**, written by the host like the video's and the image's. It saves the same text as `<name>.review.md` beside the file (`song.mp3.review.md`) without a dialog, shows "Copied 3 notes, saved song.mp3.review.md", and the file is rewritten after every note edit. It is disabled while there is no `<name>.review.yaml`. A notes file that is invalid, another version, or a video's or an image's is refused with an error and nothing is written.
- **The format is the okstudio-video-kit's `export_markdown` for audio:** a `# Review notes: song.mp3` heading, an `audio, status none` line, then a heading per note with its wall-clock time and kind (`## n1  00:01:12.500 to 00:01:15.000  note`, milliseconds rounded half up) and its text.

## GIF (.gif)

Like the video player, the GIF viewer's menu has one thing worth putting on a clipboard: the frame you are looking at.

| Action                  | Clipboard flavor | Pastes cleanly into                                     |
| ----------------------- | ---------------- | ------------------------------------------------------- |
| **Copy Frame as PNG**   | `image/png`      | Word, Outlook, Gmail, Google Docs, Slack, image editors |
| **Save Frame as PNG…**  | (writes a file)  | Anywhere, via a save dialog                             |
| **Copy as > File Name** | `text/plain`     | Anywhere                                                |
| **Copy as > Full Path** | `text/plain`     | A terminal, a script, another editor                    |

Notes:

- **The frame is copied at the GIF's own size**, not the size it is displayed at. The decoder returns fully composited frames, so a frame that only updates part of the picture still copies whole.
- **The saved file carries the frame number**, as `anim-frame-012.png` beside the GIF, the same number the status line shows (`frame 12 / 40`).
- **Step with `,` and `.`** to land on the frame you want before copying it. Stepping pauses playback.
- **Both frame actions need `ImageDecoder`.** Where it is missing the GIF is shown in a plain image element and the two rows are greyed out under a "Frames unavailable in this viewer" label. PNG copy additionally needs clipboard image support, as elsewhere in this matrix.

**Copy Whole Document as Rich Text**, **Save as PDF**, **Save as Word**, and **Save as PowerPoint** do not apply: there is no HTML document to serialize, only a canvas.

## Images (.png, .jpg, .webp, .bmp, .ico, .avif, .svg)

The image viewer's menu is about getting the picture, or a reference to it, somewhere else.

| Action                             | Clipboard flavor                  | Pastes cleanly into                                     |
| ---------------------------------- | --------------------------------- | ------------------------------------------------------- |
| **Copy Image as PNG**              | `image/png`                       | Word, Outlook, Gmail, Google Docs, Slack, image editors |
| **Save as PNG…**                   | (writes a file)                   | Anywhere, via a save dialog                             |
| **Copy as > File Name**            | `text/plain`                      | Anywhere                                                |
| **Copy as > Full Path**            | `text/plain`                      | A terminal, a script, another editor                    |
| **Copy as > Markdown Image**       | `text/plain`                      | A Markdown file in the same workspace                   |
| **Copy as > HTML Image**           | `text/plain`                      | An HTML file, an HTML email source                      |
| **Copy as > Data URI**             | `text/plain`                      | CSS, HTML, or Markdown that must carry the picture      |
| **Copy SVG Source** (SVG only)     | `text/plain`                      | A text editor, a code file, an issue                    |
| **Copy as Markdown** (notes panel) | `text/plain` (also writes a file) | A chat, an issue, an editor, an agent in the folder     |

Notes:

- **Copy as Markdown is plain text only**, written by the host like the video's, and only in Image Notes (a button on the notes panel, not a right-click row, disabled while there is no `<name>.review.yaml`). It saves the same text as `<name>.review.md` beside the image (`photo.png.review.md`) without a dialog, shows "Copied 3 notes, saved photo.png.review.md", and the file is rewritten after every note edit. A notes file that is invalid, another version or a video's is refused with an error and nothing is written. The format is the okstudio-video-kit's `export_markdown` for an image: a `# Review notes: photo.png` heading, an `image, status none` line, then a heading per note with where it is (`## n1  area 10%, 21%, 30% x 40%  note`, `pin 42% from left, 30% from top`, or `whole image`) and its text.
- **The picture is copied at its own size**, not the size it is zoomed to, from any source format: the viewer draws it onto a canvas and exports a PNG. For a raster the size is the decoded one, so an EXIF-rotated JPEG copies as portrait, matching how it is shown; the header size is used only before the picture has loaded.
- **An SVG has no pixel size**, so **Copy as > SVG Scale** sets one: 1x, 2x (the default), or 4x of its size. That size is the browser-resolved one when the root has a `width` or `height` (any CSS length), else the `viewBox`, else the decoded size. An SVG with `<foreignObject>` still exports, because it is loaded from a `data:` URL rather than a Blob URL. The choice lasts for the session and a side is capped at 16384 px. **Copy SVG Source** is unaffected by it: it is the file's text, uninterpreted, in the encoding the file uses (UTF-8, or UTF-16 LE or BE) and decoded to plain text.
- **Markdown Image** is `![name](path)`, where `name` is the file name without its extension and `path` is relative to the workspace folder containing the file, with forward slashes and spaces and reserved characters (including `&`) percent-encoded. Outside a workspace the path is the bare file name. **HTML Image** is `<img src alt width height>` with the same path and the picture's dimensions when known (the decoded size once loaded); it omits `width` and `height` when the file failed to decode.
- **Data URI** is `data:<type>;base64,...` using the type detected from the file's bytes, not its extension. Above 4 MiB the row is greyed out under a "Too large for a data URI" label.
- **The saved file** is `<name>.png`, beside the original, chosen in a save dialog.
- **A file that fails to decode** (the header is recognised but the browser cannot draw it) shows "Could not decode <name>"; **Copy Image as PNG** and **Save as PNG…** are greyed out and the SVG Scale rows are hidden. The text copies still work.
- **A host error** (the file was deleted, cannot be read, or is above 64 MiB) drops the picture, so the menu offers only **File Name**, **Full Path**, **Open in Default App**, and **Reveal**. The same four remain for bytes that are "Not a recognised image".
- **Copy Image as PNG** needs clipboard image support, as elsewhere in this matrix.

**Copy Whole Document as Rich Text**, **Save as PDF**, **Save as Word**, and **Save as PowerPoint** do not apply: there is no HTML document to serialize, only a picture.
