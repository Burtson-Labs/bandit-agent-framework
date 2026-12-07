/**
 * The extension's MCP client pool under the managed policy's `mcp` lists
 * (helpers/managedPolicy.ts), like the Bandit CLI's PolicyMcpClientPool: a
 * server the policy refuses is never registered, so it is not listed, its
 * tools are not offered and it is never spawned or connected to. In watch
 * mode (`cli.mode` absent or `watch`) it is registered and the refusal is
 * logged and audited. Every path that adds a server (hydration from
 * mcp-servers.json, the Connections UI, reload) goes through `register`.
 */
import { McpClientPool } from '@burtson-labs/agent-core';
import {
  loadExtensionManagedPolicy,
  mcpRefusal,
  settle,
  type ExtensionManagedPolicy,
  type SettleOptions
} from '../../helpers/managedPolicy';

type RegisterArgs = Parameters<McpClientPool['register']>;

export interface PolicyPoolOptions extends SettleOptions {
  /** The policy to apply (tests); read fresh on each registration otherwise,
   *  so a newly fetched signed policy applies at the next reload. */
  policy?: () => ExtensionManagedPolicy;
}

export class PolicyMcpClientPool extends McpClientPool {
  private readonly policyOptions: PolicyPoolOptions;

  constructor(options: ConstructorParameters<typeof McpClientPool>[0] = {}, policyOptions: PolicyPoolOptions = {}) {
    super(options);
    this.policyOptions = policyOptions;
  }

  override register(name: RegisterArgs[0], config: RegisterArgs[1]): void {
    let policy: ExtensionManagedPolicy;
    try {
      policy = (this.policyOptions.policy ?? (() => loadExtensionManagedPolicy()))();
    } catch {
      policy = { status: 'none', file: null, policy: {}, lockdown: false, mode: 'watch' };
    }
    if (policy.status !== 'none' && settle(policy, mcpRefusal(policy, name), `mcp:${name}`, this.policyOptions)) {
      return;
    }
    super.register(name, config);
  }
}
