import { describe, expect, it } from 'vitest'
import { normalizePlannerShape, plannerSchema, routerSchema } from './schemas.js'

describe('plannerSchema', () => {
  it('fills defaults when the model omits summary/intent/requiredTopic (the real failure shape)', () => {
    // Exactly what a flaky planner response looked like: no `summary`, `requiredTopic` only on the
    // section, pages missing everything but slug+title. Previously this threw NoObjectGeneratedError.
    const parsed = plannerSchema.parse({
      sections: [
        {
          slug: 'getting-started',
          title: 'Getting Started',
          requiredTopic: true,
          pages: [{ slug: 'intro', title: 'Introduction' }],
        },
      ],
    })
    const sec = parsed.sections[0]
    expect(sec.summary).toBe('')
    expect(sec.requiredTopic).toBe(true)
    expect(sec.pages[0]).toMatchObject({
      slug: 'intro',
      title: 'Introduction',
      summary: '',
      intent: '',
      requiredTopic: false,
      candidatePaths: [],
    })
  })

  it('defaults section-level requiredTopic (true) and pages ([]) when both are omitted', () => {
    // A section given only slug + title must fill both section defaults simultaneously.
    const parsed = plannerSchema.parse({ sections: [{ slug: 'overview', title: 'Overview' }] })
    expect(parsed.sections[0]).toMatchObject({
      slug: 'overview',
      title: 'Overview',
      summary: '',
      requiredTopic: true,
      pages: [],
    })
  })

  it('still requires slug + title (the page-tree anchors that cannot be defaulted)', () => {
    expect(() => plannerSchema.parse({ sections: [{ title: 'No slug', pages: [] }] })).toThrow()
  })
})

describe('normalizePlannerShape', () => {
  it('maps a { metadata, toc } response to { sections } (the observed LLM drift)', () => {
    const parsed = plannerSchema.parse(
      normalizePlannerShape({
        metadata: { repository: 'X' },
        toc: [{ slug: 'getting-started', title: 'Getting Started', pages: [{ slug: 'intro', title: 'Intro' }] }],
      }),
    )
    expect(parsed.sections).toHaveLength(1)
    expect(parsed.sections[0].pages[0]).toMatchObject({ slug: 'intro', title: 'Intro', summary: '' })
  })

  it('passes conforming and non-object shapes through untouched', () => {
    const ok = { sections: [] }
    expect(normalizePlannerShape(ok)).toBe(ok)
    expect(normalizePlannerShape(null)).toBeNull()
    expect(normalizePlannerShape([1])).toEqual([1])
  })
})

describe('routerSchema', () => {
  it('defaults rationale but still requires slug + at least one specialist', () => {
    const parsed = routerSchema.parse({ routes: [{ slug: 'p', specialists: ['general-writer'] }] })
    expect(parsed.routes[0].rationale).toBe('')
    expect(() => routerSchema.parse({ routes: [{ slug: 'p', specialists: [] }] })).toThrow()
  })
})
