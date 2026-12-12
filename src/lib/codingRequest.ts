// Coding-intent detection (owner directive 2026-12-07): "anytime there's a coding call, I want it
// to reach the coding model by itself." The router (providerRouter.ts) sends a turn this returns
// true for to the relay's coding model; everything else stays on the selected provider (Qwen by
// default). Deliberately conservative: a miss falls back to Qwen, which still answers; a false
// positive would send ordinary chat to the coding model, so prose requests are excluded.

const LANGUAGES = '(?:python|javascript|typescript|java|c\\+\\+|c#|csharp|rust|golang|lua|luau|gdscript|html|css|sql|bash|powershell|kotlin|swift|php|ruby|react|node(?:\\.js)?|unity|godot|pygame|roblox|scratch)'
const CODE_NOUNS = '(?:code|script|function|program|app|application|game|video ?game|website|web ?page|web ?app|component|class|module|api|endpoint|bot|algorithm|regex|sql query|loop|bug|compile error|syntax error|stack ?trace|unit tests?)'
const CODE_VERBS = '(?:write|code|build|make|create|program|implement|fix|debug|refactor|optimi[sz]e|port|convert|add|finish|continue)'
const PROSE = /\b(?:story|stories|essay|poem|letter|song|lyrics|email|speech|report|summary|book|novel|homework answer|paragraph|caption|tweet)\b/i
const ERROR_SIGNATURES = /\b(?:Traceback \(most recent call last\)|SyntaxError|TypeError|ReferenceError|IndentationError|NameError|NullPointerException|undefined is not a function|segmentation fault|npm ERR!|error TS\d+|Uncaught \w+Error)/
const SPANISH = /\b(?:haz|hazme|crea|créame|creame|escribe|escríbeme|arregla|programa|programame|prográmame)\b.{0,60}\b(?:código|codigo|programa|script|función|funcion|juego|videojuego|página web|pagina web|aplicación|aplicacion)\b/i
const REPO_FILE_PATH = /(?:^|[\s`'"(])(?:\.{0,2}\/)?(?:src|app|lib|test|tests|packages?|components?|pages?|server|client|scripts|docs|public|api|config)(?:\/[\w.-]+)+\.[A-Za-z0-9]{1,12}\b/i
const REPO_CHANGE_LANGUAGE = /\b(?:fix|change|modify|update|edit|refactor|patch|repair)\b/i
const REPO_TEST_OR_PR_LANGUAGE = /\b(?:test|tests|testing|spec|specs|regression|pull request|pull-request|PR)\b/i

export function isCodingRequest(text: string): boolean {
  const t = (text || '').trim()
  if (!t) return false
  if (/```/.test(t) || ERROR_SIGNATURES.test(t)) return true
  const langMentioned = new RegExp(`\\b(?:in|using|with)\\s+${LANGUAGES}\\b|\\b${LANGUAGES}\\s+(?:code|script|function|program|game|app)\\b`, 'i').test(t)
  if (langMentioned) return true
  if (PROSE.test(t)) return false
  if (REPO_FILE_PATH.test(t) && REPO_CHANGE_LANGUAGE.test(t) && REPO_TEST_OR_PR_LANGUAGE.test(t)) return true
  return new RegExp(`\\b${CODE_VERBS}\\b.{0,60}\\b${CODE_NOUNS}\\b`, 'i').test(t) || SPANISH.test(t)
}
