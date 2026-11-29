/**
 * Detector contracts for the gemma-family "won't act / asks in prose" cluster.
 *
 * - tool_loop:announce_intent_nudge — broadened to catch present-progressive
 *   narration ("I am on it", "I'm currently porting…", "I've already
 *   started…", "I'll keep pushing…"), not just "Let me X" / "I'll Y".
 * - tool_loop:ask_user_nudge — model asks the user to choose/approve in prose
 *   ("Shall I proceed?") while the `ask_user` tool is registered, and is about
 *   to exit the turn. Only fires when ask_user is actually available.
 */
import { describe, expect, it } from 'vitest';
import { ToolRegistry, ToolUseLoop } from '../src/index';
import type { AgentTool, ToolResult } from '../src/index';
import { testCtx, buildMockChat, buildEmitRecorder } from './_helpers';

function buildAskUserTool(): AgentTool {
  return {
    name: 'ask_user',
    description: 'Ask the user a question.',
    parameters: [{ name: 'questions', description: 'JSON array.', required: true }],
    async execute(): Promise<ToolResult> {
      return { output: 'answered' };
    }
  };
}

describe('announce-intent nudge — gemma progress narration', () => {
  it('fires on "I am on it / I\'m currently …ing" with no tool call', async () => {
    let turn = 0;
    const { chat } = buildMockChat(() => {
      turn += 1;
      if (turn === 1) return "I am on it. I've already started and I'm currently porting the project structure.";
      return 'Standing by.';
    });
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(new ToolRegistry(), testCtx, { emitEvent: emit, maxIterations: 4 });
    await loop.run('migrate the repo', chat);
    expect(events.filter((e) => e.type === 'tool_loop:announce_intent_nudge').length).toBe(1);
  });

  it('does NOT fire on a casual greeting reply ("I\'m doing well")', async () => {
    // Regression 2026-06-02: on "how are you this evening?" the model
    // replied "I'm doing well, thanks! I'm ready to help with whatever
    // you need. What can I work on for you?" — a perfectly fine
    // conversational answer with NO action announced. The old
    // NARRATE_PROGRESS_RE branch `i(?:'m| am)\s+\w+ing` matched
    // "I'm doing" (since "doing" ends in -ing), nudged the model that
    // it had announced intent without a tool call, and the loop ran
    // straight into the no-tool-call hard cap (5 retries) after 5
    // identical rewrites of the same greeting. The model's own
    // reasoning at iter 3+ literally said "this seems like a false
    // positive." Fix: the gerund branch now requires a syntactic
    // complement (preposition/article/object) after the -ing verb so
    // "doing well" / "feeling fine" / "going home" don't trip it.
    const { chat } = buildMockChat(() => {
      return "I'm doing well, thanks! I'm ready to help with whatever you need. What can I work on for you?";
    });
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(new ToolRegistry(), testCtx, { emitEvent: emit, maxIterations: 4 });
    const result = await loop.run('how are you this evening?', chat);
    expect(events.filter((e) => e.type === 'tool_loop:announce_intent_nudge').length).toBe(0);
    expect(result.iterations).toBe(0);
    expect(result.finalResponse).toContain("doing well");
  });

  it('does NOT fire on other casual-greeting "I\'m [adverb]ing" patterns', async () => {
    // Three more shapes from the same family: present-progressive
    // with no real complement. All of these are reasonable
    // conversational responses that should NOT trip the stall detector.
    const probes = [
      "I'm feeling great today, thanks for asking!",
      "I'm going home now — talk tomorrow.",
      "I am doing fine, how about you?"
    ];
    for (const reply of probes) {
      const { chat } = buildMockChat(() => reply);
      const { events, emit } = buildEmitRecorder();
      const loop = new ToolUseLoop(new ToolRegistry(), testCtx, { emitEvent: emit, maxIterations: 4 });
      await loop.run('hey there', chat);
      expect(
        events.filter((e) => e.type === 'tool_loop:announce_intent_nudge').length,
        `should not nudge: ${reply}`
      ).toBe(0);
    }
  });

  it('STILL fires on real progress narration with a complement ("I\'m currently porting the runtime")', async () => {
    // Pin the still-load-bearing positive: the original captures the
    // detector was built to catch. Without this we'd be deleting the
    // detector by inaction.
    let turn = 0;
    const { chat } = buildMockChat(() => {
      turn += 1;
      if (turn === 1) return "I'm currently porting the agent runtime — should be done in a minute.";
      return 'Standing by.';
    });
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(new ToolRegistry(), testCtx, { emitEvent: emit, maxIterations: 4 });
    await loop.run('port the runtime', chat);
    expect(events.filter((e) => e.type === 'tool_loop:announce_intent_nudge').length).toBe(1);
  });
});

describe('ask_user nudge — prose decision-question while ask_user is available', () => {
  it('fires when the model asks "Shall I proceed?" and ask_user is registered', async () => {
    const registry = new ToolRegistry();
    registry.register(buildAskUserTool());
    let turn = 0;
    const { chat } = buildMockChat(() => {
      turn += 1;
      if (turn === 1) return "Here's the plan to rebuild the site. Shall I proceed with the full migration?";
      return 'Standing by.';
    });
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(registry, testCtx, { emitEvent: emit, maxIterations: 4 });
    await loop.run('rebuild the site', chat);
    expect(events.filter((e) => e.type === 'tool_loop:ask_user_nudge').length).toBe(1);
  });

  it('does NOT fire when ask_user is not registered', async () => {
    let turn = 0;
    const { chat } = buildMockChat(() => {
      turn += 1;
      if (turn === 1) return "Here's the plan. Shall I proceed with the full migration?";
      return 'Standing by.';
    });
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(new ToolRegistry(), testCtx, { emitEvent: emit, maxIterations: 4 });
    await loop.run('rebuild the site', chat);
    expect(events.filter((e) => e.type === 'tool_loop:ask_user_nudge').length).toBe(0);
  });
});

