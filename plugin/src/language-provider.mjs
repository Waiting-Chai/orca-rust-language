export const commandId = 'orca.language.v1.rust'

const edits = new Set(['rename', 'prepareRename', 'codeActions', 'codeActionResolve',
  'formatting', 'rangeFormatting', 'onTypeFormatting', 'save'])

const description = {
  protocol: 1,
  languageId: 'rust',
  completion: ['.', ':', "'", '('],
  signature: ['(', ',', '<'],
  retrigger: [')'],
  format: ['.', '=', '<', '>', '{', '(', '|', '+']
}

function normalizeLens(item) {
  if (item?.command?.command !== 'rust-analyzer.showReferences') return item
  return { ...item, command: { ...item.command, command: 'orca.language.showReferences' } }
}

export function rustProvider(query) {
  return async (input, context) => {
    if (input?.protocol !== 1 || input.languageId !== 'rust') {
      throw new Error('Expected Orca language protocol v1 for Rust')
    }
    if (input.method === 'describe') return description
    if (typeof input.readOnly !== 'boolean' || typeof input.filePath !== 'string' ||
        !input.filePath.endsWith('.rs') || typeof input.text !== 'string') {
      throw new Error('Expected a Rust document with an explicit access mode')
    }
    if (input.readOnly && edits.has(input.method)) throw new Error('Read-only Rust document')
    if (input.documents !== undefined && (!Array.isArray(input.documents) ||
        input.documents.some(doc => typeof doc?.filePath !== 'string' ||
          !doc.filePath.endsWith('.rs') || typeof doc.text !== 'string'))) {
      throw new Error('Expected Rust document snapshots')
    }
    const answer = await query(input, context)
    if (input.method === 'codeLens' && Array.isArray(answer)) return answer.map(normalizeLens)
    if (input.method === 'codeLensResolve') return normalizeLens(answer)
    return answer
  }
}
