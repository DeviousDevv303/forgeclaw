// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { NexusRecordsIllustration } from './NexusRecordsIllustration'
import type { CorpusRecord, LearningCandidate } from '../lib/corpus'

const candidate = (id: string, timestamp: string, admissionStatus = 'candidate'): LearningCandidate => ({
  id, timestamp, admissionStatus, source: 'test', model: 'test', input: `input ${id}`, metadata: {},
} as unknown as LearningCandidate)

const knowledge = (id: string, timestamp: string): CorpusRecord => ({
  id, timestamp, admissionStatus: 'approved', source: 'test', content: `known ${id}`, metadata: {},
} as unknown as CorpusRecord)

describe('NexusRecordsIllustration', () => {
  it('keeps an empty corpus visually empty instead of inventing placeholder records', () => {
    render(<NexusRecordsIllustration candidates={[]} knowledge={[]} />)
    expect(screen.getByTestId('nexus-record-illustration').getAttribute('data-record-count')).toBe('0')
    expect(screen.getByText('Awaiting real records')).toBeTruthy()
    expect(screen.queryAllByTestId('nexus-record-node')).toHaveLength(0)
  })

  it('draws exactly one labeled mark per stored candidate or knowledge record', () => {
    render(<NexusRecordsIllustration candidates={[
      candidate('candidate-a', '2026-10-20T10:00:00Z'),
      candidate('candidate-b', '2026-10-21T10:00:00Z', 'approved'),
    ]} knowledge={[knowledge('knowledge-a', '2026-10-22T10:00:00Z')]} />)
    const field = screen.getByTestId('nexus-record-field')
    const nodes = screen.getAllByTestId('nexus-record-node')
    expect(field.getAttribute('aria-label')).toContain('2 candidates and 1 admitted knowledge records')
    expect(nodes.map(node => node.getAttribute('data-record-id')).sort()).toEqual(['candidate-a', 'candidate-b', 'knowledge-a'])
    expect(nodes.filter(node => node.getAttribute('data-record-kind') === 'candidate')).toHaveLength(2)
    expect(nodes.filter(node => node.getAttribute('data-record-kind') === 'knowledge')).toHaveLength(1)
  })
})
