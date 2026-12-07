# dsh-plugin-code-quote

DSH plugin (DeepSeek Harness) — **quote a selection from the file preview into
the conversation**, with a card that shows the file name and line range and
jumps back to that file.

## What it does

1. Open a file in the right Sidebar's preview.
2. Select some text or code with the mouse.
3. Right-click the selection → **引用到对话 / Add to conversation**, or press
   **⌘U / Ctrl+U** (desktop) with the selection still active.
4. The composer now holds a quote of the selection. **Clicking that quote in the
   composer** opens the file at the range's first line too.
5. Send it; in the conversation the quote renders as a card: **`file.js 第12-20行`**
   with the quoted code underneath.
6. Click the card's header (or the quoted text itself) to open the file in the
   right Sidebar at that line.

## How it works

- A hidden probe in the preview header records the pane's file path.
- Right-clicking a selection inside the preview opens the shared file context
  menu (which also offers the usual reveal/copy actions) with this plugin's
  item.
- The item calls the composer's `insertQuote(text)`, so the sent message is an
  ordinary Markdown blockquote — the model reads the text normally.
- A UserText rule turns the blockquote into the card and renders the click
  action; nothing is stored outside the message itself.

## Limits

- Line numbers come from the rendered blocks; they are exact for the code
  renderer's one-block-per-line layout and approximate for prose renderers.
- Only the rendered text is quotable (the preview pages content in).
- A selection longer than 12000 characters is truncated in the quote (the
  conversation still carries the truncated text).
- Right-click menus elsewhere are untouched.

## Install

```text
Plugins → Add plugin → https://github.com/yang726turbo/dsh-plugin-code-quote.git
```
