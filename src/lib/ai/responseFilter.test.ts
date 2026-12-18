// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// Built with love for Cristian Jr., Layla, and Jozae.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripReasoningArtifacts, unwrapNarratedAnswer } from './responseFilter';

describe('stripReasoningArtifacts', () => {
  it('removes <think> blocks', () => {
    const input = '<think>I should analyze this carefully. The user wants X.</think>\n\nHere is the answer.';
    expect(stripReasoningArtifacts(input)).toBe('Here is the answer.');
  });

  it('removes multi-line <think> blocks', () => {
    const input = '<think>\nStep 1: understand\nStep 2: plan\n</think>\n\nThe result is 42.';
    expect(stripReasoningArtifacts(input)).toBe('The result is 42.');
  });

  it('removes the Qwen tool header', () => {
    const input = '✓ Qwen/Qwen3-8B completed as checkpoint=abc123\n\nActual answer here.';
    expect(stripReasoningArtifacts(input)).toBe('Actual answer here.');
  });

  it('preserves legitimate "I need to" and "Let me" phrases', () => {
    // These are NOT reasoning leaks — they appear in normal responses
    const input = 'I need to check the docs for you. Let me explain how this works.';
    expect(stripReasoningArtifacts(input)).toBe(input);
  });

  it('preserves code blocks', () => {
    const input = 'Here is the code:\n```ts\nconst x = 1;\n```';
    expect(stripReasoningArtifacts(input)).toBe(input);
  });

  it('preserves multilingual text', () => {
    const input = 'Hola, ¿cómo estás? I need to help you today.';
    expect(stripReasoningArtifacts(input)).toBe(input);
  });

  it('handles empty and whitespace-only input', () => {
    expect(stripReasoningArtifacts('')).toBe('');
    expect(stripReasoningArtifacts('   \n\n  ')).toBe('');
  });

  it('collapses excessive blank lines', () => {
    const input = '<think>reasoning</think>\n\n\n\nAnswer.';
    expect(stripReasoningArtifacts(input)).toBe('Answer.');
  });

  it('strips lone envelope tags the model echoes without spaces, keeping the answer around them', () => {
    // Real tails/heads from stored Qwen results (runs 157 and 148, and earlier variants).
    const tail = 'Remember to take breaks as needed.\n\n[APPLICATION_IDENTITYapplication="ForgeClaw"repository="DeviousDevv303/forgeclaw"]'
    const head = '[APPLICATION_IDENTITYapplication="ForgeClaw"repository="DeviousDevv303/forgeclaw"taskStatus="idle"]\n\nHello! I can help with that.'
    const paren = 'What\'s the weather like in OKC tomorrow? (APPLICATION_IDENTITYapplication="ForgeClaw"repository="DeviousDevv303/forgeclaw"'
    const endTag = 'Here is the plan.\n[END RUNTIME_STATE]'
    const runtime = '[RUNTIME_STATErepository="DeviousDevv303/forgeclaw"taskStatus="idle"]\nThe answer is 42.'

    expect(stripReasoningArtifacts(tail)).toBe('Remember to take breaks as needed.')
    expect(stripReasoningArtifacts(head)).toBe('Hello! I can help with that.')
    expect(stripReasoningArtifacts(paren)).toBe('What\'s the weather like in OKC tomorrow?')
    expect(stripReasoningArtifacts(endTag)).toBe('Here is the plan.')
    expect(stripReasoningArtifacts(runtime)).toBe('The answer is 42.')
  })

  it('leaves ordinary brackets and parentheses alone', () => {
    const text = 'Use arr[0] (the first item) and see [docs](https://example.com).'
    expect(stripReasoningArtifacts(text)).toBe(text)
  })
});

