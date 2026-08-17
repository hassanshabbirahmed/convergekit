import { describe, expect, it } from 'vitest'
import { resolveWikiMode } from './wiki-mode.js'

describe('resolveWikiMode', () => {
  it('returns the stored default when set', () => {
    expect(resolveWikiMode({ wikiDefaultMode: 'agentic' })).toBe('agentic')
  })
  it('falls back to linear when unset or malformed', () => {
    expect(resolveWikiMode(null)).toBe('linear')
    expect(resolveWikiMode({})).toBe('linear')
    expect(resolveWikiMode({ wikiDefaultMode: 'nonsense' })).toBe('linear')
  })
})
