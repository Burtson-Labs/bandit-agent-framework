/**
 * Contract: getAllMcpAgentTools defers the FIRST-TIME spawn for
 * `always`-mode servers until the user's prompt mentions the server
 * (or one of its triggers). Without this gate, every "hi" triggers
 * a spawn → trust prompt for any configured MCP server — exactly
 * the bug v1.7.313 fixes.
 *
 * We assert against the pool's `snapshot` status: skipped enumeration
 * leaves the server's status at `idle`. An attempted enumeration reaches
 * the real pool's trust gate, which these tests refuse before any process
 * or network access. Installed SDKs and npm registry latency are irrelevant.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  McpClientPool,
  getAllMcpAgentTools,
  fingerprintServerConfig
} from '../src/index';
import type { McpServerConfig } from '../src/index';

const SLACK_CFG: McpServerConfig = {
  command: 'test-mcp-server',
  args: [],
  env: { SLACK_BOT_TOKEN: 'xoxb-1' }
};

describe('getAllMcpAgentTools first-time-spawn defer', () => {
  it('skips enumeration when no cache and prompt does NOT mention the server', async () => {
    const trustGate = vi.fn(async () => false);
    const pool = new McpClientPool({ trustGate });
    pool.register('slack', SLACK_CFG);

    const tools = await getAllMcpAgentTools(pool, 'who are you?');
    expect(tools).toEqual([]);

    // The pool was NOT touched — status stays idle, never spawned.
    const snap = pool.snapshot().find((s) => s.name === 'slack');
    expect(snap?.status.state).toBe('idle');
    expect(trustGate).not.toHaveBeenCalled();
  });

  it('enumerates from cache without spawning when cache exists', async () => {
    const trustGate = vi.fn(async () => false);
    const pool = new McpClientPool({ trustGate });
    pool.register('slack', SLACK_CFG);
    const fp = fingerprintServerConfig('slack', SLACK_CFG);
    pool.primeDiscoveryCache('slack', fp, [
      { name: 'post_message', description: 'send a slack message' }
    ]);

    // Even with an unrelated prompt, cached enumeration is free.
    const tools = await getAllMcpAgentTools(pool, 'who are you?');
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('slack.post_message');

    const snap = pool.snapshot().find((s) => s.name === 'slack');
    expect(snap?.status.state).toBe('idle');
    expect(trustGate).not.toHaveBeenCalled();
  });

  it('attempts enumeration when prompt mentions the server name', async () => {
    const trustGate = vi.fn(async () => false);
    const pool = new McpClientPool({ trustGate });
    pool.register('slack', SLACK_CFG);

    // A matching prompt reaches the real connection path and its trust gate.
    // The denied gate makes this deterministic without spawning a server.
    const tools = await getAllMcpAgentTools(pool, 'post a message in slack');
    expect(tools).toEqual([]); // enumeration reached the denied trust gate

    const snap = pool.snapshot().find((s) => s.name === 'slack');
    // After attempted spawn the status moves OFF idle.
    expect(snap?.status.state).toBe('error');
    expect(trustGate).toHaveBeenCalledTimes(1);
  });

  it('attempts enumeration when prompt mentions a derived trigger (gmail → "email")', async () => {
    const trustGate = vi.fn(async () => false);
    const pool = new McpClientPool({ trustGate });
    pool.register('gmail', { command: 'test-mail-server', args: [] });

    const tools = await getAllMcpAgentTools(pool, 'send an email to the team');
    expect(tools).toEqual([]); // enumeration reached the denied trust gate

    const snap = pool.snapshot().find((s) => s.name === 'gmail');
    expect(snap?.status.state).toBe('error');
    expect(trustGate).toHaveBeenCalledTimes(1);
  });

  it('disabled servers are skipped entirely regardless of prompt', async () => {
    const trustGate = vi.fn(async () => false);
    const pool = new McpClientPool({ trustGate });
    pool.register('slack', { ...SLACK_CFG, disabled: true });

    const tools = await getAllMcpAgentTools(pool, 'post in slack right now');
    expect(tools).toEqual([]);

    const snap = pool.snapshot().find((s) => s.name === 'slack');
    expect(snap?.status.state).toBe('disabled');
    expect(trustGate).not.toHaveBeenCalled();
  });
});
