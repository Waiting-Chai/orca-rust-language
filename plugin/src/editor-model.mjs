const bytes = value => new TextEncoder().encode(value).length

export async function sendSnapshot(request, payload) {
  const { text, ...header } = payload
  if (bytes(JSON.stringify(payload)) < 60000) return request(payload)
  if (bytes(text) > 4 * 1024 * 1024) return { state: 'large' }
  let upload
  for (let from = 0; from < text.length;) {
    let size = 48000
    while (bytes(JSON.stringify(text.slice(from, from + size))) > 58000) size /= 2
    const chunk = text.slice(from, from + size)
    const result = await request({ method: 'chunk', text: chunk, ...(upload && { upload }) })
    upload = result.upload
    from += chunk.length
  }
  return request({ ...header, upload })
}

export function offsets(doc, range) {
  const offset = pos => {
    const line = doc.line(Math.max(1, Math.min(doc.lines, pos.line + 1)))
    return Math.min(line.to, line.from + Math.max(0, pos.character))
  }
  const from = offset(range.start)
  const to = Math.max(from, offset(range.end))
  return { from, to }
}

export function diagnostic(doc, item) {
  const { from, to } = offsets(doc, item.range)
  const severity = ['info', 'error', 'warning', 'info', 'hint'][item.severity] ?? 'info'
  return { from, to, severity, source: [item.source, item.code].filter(Boolean).join(' · '), message: item.message }
}

export function lineHeight(value) {
  return value > 4 ? value + 'px' : value > 1 ? String(value) : '1.55'
}
