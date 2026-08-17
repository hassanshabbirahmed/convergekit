import { describe, expect, it } from 'vitest'
import { splitRelatedPagesSection } from './related-section.js'

describe('splitRelatedPagesSection', () => {
  it('stops the list at a trailing code fence (the merged diagram case)', () => {
    const section = ['## Related Pages', '- Database Overview', '', '```mermaid', 'graph TB', '  A-->B', '```'].join('\n')
    const [list, trailing] = splitRelatedPagesSection(section)
    expect(list).toBe(['## Related Pages', '- Database Overview', ''].join('\n'))
    expect(trailing).toBe(['```mermaid', 'graph TB', '  A-->B', '```'].join('\n'))
    expect(`${list}\n${trailing}`).toBe(section)
  })

  it('stops the list at a following heading', () => {
    const section = ['## Related Pages', '- Foo', '## Appendix', 'prose'].join('\n')
    const [list, trailing] = splitRelatedPagesSection(section)
    expect(list).toBe(['## Related Pages', '- Foo'].join('\n'))
    expect(trailing).toBe(['## Appendix', 'prose'].join('\n'))
  })

  it('returns the whole section when nothing follows the list', () => {
    const section = ['## Related Pages', '- Foo', '- Bar'].join('\n')
    expect(splitRelatedPagesSection(section)).toEqual([section, ''])
  })

  it('never treats the heading itself as the boundary', () => {
    const [list] = splitRelatedPagesSection('## Related Pages\n- Foo')
    expect(list).toContain('## Related Pages')
    expect(list).toContain('- Foo')
  })
})
