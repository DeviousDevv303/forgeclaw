// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// Built with love for Cristian Jr., Layla, and Jozae.

/**
 * Strips reasoning artifacts from model responses before they reach the user.
 *
 * This is a bounded deterministic detector targeting structural markers —
 * NOT a word blacklist. It removes:
 * 1. <think>...</think> blocks (DeepSeek-R1 style reasoning wrappers)
 * 2. Leading "Reasoning:"/"Analysis:" labeled blocks
 * 3. The qwen_reason tool result header (✓ Qwen/Qwen3-8B completed...)
 * 4. A narrated preamble ("The user's query is…, the appropriate response would be:") in front of the real answer
 * 5. Unpaired think tags (2026-12-18): a <think> the model never closed (it hit its token cap mid-thought) drops
 *    everything from the tag on; an orphan </think> (the opening tag was in the prompt) drops everything before it.
 *    Only an unpaired tag on its own line counts (as the model emits it); code (fenced or inline) and an unpaired
 *    tag mentioned inside a sentence are left alone, so an answer that talks about the tags survives.
 * 6. Leading planning paragraphs that narrate "the user" in the model's own voice ("Okay, let's tackle this. The
 *    user wants me… I need to…"), in front of a real answer. Both markers are required in the same paragraph.
 *
 * It does NOT strip English phrases like "I need to" or "Let me check" —
 * those appear in legitimate responses and must be preserved.
 */

const THINK_BLOCK_RE = /<think>[\s\S]*?<\/think>/gi;
const LABELED_BLOCK_RE = /^(?:reasoning|analysis|thought process|internal monologue):\s*\n([\s\S]*?)(?=\n\n|\n[A-Z#])/gim;
const TOOL_HEADER_RE = /^✓ Qwen\/Qwen3-8B completed as [^\n]*\n\n/;
// Application identity blocks that leak from the prompt into model output
const APP_IDENTITY_RE = /\[APPLICATION_IDENTITY[\s\S]*?\[\/APPLICATION_IDENTITY\]/gi;
const APP_IDENTITY_FRAGMENT_RE = /^What's the state of the POLYMARKET\s*\[APPLICATION_IDENTITY[^\]]*\]?/gim;
// A lone envelope tag with no matching close. The model echoes it with its spaces removed
// ([APPLICATION_IDENTITYapplication="ForgeClaw"...]), sometimes opened with "(" or as [END RUNTIME_STATE],
// at the start or end of an answer. Strip only the tag so real answer text around it survives.
// Seen in 29 of the stored Qwen results.
const ENVELOPE_TAG_RE = /[[(](?:\/|END\s+)?(?:APPLICATION_?IDENTITY|RUNTIME_?STATE)[^\])\n]*[\])]?/gi;

export function stripReasoningArtifacts(response: string): string {
  let cleaned = response;

  // 1. Remove <think> blocks, paired or not (structural). Fenced code is left as written.
  cleaned = stripThinkTags(cleaned);

  // 2. Remove labeled reasoning blocks at the start
  cleaned = cleaned.replace(LABELED_BLOCK_RE, '');

  // 3. Remove the tool result header
  cleaned = cleaned.replace(TOOL_HEADER_RE, '');

  // 4. Remove leaked application identity blocks
  cleaned = cleaned.replace(APP_IDENTITY_RE, '');
  cleaned = cleaned.replace(APP_IDENTITY_FRAGMENT_RE, '');
  cleaned = cleaned.replace(ENVELOPE_TAG_RE, '');

  // 4b. Unwrap an answer the model narrated instead of giving (owner, 2026-12-09: "I just want my answer").
  cleaned = unwrapNarratedAnswer(cleaned);

  // 4c. Drop leading planning paragraphs that narrate "the user" (2026-12-18).
  cleaned = dropPlanningNarration(cleaned);

  // 5. Cut a verbatim repetition loop (below) — the answer up to the loop is real; the loop is not.
  cleaned = truncateRepetitionLoop(cleaned);

  // Collapse excessive blank lines left behind, trim
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

  return cleaned;
}

const LOOP_MARKER = '\n\n[ForgeClaw cut the rest of this answer: the model fell into a repetition loop.]';

/**
 * A small model on a slow runner can fall into a verbatim loop (the 2026-10-20 site run repeated
 * one CSS selector until its token budget ran out; chat generation carries no repetition penalty).
 * Detect a phrase of 3–12 words repeated 3+ times back-to-back, spanning at least 15 words, and
 * cut the text at the second occurrence. Fenced code is exempt: repeated lines there are data,
 * not a loop. The marker keeps the cut visible instead of silently shortening the answer.
 */
export function truncateRepetitionLoop(response: string): string {
  const parts = response.split(/(```[\s\S]*?(?:```|$))/g);
  for (let i = 0; i < parts.length; i += 2) {
    const cut = cutLoopInProse(parts[i]);
    if (cut !== null) {
      const kept = parts.slice(0, i).join('') + cut;
      return kept.replace(/\s+$/, '') + LOOP_MARKER;
    }
  }
  return response;
}

function cutLoopInProse(prose: string): string | null {
  const words: Array<{ start: number; text: string }> = [];
  const wordRe = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = wordRe.exec(prose)) !== null) words.push({ start: m.index, text: m[0].toLowerCase() });
  if (words.length < 15) return null;
  for (let s = 0; s + 15 <= words.length; s++) {
    for (let len = 12; len >= 3; len--) {
      if (s + len * 3 > words.length) continue;
      const phrase = words.slice(s, s + len).map(w => w.text).join(' ');
      let occurrences = 1;
      while (s + len * (occurrences + 1) <= words.length
        && words.slice(s + len * occurrences, s + len * (occurrences + 1)).map(w => w.text).join(' ') === phrase) {
        occurrences++;
      }
      if (occurrences >= 3 && len * occurrences >= 15) {
        return prose.slice(0, words[s + len].start);
      }
    }
  }
  return null;
}

