import { FRESHNESS_BUCKETS, MANUALLY_CHECKABLE_BUCKETS, RECHECKABLE_BUCKETS } from '@convergekit/types'
import { describe, expect, it } from 'vitest'
import {
  BUCKET_LABELS,
  BUCKET_SEVERITY,
  countInBuckets,
  describeCheckNowOutcome,
  describeFleetScope,
  formatRelative,
  gateCheckNow,
  isHeartbeatStale,
  isNeedsAttentionFilter,
  NEEDS_ATTENTION_BUCKETS,
  sortFleet,
} from './freshness-format'

const NOW = new Date('2026-08-02T12:00:00.000Z')

describe('BUCKET_LABELS', () => {
  it('labels every bucket — a missing key would render as blank in the UI', () => {
    for (const bucket of FRESHNESS_BUCKETS) expect(BUCKET_LABELS[bucket]).toBeTruthy()
  })
})

describe('formatRelative', () => {
  it('renders an em dash for null', () => {
    expect(formatRelative(null, NOW)).toBe('—')
  })

  it('renders coarse relative units', () => {
    expect(formatRelative('2026-08-02T11:18:00.000Z', NOW)).toBe('42m ago')
    expect(formatRelative('2026-08-02T09:00:00.000Z', NOW)).toBe('3h ago')
    expect(formatRelative('2026-07-29T12:00:00.000Z', NOW)).toBe('4d ago')
  })
})

describe('isHeartbeatStale', () => {
  it('is stale when the last sweep is older than 12h', () => {
    expect(isHeartbeatStale({ lastSweepStartedAt: '2026-08-01T20:00:00.000Z' }, NOW)).toBe(true)
  })

  it('is not stale for a recent sweep', () => {
    expect(isHeartbeatStale({ lastSweepStartedAt: '2026-08-02T11:18:00.000Z' }, NOW)).toBe(false)
  })

  it('is not stale when no sweep has ever run — that is "unknown", not "down"', () => {
    expect(isHeartbeatStale({ lastSweepStartedAt: null }, NOW)).toBe(false)
  })
})

describe('sortFleet', () => {
  it('sorts by severity first, then by staleness', () => {
    const rows = [
      { bucket: 'verified_current' as const, lastVerifiedAt: '2026-08-02T11:00:00.000Z' },
      { bucket: 'failing' as const, lastVerifiedAt: '2026-08-01T11:00:00.000Z' },
      { bucket: 'failing' as const, lastVerifiedAt: '2026-07-01T11:00:00.000Z' },
    ]
    const sorted = sortFleet(rows)
    expect(sorted[0].lastVerifiedAt).toBe('2026-07-01T11:00:00.000Z')
    expect(sorted[2].bucket).toBe('verified_current')
  })
})

describe('BUCKET_SEVERITY', () => {
  it('ranks verified_current as the least severe', () => {
    const worst = Math.max(...FRESHNESS_BUCKETS.map((b) => BUCKET_SEVERITY[b]))
    expect(BUCKET_SEVERITY.verified_current).toBeLessThan(worst)
  })
})

describe('isNeedsAttentionFilter', () => {
  it('is false for null ("show all")', () => {
    expect(isNeedsAttentionFilter(null)).toBe(false)
  })

  it('is false for a single-bucket filter from the coverage bar', () => {
    expect(isNeedsAttentionFilter(['failing'])).toBe(false)
  })

  it('is true only for exactly NEEDS_ATTENTION_BUCKETS, regardless of order', () => {
    expect(isNeedsAttentionFilter(NEEDS_ATTENTION_BUCKETS)).toBe(true)
    expect(isNeedsAttentionFilter([...NEEDS_ATTENTION_BUCKETS].reverse())).toBe(true)
  })
})

describe('countInBuckets', () => {
  it('excludes policy-excluded rows even when their bucket matches', () => {
    const fleet = [
      { bucket: 'failing' as const, outsidePolicy: false },
      { bucket: 'failing' as const, outsidePolicy: true },
      { bucket: 'verified_current' as const, outsidePolicy: false },
    ]
    expect(countInBuckets(fleet, NEEDS_ATTENTION_BUCKETS)).toBe(1)
  })

  it('is zero for an all-healthy fleet', () => {
    const fleet = [{ bucket: 'verified_current' as const, outsidePolicy: false }]
    expect(countInBuckets(fleet, NEEDS_ATTENTION_BUCKETS)).toBe(0)
  })

  it('uses the narrower RECHECKABLE_BUCKETS to undercount vs. NEEDS_ATTENTION_BUCKETS', () => {
    // stuck_indexing needs attention but is not recheckable — a full re-index
    // fixes it, not an incremental check. The bulk button's count must reflect
    // this narrower set, not the table's broader "needs attention" framing.
    const fleet = [
      { bucket: 'stuck_indexing' as const, outsidePolicy: false },
      { bucket: 'failing' as const, outsidePolicy: false },
    ]
    expect(countInBuckets(fleet, NEEDS_ATTENTION_BUCKETS)).toBe(2)
    expect(countInBuckets(fleet, RECHECKABLE_BUCKETS)).toBe(1)
  })
})