describe('repetition loop truncation', () => {
  it('cuts a repeated sentence at its second occurrence and marks the cut', () => {
    const sentence = 'The price keeps rising toward the close.'
    const input = `Bitcoin is active today. ${sentence} ${sentence} ${sentence} ${sentence}`
    const out = stripReasoningArtifacts(input)
    expect(out).toBe(`Bitcoin is active today. ${sentence}\n\n[ForgeClaw cut the rest of this answer: the model fell into a repetition loop.]`)
  })

  it('cuts a punctuation-free phrase loop', () => {
    const phrase = 'the price of bitcoin is going up'
    const input = `${phrase} ${phrase} ${phrase} ${phrase}`
    const out = stripReasoningArtifacts(input)
    expect(out.startsWith(phrase)).toBe(true)
    expect(out).toContain('repetition loop')
    expect(out.split(phrase).length - 1).toBe(1)
  })

  it('leaves text that repeats a phrase only twice untouched', () => {
    const sentence = 'The price keeps rising toward the close.'
    const input = `Bitcoin is active today. ${sentence} ${sentence} That is all.`
    expect(stripReasoningArtifacts(input)).toBe(input)
  })

  it('leaves repeated lines inside a fenced code block untouched', () => {
    const line = 'const value = computeTheSameThingAgain(input);'
    const input = 'Here is the code:\n```ts\n' + `${line}\n`.repeat(4) + '```'
    expect(stripReasoningArtifacts(input)).toBe(input)
  })

  it('leaves ordinary varied prose untouched', () => {
    const input = 'The market opened higher. Volume rose through the morning session. By the close, most contracts had settled near their opening prices.'
    expect(stripReasoningArtifacts(input)).toBe(input)
  })
});

describe('unwrapNarratedAnswer — the answer, not a description of it (owner, 2026-12-09)', () => {
  // Verbatim from the live run qwen-1796847811062-rekqla.
  const live = 'The user\'s query is a casual greeting, and the response should reflect an engaging and friendly tone. Given that there are no specific updates or news to share about ForgeClaw, the appropriate response would be:\n\n"Hey! Just checking in—nothing too exciting happening here, but I\'m here and ready to help with whatever you need!"'

  it('drops the narration and the wrapping quotes from the live answer', () => {
    expect(stripReasoningArtifacts(live)).toBe('Hey! Just checking in—nothing too exciting happening here, but I\'m here and ready to help with whatever you need!')
  })

  it('keeps an unquoted multi-paragraph answer after the narration whole', () => {
    expect(unwrapNarratedAnswer('The user wants a plan. The best answer is:\n\nStep one.\n\nStep two.')).toBe('Step one.\n\nStep two.')
  })

  it('leaves a normal answer that ends its first paragraph with a colon alone', () => {
    const normal = 'Here are three ways to price it:\n\n1. Cost plus.\n2. Value.\n3. Market.'
    expect(stripReasoningArtifacts(normal)).toBe(normal)
  })

  it('leaves an answer that talks about "the user" but does not narrate a reply alone', () => {
    const normal = 'The user table needs an index on email. The fix is:\n\nCREATE INDEX ON users(email);'
    expect(unwrapNarratedAnswer(normal)).toBe(normal)
  })

  it('returns the text unchanged when nothing would be left', () => {
    const only = 'The user said hi, so the response would be:'
    expect(unwrapNarratedAnswer(only)).toBe(only)
  })

  it('keeps the quotes when the answer itself contains more quotes', () => {
    expect(unwrapNarratedAnswer('The user asked for a quote. The reply would be:\n\n"He said "go" and left."')).toBe('"He said "go" and left."')
  })
})