// 2026-11-29 overnight CLI session (bv3c): a correct hand-off after starting
// run_background_command got the announce nudge and the terminal
// "[Bandit announced this action …]" banner.
const BANNER_RE = /announced this action but did not emit the tool call/;
const OVERNIGHT_HANDOFF =
  'Started the Windows leg again with the patched heartbeat interval and the new machine-id fallback; ' +
  'the previous run failed on the policy fetch because the agent registered before the tenant claim was ' +
  'available, which the fallback now covers. The build output so far is clean. ' +
  "I'll wait for the background task to wake the session on completion rather than poll repeatedly. " +
  "I'll report the result when it finishes.";

describe('background hand-off suppresses announce nudge + terminal banner', () => {
  it('host hook true: no announce nudge, no banner', async () => {
    const { chat } = buildMockChat(() => 'Let me fix all three project cards at once.');
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(new ToolRegistry(), testCtx, {
      emitEvent: emit,
      maxIterations: 3,
      isAwaitingBackgroundWork: () => true
    });
    const result = await loop.run('fix the project cards', chat);
    expect(events.some((e) => e.type === 'tool_loop:announce_intent_nudge')).toBe(false);
    expect(result.finalResponse).not.toMatch(BANNER_RE);
  });

  it('host hook false overrides the fallback: the banner still appears', async () => {
    const { chat } = buildMockChat(() => OVERNIGHT_HANDOFF);
    const loop = new ToolUseLoop(new ToolRegistry(), testCtx, {
      maxIterations: 3,
      isAwaitingBackgroundWork: () => false
    });
    const result = await loop.run('run the windows e2e leg', chat);
    expect(result.finalResponse).toMatch(BANNER_RE);
  });

  it('no hook: the overnight hand-off gets neither nudge nor banner', async () => {
    const { chat, recorder } = buildMockChat(() => OVERNIGHT_HANDOFF);
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(new ToolRegistry(), testCtx, { emitEvent: emit, maxIterations: 3 });
    const result = await loop.run('run the windows e2e leg', chat);
    expect(events.some((e) => e.type === 'tool_loop:announce_intent_nudge')).toBe(false);
    expect(result.finalResponse).toBe(OVERNIGHT_HANDOFF);
    expect(recorder.callCount).toBe(1);
  });

  // "Let me check …" is caught earlier by the inline narrate detector ("check"
  // is a NARRATE_VERB); "investigate" reaches the announce-intent detector.
  it('no hook: a genuine stall still gets the announce nudge', async () => {
    let turn = 0;
    const { chat } = buildMockChat(() => (++turn === 1 ? 'Let me investigate the config loader next.' : 'Here is the answer.'));
    const { events, emit } = buildEmitRecorder();
    const loop = new ToolUseLoop(new ToolRegistry(), testCtx, { emitEvent: emit, maxIterations: 4 });
    await loop.run('what port does the server use', chat);
    expect(events.filter((e) => e.type === 'tool_loop:announce_intent_nudge').length).toBe(1);
  });
});

describe('ask-user nudge in autonomous mode', () => {
  function run(autonomous: boolean) {
    let turn = 0;
    const { chat, recorder } = buildMockChat(() =>
      ++turn === 1 ? 'Two workstreams are open: the heartbeat fix and the e2e harness. Which workstream should I continue next?' : 'Continuing the heartbeat fix.'
    );
    const { events, emit } = buildEmitRecorder();
    const registry = new ToolRegistry();
    registry.register(buildAskUserTool());
    const loop = new ToolUseLoop(registry, testCtx, { emitEvent: emit, maxIterations: 4, autonomous: () => autonomous });
    return loop.run('keep going on the overnight work', chat).then(() => ({ events, recorder }));
  }

  it('autonomous: the nudge says pick the recommended option and continue', async () => {
    const { events, recorder } = await run(true);
    const fires = events.filter((e) => e.type === 'tool_loop:ask_user_nudge');
    expect(fires.length).toBe(1);
    expect((fires[0].payload as { autonomous?: boolean }).autonomous).toBe(true);
    const sent = recorder.calls[1].messages.map((m) => m.content).join('\n');
    expect(sent).toContain('AUTO MODE: the user is not at the terminal');
    expect(sent).not.toContain('Call the `ask_user` tool now');
  });

  it('interactive: the nudge still asks for the ask_user tool', async () => {
    const { events, recorder } = await run(false);
    const fires = events.filter((e) => e.type === 'tool_loop:ask_user_nudge');
    expect(fires.length).toBe(1);
    expect((fires[0].payload as { autonomous?: boolean }).autonomous).toBeUndefined();
    const sent = recorder.calls[1].messages.map((m) => m.content).join('\n');
    expect(sent).toContain('Call the `ask_user` tool now');
  });
});
