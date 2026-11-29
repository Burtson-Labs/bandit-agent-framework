import { AUTOMATED_NUDGE_PREFIX } from './tool-use-parser';
/**
 * Tool-availability self-correction detector.
 *
 * Failure mode: after a compaction-heavy turn, OR when an earlier tool
 * call errored, the model sometimes claims a tool "isn't available" /
 * "I don't have access to X" / "no X tool exists" — even though the
 * tool IS registered and would have shown up in the native-tools
 * schema sent on this very turn. The model is hallucinating absence,
 * usually because a prior error message ("Error: tool 'X' not
 * registered" from a typo, or "Expected object, received string"
 * from a schema rejection) survived into the compacted history while
 * the actual success path didn't.
 *
 * Captured 2026-05-25 (Mark, live CLI session): model said it couldn't
 * trash messages even though `burtson-labs.trashMessage` was registered
 * in the MCP pool with 119 other tools. Restarting Bandit "fixed" it.
 * That's a band-aid; the framework should detect the false claim and
 * correct the model inline.
 *
 * Strategy: if the model's response (with no tool_call) contains a
 * negation phrase paired with a tool-name-shaped token that matches
 * a registered tool, push a corrective user message that lists the
 * actually-available tools by name. Capped per-turn to avoid loops.
 */

/**
 * Phrases that signal the model is asserting tool unavailability.
 *
 * The registry-membership check is NOT a sufficient false-positive
 * guard on its own: reasoning/plan text routinely names registered
 * tools while narrating normal work ("I used `read_file`", "No further
 * tool calls are needed"), so callers MUST strip reasoning channels
 * before passing text here, and the "no … tool" phrases must not match
 * completion statements about tool CALLS. Captured 2026-06-12 (Mark,
 * a local CLI session, gemma4:e4b): the reasoning closer "No further tool
 * calls are needed" + an in-reasoning `read_file` mention fired the
 * nudge and replaced a fully-formed final answer with confused
 * meta-commentary about tool availability.
 */
