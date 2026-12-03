import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getArtifact, publishArtifact } from '../src/artifacts';
import { buildGetArtifactTool } from '../src/tools/getArtifactTool';

const base = 'https://stash.example.com';
const token = 'synthetic-test-token';
// Includes NUL, high-bit bytes and invalid UTF-8. A text round trip loses data.
const document = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 0, 128, 255, 195, 40, 233, 10]);
const roots: string[] = [];

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'bandit-artifact-test-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function respond(content: string | Uint8Array, contentType: string): typeof fetch {
  return (async () => new Response(content, { headers: { 'content-type': contentType } })) as typeof fetch;
}

describe('artifact download integrity', () => {
  it.each([
    ['report.pdf', 'application/pdf'],
    ['photo.png', 'image/png'],
    ['report.pdf', 'application/octet-stream'],
    ['report.pdf', 'text/plain'],
  ])('saves %s (%s) without decoding binary bytes', async (name, contentType) => {
    const root = await workspace();
    const result = await buildGetArtifactTool({
      token, s3ApiBaseUrl: base, fetchImpl: respond(document, contentType),
    }).execute({ url: `owner/${name}` }, { workspaceRoot: root } as never);

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain(`${document.byteLength} bytes`);
    expect(new Uint8Array(await readFile(join(root, '.bandit', 'artifacts', name)))).toEqual(document);
  });

  it('preserves the existing Unicode text API and inline response', async () => {
    const content = '<h1>Café — 東京 🥷</h1>';
    const fetchImpl = respond(content, 'text/html; charset=utf-8');
    const fetched = await getArtifact({ token, s3ApiBaseUrl: base, keyOrUrl: 'owner/report.html', fetchImpl });
    expect(fetched.content).toBe(content);
    const root = await workspace();
    const result = await buildGetArtifactTool({ token, s3ApiBaseUrl: base, fetchImpl })
      .execute({ url: 'owner/report.html' }, { workspaceRoot: root } as never);
    expect(result.isError).toBeFalsy();
    expect(result.output).toContain(content);
    expect(await readdir(root)).toEqual([]);
  });

  it('keeps large Unicode documents intact on the file path', async () => {
    const content = 'Café — 東京 🥷\n'.repeat(3000);
    const root = await workspace();
    const result = await buildGetArtifactTool({
      token, s3ApiBaseUrl: base, fetchImpl: respond(content, 'text/markdown; charset=utf-8'),
    }).execute({ url: 'owner/report.md' }, { workspaceRoot: root } as never);
    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('too big to inline');
    expect(await readFile(join(root, '.bandit', 'artifacts', 'report.md'), 'utf8')).toBe(content);
  });

  it('round-trips an uploaded binary through the download tool without network access', async () => {
    let uploaded: Uint8Array | undefined;
    const requests: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      requests.push(request.method);
      expect(request.headers.get('authorization')).toBe(`Bearer ${token}`);
      if (request.method === 'POST') {
        const form = await request.formData();
        const file = form.get('File');
        expect(file).toBeInstanceOf(File);
        uploaded = new Uint8Array(await (file as File).arrayBuffer());
        return Response.json({ url: `${base}/api/artifact/owner/report.pdf`, key: 'owner/report.pdf', size: uploaded.byteLength });
      }
      expect(uploaded).toEqual(document);
      return new Response(uploaded, { headers: { 'content-type': 'application/pdf' } });
    };
    const published = await publishArtifact({
      token, s3ApiBaseUrl: base, filename: 'report.pdf', content: document, fetchImpl,
    });
    const root = await workspace();
    const result = await buildGetArtifactTool({ token, s3ApiBaseUrl: base, fetchImpl })
      .execute({ url: published.url }, { workspaceRoot: root } as never);
    expect(result.isError).toBeFalsy();
    expect(new Uint8Array(await readFile(join(root, '.bandit', 'artifacts', 'report.pdf')))).toEqual(document);
    expect(requests).toEqual(['POST', 'GET']);
  });
});
