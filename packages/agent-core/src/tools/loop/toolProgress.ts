/** Per-turn evidence only. Tool output is opaque data, never authorization. */
type Outcome = 'success' | 'error' | 'denied' | 'repeat';
interface Entry {
  key: string;
  mutation: boolean;
  outcome: Outcome;
  output: string;
  imageFingerprints: readonly string[];
}

// Full values and stable object ordering: neither a truncated prefix nor a
// small rolling hash can safely distinguish edits near the end of a payload.
export function canonicalToolValue(value: unknown): string {
  if (Array.isArray(value)) {return `[${value.map(canonicalToolValue).join(',')}]`;}
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalToolValue((value as Record<string, unknown>)[key])}`
    ).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/** Only explicit observation tools get the unchanged-poll exemption. Their
 * outcomes still cannot earn an iteration-budget extension. */
export function isObservationPoll(name: string, params: Record<string, unknown>): boolean {
  if (['check_task', 'list_tasks', 'watch_command', 'job_status', 'job_list'].includes(name)) {return true;}
  // Common CLI status checks use run_command rather than a dedicated poll
  // tool. Match a single known program/subcommand, never arbitrary shell text.
  if (name !== 'run_command') {return false;}
  if (typeof params.cmd !== 'string') {return false;}
  const command = params.cmd.trim();
  let rawArgs: unknown = params.args ?? '';
  if (typeof rawArgs === 'string' && rawArgs.trim().startsWith('[')) {
    try {
      rawArgs = JSON.parse(rawArgs);
    } catch {return false;}
  }
  if (Array.isArray(rawArgs)) {
    if (!rawArgs.every((arg) => typeof arg === 'string')) {return false;}
    rawArgs = rawArgs.join(' ');
  }
  if (typeof rawArgs !== 'string') {return false;}
  const args = rawArgs.trim();
  if (/[;&|<>\n\r]/.test(command + args)) {return false;}
  return (command === 'gh' && /^(?:run|pr) (?:view|list|watch)(?:\s|$)/.test(args))
    || (command === 'kubectl' && /^(?:get|wait)(?:\s|$)/.test(args));
}

// Full-content, non-cryptographic change hints. Do not retain screenshot bytes
// after history compaction merely to compare evidence. These fingerprints never
// decide authorization or identity; full canonical call parameters stay exact.
function imageFingerprint(image: string): string {
  let first = 0x811c9dc5;
  let second = 5381;
  for (let i = 0; i < image.length; i++) {
    const code = image.charCodeAt(i);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second, 33) ^ code;
  }
  return `${image.length}:${first >>> 0}:${second >>> 0}`;
}

export class ToolProgressLedger {
  private readonly entries: Entry[] = [];
  private blockedCycleKeys = new Set<string>();
  private readonly window = 24;
  repeatObserved = false;

  key(name: string, params: unknown): string {
    return `${name}::${canonicalToolValue(params)}`;
  }

  shouldBlock(key: string, mutation: boolean, planning = false): boolean {
    const matching = this.entries.filter((entry) => entry.key === key && entry.outcome !== 'repeat');
    // Three actual failed attempts leave room for transient recovery. A
    // denial never becomes permission, even if the tool output says otherwise.
    const failures = matching.slice(-3);
    const exhausted = failures.length === 3 && failures.every((entry) => entry.outcome !== 'success');
    const mutations = this.entries.filter((entry) => entry.mutation && entry.outcome === 'success');
    let cycle = mutation && this.blockedCycleKeys.has(key);
    if (mutation) {
      // Two complete repetitions of the same mutation sequence precede a
      // blocked third cycle. Distinct intervening mutations break the pattern
      // (e.g. git add / new file / git add / another new file is legitimate).
      for (let period = 1; period <= 6 && period * 2 <= mutations.length; period++) {
        const start = mutations.length - period * 2;
        if (mutations[start].key === key && mutations.slice(start, start + period)
          .every((entry, i) => entry.key === mutations[start + period + i].key)) {
          cycle = true;
          this.blockedCycleKeys = new Set(mutations.slice(start, start + period).map((entry) => entry.key));
          break;
        }
      }
    }
    const lastTwo = this.entries.slice(-2);
    const planChurn = planning && lastTwo.length === 2 && lastTwo.every((entry) => entry.key === key && entry.outcome === 'success');
    if (exhausted || cycle || planChurn) {this.repeatObserved = true;}
    return exhausted || cycle || planChurn;
  }

  record(key: string, mutation: boolean, outcome: Outcome, output: string, images: readonly string[] = []): boolean {
    const previous = [...this.entries].reverse().find((entry) => entry.key === key && entry.outcome !== 'repeat');
    const imageFingerprints = images.map(imageFingerprint);
    const changed = !previous || previous.outcome !== 'success' || previous.output !== output
      || previous.imageFingerprints.length !== imageFingerprints.length
      || previous.imageFingerprints.some((image, i) => image !== imageFingerprints[i]);
    const progress = outcome === 'success' && changed;
    // A genuinely different successful mutation can start a new approach.
    // Merely rotating from blocked A to the already-repeated B cannot.
    if (mutation && outcome === 'success' && !this.blockedCycleKeys.has(key)) {this.blockedCycleKeys.clear();}
    this.entries.push({ key, mutation, outcome, output, imageFingerprints });
    if (this.entries.length > this.window) {this.entries.shift();}
    return progress;
  }
}
