function matching(text: string, projects: string[]): string[] {
  const typed = /(?:^| )#([\w-]*)$/.exec(text)?.[1].toLowerCase()
  if (typed === undefined) return []
  return projects.filter((project) => project.startsWith(typed) && project !== typed).slice(0, 5)
}

/** What Tab would finish, in words. */
export function suggestion(text: string, projects: string[]): string | null {
  const matches = matching(text, projects)
  return matches.length === 0 ? null : `Tab for ${matches.map((project) => `#${project}`).join('  ')}`
}

/** Tab finishes a project that has been used before. */
export function completeProject(
  event: React.KeyboardEvent,
  text: string,
  projects: string[],
  setText: (text: string) => void,
) {
  const [first] = matching(text, projects)
  if (event.key !== 'Tab' || event.shiftKey || first === undefined) return
  event.preventDefault()
  setText(`${text.replace(/#[\w-]*$/, '')}#${first} `)
}
