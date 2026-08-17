import { describe, expect, it } from 'vitest'
import type { Contribution, PageDraft, PlannedPage } from './state.js'
import {
  brokenDiagramIssues,
  brokenLinkIssues,
  narrationIssues,
  buildWikiPageRows,
  deadRefIssues,
  decideAfterQa,
  decideStatus,
  evaluatePublishFloor,
  selectRepairSlugs,
  selectWinningContributions,
  thinPageIssues,
} from './qa.js'

const section = (slug: string): PlannedPage => ({
  slug,
  title: slug,
  parentSlug: null,
  orderIndex: 0,
  summary: '',
  intent: '',
  requiredTopic: true,
  candidatePaths: [],
})
const page = (slug: string, parent: string): PlannedPage => ({
  slug,
  title: slug,
  parentSlug: parent,
  orderIndex: 0,
  summary: '',
  intent: '',
  requiredTopic: false,
  candidatePaths: [],
})
const draft = (slug: string, merged: string): PageDraft => ({ slug, merged, sourceFiles: [] })

describe('brokenLinkIssues', () => {
  it('flags internal links whose target slug does not exist', () => {
    const pages = [page('auth', 'sec')]
    const drafts = [draft('auth', 'See [Billing](billing) and [Auth](auth).')]
    const issues = brokenLinkIssues(pages, drafts)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ pageSlug: 'auth', severity: 'error', type: 'broken-link' })
    expect(issues[0].message).toContain('billing')
  })
  it('ignores external links', () => {
    const drafts = [draft('auth', 'See [docs](https://example.com).')]
    expect(brokenLinkIssues([page('auth', 'sec')], drafts)).toEqual([])
  })
})

describe('deadRefIssues', () => {
  it('flags backticked code paths that are not in the file tree', () => {
    const drafts = [draft('a', 'Uses `src/real.ts` and `src/ghost.ts:12`.')]
    const issues = deadRefIssues(drafts, ['src/real.ts'])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ severity: 'error', type: 'dead-ref' })
    expect(issues[0].message).toContain('src/ghost.ts')
  })
})

describe('thinPageIssues', () => {
  it('flags empty content pages as error and short ones as warning', () => {
    const drafts = [draft('empty', ''), draft('short', 'tiny')]
    const issues = thinPageIssues(drafts, 200)
    expect(issues.find((i) => i.pageSlug === 'empty')?.severity).toBe('error')
    expect(issues.find((i) => i.pageSlug === 'short')?.severity).toBe('warning')
  })
})

describe('evaluatePublishFloor', () => {
  const plan = [section('sec'), page('a', 'sec'), page('b', 'sec')]
  it('meets the floor when enough content pages are non-empty and every section is covered', () => {
    const drafts = [draft('a', 'x'.repeat(300)), draft('b', 'y'.repeat(300))]
    expect(evaluatePublishFloor({ plan, drafts, floorPct: 0.7 }).meets).toBe(true)
  })
  it('fails when a section has no non-empty content page', () => {
    const drafts = [draft('a', ''), draft('b', '')]
    const res = evaluatePublishFloor({ plan, drafts, floorPct: 0.7 })
    expect(res.meets).toBe(false)
  })
  it('fails when below the non-empty percentage', () => {
    const plan3 = [section('sec'), page('a', 'sec'), page('b', 'sec'), page('c', 'sec')]
    const drafts = [draft('a', 'x'), draft('b', ''), draft('c', '')]
    expect(evaluatePublishFloor({ plan: plan3, drafts, floorPct: 0.7 }).meets).toBe(false)
  })
})

describe('decideAfterQa', () => {
  const empty = { pageSlug: 'a', type: 'empty-page', severity: 'error' as const, message: '' }
  const thin = { pageSlug: 'a', type: 'thin-page', severity: 'warning' as const, message: '' }
  const broken = { pageSlug: 'a', type: 'broken-link', severity: 'error' as const, message: '' }
  const info = { pageSlug: 'a', type: 'nit', severity: 'info' as const, message: '' }
  const coverage = { pageSlug: '(coverage)', type: 'coverage-gap', severity: 'error' as const, message: '' }
  it('repairs when deterministically-fixable issues remain and round < cap', () => {
    expect(decideAfterQa([empty], 0, 2, false)).toBe('repair')
    expect(decideAfterQa([thin], 1, 2, false)).toBe('repair')
  })
  it('publishes when only report-only issues remain (links/refs are not repair-worthy)', () => {
    expect(decideAfterQa([broken], 0, 2, false)).toBe('publish')
    expect(decideAfterQa([info], 0, 2, false)).toBe('publish')
  })
  it('publishes when only coverage gaps remain (no page to repair)', () => {
    expect(decideAfterQa([coverage], 0, 2, false)).toBe('publish')
  })
  it('publishes once the repair cap is reached', () => {
    expect(decideAfterQa([empty], 2, 2, false)).toBe('publish')
  })
  it('publishes immediately when the budget is exhausted', () => {
    expect(decideAfterQa([empty], 0, 2, true)).toBe('publish')
  })
})

describe('decideStatus', () => {
  const err = { pageSlug: 'a', type: 'x', severity: 'error' as const, message: '' }
  it('fails when the floor is not met', () => {
    expect(decideStatus({ floorMet: false, issues: [], budgetExceededBeforeFloor: false })).toBe('failed')
  })
  it('is partial when floor met but errors remain', () => {
    expect(decideStatus({ floorMet: true, issues: [err], budgetExceededBeforeFloor: false })).toBe('partial')
  })
  it('succeeds when floor met and no errors remain', () => {
    expect(decideStatus({ floorMet: true, issues: [], budgetExceededBeforeFloor: false })).toBe('succeeded')
  })
})

