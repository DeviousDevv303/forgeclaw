// Consume a generated image only when the corresponding tool execution succeeded.
export function takeSuccessfulGeneratedImage(
  calls: Array<{ id: string; name: string }>,
  results: Array<{ toolCallId: string; name: string; output: string; isError?: boolean }>,
  take: (invocationId: string) => string | undefined,
): string | undefined {
  for (const call of calls) {
    if (call.name !== 'generate_image') continue
    const result = results.find(item => item.toolCallId === call.id && item.name === 'generate_image' && !item.isError)
    const invocationId = result?.output.match(/Invocation:\s*((?:sd|img)-[A-Za-z0-9-]+)/)?.[1]
    if (invocationId) return take(invocationId)
  }
  return undefined
}
