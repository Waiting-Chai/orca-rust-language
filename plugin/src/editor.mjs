import { navigation, reveal } from './navigation.mjs'
import { basicSetup } from 'codemirror'
import { EditorView, hoverTooltip, keymap } from '@codemirror/view'
import { Compartment, EditorState, Transaction } from '@codemirror/state'
import { indentUnit } from '@codemirror/language'
import { indentWithTab } from '@codemirror/commands'
import { autocompletion } from '@codemirror/autocomplete'
import { rust } from '@codemirror/lang-rust'
import { oneDark } from '@codemirror/theme-one-dark'
import { lintGutter, openLintPanel, setDiagnostics } from '@codemirror/lint'
import { diagnostic, sendSnapshot, lineHeight } from './editor-model.mjs'

const orca = window.orca
const el = id => document.getElementById(id)
const request = payload => orca.plugin.request('rust.editor', payload, { timeoutMs: 60000 })
const say = (zh, en) => orca.locale?.startsWith('zh') ? zh : en
const show = (text, retry = false) => {
  el('state').textContent = el('state').title = text
  el('retry').hidden = !retry
}

async function start() {
  const session = await orca.document.session({ debounceMs: 200 })
  const theme = new Compartment()
  const wrap = new Compartment()
  const initial = session.value
  const eol = initial.includes('\r\n') ? '\r\n' : '\n'
  let id, revision = 0, synced = 0, timer, running = false, replacing = false
  let lastResult = '', label = '', lastChange = Date.now()
  let baseline = initial, unmatched = false, bindGeneration = 0, hiddenAt = 0
  const position = (doc, pos) => {
    const line = doc.lineAt(pos)
    return { line: line.number - 1, character: pos - line.from }
  }
  async function feature(method, doc, pos) {
    if (!id || revision !== synced || view.state.doc !== doc) return
    const result = await request({ method, id, revision, position: position(doc, pos) }).catch(error => { console.warn(method, error.message); return null })
    if (doc === view.state.doc && !result?.pending) return result
  }
  async function complete(context) {
    const word = context.matchBefore(/[\w_]+/)
    if (!word && !context.explicit && !context.matchBefore(/\.|::/)) return null
    const result = await feature('completion', context.state.doc, context.pos)
    if (!result?.items?.length || context.aborted) return null
    return { from: word?.from ?? context.pos, options: result.items.map(item => ({
      label: item.label, detail: item.detail,
      apply: item.insertTextFormat === 2 ? item.label.replace(/\(.*$/, '') : item.insertText ?? item.label
    })) }
  }
  const hover = hoverTooltip(async (editor, pos) => {
    const doc = editor.state.doc
    const line = doc.lineAt(pos).number
    if (!editor.state.wordAt(pos) || editor.dom.querySelector('.cm-lintRange:hover')) return null
    const info = await feature('hover', doc, pos)
    if (!info?.contents || editor.state.doc !== doc) return null
    const text = [info.contents].flat().map(part => part.value ?? part).join('\n').replace(/^```\w*\n?$/gm, '').trim()
    if (!text) return null
    return { pos: Math.max(doc.line(line).from, pos), above: true, create() {
      const dom = document.createElement('div')
      dom.className = 'rust-doc'
      dom.textContent = text
      return { dom }
    } }
  })
  let jumpSerial = 0, noticeUntil = 0
  let boundFile
  async function followJump() {
    if (!id || document.hidden) return
    const target = id, version = revision
    const result = await request({ method: 'navigation', id, revision }).catch(() => null)
    if (result?.range && target === id && version === revision) reveal(view, result.range)
  }
  function notice(text) {
    noticeUntil = Date.now() + 3000
    show(text)
  }
  async function jump(pos) {
    const serial = ++jumpSerial
    const source = view.state.doc
    const version = revision
    if (!id) return notice(say('等待文件匹配，请稍后重试', 'Waiting for file match. Try again shortly.'))
    const origin = id
    const active = () => serial === jumpSerial && source === view.state.doc && id === origin
    try {
      if (version !== synced) {
        const sync = await sendSnapshot(request, { method: 'sync', id, revision: version, text: source.toString() })
        if (!active() || sync.stale || !sync.synced) return
        synced = version
      }
      const target = position(source, pos)
      for (let attempt = 0; attempt < 30 && active(); attempt++) {
        const result = await request({ id, method: 'definition', revision: version, position: target })
        if (!active() || result.stale || result.opened) return
        if (result.range) { reveal(view, result.range); return }
        if (result.external) return notice(say('定义位于工作区之外', 'Definition outside this workspace'))
        if (!result.pending) return notice(say('未找到定义', 'No definition found'))
        notice(say('正在索引…', 'Indexing…'))
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      if (active()) notice(say('索引尚未完成，请稍后重试', 'Still indexing. Try again shortly.'))
    } catch {
      if (active()) notice(say('跳转失败，请检查语言服务', 'Cannot open definition. Check the language server.'))
    }
  }
  const view = new EditorView({
    parent: document.querySelector('main'),
    doc: initial.replace(/\r\n/g, '\n'),
    extensions: [
      navigation(jump), basicSetup, rust(), lintGutter(), hover, keymap.of([indentWithTab]),
      indentUnit.of('    '), EditorState.tabSize.of(4), autocompletion({ override: [complete], activateOnTypingDelay: 380 }),
      theme.of(document.documentElement.classList.contains('dark') ? oneDark : []), wrap.of([]),
      EditorState.readOnly.of(session.readOnly), EditorView.editable.of(!session.readOnly),
      EditorView.updateListener.of(update => {
        if (!update.docChanged) return
        const text = update.state.doc.toString().replace(/\n/g, eol)
        if (!replacing) session.change(text)
        revision++
        lastChange = Date.now()
        queueMicrotask(() => paint([]))
        schedule(260)
      })
    ]
  })
  orca.on('theme', ({ colorScheme }) => view.dispatch({ effects: theme.reconfigure(colorScheme === 'dark' ? oneDark : []) }))
  function applyTypography(style) {
    document.body.style.setProperty('--font', style.cssFontFamily)
    document.body.style.setProperty('--size', style.fontSize + 'px')
    document.body.style.setProperty('--height', lineHeight(style.lineHeight))
    view.dispatch({ effects: wrap.reconfigure(style.wordWrap === 'on' ? EditorView.lineWrapping : []) })
  }
  orca.host.call('editor.readTypography').then(applyTypography).catch(() => {})
  orca.on('editor.typography.changed', applyTypography)
  orca.plugin.on('rust.navigate', ({ file }) => {
    if (file === boundFile) void followJump()
  })
  session.onReplace(text => {
    baseline = text
    replacing = true
    try {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text.replace(/\r\n/g, '\n') },
        annotations: Transaction.addToHistory.of(false) })
    } finally { replacing = false }
    if (!id) void bind()
  })
  function paint(items) {
    const fingerprint = JSON.stringify(items)
    if (lastResult === fingerprint) return
    lastResult = fingerprint
    const marks = items.map(item => diagnostic(view.state.doc, item))
    view.dispatch(setDiagnostics(view.state, marks))
    el('issues').hidden = !marks.length
    el('errors').textContent = marks.filter(d => d.severity === 'error').length + say(' 错误', ' errors')
    el('warnings').textContent = marks.filter(d => d.severity === 'warning').length + say(' 警告', ' warnings')
  }
  function schedule(ms) {
    clearTimeout(timer)
    timer = setTimeout(tick, ms)
  }
  function failed(error) {
    console.warn('Rust analysis', error?.message)
    show(say('分析暂停，请检查 Cargo 和 rust-analyzer', 'Analysis paused. Check Cargo and rust-analyzer'), true)
  }
  async function tick() {
    if (!id || running) return
    if (document.hidden) return schedule(30000)
    running = true
    const version = revision
    try {
      if (version !== synced) {
        const result = await sendSnapshot(request, { method: 'sync', id, revision: version, text: view.state.doc.toString() })
        if (result.state === 'large') return show(say('文件大于 4 MiB，仅高亮', 'Over 4 MiB · highlighting only'))
        synced = version
      }
      const result = await request({ method: 'poll', id, revision: version })
      if (version === revision && !result.stale) {
        paint(result.items)
        if (Date.now() >= noticeUntil) show(label)
      }
      schedule(version !== revision ? 100 : Date.now() - lastChange < 8000 ? 420 : 2200)
    } catch (error) {
      failed(error)
    } finally { running = false }
  }
  async function bind(choice, attempt = 0) {
    const generation = ++bindGeneration
    show(say('正在连接…', 'Connecting…'))
    el('choices').hidden = true
    try {
      const result = await sendSnapshot(request, { method: 'open', text: baseline, readOnly: session.readOnly, ...(choice && { choice }) })
      if (generation !== bindGeneration) {
        if (result.id) void request({ method: 'close', id: result.id }).catch(() => {})
        return
      }
      if (result.state === 'unmatched' && !result.choices.length && attempt < 2) {
        setTimeout(() => {
          if (generation === bindGeneration) void bind(choice, attempt + 1)
        }, 600 * (attempt + 1))
        return
      }
      if (result.choices?.length) {
        el('choices').replaceChildren(new Option(say('选择当前文件', 'Choose this file'), ''), ...result.choices.map(s => new Option(s, s)))
        el('choices').hidden = false
        return show(say('存在同内容文件', 'Identical files'))
      }
      unmatched = result.state === 'unmatched'
      if (!result.id) {
        const reason = {
          offline: say('请切换到本地工作区', 'Select a local workspace'),
          unmatched: say('请保存后重试匹配文件', 'Save and retry to match this file'),
          'no-cargo': say('仅高亮，未找到 Cargo.toml', 'Highlighting only · no Cargo.toml'),
          large: say('文件大于 4 MiB，仅高亮', 'Over 4 MiB · highlighting only')
        }
        return show(reason[result.state], true)
      }
      id = result.id
      boundFile = result.file
      void followJump()
      label = result.file + (result.noLock ? say(' · 缺少 Cargo.lock，保存检查可能受限', ' · Missing Cargo.lock, checks may be limited') : '')
      synced = -1
      schedule(0)
    } catch (error) { failed(error) }
  }
  orca.on('editor.flush', () => {
    setTimeout(() => {
      if (id) schedule(0)
      else if (unmatched) { baseline = session.value; void bind() }
    }, 500)
  })
  el('issues').onclick = () => openLintPanel(view)
  el('choices').onchange = event => { if (event.target.value) void bind(event.target.value) }
  el('retry').title = say('重新连接', 'Reconnect')
  el('retry').onclick = () => {
    if (id) void request({ method: 'close', id }).catch(() => {})
    id = undefined
    if (unmatched || !baseline) baseline = session.value
    void bind()
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return }
    if (id && hiddenAt && Date.now() - hiddenAt > 110000) {
      id = undefined
      void bind()
    } else {
      void followJump()
      schedule(0)
    }
    hiddenAt = 0
  })
  window.addEventListener('pagehide', () => {
    clearTimeout(timer)
    if (id) void request({ method: 'close', id }).catch(() => {})
  })
  await bind()
}
start().catch(error => show(error.message))
