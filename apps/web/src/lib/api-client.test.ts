import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/runtime-urls', () => ({ getApiBaseUrl: () => 'http://test' }))

import { ApiError, agentOpsApi, connectedAgentsApi, mcpOAuthApi, repositoriesApi } from './api-client'

const fetchMock = vi.fn()

function mockResponse(payload: unknown, init: Partial<Response> = {}) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => payload,
    ...init,
  } as unknown as Response
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('connectedAgentsApi', () => {
  it('lists connected agents from the expected endpoint', async () => {
    const payload = {
      agents: [
        { clientId: 'c1', clientName: 'Client 1', createdAt: '2026-01-01', lastUsedAt: null },
      ],
    }
    fetchMock.mockResolvedValue(mockResponse(payload))

    const result = await connectedAgentsApi.list()

    expect(result).toEqual(payload)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://test/api/me/connected-agents',
      expect.objectContaining({ credentials: 'include' }),
    )
  })

  it('revokes a connected agent with a URL-encoded client id', async () => {
    fetchMock.mockResolvedValue(mockResponse({ revoked: 1 }))

    const result = await connectedAgentsApi.revoke('client 1')

    expect(result).toEqual({ revoked: 1 })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://test/api/me/connected-agents/client%201',
      expect.objectContaining({ method: 'DELETE', credentials: 'include' }),
    )
  })

  it('throws an ApiError carrying the server error message on failure', async () => {
    fetchMock.mockResolvedValue(
      mockResponse(
        { error: 'nope' },
        { ok: false, status: 404, statusText: 'Not Found' },
      ),
    )

    await expect(connectedAgentsApi.list()).rejects.toBeInstanceOf(ApiError)
    await expect(connectedAgentsApi.list()).rejects.toMatchObject({
      status: 404,
      message: 'nope',
    })
  })
})

describe('mcpOAuthApi', () => {
  it('fetches the consent display for an encoded request token', async () => {
    const payload = {
      clientName: 'Acme CLI',
      scopes: ['repo:read'],
      repositoryCount: 2,
      user: { name: 'Ada', email: 'ada@example.com' },
    }
    fetchMock.mockResolvedValue(mockResponse(payload))

    const result = await mcpOAuthApi.getConsent('tok en')

    expect(result).toEqual(payload)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://test/api/mcp-oauth/consent?request=tok%20en',
      expect.objectContaining({ credentials: 'include' }),
    )
  })

  it('posts a consent decision and returns the redirect URI', async () => {
    fetchMock.mockResolvedValue(mockResponse({ redirectUri: 'http://app/cb' }))

    const result = await mcpOAuthApi.decideConsent('req', 'approve')

    expect(result).toEqual({ redirectUri: 'http://app/cb' })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://test/api/mcp-oauth/consent',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ request: 'req', decision: 'approve' }),
      }),
    )
  })
})

describe('agentOpsApi', () => {
  it('getDefaultMode GETs the default-mode endpoint', async () => {
    fetchMock.mockResolvedValue(mockResponse({ mode: 'agentic' }))
    expect(await agentOpsApi.getDefaultMode()).toEqual({ mode: 'agentic' })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://test/api/admin/agent-ops/default-mode',
      expect.objectContaining({ credentials: 'include' }),
    )
  })

  it('setDefaultMode PUTs the mode', async () => {
    fetchMock.mockResolvedValue(mockResponse({ mode: 'linear' }))
    await agentOpsApi.setDefaultMode('linear')
    expect(fetchMock).toHaveBeenCalledWith(
      'http://test/api/admin/agent-ops/default-mode',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ mode: 'linear' }) }),
    )
  })

  it('listRuns builds the query string from repositoryId + limit', async () => {
    fetchMock.mockResolvedValue(mockResponse({ runs: [] }))
    await agentOpsApi.listRuns({ repositoryId: 'r1', limit: 5 })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://test/api/admin/agent-ops/runs?repositoryId=r1&limit=5',
      expect.anything(),
    )
  })

  it('listRuns omits the query string when no params are given', async () => {
    fetchMock.mockResolvedValue(mockResponse({ runs: [] }))
    await agentOpsApi.listRuns()
    expect(fetchMock).toHaveBeenCalledWith('http://test/api/admin/agent-ops/runs', expect.anything())
  })

  it('getRun GETs a single run by id', async () => {
    fetchMock.mockResolvedValue(mockResponse({ run: {}, steps: [] }))
    await agentOpsApi.getRun('run-1')
    expect(fetchMock).toHaveBeenCalledWith('http://test/api/admin/agent-ops/runs/run-1', expect.anything())
  })
})

describe('repositoriesApi wiki mode', () => {
  it('getWikiMode GETs the wiki-mode endpoint', async () => {
    fetchMock.mockResolvedValue(mockResponse({ mode: 'agentic' }))
    expect(await repositoriesApi.getWikiMode('r1')).toEqual({ mode: 'agentic' })
    expect(fetchMock).toHaveBeenCalledWith('http://test/api/repositories/r1/wiki-mode', expect.anything())
  })

  it('setWikiMode PUTs the mode', async () => {
    fetchMock.mockResolvedValue(mockResponse({ mode: 'agentic' }))
    await repositoriesApi.setWikiMode('r1', 'agentic')
    expect(fetchMock).toHaveBeenCalledWith(
      'http://test/api/repositories/r1/wiki-mode',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ mode: 'agentic' }) }),
    )
  })

  it('regenerateWiki POSTs the mode when provided', async () => {
    fetchMock.mockResolvedValue(mockResponse({ jobId: 'j1', queue: 'mind-map' }))
    await repositoriesApi.regenerateWiki('r1', 'agentic')
    expect(fetchMock).toHaveBeenCalledWith(
      'http://test/api/repositories/r1/regenerate-wiki',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ mode: 'agentic' }) }),
    )
  })

  it('regenerateWiki sends no body when no mode is given', async () => {
    fetchMock.mockResolvedValue(mockResponse({ jobId: 'j1' }))
    await repositoriesApi.regenerateWiki('r1')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://test/api/repositories/r1/regenerate-wiki')
    expect(init.method).toBe('POST')
    expect(init.body).toBeUndefined()
  })
})
