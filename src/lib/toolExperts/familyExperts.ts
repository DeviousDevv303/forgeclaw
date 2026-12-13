// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Family experts: what a schema cannot say. The GitHub expert turns a pasted GitHub URL into the repository path (and its
// branch), strips "./" and "/" and an "owner/repo/" prefix, and splits "owner/repo" sent as the repo. The shell expert turns
// a command sent as a list into one line and strips a "$ " prompt and code fences. The search expert trims a query to what a
// search engine reads.

import type { Correction, ExpertEnv, ExpertToolDef } from './types'

const GITHUB_URL = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/(?:blob|tree)\/([^/\s]+)\/(.+?)(?:[?#].*)?$/i
const RAW_URL = /^https?:\/\/raw\.githubusercontent\.com\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/(.+?)(?:[?#].*)?$/i

export function reviewGithub(tool: ExpertToolDef, input: Record<string, unknown>, env: ExpertEnv): { input: Record<string, unknown>; corrections: Correction[] } {
  if (!tool.name.startsWith('github_')) return { input, corrections: [] }
  const properties = tool.parameters?.properties ?? {}
  const corrections: Correction[] = []
  const out = { ...input }
  if (typeof out.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(out.repo) && 'owner' in properties) {
    const [owner, repo] = out.repo.split('/')
    if (!out.owner || out.owner === owner) {
      out.owner = owner; out.repo = repo
      corrections.push({ expert: 'github', rule: `split-repo:${tool.name}`, note: `${tool.name}: "owner/repo" goes in two fields, owner and repo.` })
    }
  }
  if (typeof out.path === 'string' && 'path' in properties) {
    const original = out.path
    let path = original.trim()
    const url = GITHUB_URL.exec(path) ?? RAW_URL.exec(path)
    if (url) {
      const [, owner, repo, ref, rest] = url
      path = decodeURIComponent(rest)
      if ('owner' in properties && !out.owner) out.owner = owner
      if ('repo' in properties && !out.repo) out.repo = repo.replace(/\.git$/, '')
      for (const key of ['branch', 'ref']) if (key in properties && !out[key]) out[key] = ref
    }
    path = path.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '')
    const owner = String(out.owner || env.owner || ''); const repo = String(out.repo || env.repo || '')
    if (owner && repo && path.toLowerCase().startsWith(`${owner}/${repo}/`.toLowerCase())) path = path.slice(owner.length + repo.length + 2)
    if (path !== original) {
      out.path = path
      corrections.push({ expert: 'github', rule: url ? `url-to-path:${tool.name}` : `path-normalize:${tool.name}`, note: `${tool.name}.path is the path inside the repository (e.g. "src/App.tsx"), not a URL or an absolute path.` })
    }
  }
  return { input: out, corrections }
}

export function reviewShell(tool: ExpertToolDef, input: Record<string, unknown>): { input: Record<string, unknown>; corrections: Correction[] } {
  if (tool.name !== 'shell_exec') return { input, corrections: [] }
  const out = { ...input }
  const corrections: Correction[] = []
  if (Array.isArray(out.command) && out.command.every(part => typeof part === 'string')) {
    out.command = (out.command as string[]).join(' ')
    corrections.push({ expert: 'shell', rule: 'shell:array-command', note: 'shell_exec.command is one command line (a string), not a list.' })
  }
  if (typeof out.command === 'string') {
    const cleaned = out.command.trim().replace(/^```(?:bash|sh|shell)?\s*/i, '').replace(/\s*```$/, '').replace(/^\$\s+/, '').trim()
    if (cleaned !== out.command) {
      out.command = cleaned
      corrections.push({ expert: 'shell', rule: 'shell:strip-prompt', note: 'shell_exec.command is the bare command: no "$ " prompt and no code fences.' })
    }
  }
  return { input: out, corrections }
}

const MAX_QUERY_CHARS = 300
export function reviewSearch(tool: ExpertToolDef, input: Record<string, unknown>): { input: Record<string, unknown>; corrections: Correction[] } {
  if (tool.name !== 'web_search' && tool.name !== 'github_search_code') return { input, corrections: [] }
  if (typeof input.query !== 'string') return { input, corrections: [] }
  const flat = input.query.replace(/\s+/g, ' ').trim()
  const trimmed = flat.length > MAX_QUERY_CHARS ? flat.slice(0, MAX_QUERY_CHARS).replace(/\s+\S*$/, '') : flat
  if (trimmed === input.query) return { input, corrections: [] }
  const corrections: Correction[] = flat.length > MAX_QUERY_CHARS
    ? [{ expert: 'search', rule: `search:long-query:${tool.name}`, note: `${tool.name}.query should be a short search (under ${MAX_QUERY_CHARS} characters), not a paragraph.` }]
    : []
  return { input: { ...input, query: trimmed }, corrections }
}
