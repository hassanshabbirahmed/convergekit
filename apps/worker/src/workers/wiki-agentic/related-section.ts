const SECTION_BOUNDARY_RE = /^\s*(?:#{1,6}\s|```)/

/**
 * Split the text beginning at a "## Related Pages" heading into [list, trailing].
 *
 * The list ends at the next heading or code fence. A merged page can carry another specialist's
 * contribution (typically a diagram) BELOW Related Pages, and title-linking that trailing content
 * rewrites each Mermaid line into `[line](slug)`, which breaks the diagram at render time.
 * Joining the two halves with a newline reproduces the input exactly.
 */
export function splitRelatedPagesSection(section: string): [list: string, trailing: string] {
  const lines = section.split('\n')
  const boundary = lines.findIndex((line, i) => i > 0 && SECTION_BOUNDARY_RE.test(line))
  if (boundary === -1) return [section, '']
  return [lines.slice(0, boundary).join('\n'), lines.slice(boundary).join('\n')]
}
