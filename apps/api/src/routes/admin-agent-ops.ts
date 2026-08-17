import { Hono } from 'hono'
import { getAgentRunWithSteps, getWikiDefaultMode, listAgentRuns, setWikiDefaultMode } from '@convergekit/db'

// `/admin/*` is already gated by requireAuth + requireAdmin in app.ts — do NOT re-apply auth here.
export const adminAgentOpsRoutes = new Hono()

adminAgentOpsRoutes.get('/default-mode', async (c) => {
  return c.json({ mode: await getWikiDefaultMode() })
})

adminAgentOpsRoutes.put('/default-mode', async (c) => {
  const { mode } = await c.req.json<{ mode: 'linear' | 'agentic' }>()
  if (mode !== 'linear' && mode !== 'agentic') return c.json({ error: 'Invalid mode' }, 400)
  await setWikiDefaultMode(mode)
  return c.json({ mode })
})

adminAgentOpsRoutes.get('/runs', async (c) => {
  const repositoryId = c.req.query('repositoryId') || undefined
  const limit = Math.min(Number(c.req.query('limit') ?? 20) || 20, 100)
  return c.json({ runs: await listAgentRuns({ repositoryId, limit }) })
})

adminAgentOpsRoutes.get('/runs/:runId', async (c) => {
  const result = await getAgentRunWithSteps(c.req.param('runId'))
  if (!result) return c.json({ error: 'Run not found' }, 404)
  return c.json(result)
})
