import { EditorView, keymap } from '@codemirror/view'
import { offsets } from './editor-model.mjs'

export function reveal(view, range) {
  const { from, to } = offsets(view.state.doc, range)
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from, { y: 'center' })
  })
  view.focus()
}

export function navigation(jump) {
  function hit(view, event) {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return null
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
    if (pos == null) return null
    const word = view.state.wordAt(pos)
    return word ? Math.min(pos, word.to - 1) : null
  }
  const reset = view => { view.contentDOM.style.cursor = '' }
  return [
    EditorView.domEventHandlers({
      mousemove(event, view) {
        view.contentDOM.style.cursor = hit(view, event) == null ? '' : 'pointer'
      },
      mouseleave(_, view) { reset(view) },
      keyup(_, view) { reset(view) },
      blur(_, view) { reset(view) },
      mousedown(event, view) {
        if (event.button !== 0) return false
        const pos = hit(view, event)
        if (pos == null) return false
        event.preventDefault()
        reset(view)
        void jump(pos)
        return true
      }
    }),
    keymap.of([{ key: 'F12', run(view) {
      void jump(view.state.selection.main.head)
      return true
    } }])
  ]
}
