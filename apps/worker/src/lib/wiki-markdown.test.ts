import { describe, expect, it } from 'vitest'
import { isDocumentLike, sanitizeGeneratedWikiContent, stripLeadingPreamble } from './wiki-markdown'

describe('sanitizeGeneratedWikiContent', () => {
  it('strips whole-document markdown fences from generated content', () => {
    const output = sanitizeGeneratedWikiContent('```markdown\n# Title\n\nBody\n```')

    expect(output).toBe('# Title\n\nBody')
  })

  it('drops a tool-using model preamble before the first heading', () => {
    const output = sanitizeGeneratedWikiContent(
      "Now I have all the information I need to write the page.\n\n# AWS Integrations\n\nBody",
    )

    expect(output).toBe('# AWS Integrations\n\nBody')
  })

  it('throws when the generated content is empty after cleanup', () => {
    expect(() => sanitizeGeneratedWikiContent('```markdown\n\n```')).toThrow(
      'Wiki generation returned empty content',
    )
  })
})

describe('isDocumentLike', () => {
  it('accepts anything containing a Markdown heading', () => {
    expect(isDocumentLike('# Title\n\nBody')).toBe(true)
    expect(isDocumentLike('<details>files</details>\n\n## Overview\ntext')).toBe(true)
    expect(isDocumentLike('```mermaid\ngraph TD\n```\n\n### Caption')).toBe(true)
  })

  it('rejects tool-loop narration — the real failure that shipped 60-char "pages"', () => {
    expect(isDocumentLike('Let me get the full embeddings file and check the complete code.ts:')).toBe(false)
    expect(isDocumentLike('Now I will search for more usage examples and complete the schema file')).toBe(false)
    expect(isDocumentLike('')).toBe(false)
  })

  it('does not mistake a bare # or an inline hash for a heading', () => {
    expect(isDocumentLike('Use the #general channel')).toBe(false)
    expect(isDocumentLike('#nospace')).toBe(false)
  })
})

describe('stripLeadingPreamble', () => {
  it('removes chatter before the first markdown heading', () => {
    expect(stripLeadingPreamble("Perfect! Here is the doc:\n\n## Overview\nx")).toBe('## Overview\nx')
  })

  it('leaves content that already starts with a heading unchanged', () => {
    expect(stripLeadingPreamble('# Title\n\nBody')).toBe('# Title\n\nBody')
  })

  it('leaves content with no heading untouched (never empties it)', () => {
    expect(stripLeadingPreamble('Just a paragraph, no heading.')).toBe('Just a paragraph, no heading.')
  })
})
