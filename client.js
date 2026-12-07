/**
 * Client half of the code-quote bundle.
 *
 * Select text in a right-Sidebar document preview, right-click, and pick
 * "引用到对话": the selection is inserted into the composer as a blockquote
 * whose first line is a Markdown link carrying the file's absolute path and
 * line range. A UserText rule turns that blockquote into a card showing
 * `file.js L12-L20`; clicking the card opens the file at that line.
 *
 * Three registrations: a hidden probe in the preview header (pane → file),
 * a hidden capture in the composer (session → input actions), and the
 * document-level context-menu bridge that opens the shared menu on a preview
 * selection.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-code-quote',
  factory(require) {
    const React = require('react')
    const { createElement: h, useEffect, useRef } = React

    /** This package's copy namespace. */
    const NS = 'codeQuote'

    /** Simplified Chinese dictionary and key-set source of truth. */
    const zh = {
      'quote.add': '引用到对话',
      'quote.addRange': '引用到对话 · {range}',
      'quote.open': '打开到选区',
      'quote.trimmed': '（已截断）',
      'quote.unavailable': '请先在预览中选择要引用的内容',
    }

    /** English dictionary, checked against the Chinese key set. */
    const en = {
      'quote.add': 'Add to conversation',
      'quote.addRange': 'Add to conversation · {range}',
      'quote.open': 'Open at selection',
      'quote.trimmed': ' (truncated)',
      'quote.unavailable': 'Select content in the preview first',
    }

    // ----- Shared state: the previewed file per pane, the composer per session, the pending selection -----

    /** Pane element → the file it shows. */
    const panes = new Map()
    /** Session → its composer input actions. */
    const inputs = new Map()
    /** The preview selection the next menu opening acts on, or null. */
    let pending = null

    /** The largest selection carried into one quote, in characters. */
    const MAX_CHARS = 12000

    /** The nearest block element that groups one line or paragraph of rendered text. */
    const BLOCK_SELECTOR = 'div,li,p,pre,tr,h1,h2,h3,h4,h5,h6,td,th,section,article'

    /** The code renderer's line-number gutter, matched loosely because CSS module names are hashed. */
    const GUTTER_SELECTOR = '[class*="lineNumber" i],[class*="linenumber" i],[class*="lineNo" i],[class*="gutter" i]'

    /** Fence languages for the common source suffixes. */
    const LANGUAGES = {
      js: 'js', jsx: 'jsx', ts: 'ts', tsx: 'tsx', mjs: 'js', cjs: 'js',
      json: 'json', css: 'css', less: 'less', scss: 'scss', html: 'html', htm: 'html',
      md: 'md', markdown: 'md', py: 'python', go: 'go', rs: 'rust', java: 'java',
      c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', sh: 'sh', bash: 'sh', yml: 'yaml', yaml: 'yaml',
      xml: 'xml', svg: 'xml', sql: 'sql', vue: 'vue', toml: 'toml', ini: 'ini',
    }

    // ----- Address grammar, copied from @deepseek-ai/dsh-util-workspace-path -----

    const encodeSegment = (segment) => encodeURIComponent(segment).replace(/%3A/gi, ':')
    const encodePath = (path) => path.split('/').map(encodeSegment).join('/')

    /** The address of a file read through one Session. */
    const sessionFileAddress = (sessionId, path) => {
      const normalized = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      return `dsh-resource://file/session/${encodeSegment(sessionId)}/${encodePath(normalized)}`
    }

    // ----- Selection geometry -----

    /**
     * The 1-based line a point in the rendered text sits on, counted from the
     * renderer body's first character; the code renderer keeps every line in
     * one text run with real newlines, so counting them is exact there.
     * @param root - the renderer body.
     * @param node - the point's container.
     * @param offset - the point's offset in that container.
     * @returns the 1-based line.
     */
    function lineAt(root, node, offset) {
      const before = document.createRange()
      try {
        before.setStart(root, 0)
        before.setEnd(node, offset)
      } catch (error) {
        return 1
      }
      const text = before.toString()
      let line = 1
      for (let index = 0; index < text.length; index += 1) {
        if (text.charCodeAt(index) === 10) line += 1
      }
      return line
    }

    /**
     * The 1-based line range a selection covers.
     * @param content - the preview content element.
     * @param range - the selection's range.
     * @returns the start and end line.
     */
    function lineRangeOf(content, range) {
      const root = content.firstElementChild ?? content
      const start = lineAt(root, range.startContainer, range.startOffset)
      const end = lineAt(root, range.endContainer, range.endOffset)
      return start <= end ? { from: start, to: end } : { from: end, to: start }
    }

    /** The basename of an absolute path. */
    const basename = (path) => path.replace(/[/\\]+$/, '').split(/[/\\]/).pop() ?? path

    /** The fence language for a path. */
    const languageOf = (path) => {
      const dot = path.lastIndexOf('.')
      const suffix = dot < 0 ? '' : path.slice(dot + 1).toLowerCase()
      return LANGUAGES[suffix] ?? ''
    }

    /** A fence long enough to survive backtick runs inside the selection. */
    function fenceFor(text) {
      const runs = text.match(/`{3,}/g) ?? []
      const longest = runs.reduce((max, run) => Math.max(max, run.length), 2)
      return '`'.repeat(longest + 1)
    }

    /** Human line range: `第12行` for one line, `第12-20行` for several. */
    const rangeLabel = (from, to) => (from === to ? `第${String(from)}行` : `第${String(from)}-${String(to)}行`)

    /**
     * The quote text inserted into the composer: a link line and a fenced code
     * block. `insertQuote` turns each line into a Markdown blockquote line.
     * @param selection - the captured preview selection.
     * @returns the raw text to quote.
     */
    function quoteText(selection) {
      const name = basename(selection.absolutePath)
      const range = rangeLabel(selection.from, selection.to)
      const trimmed = selection.text.length > MAX_CHARS
        ? `${selection.text.slice(0, MAX_CHARS)}…`
        : selection.text
      const fence = fenceFor(trimmed)
      const lang = languageOf(selection.absolutePath)
      return `[${name} ${range}](<${selection.absolutePath}>)\n${fence}${lang}\n${trimmed}\n${fence}`
    }

    // ----- The UserText rule and its card -----

    /** The marker namespace of this rule's user-text nodes. */
    const RULE_ID = 'code-quote'

    /** A blockquote span in a user message, one per quoted region. */
    const BLOCKQUOTE = /^ {0,3}>[^\r\n]*(?:\r?\n {0,3}>[^\r\n]*)*/gmu

    /** The link line that opens one quoted region: `> [a.js 第12-20行](</abs/a.js>)`. */
    const HEAD_LINE = /^ {0,3}> \[(.+?) (第\d+(?:-\d+)?行)\]\(<(.+?)>\)\s*$/u

    /** Strip one blockquote marker from each line. */
    const unquote = (text) => text.replace(/\r\n?/gu, '\n').replace(/^ {0,3}>[ \t]?/gmu, '')

    /** Whether the file address is usable. */
    const isPath = (value) => value.startsWith('/') || /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')

    /**
     * Decode one quote span into the card's data.
     * @param span - the complete blockquote text.
     * @returns the data, or undefined when the first line is not this rule's header.
     */
    function decodeQuote(span) {
      const lines = unquote(span).split('\n')
      const head = HEAD_LINE.exec(`> ${lines[0].replace(/^ {1,3}/, '')}`)
      if (head === null) return undefined
      const [, name, range, path] = head
      if (!isPath(path)) return undefined
      const numbers = /^第(\d+)(?:-(\d+))?行$/u.exec(range)
      if (numbers === null) return undefined
      const from = Number(numbers[1])
      const to = numbers[2] === undefined ? from : Number(numbers[2])
      const rest = lines.slice(1).join('\n')
      const firstBreak = rest.indexOf('\n')
      const firstLine = firstBreak < 0 ? rest : rest.slice(0, firstBreak)
      const fence = /^(`{3,})[^\n]*$/u.exec(firstLine)
      let code = rest
      if (fence !== null) {
        const body = firstBreak < 0 ? '' : rest.slice(firstBreak + 1)
        const close = body.lastIndexOf(`\n${fence[1]}`)
        code = close < 0 ? body : body.slice(0, close)
      }
      return { title: `${name} ${range}`, path, from, to, text: code.replace(/\n$/, '') }
    }

    /** The rule that turns this plugin's quotes into cards. */
    const quoteRule = {
      id: RULE_ID,
      // Below the built-in blockquote rule, which otherwise claims the same span.
      order: -20,
      match(text, from) {
        for (const match of text.matchAll(BLOCKQUOTE)) {
          if (match.index < from) continue
          const data = decodeQuote(match[0])
          if (data === undefined) continue
          return { id: RULE_ID, start: match.index, end: match.index + match[0].length, data }
        }
        return undefined
      },
    }

    /** The file glyph on the card's header. */
    function FileGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', focusable: 'false', className: 'cqx-icon',
      }, h('path', {
        d: 'M3.25 2.5A1.25 1.25 0 0 1 4.5 1.25h4.6L12.75 4.9v8.6a1.25 1.25 0 0 1-1.25 1.25h-7A1.25 1.25 0 0 1 3.25 13.5v-11Z',
        fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linejoin': 'round',
      }), h('path', { d: 'M9 1.5v3.6h3.6', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linejoin': 'round' }))
    }

    /** Styles for the card. */
    const CSS = [
      '.cqx-card{display:flex;flex-direction:column;max-width:100%;margin:4px 0;overflow:hidden;background:var(--dsw-alias-bg-layer-1);border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md)}',
      '.cqx-head{display:flex;gap:6px;align-items:center;min-width:0;padding:5px 8px;color:inherit;font:inherit;font-size:12px;text-align:left;background:transparent;border:0;cursor:pointer}',
      '@media(hover:hover){.cqx-head:hover{background:var(--dsw-alias-interactive-bg-hover)}}',
      '.cqx-icon{flex:none;color:var(--dsw-alias-label-tertiary)}',
      '.cqx-title{flex:none;font-weight:500;color:var(--dsw-alias-label-primary)}',
      '.cqx-path{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary);font-size:11px}',
      '.cqx-code{display:block;margin:0;padding:6px 10px;max-height:160px;overflow:auto;white-space:pre;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);border-top:0.5px solid var(--dsw-alias-border-l1)}',
    ].join('\n')

    /**
     * One quoted region as a card: the file name and line range, then the code.
     * Clicking the header opens the file at the range's first line.
     * @param props - the user-text node and the Session it belongs to.
     * @returns the card.
     */
    function CodeQuoteView({ node, sessionId, t: translate }) {
      const data = node.data
      const t = typeof translate === 'function' ? translate : () => 'Open at selection'
      const open = () => {
        const sid = typeof sessionId === 'string' ? sessionId : inputs.keys().next().value
        if (typeof sid !== 'string') return
        openAt(sid, data)
      }
      return h('span', { className: 'cqx-card', onMouseDown: (event) => { event.stopPropagation() } },
        h('style', null, CSS),
        h('span', {
          className: 'cqx-head', role: 'button', tabIndex: 0,
          title: `${t('quote.open')}: ${data.path}`,
          'aria-label': `${t('quote.open')}: ${data.path}`,
          onClick: open,
          onKeyDown: (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            open()
          },
        },
          h(FileGlyph),
          h('span', { className: 'cqx-title' }, data.title),
          h('span', { className: 'cqx-path' }, data.path),
        ),
        data.text === '' ? null : h('span', { className: 'cqx-code' }, data.text),
      )
    }

    /** Open one quoted file at its range through whatever sidebar controller is in scope. */
    let openAt = () => {}

    // ----- The preview probes -----

    /**
     * A hidden probe in the preview header: records the pane's file so a
     * selection's context menu can act on it.
     * @returns nothing.
     */
    function PaneProbe({ sessionId, absolutePath }) {
      const ref = useRef(null)
      useEffect(() => {
        const element = ref.current
        const pane = element === null ? null : element.closest('[data-dockkit-pane], [data-dockkit-float]')
        if (pane === null || typeof absolutePath !== 'string') return undefined
        panes.set(pane, { sessionId, absolutePath })
        return () => { panes.delete(pane) }
      }, [sessionId, absolutePath])
      return h('span', { ref, hidden: true, 'data-code-quote-probe': '' })
    }

    /**
     * A hidden capture in the composer: keeps the session's input actions so
     * the context menu can quote into it.
     * @returns nothing.
     */
    function InputCapture({ sessionId, inputActions }) {
      useEffect(() => {
        if (typeof sessionId !== 'string' || inputActions === undefined) return undefined
        inputs.set(sessionId, inputActions)
        return () => {
          if (inputs.get(sessionId) === inputActions) inputs.delete(sessionId)
        }
      }, [sessionId, inputActions])
      return null
    }

    // ----- Selection capture -----

    /**
     * The current document selection when it lies inside a preview.
     * @returns the selected text, its file, and its line range; null otherwise.
     */
    function selectionInPreview() {
      const selection = window.getSelection()
      if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null
      const range = selection.getRangeAt(0)
      const node = range.commonAncestorContainer
      const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement
      if (element === null) return null
      const content = element.closest('[data-textpreview-content]')
      if (content === null) return null
      const text = selection.toString()
      if (text.trim() === '') return null
      const pane = content.closest('[data-dockkit-pane], [data-dockkit-float]')
      const info = pane === null ? undefined : panes.get(pane)
      if (info === undefined) return null
      const lines = lineRangeOf(content, range)
      return { ...info, text, from: lines.from, to: lines.to }
    }

    /** Quote one captured selection into its Session's composer. */
    function insertSelection(selection) {
      const actions = inputs.get(selection.sessionId)
      if (actions === undefined) return
      actions.insertQuote(quoteText(selection))
    }

    // ----- Registration -----

    /** Required browser services: the context menu, copy, the slot and conversation faces, and the sidebar controller. */
    return {
      inject: ['contextMenus', 'locale', 'shortcuts', 'sidebarRight', 'sessions', 'slots', 'uiConversation'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'code-quote: dictionaries')

        /** Open one quoted file at its first line, through the on-screen sidebar. */
        openAt = (sessionId, data) => {
          const address = sessionFileAddress(sessionId, data.path)
          try {
            ctx.sidebarRight.openResource(address, { params: { line: data.from } })
          } catch (error) {
            ctx.contextMenus.notify(`code-quote: 打开失败 ${String(error?.message ?? error)}`, false)
          }
        }

        // Clicking the quote in the composer opens its file at the range: the
        // composer's quote chip is otherwise inert, and its DOM text carries the
        // same header this plugin emitted.
        ctx.effect(() => {
          const onClick = (event) => {
            const target = event.target
            if (!(target instanceof Element)) return
            const quote = target.closest('[data-quote-preview]')
            if (quote === null) return
            if (target.closest('button') !== null) return
            const source = quote.querySelector('[data-quote-preview-text]') ?? quote
            const match = /\[(.+?) (第(\d+)(?:-(\d+))?行)\]\(<([^)]+?)>\)/u.exec(source.textContent ?? '')
            if (match === null) return
            const session = inputs.keys().next().value
            if (typeof session !== 'string') return
            event.preventDefault()
            event.stopPropagation()
            const from = Number(match[3])
            openAt(session, {
              title: `${match[1]} ${match[2]}`,
              path: match[5],
              from,
              to: match[4] === undefined ? from : Number(match[4]),
            })
          }
          document.addEventListener('click', onClick, true)
          return () => { document.removeEventListener('click', onClick, true) }
        }, 'code-quote: quote click')

        // Cmd/Ctrl+U quotes the current preview selection directly, without a menu.
        ctx.effect(() => ctx.shortcuts.register({
          id: 'code.quote',
          label: () => t('quote.add'),
          aliases: ['quote selection', 'add to conversation'],
          // Desktop only: the Web profile refuses primary-only letters.
          defaults: {
            'desktop:macos': { code: 'KeyU', modifiers: ['primary'] },
            'desktop:windows': { code: 'KeyU', modifiers: ['primary'] },
            'desktop:linux': { code: 'KeyU', modifiers: ['primary'] },
          },
          regions: ['page', 'editable'],
          modals: [],
          resolve: () => {
            const selection = selectionInPreview()
            if (selection === null) return { status: 'pass' }
            return { status: 'handled', run: () => { insertSelection(selection) } }
          },
        }), 'code-quote: shortcut')

        // The context-menu bridge: a selection inside a preview opens the shared
        // file menu, whose own contribution carries this plugin's item.
        ctx.effect(() => {
          const onContextMenu = (event) => {
            const target = event.target
            const selection = target instanceof Element && target.closest('[data-textpreview-content]') !== null
              ? selectionInPreview()
              : null
            if (selection === null) { pending = null; return }
            pending = selection
            event.preventDefault()
            event.stopPropagation()
            ctx.contextMenus.open({
              kind: 'file',
              value: { sessionId: selection.sessionId, path: selection.absolutePath, line: selection.from },
            }, { x: event.clientX, y: event.clientY })
          }
          document.addEventListener('contextmenu', onContextMenu, true)
          return () => { document.removeEventListener('contextmenu', onContextMenu, true) }
        }, 'code-quote: context-menu bridge')

        // The menu item for the pending preview selection.
        ctx.effect(() => ctx.contextMenus.register({
          id: 'code-quote.file', target: 'file', order: 250,
          resolve: () => {
            const selection = pending
            if (selection === null) return []
            const range = rangeLabel(selection.from, selection.to)
            return [{
              id: 'quoteSelection',
              icon: { key: 'code-quote.icon' },
              label: t('quote.addRange', { range }),
              separatorBefore: true,
              run: () => {
                insertSelection(selection)
                pending = null
              },
            }]
          },
        }), 'code-quote: file menu')
        ctx.effect(() => ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon', key: 'code-quote.icon',
        }, FileGlyph)), 'code-quote: menu icon')
        ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
          name: 'sidebar.right.tab.document.actions', id: 'code-quote',
        }, PaneProbe)), 'code-quote: pane probe')
        ctx.effect(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left', id: 'code-quote', order: 900,
        }, InputCapture)), 'code-quote: input capture')
        // A module reload can race the previous registration's disposal; a duplicate
        // means the still-live registration already serves this page.
        const duplicate = (error) => /already (registered|has an entry)/u.test(String(error?.message ?? error))
        ctx.effect(() => {
          try {
            return ctx.uiConversation.userText.register(quoteRule)
          } catch (error) {
            if (!duplicate(error)) ctx.contextMenus.notify(`code-quote rule: ${String(error?.message ?? error)}`, false)
            return undefined
          }
        }, 'code-quote: user-text rule')
        ctx.effect(() => ctx.slots.inject('conversation.user.text.node', () => {
          try {
            return ctx.slots.register({
              name: 'conversation.user.text.node', key: RULE_ID, priority: 100, locale: NS,
            }, CodeQuoteView)
          } catch (error) {
            if (!duplicate(error)) ctx.contextMenus.notify(`code-quote card: ${String(error?.message ?? error)}`, false)
            return () => {}
          }
        }), 'code-quote: card')
      },
    }
  },
})
