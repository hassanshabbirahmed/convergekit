const WHOLE_DOCUMENT_FENCE_RE = /^\s*```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/
const FIRST_HEADING_RE = /^#{1,6}\s/m

/**
 * Drop conversational preamble a tool-using model emits before the document proper
 * (e.g. "Now I have all the information I need: \n\n# Title ..."). If the text contains a
 * Markdown heading, everything before the FIRST one is lead-in chatter. If there is no
 * heading at all, leave the text untouched — don't risk emptying an otherwise valid page.
 */
export function stripLeadingPreamble(content: string): string {
  const idx = content.search(FIRST_HEADING_RE)
  return idx > 0 ? content.slice(idx) : content
}

/**
 * A writer result only counts as a document when it contains a Markdown heading. A tool-using
 * model that exhausts its step budget mid-exploration returns its narration instead ("Let me get
 * the full embeddings file..."), which is non-empty and would otherwise be published as a 60-char
 * "page". Callers treat a false here as a writer failure so the page can be retried/flagged.
 */
export function isDocumentLike(content: string): boolean {
  return FIRST_HEADING_RE.test(content)
}

export function sanitizeGeneratedWikiContent(content: string): string {
  const stripped = content.match(WHOLE_DOCUMENT_FENCE_RE)?.[1] ?? content
  const sanitized = stripLeadingPreamble(stripped.trim()).trim()

  if (!sanitized) {
    throw new Error('Wiki generation returned empty content')
  }

  return sanitized
}
