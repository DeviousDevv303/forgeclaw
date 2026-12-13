// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Argument expert: checks a call's arguments against the tool's own schema (FORGE_TOOLS parameters) and fixes what has one
// clear meaning: a misspelt or synonym key (file → path, q → query, startLine → start_line), a number sent as text, "true"
// as a boolean, a JSON object sent as a string, one value where a list is expected. A required argument that is missing and
// cannot be inferred is refused with the argument's own description, so the next call can be right.

import type { Correction, ExpertEnv, ExpertParam, ExpertToolDef } from './types'

/** Synonyms models use for a parameter, by the parameter's real name. Used only when the real name is in the schema. */
const KEY_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  path: ['file', 'filepath', 'file_path', 'filename', 'file_name', 'path_name', 'filepath_name', 'dir', 'directory', 'folder'],
  query: ['q', 'search', 'search_query', 'search_term', 'term', 'keywords', 'search_string', 'query_string'],
  command: ['cmd', 'shell', 'script', 'bash', 'command_line', 'commandline', 'shell_command'],
  url: ['link', 'href', 'uri', 'website', 'page', 'page_url', 'web_url'],
  task: ['prompt', 'question', 'instruction', 'instructions', 'request', 'goal'],
  content: ['contents', 'file_content', 'file_contents', 'text', 'body', 'data'],
  message: ['commit_message', 'msg', 'commit_msg'],
  branch: ['ref', 'branch_name'],
  title: ['name', 'subject', 'heading'],
  start_line: ['line', 'from_line', 'line_start', 'offset'],
  location: ['city', 'place', 'where'],
  image_url: ['image', 'img', 'picture', 'photo', 'image_uri'],
}

export function canonicalKey(key: string): string {
  return key.trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s\-.]+/g, '_').toLowerCase()
}

function coerce(value: unknown, param: ExpertParam): { ok: boolean; value: unknown; changed: boolean } {
  const t = param.type
  if (value === null || value === undefined) return { ok: true, value, changed: false }
  if ((t === 'number' || t === 'integer') && typeof value === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/.test(value)) {
    const n = Number(value)
    return { ok: true, value: t === 'integer' ? Math.trunc(n) : n, changed: true }
  }
  if (t === 'boolean' && typeof value === 'string' && /^(true|false|yes|no)$/i.test(value.trim())) {
    return { ok: true, value: /^(true|yes)$/i.test(value.trim()), changed: true }
  }
  if (t === 'string' && (typeof value === 'number' || typeof value === 'boolean')) return { ok: true, value: String(value), changed: true }
  if (t === 'array' && !Array.isArray(value)) {
    if (typeof value === 'string' && /^\s*\[/.test(value)) {
      try { const parsed = JSON.parse(value) as unknown; if (Array.isArray(parsed)) return { ok: true, value: parsed, changed: true } } catch { /* not JSON: wrapped below */ }
    }
    return { ok: true, value: [value], changed: true }
  }
  if (t === 'object' && typeof value === 'string' && /^\s*\{/.test(value)) {
    try { const parsed = JSON.parse(value) as unknown; if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ok: true, value: parsed, changed: true } } catch { /* left as sent */ }
  }
  if (param.enum && typeof value === 'string' && !param.enum.includes(value)) {
    const match = param.enum.find(option => option.toLowerCase() === value.trim().toLowerCase())
    if (match) return { ok: true, value: match, changed: true }
  }
  return { ok: true, value, changed: false }
}

export function reviewArguments(tool: ExpertToolDef, input: Record<string, unknown>, env: ExpertEnv): { input: Record<string, unknown>; corrections: Correction[]; refusal?: string } {
  const properties = tool.parameters?.properties ?? {}
  const names = Object.keys(properties)
  if (!names.length) return { input, corrections: [] }
  const corrections: Correction[] = []
  const out: Record<string, unknown> = { ...input }

  // 1. Keys: exact spelling first (startLine → start_line), then a synonym, only when the result is a schema key the call lacks.
  for (const key of Object.keys(input)) {
    if (key in properties) continue
    const canonical = canonicalKey(key)
    let target: string | undefined = canonical in properties ? canonical : undefined
    if (!target) target = names.find(name => KEY_SYNONYMS[name]?.includes(canonical))
    if (!target || target in out) continue
    out[target] = out[key]
    delete out[key]
    corrections.push({ expert: 'arguments', rule: `alias:${tool.name}:${canonical}->${target}`, note: `${tool.name} takes "${target}", not "${key}".` })
  }

  // 2. Types the schema states.
  for (const name of names) {
    if (!(name in out)) continue
    const result = coerce(out[name], properties[name])
    if (result.changed) {
      out[name] = result.value
      corrections.push({ expert: 'arguments', rule: `coerce:${tool.name}:${name}:${properties[name].type}`, note: `${tool.name}.${name} is a ${properties[name].type}.` })
    }
  }

  // 3. Required arguments: owner and repo default to this repository; anything else must come from the model.
  const missing = (tool.parameters?.required ?? []).filter(name => {
    const value = out[name]
    return value === undefined || value === null || (typeof value === 'string' && !value.trim())
  })
  for (const name of [...missing]) {
    const fill = name === 'owner' ? env.owner : name === 'repo' ? env.repo : undefined
    if (fill) {
      out[name] = fill
      missing.splice(missing.indexOf(name), 1)
      corrections.push({ expert: 'arguments', rule: `default:${tool.name}:${name}`, note: `${tool.name}.${name} defaults to ${fill}.` })
    }
  }
  if (missing.length) {
    const wanted = missing.map(name => `"${name}" (${properties[name]?.type ?? 'value'}${properties[name]?.description ? `: ${properties[name].description}` : ''})`).join('; ')
    const example = JSON.stringify(Object.fromEntries((tool.parameters?.required ?? []).map(name => [name, out[name] ?? `<${name}>`])))
    return {
      input: out, corrections,
      refusal: `[TOOL ERROR] ${tool.name} was not run: missing ${wanted}. Call ${tool.name} again with ${example}.`,
    }
  }
  return { input: out, corrections }
}
