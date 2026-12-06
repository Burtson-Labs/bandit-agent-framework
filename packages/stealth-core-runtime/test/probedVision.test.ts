import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  capabilitiesFromOllamaShow,
  clearDiscoveredCapabilities,
  getModelCapabilities,
  isKnownTextOnlyModel,
  registerModelCapabilities
} from '../src';
import { createProvider } from '../src/banditEngineProvider';
import type { AIChatRequest } from '../src/types/bandit';

afterEach(clearDiscoveredCapabilities);

describe('vision reported by Ollama /api/show', () => {
  it('lifts a conservative built-in profile when the probe reports vision', () => {
    expect(getModelCapabilities('kimi-k2:latest').supportsVision).toBe(false);
    expect(isKnownTextOnlyModel('kimi-k2:latest')).toBe(true);
    registerModelCapabilities('kimi-k2:latest', capabilitiesFromOllamaShow('kimi-k2:latest', {
      details: { parameter_size: '1T', family: 'kimi' },
      capabilities: ['completion', 'tools', 'vision']
    }));
    const caps = getModelCapabilities('kimi-k2:latest');
    expect(caps.supportsVision).toBe(true);
    // The rest of the hand-tuned profile still wins over the probe.
    expect(caps.supportsToolCalling).toBe(true);
    expect(caps.contextWindow).toBe(262144);
    expect(isKnownTextOnlyModel('kimi-k2:latest')).toBe(false);
  });

  it('keeps a built-in text-only profile when the probe reports no vision', () => {
    registerModelCapabilities('llama3.1:8b', capabilitiesFromOllamaShow('llama3.1:8b', {
      details: { parameter_size: '8B', family: 'llama' },
      capabilities: ['completion', 'tools']
    }));
    expect(getModelCapabilities('llama3.1:8b').supportsVision).toBe(false);
    expect(isKnownTextOnlyModel('llama3.1:8b')).toBe(true);
  });

  it('treats an unknown model as possibly vision-capable, and a probed one by its report', () => {
    expect(isKnownTextOnlyModel('my-custom-model')).toBe(false);
    registerModelCapabilities('my-custom-model', capabilitiesFromOllamaShow('my-custom-model', {
      details: { parameter_size: '14B', family: 'custom' }, capabilities: ['completion']
    }));
    expect(isKnownTextOnlyModel('my-custom-model')).toBe(true);
    registerModelCapabilities('my-custom-vl', capabilitiesFromOllamaShow('my-custom-vl', {
      details: { parameter_size: '14B', family: 'custom' }, capabilities: ['completion', 'vision']
    }));
    expect(isKnownTextOnlyModel('my-custom-vl')).toBe(false);
  });

  it('lets direct Ollama send images to a built-in text profile the probe says has vision', async () => {
    registerModelCapabilities('kimi-k2:latest', capabilitiesFromOllamaShow('kimi-k2:latest', {
      details: { parameter_size: '1T' }, capabilities: ['completion', 'vision']
    }));
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ message: { role: 'assistant', content: 'ok' }, done: true }), {
      headers: { 'content-type': 'application/json' }
    }));
    const provider = await createProvider({ kind: 'ollama', ollamaUrl: 'http://localhost:11434', fetchImpl: fetchImpl as unknown as typeof fetch });
    const request: AIChatRequest = {
      model: 'kimi-k2:latest', stream: false,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } }] }]
    };
    for await (const _chunk of provider.chat(request)) { /* drain */ }
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
