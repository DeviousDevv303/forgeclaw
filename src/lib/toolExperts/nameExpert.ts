// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Name expert: a call to a tool name ForgeClaw does not have ("read_file", "bash", "functions.web_search", "githubReadFile")
// is mapped to the one tool it clearly means. Only an unambiguous match is used; anything else is left for the offer check
// (toolCallRefusal) to refuse with the list of tools that exist.

import type { Correction, ExpertEnv } from './types'

/** Common names models use for ForgeClaw's tools (from other agent frameworks' vocabularies). */
const NAME_ALIASES: Readonly<Record<string, string>> = {
  read_file: 'github_read_file', readfile: 'github_read_file', get_file: 'github_read_file', open_file: 'github_read_file', view_file: 'github_read_file', file_read: 'github_read_file', get_file_contents: 'github_read_file',
  list_files: 'github_list_files', list_directory: 'github_list_files', list_dir: 'github_list_files', ls: 'github_list_files', get_directory: 'github_list_files',
  search_code: 'github_search_code', code_search: 'github_search_code', grep: 'github_search_code', search_repo: 'github_search_code', search_repository: 'github_search_code',
  write_file: 'github_write_file', create_file: 'github_write_file', update_file: 'github_write_file', edit_file: 'github_write_file',
  search: 'web_search', search_web: 'web_search', websearch: 'web_search', google: 'web_search', google_search: 'web_search', internet_search: 'web_search', bing_search: 'web_search', duckduckgo: 'web_search', search_internet: 'web_search',
  bash: 'shell_exec', shell: 'shell_exec', run_shell: 'shell_exec', execute_command: 'shell_exec', run_command: 'shell_exec', terminal: 'shell_exec', exec: 'shell_exec', run_bash: 'shell_exec', execute_shell: 'shell_exec',
  fetch: 'http_fetch', http_get: 'http_fetch', fetch_url: 'http_fetch', get_url: 'http_fetch', fetch_webpage: 'http_fetch', web_fetch: 'http_fetch',
  browse: 'browser_run', browser: 'browser_run', open_url: 'browser_run', navigate: 'browser_run', browse_web: 'browser_run',
  repo_state: 'github_repo_state', repository_state: 'github_repo_state', get_repo_state: 'github_repo_state',
  create_image: 'generate_image', make_image: 'generate_image', image_generate: 'generate_image', draw_image: 'generate_image', text_to_image: 'generate_image',
  describe_image: 'analyze_image', vision: 'analyze_image', look_at_image: 'analyze_image', analyze_photo: 'analyze_image', image_analysis: 'analyze_image',
  weather: 'weather_forecast', get_weather: 'weather_forecast',
  research: 'deep_research', deep_search: 'deep_research',
  create_issue: 'github_create_issue', open_issue: 'github_create_issue',
  run_workflow: 'github_run_workflow', dispatch_workflow: 'github_run_workflow',
  merge_pr: 'github_merge_pr', merge_pull_request: 'github_merge_pr',
  list_prs: 'github_list_prs', list_pull_requests: 'github_list_prs',
  pr_info: 'github_pr_info', get_pr: 'github_pr_info',
  read_issue: 'github_read_issue', get_issue: 'github_read_issue',
  run_status: 'github_get_run_status', run_logs: 'github_get_run_logs',
  javascript: 'run_js', run_javascript: 'run_js', eval_js: 'run_js',
  sub_agent: 'spawn_agent', subagent: 'spawn_agent', delegate: 'spawn_agent',
}

/** lower snake case, no namespace prefix: "functions.webSearch" → "web_search". */
export function canonicalToolName(name: string): string {
  return name.trim()
    .replace(/^(?:functions|function|tools|tool|default_api|api)[.:/]/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s\-.]+/g, '_')
    .toLowerCase()
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]; row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = cur
    }
  }
  return row[b.length]
}

export function reviewToolName(name: string, env: ExpertEnv): { name: string; correction?: Correction } {
  const known = new Set(env.tools.map(t => t.name))
  if (known.has(name)) return { name }
  // Only an offered tool is a valid target when the offer is known: renaming to a tool that was not offered helps nobody.
  const allowed = (target: string) => known.has(target) && (!env.offered || env.offered.has(target))
  const fixed = (target: string, why: string) => ({ name: target, correction: { expert: 'name' as const, rule: `name:${name}->${target}`, note: `"${name}" is not a ForgeClaw tool; ${why} "${target}".` } })
  const canonical = canonicalToolName(name)
  if (allowed(canonical)) return fixed(canonical, 'its exact spelling is')
  const alias = NAME_ALIASES[canonical]
  if (alias && allowed(alias)) return fixed(alias, 'the tool for that is')
  if (allowed(`github_${canonical}`)) return fixed(`github_${canonical}`, 'the tool for that is')
  if (canonical.length >= 6) {
    const candidates = [...known].filter(allowed).map(t => ({ t, d: editDistance(canonical, t) })).filter(c => c.d <= 2).sort((x, y) => x.d - y.d)
    if (candidates.length && (candidates.length === 1 || candidates[0].d < candidates[1].d)) return fixed(candidates[0].t, 'the closest tool is')
  }
  return { name }
}
