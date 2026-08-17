import { describe, expect, it } from 'vitest'
import {
  describeError,
  formatDuration,
  formatOffset,
  formatRunStatus,
  formatStartedAt,
  formatTokens,
  isFailedStep,
  listStatusBadge,
  runStatusBadge,
} from './agent-run-format.js'

describe('formatRunStatus', () => {
  it('maps statuses to label + tone', () => {
    expect(formatRunStatus('succeeded')).toEqual({ label: 'clean', tone: 'ok' })
    expect(formatRunStatus('partial')).toEqual({ label: 'issues flagged', tone: 'warn' })
    expect(formatRunStatus('failed')).toEqual({ label: 'failed', tone: 'error' })
    expect(formatRunStatus('running')).toEqual({ label: 'running', tone: 'muted' })
  })
})

describe('describeError', () => {
  it('returns the message from an Error instance', () => {
    expect(describeError(new Error('boom'))).toBe('boom')
  })

  it('returns a raw string thrown value as-is', () => {
    expect(describeError('nope')).toBe('nope')
  })

  it('falls back to a generic message for non-Error, non-string values', () => {
    expect(describeError({ status: 500 })).toBe('Unexpected error')
    expect(describeError(null)).toBe('Unexpected error')
  })
})

describe('runStatusBadge', () => {
  it('maps run statuses to Title-case label + tone', () => {
    expect(runStatusBadge('running')).toEqual({ label: 'Running', tone: 'info' })
    expect(runStatusBadge('succeeded')).toEqual({ label: 'Clean', tone: 'ok' })
    expect(runStatusBadge('partial')).toEqual({ label: 'Partial', tone: 'warn' })
    expect(runStatusBadge('failed')).toEqual({ label: 'Failed', tone: 'error' })
    expect(runStatusBadge('weird')).toEqual({ label: 'weird', tone: 'muted' })
  })
})

describe('formatTokens', () => {
  it('formats counts with a compact k suffix', () => {
    expect(formatTokens(0)).toBe('0')
    expect(formatTokens(142)).toBe('142')
    expect(formatTokens(8400)).toBe('8.4k')
    expect(formatTokens(17000)).toBe('17k')
    expect(formatTokens(119000)).toBe('119k')
  })
})

describe('formatDuration', () => {
  it('renders seconds, and a dash for missing/zero latency', () => {
    expect(formatDuration(3200)).toBe('3.2s')
    expect(formatDuration(4000)).toBe('4.0s')
    expect(formatDuration(0)).toBe('—')
    expect(formatDuration(null)).toBe('—')
    expect(formatDuration(undefined)).toBe('—')
  })
})

describe('listStatusBadge', () => {
  it('maps run statuses to Running/Complete/Failed pills', () => {
    expect(listStatusBadge('running')).toEqual({ label: 'Running', tone: 'info' })
    expect(listStatusBadge('succeeded')).toEqual({ label: 'Complete', tone: 'ok' })
    expect(listStatusBadge('partial')).toEqual({ label: 'Complete', tone: 'ok' })
    expect(listStatusBadge('failed')).toEqual({ label: 'Failed', tone: 'error' })
  })
})

describe('formatStartedAt', () => {
  const now = new Date('2026-07-04T22:00:00')
  it('labels same-day, previous-day, and older dates', () => {
    expect(formatStartedAt(new Date('2026-07-04T18:51:00').toISOString(), now)).toBe('Today, 6:51 PM')
    expect(formatStartedAt(new Date('2026-07-03T18:18:00').toISOString(), now)).toBe('Yesterday, 6:18 PM')
    expect(formatStartedAt(new Date('2026-06-30T11:20:00').toISOString(), now)).toBe('Jun 30, 11:20 AM')
  })
})

describe('formatOffset', () => {
  it('renders seconds under a minute and m/s above', () => {
    expect(formatOffset(4000)).toBe('+4s')
    expect(formatOffset(48_000)).toBe('+48s')
    expect(formatOffset(125_000)).toBe('+2m 05s')
  })
})

describe('isFailedStep', () => {
  it('flags steps whose summary starts with "failed"', () => {
    expect(isFailedStep({ summary: 'failed internal-api' })).toBe(true)
    expect(isFailedStep({ summary: 'wrote overview' })).toBe(false)
  })

  it('flags steps carrying an error detail', () => {
    expect(isFailedStep({ summary: 'x', detail: { error: 'boom' } })).toBe(true)
    expect(isFailedStep({ summary: 'x', detail: { slug: 'a' } })).toBe(false)
    expect(isFailedStep({ summary: 'x', detail: null })).toBe(false)
  })
})
