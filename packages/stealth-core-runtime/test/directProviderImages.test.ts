import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProvider, normalizeOllamaMessages, type ProviderKind } from '../src/banditEngineProvider';
import { clearDiscoveredCapabilities, registerModelCapabilities } from '../src/runtime/modelCapabilities';
import type { AIChatRequest } from '../src/types/bandit';

const bytes = 'aGVsbG8=';
const dataUri = `data:image/png;base64,${bytes}`;
const remote = 'https://images.example.test/screenshot.png?private=not-for-errors';

function request(model: string, image = dataUri): AIChatRequest {
  return {
    model, stream: false,
    messages: [
      { role: 'assistant', content: [{ type: 'text', text: 'Earlier screenshot' }, { type: 'image_url', image_url: { url: image } }] },
      { role: 'user', content: 'What does that show?' },
    ],
  };
}

async function drain(stream: AsyncIterable<unknown>) {
  for await (const _chunk of stream) { /* consume provider request */ }
}

function recordingFetch() {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
    message: { role: 'assistant', content: 'ok' }, done: true,
    choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  }), { headers: { 'content-type': 'application/json' } }));
}

async function provider(kind: ProviderKind, fetchImpl: typeof fetch) {
  return createProvider({
    kind, fetchImpl, modelRouting: true,
    apiUrl: 'https://gateway.example.test/v1/chat/completions',
    ollamaUrl: 'http://localhost:11434',
    openaiBaseUrl: 'https://compatible.example.test/v1',
  });
}

afterEach(clearDiscoveredCapabilities);

describe('direct provider image safety', () => {
  it('validates a multi-megabyte screenshot without regexp stack overflow', () => {
    const screenshot = 'A'.repeat(8_000_000);
    expect(normalizeOllamaMessages(request('gemma3:12b', `data:image/png;base64,${screenshot}`))[0].images?.[0]).toBe(screenshot);
    expect(() => normalizeOllamaMessages(request('gemma3:12b', `${screenshot}!`))).toThrow(/base64/);
  });

  it.each(['A', 'AAAA=', 'AAAA==', 'AA=', 'A==='])('rejects invalid base64 length or padding: %s', (image) => {
    expect(() => normalizeOllamaMessages(request('gemma3:12b', image))).toThrow(/base64/);
  });

  it.each(['https://images.example.test/image.png', 'http://images.example.test/image.png', '', 'not-base64!', 'data:image/png;base64,', 'data:text/plain;base64,aGVsbG8=', 'file:///tmp/image.png'])('rejects unsupported direct Ollama image input before sending: %s', async (image) => {
    const fetchImpl = recordingFetch();
    const p = await provider('ollama', fetchImpl);
    await expect(drain(p.chat(request('gemma3:12b', image)))).rejects.toThrow(/Direct Ollama/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects malformed structured attachments and invalid top-level bytes rather than stripping them', () => {
    const malformed = request('gemma3:12b');
    malformed.messages[0].content = [{ type: 'image_url', image_url: {} }] as never;
    expect(() => normalizeOllamaMessages(malformed)).toThrow(/invalid image attachment/);
    expect(() => normalizeOllamaMessages({ ...request('gemma3:12b'), images: ['invalid!'] })).toThrow(/base64/);
  });

  it('keeps raw base64 and image data URIs in their original history roles', () => {
    const normalized = normalizeOllamaMessages({ ...request('gemma3:12b'), images: [bytes] });
    expect(normalized[0]).toEqual({ role: 'assistant', content: 'Earlier screenshot', images: [bytes] });
    expect(normalized[1]).toEqual({ role: 'user', content: 'What does that show?', images: [bytes] });
  });

  it.each(['ollama', 'openai-compatible'] as const)('rejects known text-only %s models before sending image history', async (kind) => {
    const fetchImpl = recordingFetch();
    const p = await provider(kind, fetchImpl);
    await expect(drain(p.chat(request('llama3.1')))).rejects.toThrow(/does not support images/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('honors discovered text-only metadata for a custom direct model', async () => {
    registerModelCapabilities('custom-text', { contextWindow: 32768, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'medium' });
    const fetchImpl = recordingFetch();
    await expect(drain((await provider('openai-compatible', fetchImpl)).chat(request('custom-text')))).rejects.toThrow(/does not support images/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not treat an unknown custom vision endpoint as confirmed text-only', async () => {
    const fetchImpl = recordingFetch();
    await drain((await provider('openai-compatible', fetchImpl)).chat(request('custom-vision', remote)));
    expect(fetchImpl).toHaveBeenCalledOnce();
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body.messages[0].content[1].image_url.url).toBe(remote);
  });

  it('keeps hosted image handoff eligible and remote URLs intact even with text-only primary metadata', async () => {
    registerModelCapabilities('bandit-ergo-preview', { contextWindow: 262144, supportsJsonMode: true, supportsToolCalling: true, supportsVision: false, tier: 'large' });
    const fetchImpl = recordingFetch();
    await drain((await provider('bandit', fetchImpl)).chat(request('bandit-ergo-preview', remote)));
    expect(fetchImpl).toHaveBeenCalledOnce();
    const init = fetchImpl.mock.calls[0][1];
    const body = JSON.parse(String(init?.body));
    expect(body.messages[0].content[1].image_url.url).toBe(remote);
    expect(init?.headers).toMatchObject({ 'X-Bandit-Capabilities': 'image-history-v1,model-route-v1' });
  });

  it('does not expose the remote URL in a direct Ollama rejection', async () => {
    const fetchImpl = recordingFetch();
    const run = drain((await provider('ollama', fetchImpl)).chat(request('gemma3:12b', remote)));
    await expect(run).rejects.not.toThrow('private=');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
