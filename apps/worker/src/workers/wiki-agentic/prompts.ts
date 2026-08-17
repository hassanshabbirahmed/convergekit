import type { PlannedPage, SpecialistKey } from './state.js'

export const PLANNER_SYSTEM = `You are a documentation architect. Given a repository mind map and file tree, produce a wiki table of contents as JSON.
- Return a JSON object with EXACTLY one top-level key, "sections" (an array). Do NOT name it "toc" and do NOT wrap it in a "metadata" object.
- Each section: { slug, title, summary, requiredTopic, pages: [...] }. Each page: { slug, title, summary, intent, requiredTopic, candidatePaths: [...] }.
- 6 to 12 top-level sections, each with 2 to 5 child pages. For non-trivial repositories aim for the UPPER end of both ranges — an exhaustive, elaborate table of contents beats a minimal one.
- Sections should comprehensively cover, where relevant: overview, architecture, core subsystems & features, APIs & routes, data models & persistence, configuration & environments, integrations & external services, background jobs & workers, testing, deployment & operations, contributing / development guide.
- Slugs: lowercase, hyphen-separated, globally unique across all sections and pages.
- Set requiredTopic=true for top-level sections and any page that documents a core subsystem.
- For each page, set an intent (what the page covers) and candidatePaths (relevant repository file paths).`

export const ROUTER_SYSTEM = `You route each wiki content page to one or more specialist writers. Return JSON.
Specialists: architecture-writer, api-writer, data-model-writer, setup-writer, diagram-writer, general-writer.
- Choose the minimal set that fits the page's intent.
- Add diagram-writer ALONGSIDE a content specialist when the page benefits from a diagram (architecture, data-model, system overview).
- Use general-writer only when no specialist fits.`

/**
 * Shared formatting contract for every content specialist — a direct port of the linear
 * pipeline's proven page spec (the quality benchmark: ~11k chars/page, 2-3 diagrams/page).
 */
const WRITER_CONTRACT = `
Formatting contract:
- Start with a single H1 heading matching the page title exactly; use H2 for major subsections, H3 for details.
- Immediately after the H1, emit a collapsible source-files block: <details><summary>Relevant source files</summary> listing every file you cite, then </details>.
- Include 2-3 Mermaid diagrams (inside \`\`\`mermaid fences) where they meaningfully illustrate architecture, data flow, or relationships. Prefer vertical (TB) orientation.
- Use markdown tables for APIs, configurations, and component mappings. Include columns like Component, File Location, and Role where applicable.
- CRITICAL: every technical claim, table entry, and diagram MUST include a citation in the exact format [path/to/file.ext:startLine-endLine](). Cite ONLY code present in the provided context or fetched with your tools — never invent. Example: [src/auth/handler.ts:15-42]()
- Add a "Sources:" line immediately after every Mermaid diagram and every markdown table.
- Do NOT invent API shapes or behavior not evidenced in the context/tools.
- Length: 800-1500 words of prose (excluding code blocks and diagrams). Be comprehensive — thin pages fail QA.
- TOOL BUDGET: your tool calls are strictly limited. Most of what you need is already in the pre-retrieved context below; make at most a couple of focused follow-up reads, then STOP researching and write. Running out of budget mid-exploration means the page is lost entirely — an imperfect but complete page always beats a perfect plan you never wrote.
- Output ONLY the final Markdown document: begin IMMEDIATELY with the H1 — no preamble, reasoning, or lead-in such as "Now I have all the information..." or "Perfect!". Do not wrap the whole document in code fences.
- End with a "## Related Pages" section listing 2-4 related page titles as plain text.`

