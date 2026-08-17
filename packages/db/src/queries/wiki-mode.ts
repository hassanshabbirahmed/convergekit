export type WikiMode = 'linear' | 'agentic'

/** Pure: derive the effective default from the app_settings row value blob. */
export function resolveWikiMode(value: unknown): WikiMode {
  const mode = (value as { wikiDefaultMode?: unknown } | null)?.wikiDefaultMode
  return mode === 'agentic' ? 'agentic' : 'linear'
}