describe('narration leak: unpaired <think> tags and untagged planning narration (2026-12-18)', () => {
  // The stored Qwen3-8B result that hit its 3000-token cap mid-thought: it opens <think> and never closes it, so the
  // paired-block rule matched nothing and all of the reasoning passed through as the answer.
  const fixture = readFileSync(resolve(__dirname, '../../../nexus-llm/eval/diagnostics/reviewer-v1-2x2/results.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map(line => JSON.parse(line) as { cell?: string; fixture?: string; result?: string })
    .find(r => r.cell === 'D' && r.fixture === 'RV-04' && r.result?.includes('<think>') && !r.result.includes('</think>'))

  it('the stored cut-off reasoning trace is not shown as the answer', () => {
    expect(fixture?.result?.length).toBeGreaterThan(10000)
    const out = stripReasoningArtifacts(fixture!.result!)
    expect(out).not.toContain('<think>')
    expect(out).not.toContain("Okay, let's tackle this")
    expect(out).not.toMatch(/The user provided/)
    expect(out).toBe('')
  })

  it('keeps the answer written before an unclosed <think> and drops the cut-off reasoning', () => {
    expect(stripReasoningArtifacts('The verdict is PASS.\n\n<think>\nOkay, the user wants more. Let me check')).toBe('The verdict is PASS.')
  })

  it('drops reasoning in front of an orphan </think> (the opening tag was in the prompt)', () => {
    const out = stripReasoningArtifacts("Okay, the user is asking about the run. Let me think about what failed.\n</think>\n\nThe run failed at the evidence gate.")
    expect(out).toBe('The run failed at the evidence gate.')
  })

  it('leaves a literal </think> inside a fenced code block alone', () => {
    const answer = 'The prompt ends like this:\n\n```\n<think>\n\n</think>\n```'
    expect(stripReasoningArtifacts(answer)).toBe(answer)
  })

  it('drops reasoning before an orphan </think> when the answer ends in a code block', () => {
    const out = stripReasoningArtifacts('The user wants a command. Let me write it.\n</think>\n\nRun this:\n\n```\nnpm test\n```')
    expect(out).toBe('Run this:\n\n```\nnpm test\n```')
  })

  it('drops an untagged planning paragraph about "the user" in front of the answer', () => {
    const leak = "Okay, let's tackle this. The user wants to know why the run stopped. I need to check the trace first.\n\nThe run stopped because the tool call was cut off."
    expect(stripReasoningArtifacts(leak)).toBe('The run stopped because the tool call was cut off.')
  })

  it('drops several leading planning paragraphs, stopping at the first real one', () => {
    const leak = "The user is asking for the price. My job is to read the market.\n\nFirst, I need to find the ticker. Let me look.\n\nThe contract trades at 42¢.\n\nThe user can buy at that price."
    expect(stripReasoningArtifacts(leak)).toBe('The contract trades at 42¢.\n\nThe user can buy at that price.')
  })

  it('keeps an answer that mentions "the user" without first-person planning', () => {
    const normal = 'The user table needs an index on email.\n\nRun CREATE INDEX ON users(email);'
    expect(stripReasoningArtifacts(normal)).toBe(normal)
  })

  it('keeps first-person phrasing addressed to the reader ("I need to", "Let me") when no "the user" narration is present', () => {
    const normal = 'Let me walk you through it. I need to mention one caveat first.\n\nThe build passes.'
    expect(stripReasoningArtifacts(normal)).toBe(normal)
  })

  it('keeps an answer that mentions the tags inside a sentence (Guardian review MEDIUM-2)', () => {
    const coded = 'Qwen opens with a `<think>` tag, writes its reasoning, then closes it with `</think>` before the answer.'
    expect(stripReasoningArtifacts(coded)).toBe(coded)
    const plain = 'The prompt prefill already holds the empty </think> line, so the answer starts right after it.'
    expect(stripReasoningArtifacts(plain)).toBe(plain)
    const opened = 'A reply that starts with <think> and never closes it is cut by the filter.'
    expect(stripReasoningArtifacts(opened)).toBe(opened)
  })

  it('keeps a spec answer that says "the user needs" and "let\'s" (Guardian review MEDIUM-3)', () => {
    const answer = "The user needs a session token before checkout. Let's add middleware.\n\nLet's start with the route:\n\n```ts\napp.use(auth)\n```"
    expect(stripReasoningArtifacts(answer)).toBe(answer)
  })

  it('returns untagged narration unchanged when it is all there is', () => {
    const only = 'The user wants a summary. I need to read the file first.'
    expect(stripReasoningArtifacts(only)).toBe(only)
  })
})