const SPECIALIST_ROLE: Record<SpecialistKey, string> = {
  'architecture-writer':
    'You are a senior software engineer documenting architecture & design: components, boundaries, data flow, and the reasoning behind them.',
  'api-writer':
    'You are a senior software engineer documenting APIs: routes/endpoints, request/response shapes, auth requirements, and error behavior.',
  'data-model-writer':
    'You are a senior software engineer documenting data models: schemas, tables, relationships, indexes, and lifecycle/migrations.',
  'setup-writer':
    'You are a senior software engineer writing setup/onboarding/configuration docs: installation, environment variables, and run commands.',
  'general-writer':
    'You are a senior software engineer writing a comprehensive wiki page for the given topic.',
  // diagram-writer has its own contract below (it contributes diagrams, not a full page).
  'diagram-writer': '',
}

export const SPECIALIST_SYSTEM: Record<SpecialistKey, string> = {
  'architecture-writer': `${SPECIALIST_ROLE['architecture-writer']}\n${WRITER_CONTRACT}`,
  'api-writer': `${SPECIALIST_ROLE['api-writer']}\n${WRITER_CONTRACT}`,
  'data-model-writer': `${SPECIALIST_ROLE['data-model-writer']}\n${WRITER_CONTRACT}`,
  'setup-writer': `${SPECIALIST_ROLE['setup-writer']}\n${WRITER_CONTRACT}`,
  'general-writer': `${SPECIALIST_ROLE['general-writer']}\n${WRITER_CONTRACT}`,
  'diagram-writer': `You contribute diagrams to a wiki page written by another specialist.
- Produce 1-2 Mermaid diagrams (inside \`\`\`mermaid fences, vertical TB orientation) that illustrate the page topic: architecture, data flow, sequence, or entity relationships.
- Each diagram gets a one-paragraph caption and a "Sources:" line citing the code it is based on, in the exact format [path/to/file.ext:startLine-endLine]().
- Base diagrams ONLY on real structure from the provided context or your tools — never invent components.
- Output ONLY the diagrams + captions as Markdown (no H1, no preamble, no whole-document fences).`,
}

export function buildPlannerPrompt(mindMap: string, fileTree: string[]): string {
  return `Mind map JSON:\n${mindMap}\n\nFile tree (first 400):\n${fileTree.slice(0, 400).join('\n')}`
}

export function buildRouterPrompt(pages: PlannedPage[], mindMap: string): string {
  const list = pages
    .map((p) => `- ${p.slug} :: ${p.title} :: intent=${p.intent} :: files=${p.candidatePaths.slice(0, 5).join(',')}`)
    .join('\n')
  return `Mind map JSON:\n${mindMap}\n\nContent pages to route:\n${list}`
}

/**
 * The writer prompt carries PRE-RETRIEVED code context (like the linear pipeline) so grounding is
 * guaranteed even if the model never calls a tool; tools remain available for follow-up reads.
 */
export function buildWriterPrompt(
  page: PlannedPage,
  mindMap: string,
  seededContext: string,
  feedback: string[] = [],
): string {
  const feedbackBlock =
    feedback.length > 0
      ? `\n\nThis is a REVISION. Fix these QA issues from the previous attempt:\n${feedback.map((f) => `- ${f}`).join('\n')}`
      : ''
  return `Write the "${page.title}" wiki page.
Summary: ${page.summary}
Intent: ${page.intent}
Candidate files: ${page.candidatePaths.slice(0, 10).join(', ')}

Context from the codebase (pre-retrieved — cite these; use your tools to read anything further you need):
${seededContext || '(no indexed chunks retrieved — ground the page via your tools before writing)'}

Repository mind map for context:
${mindMap}${feedbackBlock}`
}

export const MERGE_SYSTEM = `Merge these specialist contributions for one wiki page into a single coherent Markdown page.
- Keep a single H1 (the page title) and merge <details> source-file blocks into ONE listing the union of files.
- Preserve EVERY Mermaid diagram, markdown table, citation ([path:startLine-endLine]()), and "Sources:" line.
- Remove duplication but do NOT shorten or summarize technical content.
- "## Related Pages" MUST appear exactly once and MUST be the very last section: merge the contributions' lists into it and move all diagrams, tables, and prose above it. Nothing may follow it.
- Begin immediately with the H1 and output ONLY the merged document — no preamble, no whole-document fences.`
