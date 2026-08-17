import { describe, expect, it } from 'vitest'
import type { PlannedPage } from './state.js'
import { buildPlannerPrompt, buildWriterPrompt, MERGE_SYSTEM, PLANNER_SYSTEM, SPECIALIST_SYSTEM } from './prompts.js'

const CONTENT_WRITERS = ['architecture-writer', 'api-writer', 'data-model-writer', 'setup-writer', 'general-writer'] as const

const page: PlannedPage = {
  slug: 'auth',
  title: 'Authentication',
  parentSlug: 'security',
  orderIndex: 1,
  summary: 'How auth works',
  intent: 'sessions + tokens',
  requiredTopic: true,
  candidatePaths: ['packages/auth/src/index.ts'],
}

describe('writer contract parity with the linear pipeline', () => {
  it.each(CONTENT_WRITERS)('%s mandates diagrams, citations, tables, and the 800-1500 word target', (key) => {
    const system = SPECIALIST_SYSTEM[key]
    expect(system).toContain('2-3 Mermaid diagrams')
    expect(system).toContain('[path/to/file.ext:startLine-endLine]()')
    expect(system).toContain('"Sources:" line')
    expect(system).toContain('markdown tables')
    expect(system).toContain('800-1500 words')
    expect(system).toContain('<details><summary>Relevant source files</summary>')
    expect(system).toContain('begin IMMEDIATELY with the H1')
  })

  it('diagram-writer contributes cited diagrams without the full-page length mandate', () => {
    const system = SPECIALIST_SYSTEM['diagram-writer']
    expect(system).toContain('Mermaid')
    expect(system).toContain('[path/to/file.ext:startLine-endLine]()')
    expect(system).not.toContain('800-1500 words')
  })
})

describe('buildWriterPrompt', () => {
  it('injects the pre-retrieved context block and page metadata', () => {
    const prompt = buildWriterPrompt(page, '{"name":"repo"}', '### a.ts:1-9 (function)\n```\nx\n```')
    expect(prompt).toContain('Context from the codebase (pre-retrieved')
    expect(prompt).toContain('### a.ts:1-9 (function)')
    expect(prompt).toContain('Candidate files: packages/auth/src/index.ts')
  })

  it('tells the writer to ground via tools when the seed came back empty', () => {
    expect(buildWriterPrompt(page, '{}', '')).toContain('no indexed chunks retrieved')
  })

  it('appends QA feedback as a revision block on repair passes', () => {
    expect(buildWriterPrompt(page, '{}', '', ['thin page (90 chars)'])).toContain('This is a REVISION')
  })
})

describe('planner + merge prompts', () => {
  it('planner demands an exhaustive TOC across the standard topic checklist', () => {
    expect(PLANNER_SYSTEM).toContain('UPPER end')
    for (const topic of ['architecture', 'data models', 'configuration', 'testing', 'deployment', 'contributing']) {
      expect(PLANNER_SYSTEM.toLowerCase()).toContain(topic)
    }
  })

  it('planner prompt carries up to 400 file-tree lines', () => {
    const tree = Array.from({ length: 500 }, (_, i) => `src/f${i}.ts`)
    const prompt = buildPlannerPrompt('{}', tree)
    expect(prompt).toContain('src/f399.ts')
    expect(prompt).not.toContain('src/f400.ts')
  })

  it('merge preserves diagrams, citations, and source blocks', () => {
    expect(MERGE_SYSTEM).toContain('EVERY Mermaid diagram')
    expect(MERGE_SYSTEM).toContain('citation')
    expect(MERGE_SYSTEM).toContain('<details>')
  })
})
