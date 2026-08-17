import { createRepositoryWorker } from './workers/repository.js'
import { createIncrementalWorker } from './workers/incremental.js'
import { createTranslationWorker } from './workers/translation.js'
import { createMindMapWorker } from './workers/mindmap.js'
import { createWikiWorker } from './workers/wiki.js'
import { scheduleIncrementalJobs } from './scheduler.js'
import { failOrphanedAgentRuns } from '@convergekit/db'
import { logger } from './logger.js'

const workers = [
  createRepositoryWorker(),
  createIncrementalWorker(),
  createTranslationWorker(),
  createMindMapWorker(),
  createWikiWorker(),
]

logger.info({ count: workers.length }, 'Workers started')

// Register repeatable incremental sync jobs for all active repositories
scheduleIncrementalJobs().catch((err) => {
  logger.error({ err }, 'Failed to schedule incremental jobs')
})

// Boot sweep: fail any agent runs left 'running' by a crashed worker (single-process deploy).
failOrphanedAgentRuns().catch((err) => {
  logger.error({ err }, 'Failed to sweep orphaned agent runs')
})

async function shutdown(): Promise<void> {
  logger.info('Shutting down workers...')
  await Promise.all(workers.map((w) => w.close()))
  process.exit(0)
}

process.on('SIGTERM', () => { void shutdown() })
process.on('SIGINT', () => { void shutdown() })