const ABSENCE_PHRASES: RegExp[] = [
  // "I don't have access to" / "I do not have a … tool"
  /\b(?:I|we)\s+(?:do\s+not|don'?t|does\s+not|doesn'?t)\s+have\s+(?:access\s+to\s+)?/i,
  // "I am unable to find/locate/access"
  /\b(?:I'?m|I am)\s+unable\s+to\s+(?:find|locate|access|use)/i,
  // "cannot find / locate / access X tool"
  /\b(?:cannot|can'?t)\s+(?:find|locate|access|use|call|invoke)\s+/i,
  // "no such tool" / "no … tool is available". The negative lookahead
  // excludes completion statements about tool CALLS ("no further tool
  // calls are needed", "no additional tool calls required") — those
  // assert DONE-ness, not absence; the trailing guard skips "tool
  // call(s)" so only "<some kind of> tool" matches.
  /\bno\s+(?:such\s+)?(?!further\b|additional\b|more\b|extra\b|other\b|new\b)\S+(?:\s+\S+){0,3}\s+tool\b(?!\s*call)/i,
  /\bthere\s+is\s+no\s+(?!further\b|additional\b|more\b|extra\b|other\b|new\b)\S+(?:\s+\S+){0,3}\s+tool\b(?!\s*call)/i,
  // "X is not available / unavailable"
  /\b(?:is\s+not\s+available|isn'?t\s+available|are\s+not\s+available|aren'?t\s+available|is\s+unavailable|are\s+unavailable)\b/i,
  /\b(?:not\s+available|unavailable)\s+(?:in|for|to|here|right\s+now|at\s+the\s+moment)/i,
  // "I don't see / can't see X tool in"
  /\b(?:do\s+not|don'?t|cannot|can'?t)\s+see\s+(?:a\s+|an\s+|the\s+)?/i,
];

/** Verb keywords that hint the model is talking about an actionable tool. */
const ACTION_HINTS: RegExp[] = [
  /\b(?:trash|archive|delete|remove|send|create|update|modify|read|list|search|fetch|get|post|move|reply)\b/i,
];

export interface ToolAvailabilityCheckResult {
  /** True iff the response claims a tool is missing AND that tool IS registered. */
  detected: boolean;
  /** Names of registered tools that the model appears to be denying access to. */
  matchedToolNames: string[];
  /** Subset of registered tool names relevant to the model's claim, for the nudge body. */
  suggestedTools: string[];
  /** Shell utilities to probe, not a claim that credentials/access exist. */
  commandProbes?: string[];
}

/**
 * Pure check — does the response text appear to deny access to a
 * tool that's actually registered?
 *
 * @param response          Model's most recent assistant message (post-strip).
 * @param registeredTools   Names of every tool currently in the registry.
 *                          MCP namespacing preserved ("burtson-labs.trashMessage").
 * @param attemptedCommands Shell utilities (git/gh/kubectl) already run this turn.
 * @param calledTools       Registered tools the model already invoked this turn.
 *                          A model that called `git_log` and got an error back is
 *                          reporting that error when it writes "git log isn't
 *                          available here", not denying the tool exists; nudging
 *                          it to call `git_log` again only repeats the error.
 *                          (Seen 2026-11-28: a missing `repo_path` directory was
 *                          reported as "git not found on PATH"; the honest final
 *                          answer named `git log` and the corrector made the model
 *                          retry the same failing call.)
 * @returns ToolAvailabilityCheckResult — see field docs.
 */
export function detectFalseToolAbsence(
  response: string,
  registeredTools: string[],
  attemptedCommands: ReadonlySet<string> = new Set(),
  calledTools: ReadonlySet<string> = new Set()
): ToolAvailabilityCheckResult {
  if (!response || registeredTools.length === 0) {
    return { detected: false, matchedToolNames: [], suggestedTools: [] };
  }
  // A shell tool covers git/gh/kubectl even without dedicated tool schemas.
  // Probe only unattempted utilities; never override real errors or approvals.
  const shell = registeredTools.find((name) => stripNamespace(name) === 'run_command');
  const prose = response.replace(/```[\s\S]*?```/g, '');
  const deniedCommands = shell ? ['git', 'gh', 'kubectl'].filter((command) => {
    if (attemptedCommands.has(command)) {return false;}
    const alias = command === 'gh' ? '(?:gh|GitHub(?: CLI| commands?))'
      : command === 'kubectl' ? '(?:kubectl|Kubernetes(?: commands?)?)' : 'git';
    return prose.split(/[.\n]/).some((sentence) =>
      new RegExp(`\\b(?:I|we)\\s+(?:can(?:not|'t)\\s+(?:run|execute|use)|(?:do not|don't)\\s+have)[^.\\n]{0,90}\\b${alias}\\b`, 'i').test(sentence)
      || new RegExp(`\\b${alias}\\b[^.\\n]{0,45}\\b(?:is not available|is unavailable|isn't available)\\b`, 'i').test(sentence));
  }) : [];
  if (shell && deniedCommands.length) {
    return { detected: true, matchedToolNames: [shell], suggestedTools: [shell], commandProbes: deniedCommands };
  }
  const hasAbsencePhrase = ABSENCE_PHRASES.some((re) => re.test(response));
  if (!hasAbsencePhrase) {
    return { detected: false, matchedToolNames: [], suggestedTools: [] };
  }
  // Find any registered tool whose bare name (post-MCP-namespace strip)
  // appears in the response. We test the bare name first because the
  // model rarely uses the full "burtson-labs." prefix when complaining
  // — it'll say "trashMessage" or "trash message" or "delete email".
  const matched: string[] = [];
  for (const full of registeredTools) {
    // Already called this turn: the model knows the tool exists, so a
    // mention of it next to "isn't available" describes its result.
    if (calledTools.has(full)) {continue;}
    const bare = stripNamespace(full);
    // Exact bare-name substring (case-insensitive). Use word boundaries
    // when feasible — guards against "createFilter" matching mid-word.
    const bareRe = new RegExp(`\\b${escapeRegex(bare)}\\b`, 'i');
    if (bareRe.test(response)) {
      matched.push(full);
      continue;
    }
    // snake_case → space match: trashMessage → "trash message"
    const spaced = bare.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
    if (spaced !== bare.toLowerCase()) {
      const spacedRe = new RegExp(`\\b${escapeRegex(spaced)}\\b`, 'i');
      if (spacedRe.test(response)) {
        matched.push(full);
      }
    }
  }
  if (matched.length === 0) {
    // Fallback: model said "I don't have access to a Gmail tool" without
    // naming the exact registered name. If the response contains an
    // action verb AND any MCP tool exists that starts with a matching
    // verb stem, suggest those. Conservative — only kicks in when an
    // action hint is present so we don't false-positive on general
    // chitchat.
    const hasAction = ACTION_HINTS.some((re) => re.test(response));
    if (!hasAction) {
      return { detected: false, matchedToolNames: [], suggestedTools: [] };
    }
    // Heuristic: pick the first 6 registered tools whose bare name starts
    // with one of the action verbs the model mentioned. Caps the prompt
    // budget on the corrective message.
    const verbMatches = ACTION_HINTS
      .map((re) => response.match(re)?.[0]?.toLowerCase() ?? '')
      .filter(Boolean);
    if (verbMatches.length === 0) {
      return { detected: false, matchedToolNames: [], suggestedTools: [] };
    }
    const fallback = registeredTools.filter((full) => {
      if (calledTools.has(full)) {return false;}
      const bare = stripNamespace(full).toLowerCase();
      return verbMatches.some((v) => bare.startsWith(v));
    });
    if (fallback.length === 0) {
      return { detected: false, matchedToolNames: [], suggestedTools: [] };
    }
    return { detected: true, matchedToolNames: [], suggestedTools: fallback.slice(0, 6) };
  }
  return { detected: true, matchedToolNames: matched, suggestedTools: matched.slice(0, 6) };
}

/**
 * Build the corrective user message body. Lists the actually-registered
 * tool names so the model sees concrete evidence its claim was wrong.
 */
export function buildToolAvailabilityNudge(result: ToolAvailabilityCheckResult): string {
  const names = result.suggestedTools.length > 0 ? result.suggestedTools : result.matchedToolNames;
  if (result.commandProbes?.length) {
    return AUTOMATED_NUDGE_PREFIX +
      `Shell execution is registered as ${names.join(', ')}. A dedicated ${result.commandProbes.join('/')} tool is not required. ` +
      'Use bounded, read-only command checks for the requested task: git status, gh auth status/repo view, or kubectl config current-context and a scoped --request-timeout=10s query. ' +
      'Inspect existing repository deployment and certificate automation. Do not print credentials or dump kubeconfig/secrets. ' +
      'Respect permission decisions and user restrictions. Report the actual missing binary, authentication, network, or permission error if a probe fails; do not assume it failed or ask the user to execute unattempted commands. ' +
      'Use approved existing access paths and verify the requested outcome before claiming completion.';
  }
  const list = names.map((n) => `  - ${n}`).join('\n');
  return (
    AUTOMATED_NUDGE_PREFIX +
    'You claimed a tool is unavailable, but the following tool(s) ARE registered for this turn ' +
    '(check the system tool list — they were sent in the native-tools schema, even if a prior compaction collapsed earlier results):\n' +
    `${list}\n\n` +
    'Re-attempt the action with the correct tool name from the list above. If you have already tried these and they errored, ' +
    'explain WHICH parameter or precondition failed — do not claim absence. If none of these match the user\'s ask, ' +
    'state honestly which capability you lack rather than guessing.'
  );
}

function stripNamespace(toolName: string): string {
  const dotIdx = toolName.indexOf('.');
  if (dotIdx > 0) {return toolName.slice(dotIdx + 1);}
  const underIdx = toolName.indexOf('__');
  if (underIdx > 0 && toolName.startsWith('mcp__')) {
    const after = toolName.slice(underIdx + 2);
    const next = after.indexOf('__');
    return next > 0 ? after.slice(next + 2) : after;
  }
  return toolName;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
