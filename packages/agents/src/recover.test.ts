import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { describeInvalidPayload, recoverStructured } from './recover.js'

const schema = z.object({ sections: z.array(z.object({ slug: z.string() })) })

describe('recoverStructured', () => {
  it('salvages a fenced JSON document', () => {
    const text = 'Here you go:\n```json\n{"sections":[{"slug":"a"}]}\n```\nHope that helps!'
    expect(recoverStructured({ text, schema })).toEqual({ sections: [{ slug: 'a' }] })
  })

  it('salvages JSON wrapped in prose by extracting the outermost object', () => {
    const text = 'Sure! {"sections":[{"slug":"a"}]} — let me know.'
    expect(recoverStructured({ text, schema })).toEqual({ sections: [{ slug: 'a' }] })
  })

  it('applies the shape normalizer before validating (toc → sections)', () => {
    const normalize = (raw: unknown) => {
      const o = raw as Record<string, unknown>
      return Array.isArray(o.toc) ? { sections: o.toc } : raw
    }
    const text = '{"metadata":{"n":1},"toc":[{"slug":"a"}]}'
    expect(recoverStructured({ text, schema, normalize })).toEqual({ sections: [{ slug: 'a' }] })
  })

  it('returns null for unrecoverable text (never throws)', () => {
    expect(recoverStructured({ text: 'no json here', schema })).toBeNull()
    expect(recoverStructured({ text: '{"broken": ', schema })).toBeNull()
    expect(recoverStructured({ text: undefined, schema })).toBeNull()
    expect(recoverStructured({ text: '{"wrong": true}', schema })).toBeNull()
  })
})

describe('describeInvalidPayload', () => {
  it('reports the top-level keys of a parseable-but-wrong object', () => {
    expect(describeInvalidPayload('{"metadata":{},"toc":[]}')).toBe('top-level keys [metadata, toc]')
  })

  it('reports structural problems for everything else', () => {
    expect(describeInvalidPayload(undefined)).toBe('empty response')
    expect(describeInvalidPayload('   \n  ')).toBe('no JSON object found')
    expect(describeInvalidPayload('{"broken": ')).toBe('malformed JSON')
  })
})