/**
 * Qwen sometimes describes the reply instead of giving it (live 2026-12-09, run qwen-1796847811062-rekqla):
 *   The user's query is a casual greeting, … the appropriate response would be:
 *
 *   "Hey! Just checking in…"
 * Structural, not a word list: the FIRST paragraph must talk about the user, end in a colon, and its last
 * sentence must say what the response/reply/answer "would be / is / should be". Only then is that paragraph
 * dropped, and the rest unwrapped if it is one quoted block. Nothing else is touched; if nothing would be left,
 * the text is returned unchanged.
 */
const NARRATION_ABOUT_USER_RE = /\bthe user(?:'s|’s)?\b/i;
const NARRATION_LEAD_IN_RE = /\b(?:response|reply|answer)\b[^.!?\n]*\b(?:would be|is|could be|should be|might be)\b[^.!?\n]*:$/i;

export function unwrapNarratedAnswer(text: string): string {
  const trimmed = text.trim();
  const split = trimmed.indexOf('\n\n');
  if (split < 0) return text;
  const preamble = trimmed.slice(0, split).trim();
  if (preamble.length > 600 || !preamble.endsWith(':')) return text;
  if (!NARRATION_ABOUT_USER_RE.test(preamble)) return text;
  const lastSentence = preamble.split(/(?<=[.!?])\s+/).pop() || '';
  if (!NARRATION_LEAD_IN_RE.test(lastSentence)) return text;
  let answer = trimmed.slice(split + 2).trim();
  const quoted = /^["“]([\s\S]+?)["”]$/.exec(answer);
  if (quoted && !/["“”]/.test(quoted[1])) answer = quoted[1].trim();
  return answer ? answer : text;
}

/**
 * Think tags outside fenced code. Paired blocks go first; then an orphan </think> drops everything before it (the
 * reasoning whose opening tag was in the prompt prefill); then an unclosed <think> drops everything from it on (a
 * reasoning trace cut off by the token cap: measured on the stored Qwen3-8B result reviewer-v1-2x2 cell D / RV-04,
 * 11,304 characters of reasoning and no answer). When nothing is left, the result is empty: the caller reports an
 * empty answer instead of showing the reasoning as one.
 */
export function stripThinkTags(text: string): string {
  const parts = text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/g);
  // split() with one capture group puts prose at even indexes and code (fenced or inline) at odd ones.
  for (let i = 0; i < parts.length; i += 2) parts[i] = parts[i].replace(THINK_BLOCK_RE, '');
  const lastProse = parts.length - 1 - ((parts.length - 1) % 2);
  for (let i = lastProse; i >= 0; i -= 2) {
    const lines = [...parts[i].matchAll(/(?:^|\n)[ \t]*<\/think>[ \t]*(?=\n|$)/gi)];
    const last = lines.at(-1);
    if (last) {
      parts.splice(0, i);
      parts[0] = parts[0].slice(last.index! + last[0].length);
      break;
    }
  }
  for (let i = 0; i < parts.length; i += 2) {
    const open = parts[i].search(/(?:^|\n)[ \t]*<think>[ \t]*(?=\n|$)/i);
    if (open >= 0) {
      parts[i] = parts[i].slice(0, open);
      parts.length = i + 1;
      break;
    }
  }
  return parts.join('');
}

// The model talking about the person it answers in the third person, as the subject of a request ("The user wants…").
const NARRATES_USER_RE = /\bthe user(?:'s|’s)?\s+(?:wants?|is asking|asks|asked|has asked|provided|gave|said|says|just|query is|question is|request is)\b/i;
// The model planning its own next move, in the first person singular ("I need to…", "Let me…", "My job is…"). "Let's"
// is left out: an answer addressed to the reader uses it ("Let's add middleware").
const PLANS_OWN_MOVE_RE = /\b(?:I need to|I should|I'll need to|I have to|I must|let me|my (?:job|task|goal) is|first, I)\b/i;
const PLANNING_OPENER_RE = /^(?:okay|alright|hmm|so|well)\b[,!.]?\s/i;

/**
 * Untagged reasoning: Qwen3 in non-thinking mode can still open with its plan, outside any tag. A leading paragraph
 * is dropped only when it narrates the user as the subject of a request AND plans the model's own move (or opens
 * with "Okay,"/"Alright," and narrates the user). Dropping stops at the first paragraph that does not; if every
 * paragraph is narration, the text is returned unchanged (no answer to unwrap). Fenced code ends the scan.
 */
export function dropPlanningNarration(text: string): string {
  const paragraphs = text.trim().split(/\n{2,}/);
  let drop = 0;
  while (drop < paragraphs.length) {
    const p = paragraphs[drop];
    if (p.startsWith('```')) break;
    const narration = NARRATES_USER_RE.test(p) && (PLANS_OWN_MOVE_RE.test(p) || PLANNING_OPENER_RE.test(p));
    // A paragraph that only plans ("First, I need to find the ticker. Let me look.") continues a narration already begun.
    const continuation = drop > 0 && PLANS_OWN_MOVE_RE.test(p) && p.length < 400 && !/^#|^\d+\.|^[-*] /.test(p);
    if (!narration && !continuation) break;
    drop++;
  }
  if (drop === 0 || drop === paragraphs.length) return text;
  return paragraphs.slice(drop).join('\n\n');
}
