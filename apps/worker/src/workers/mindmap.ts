import { eq } from 'drizzle-orm'
import { type Job, Worker } from 'bullmq'
import { generateText } from 'ai'
import { db, documents } from '@convergekit/db'
import { upsertDocument } from '@convergekit/db'
import { getModel } from '@convergekit/ai'
import { type MindMapJobData, QUEUE_NAMES, WORKER_CONFIG, redis, wikiGenerationQueue } from '@convergekit/queues'
import { getModelOptionsForRepo } from '../lib/ai.js'
import { logger } from '../logger.js'
import { isFatalProviderError } from '../lib/fatal-error.js'

const MINDMAP_PATH = '__mindmap__'
const MAX_MINDMAP_FILES = 400
const MAX_MINDMAP_CHARS = 14_000

function buildMindMapFileInventory(
  docs: Array<{ path: string; programmingLanguage: string | null }>,
): { inventory: string; displayedFileCount: number; totalFileCount: number; omittedFileCount: number } {
  const lines = docs
    .filter((d) => d.path !== MINDMAP_PATH)
    .map((d) => `${d.path}${d.programmingLanguage ? ` [${d.programmingLanguage}]` : ''}`)

  const selected: string[] = []
  let totalChars = 0

  for (const line of lines) {
    const nextChars = totalChars + line.length + 1
    if (selected.length >= MAX_MINDMAP_FILES || (selected.length > 0 && nextChars > MAX_MINDMAP_CHARS)) {
      break
    }
    selected.push(line)
    totalChars = nextChars
  }

  const omittedFileCount = lines.length - selected.length
  const suffix = omittedFileCount > 0
    ? `\n... truncated ${omittedFileCount} additional files to keep the request concise`
    : ''

  return {
    inventory: selected.join('\n') + suffix,
    displayedFileCount: selected.length,
    totalFileCount: lines.length,
    omittedFileCount,
  }
}

async function processMindMap(job: Job<MindMapJobData>): Promise<void> {
  const { repositoryId, branchId } = job.data

  // Load all document paths for this branch
  const docs = await db
    .select({ path: documents.path, programmingLanguage: documents.programmingLanguage })
    .from(documents)
    .where(eq(documents.branchId, branchId))

  if (docs.length === 0) throw new Error(`No documents found for branch ${branchId}`)

  await job.updateProgress(20)

  const {
    inventory,
    displayedFileCount,
    totalFileCount,
    omittedFileCount,
  } = buildMindMapFileInventory(docs)

  const modelOptions = await getModelOptionsForRepo(repositoryId)

  // The mind map gates the whole wiki pipeline (spec addendum D9): bound the call with a timeout
  // and retry once on transient garbage (empty text, whitespace body, unparseable JSON) — all
  // observed provider behaviours a fresh call usually clears. Fatal/auth errors fail fast.
  const MINDMAP_TIMEOUT_MS = 180_000
  let cleaned = ''
  for (let attempt = 1; ; attempt++) {
    try {
      const { text, reasoningText } = await generateText({
        model: getModel('mindmap', modelOptions),
        system: `You are a code repository analyst. Return ONLY valid JSON, no prose, no markdown fences, no explanation. Given a list of file paths, produce a hierarchical JSON mind map with this exact schema: { "name": string, "description": string, "children": [{ "name": string, "description": string, "files": string[], "children"?: [...] }] }`,
        prompt: `Repository file inventory (${displayedFileCount} of ${totalFileCount} files shown${omittedFileCount > 0 ? ', truncated for brevity' : ''}):\n${inventory}`,
        // qwen3.5-9b (thinking model) may spend 1000-3000 tokens on internal reasoning
        // before producing output — maxOutputTokens must cover reasoning + JSON output
        maxOutputTokens: 8192,
        temperature: 0,
        abortSignal: AbortSignal.timeout(MINDMAP_TIMEOUT_MS),
      })
      // Thinking models may return content in `reasoning` when `text` is empty
      const raw = text || reasoningText || ''
      if (!raw) {
        throw new Error('LLM returned empty response for mindmap generation — check model is loaded and maxOutputTokens is sufficient')
      }
      // Strip markdown fences the model sometimes wraps around JSON
      cleaned = raw.replace(/^```(?:json)?\s*/m, '').replace(/```\s*$/m, '').trim()
      JSON.parse(cleaned)
      break
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const transient = err instanceof SyntaxError || msg.includes('empty response') || msg.includes('Invalid JSON')
      if (attempt >= 2 || !transient || isFatalProviderError(err)) throw err
      logger.warn({ repositoryId, attempt, err: msg }, 'Mindmap generation returned invalid output — retrying once')
    }
  }

  await job.updateProgress(80)

  await upsertDocument(branchId, MINDMAP_PATH, {
    content: cleaned,
    programmingLanguage: null,
    docLanguage: 'en',
    updatedAt: new Date(),
  })

  await job.updateProgress(100)
  logger.info({
    repositoryId,
    branchId,
    fileCount: totalFileCount,
    displayedFileCount,
    omittedFileCount,
  }, 'Mind map generated')

  // Trigger wiki generation now that the mindmap is ready (forward the mode snapshot)
  await wikiGenerationQueue.add('generate', { repositoryId, branchId, wikiMode: job.data.wikiMode })
}

export function createMindMapWorker(): Worker<MindMapJobData> {
  const config = WORKER_CONFIG[QUEUE_NAMES.MIND_MAP]

  const worker = new Worker<MindMapJobData>(
    QUEUE_NAMES.MIND_MAP,
    processMindMap,
    {
      connection: redis,
      concurrency: config.concurrency,
      limiter: config.limiter,
    },
  )

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, repositoryId: job?.data.repositoryId, err }, 'Mind map job failed')
  })

  return worker
}