describe('gateCheckNow', () => {
  it('gates outsidePolicy above everything else', () => {
    expect(gateCheckNow({ bucket: 'failing', outsidePolicy: true })).toBe('outsidePolicy')
    expect(gateCheckNow({ bucket: 'in_progress', outsidePolicy: true })).toBe('outsidePolicy')
  })

  it('gates in_progress as "inProgress", never "notRecheckable" — regression guard', () => {
    // in_progress is correctly excluded from RECHECKABLE_BUCKETS (nothing to
    // re-check while a check is already running), but that must not surface
    // as "this bucket needs a full re-index" — an in-flight check needs
    // nothing. This is the exact defect fix round 2 corrected.
    expect(gateCheckNow({ bucket: 'in_progress', outsidePolicy: false })).toBe('inProgress')
  })

  it('gates buckets with no usable baseline as "notRecheckable"', () => {
    // These short-circuit server-side: never_indexed has no lastIndexedAt,
    // needs_reindex has no indexedCommitSha.
    expect(gateCheckNow({ bucket: 'never_indexed', outsidePolicy: false })).toBe('notRecheckable')
    expect(gateCheckNow({ bucket: 'needs_reindex', outsidePolicy: false })).toBe('notRecheckable')
    expect(gateCheckNow({ bucket: 'stuck_indexing', outsidePolicy: false })).toBe('notRecheckable')
    expect(gateCheckNow({ bucket: 'initial_index_failed', outsidePolicy: false })).toBe(
      'notRecheckable',
    )
  })

  it('is "actionable" for a recheckable bucket with API access', () => {
    expect(gateCheckNow({ bucket: 'failing', outsidePolicy: false })).toBe('actionable')
    expect(gateCheckNow({ bucket: 'not_checked_recently', outsidePolicy: false })).toBe(
      'actionable',
    )
    expect(gateCheckNow({ bucket: 'blocked_no_credentials', outsidePolicy: false })).toBe(
      'actionable',
    )
  })

  it('is "actionable" for verified_current — a healthy repo can be checked on demand', () => {
    // Regression guard. This was gated on RECHECKABLE_BUCKETS (the BULK set,
    // which rightly excludes healthy repos so one click cannot re-check a whole
    // fleet), which wrongly disabled the per-row button. The server has no such
    // restriction: a verified_current repo has both lastIndexedAt and
    // indexedCommitSha, so performIncrementalCheck runs a real ls-remote.
    // "I just pushed, check this one now" must work.
    expect(gateCheckNow({ bucket: 'verified_current', outsidePolicy: false })).toBe('actionable')
  })

  it('still refuses verified_current when the access policy excludes it', () => {
    expect(gateCheckNow({ bucket: 'verified_current', outsidePolicy: true })).toBe('outsidePolicy')
  })

  it('keeps the bulk set narrower than the per-row set', () => {
    // The two answer different questions and must not be collapsed again.
    expect(RECHECKABLE_BUCKETS).not.toContain('verified_current')
    expect(MANUALLY_CHECKABLE_BUCKETS).toContain('verified_current')
    for (const bucket of RECHECKABLE_BUCKETS) {
      expect(MANUALLY_CHECKABLE_BUCKETS).toContain(bucket)
    }
  })
})

describe('describeCheckNowOutcome', () => {
  it('treats "reused" as a live in-progress check, not an error', () => {
    expect(describeCheckNowOutcome('reused')).toEqual({ reused: true, message: null })
  })

  it('treats "queued" and "raced" as successful, no message needed', () => {
    expect(describeCheckNowOutcome('queued')).toEqual({ reused: false, message: null })
    expect(describeCheckNowOutcome('raced')).toEqual({ reused: false, message: null })
  })

  it('surfaces "noop" as informational, not silent', () => {
    expect(describeCheckNowOutcome('noop').message).toBeTruthy()
  })

  it('surfaces every skipped_* outcome with its own explicit message, never collapsing to idle-with-no-message', () => {
    for (const outcome of ['skipped_never_indexed', 'skipped_no_baseline', 'skipped_paused']) {
      const described = describeCheckNowOutcome(outcome)
      expect(described.reused).toBe(false)
      expect(described.message).toBeTruthy()
    }
  })

  it('never returns a null message for an unrecognised outcome', () => {
    expect(describeCheckNowOutcome('something_new').message).toBeTruthy()
  })
})

describe('describeFleetScope', () => {
  it('names the scope and both counts when the needs-attention filter is active', () => {
    // The reported confusion: a "2 / 5" headline above a 3-row table, with
    // nothing saying the table was filtered.
    expect(describeFleetScope({ visible: 3, total: 5, filter: NEEDS_ATTENTION_BUCKETS })).toBe(
      'Fleet · 3 of 5 · needs attention',
    )
  })

  it('states the full count when unfiltered', () => {
    expect(describeFleetScope({ visible: 5, total: 5, filter: null })).toBe('Fleet · all 5')
  })

  it('names the bucket when a single coverage segment is selected', () => {
    expect(describeFleetScope({ visible: 2, total: 5, filter: ['verified_current'] })).toBe(
      'Fleet · 2 of 5 · verified current',
    )
  })

  it('still reports counts for an arbitrary multi-bucket filter', () => {
    expect(describeFleetScope({ visible: 1, total: 5, filter: ['failing', 'paused'] })).toBe(
      'Fleet · 1 of 5 · filtered',
    )
  })
})
