import { describe, expect, it } from 'vitest'
import { normalizeWikiMarkdown } from './normalize-wiki-markdown'

describe('normalizeWikiMarkdown', () => {
  it('strips whole-document markdown fences', () => {
    const input = '```markdown\n# Title\n\nBody\n```'

    expect(normalizeWikiMarkdown(input)).toBe('# Title\n\nBody')
  })

  it('normalizes plain text citations in Sources lines', () => {
    const input = 'Sources: src/auth/handler.ts:15-42, src/db/client.ts:8'

    expect(normalizeWikiMarkdown(input)).toBe(
      'Sources: [src/auth/handler.ts:15-42](), [src/db/client.ts:8]()',
    )
  })

  it('does not rewrite fenced code blocks or inline code spans', () => {
    const input = [
      '```ts',
      "const source = 'src/auth/handler.ts:15-42'",
      '```',
      '',
      'Inline `src/auth/handler.ts:15-42`',
      '',
      'Sources: src/db/client.ts:8-19',
    ].join('\n')

    const output = normalizeWikiMarkdown(input)

    expect(output).toContain("const source = 'src/auth/handler.ts:15-42'")
    expect(output).toContain('Inline `src/auth/handler.ts:15-42`')
    expect(output).toContain('Sources: [src/db/client.ts:8-19]()')
  })

  it('wraps obvious mermaid-like diagram text in mermaid fences', () => {
    const input = 'Diagram: graph TD API-->DB DB-->Worker'

    expect(normalizeWikiMarkdown(input)).toBe([
      'Diagram:',
      '```mermaid',
      'graph TD API-->DB DB-->Worker',
      '```',
    ].join('\n'))
  })

  it('links plain related page titles when the reader knows their slugs', () => {
    const input = [
      '# Architecture',
      '',
      '## Related Pages',
      '- Indexing Pipeline',
      '- Wiki Generation',
      '- Overview',
    ].join('\n')

    expect(
      normalizeWikiMarkdown(input, [
        { title: 'Indexing Pipeline', slug: 'indexing-pipeline' },
        { title: 'Wiki Generation', slug: 'wiki-generation' },
      ]),
    ).toBe([
      '# Architecture',
      '',
      '## Related Pages',
      '- [Indexing Pipeline](indexing-pipeline)',
      '- [Wiki Generation](wiki-generation)',
      '- Overview',
    ].join('\n'))
  })

  it('does not create nested links in the related pages section', () => {
    const input = [
      '## Related Pages',
      '- [Indexing Pipeline](indexing-pipeline)',
      '- [Wiki Generation]()',
    ].join('\n')

    expect(
      normalizeWikiMarkdown(input, [
        { title: 'Indexing Pipeline', slug: 'indexing-pipeline' },
        { title: 'Wiki Generation', slug: 'wiki-generation' },
      ]),
    ).toBe([
      '## Related Pages',
      '- [Indexing Pipeline](indexing-pipeline)',
      '- [Wiki Generation](wiki-generation)',
    ].join('\n'))
  })

  it('can repair older related sections that used a section title alias', () => {
    const input = [
      '## Related Pages',
      '- Authentication and User Management',
      '- Story Generation System',
    ].join('\n')

    expect(
      normalizeWikiMarkdown(input, [
        { title: 'Authentication and User Management', slug: 'authentication-components' },
        { title: 'Generate Story Function', slug: 'generate-story-function' },
      ]),
    ).toBe([
      '## Related Pages',
      '- [Authentication and User Management](authentication-components)',
      '- [Story Generation System](generate-story-function)',
    ].join('\n'))
  })

  it('never rewrites Mermaid source that follows a Related Pages section', () => {
    // Regression: merged pages can append a diagram-writer contribution BELOW Related Pages.
    // Linkifying every following line turned each Mermaid line into [line](slug) and broke the
    // diagram with "Parse error on line 2".
    const input = [
      '# Architecture',
      '',
      '## Related Pages',
      '- Database Overview',
      '',
      '```mermaid',
      'graph TB',
      '    subgraph "Client Layer"',
      '    Browser[Web Browser]',
      '    end',
      '    Browser -->|HTTPS| Web',
      '```',
    ].join('\n')

    const output = normalizeWikiMarkdown(input, [
      { title: 'Database Overview', slug: 'database-overview' },
      { title: 'Repository Detail Pages', slug: 'repository-detail-pages' },
    ])

    // The list item is still linked...
    expect(output).toContain('- [Database Overview](database-overview)')
    // ...but every line of the diagram survives verbatim.
    expect(output).toContain('    subgraph "Client Layer"')
    expect(output).toContain('    Browser[Web Browser]')
    expect(output).toContain('    end')
    expect(output).toContain('    Browser -->|HTTPS| Web')
    expect(output).not.toContain('](database-overview)\n```')
    expect(output).not.toMatch(/\[\s*subgraph/)
  })

  it('leaves prose under a heading that follows Related Pages untouched', () => {
    const input = ['## Related Pages', '- Database Overview', '', '## Appendix', 'Database Overview details here.'].join('\n')

    const output = normalizeWikiMarkdown(input, [{ title: 'Database Overview', slug: 'database-overview' }])

    expect(output).toContain('- [Database Overview](database-overview)')
    expect(output).toContain('Database Overview details here.')
    expect(output).not.toContain('[Database Overview details here.]')
  })
})