describe('narrationIssues', () => {
  it('flags a page that is model narration rather than a document', () => {
    const issues = narrationIssues([
      draft('a', 'Let me get the full embeddings file and check the complete code.ts:'),
    ])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ pageSlug: 'a', type: 'narration', severity: 'error' })
    expect(issues[0].message).toContain('no Markdown heading')
  })

  it('flags a page whose first line is narration even when a heading appears later', () => {
    const issues = narrationIssues([draft('a', 'Now I have enough context.\n\n# Real Title\n\nBody')])
    expect(issues[0]).toMatchObject({ type: 'narration', severity: 'error' })
    expect(issues[0].message).toContain('opens with model narration')
  })

  it('accepts real documents, including ones that open with a details block', () => {
    expect(
      narrationIssues([
        draft('a', '# Title\n\nBody'),
        draft('b', '<details><summary>Relevant source files</summary></details>\n\n# Title\n\nBody'),
        draft('c', ''),
      ]),
    ).toEqual([])
  })
})

describe('brokenDiagramIssues', () => {
  it('flags mermaid source corrupted into markdown links (the published-wiki regression)', () => {
    const content = ['# T', '', '```mermaid', 'graph TB', '[subgraph "Client Layer"](database-overview)', '```'].join('\n')
    const issues = brokenDiagramIssues([draft('a', content)])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ pageSlug: 'a', type: 'broken-diagram', severity: 'error' })
    expect(issues[0].message).toContain('markdown links')
  })

  it('flags empty blocks and blocks with no diagram kind', () => {
    expect(brokenDiagramIssues([draft('a', '# T\n\n```mermaid\n\n```')])[0].message).toContain('empty mermaid block')
    expect(brokenDiagramIssues([draft('b', '# T\n\n```mermaid\nA --> B\n```')])[0].message).toContain('diagram kind')
  })

  it('accepts well-formed diagrams of several kinds and ignores non-mermaid fences', () => {
    expect(
      brokenDiagramIssues([
        draft('a', '# T\n\n```mermaid\ngraph TB\n  A --> B\n```'),
        draft('b', '# T\n\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```'),
        draft('c', '# T\n\n```ts\nconst x = foo(bar)\n```'),
      ]),
    ).toEqual([])
  })
})

describe('selectRepairSlugs', () => {
  it('selects only deterministically-fixable issues (empty/thin pages)', () => {
    const issues = [
      { pageSlug: 'a', type: 'empty-page', severity: 'error' as const, message: '' },
      { pageSlug: 'b', type: 'thin-page', severity: 'warning' as const, message: '' },
      { pageSlug: 'c', type: 'broken-link', severity: 'error' as const, message: '' },
      { pageSlug: 'd', type: 'dead-ref', severity: 'error' as const, message: '' },
      { pageSlug: 'e', type: 'orphan', severity: 'warning' as const, message: '' },
      { pageSlug: '(coverage)', type: 'coverage-gap', severity: 'error' as const, message: '' },
    ]
    expect(selectRepairSlugs(issues)).toEqual(['a', 'b'])
  })

  it('deduplicates slugs across multiple repairable issues', () => {
    const issues = [
      { pageSlug: 'a', type: 'empty-page', severity: 'error' as const, message: '' },
      { pageSlug: 'a', type: 'thin-page', severity: 'warning' as const, message: '' },
    ]
    expect(selectRepairSlugs(issues)).toEqual(['a'])
  })
})

describe('buildWikiPageRows', () => {
  it('makes section rows nav-only (empty) and content rows carry merged text', () => {
    const plan = [section('sec'), page('a', 'sec'), page('b', 'sec')]
    const pages = [draft('a', '# A body'), draft('b', '')]
    const rows = buildWikiPageRows(plan, pages, { repositoryId: 'r', branchId: 'br' })
    const bySlug = Object.fromEntries(rows.map((r) => [r.slug, r]))
    expect(bySlug.sec).toMatchObject({ parentSlug: null, content: '', status: 'done' })
    expect(bySlug.a).toMatchObject({ parentSlug: 'sec', content: '# A body', status: 'done' })
    expect(bySlug.b).toMatchObject({ parentSlug: 'sec', content: '', status: 'failed' })
  })
})

describe('selectWinningContributions', () => {
  const contrib = (slug: string, content: string, round: number): Contribution => ({
    slug,
    specialist: 'general-writer',
    content,
    round,
  })

  it('keeps round-0 content when a later repair round produced only an empty contribution', () => {
    // Regression: a budget-exhausted repair pass emits an empty round-1 contribution; it must
    // NOT shadow the good round-0 content (which previously deleted the page at merge time).
    const winners = selectWinningContributions([contrib('a', '# real content', 0), contrib('a', '', 1)])
    expect(winners.get('a')).toEqual([contrib('a', '# real content', 0)])
  })

  it('prefers a later round that DID produce content (successful repair replaces stale content)', () => {
    const winners = selectWinningContributions([contrib('a', '# old', 0), contrib('a', '# repaired', 1)])
    expect(winners.get('a')).toEqual([contrib('a', '# repaired', 1)])
  })

  it('keeps all contributions from the winning round (multiple specialists on one page)', () => {
    const c1 = contrib('a', '# from writer 1', 0)
    const c2: Contribution = { slug: 'a', specialist: 'diagram-writer', content: '# from writer 2', round: 0 }
    expect(selectWinningContributions([c1, c2]).get('a')).toEqual([c1, c2])
  })

  it('falls back to the newest round when no round produced content', () => {
    const winners = selectWinningContributions([contrib('a', '', 0), contrib('a', '', 1)])
    expect(winners.get('a')).toEqual([contrib('a', '', 1)])
  })
})
