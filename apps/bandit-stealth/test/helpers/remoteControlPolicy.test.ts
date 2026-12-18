/**
 * `features.remoteControl` in the machine policy: false refuses `/remote on`,
 * a broken file fails closed, a missing one allows.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { remoteControlRefusal } from '../../src/helpers/remoteControlPolicy';

const write = (body: string) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bandit-ext-remote-')), 'policy.json');
  fs.writeFileSync(file, body);
  return file;
};

describe('remoteControlRefusal', () => {
  it('allows when there is no policy file', () => {
    expect(remoteControlRefusal(path.join(os.tmpdir(), 'no-such-dir-bandit', 'policy.json'))).toBeNull();
  });

  it('allows by default and when true', () => {
    expect(remoteControlRefusal(write('{"version":1}'))).toBeNull();
    expect(remoteControlRefusal(write('{"features":{"telemetry":false}}'))).toBeNull();
    expect(remoteControlRefusal(write('{"features":{"remoteControl":true}}'))).toBeNull();
  });

  it('false refuses, naming the organization and the key', () => {
    expect(remoteControlRefusal(write('{"organization":"Acme","features":{"remoteControl":false}}'))).toBe(
      "Remote sessions are turned off by Acme's policy (features.remoteControl)."
    );
    expect(remoteControlRefusal(write('{"features":{"remoteControl":false}}'))).toBe(
      "Remote sessions are turned off by your organization's policy (features.remoteControl)."
    );
  });

  it('fails closed on a file it cannot use', () => {
    for (const [body, reason] of [
      ['{not json', 'not valid JSON'],
      ['[]', 'not a JSON object'],
      ['{"features":[]}', 'features must be an object'],
      ['{"features":{"remoteControl":"off"}}', 'features.remoteControl must be true or false']
    ]) {
      const file = write(body);
      expect(remoteControlRefusal(file)).toBe(
        `Remote sessions are off: the managed policy at ${file} could not be used (${reason}).`
      );
    }
  });
});
