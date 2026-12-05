import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateEspHost,
  parseVoiceCommand,
  evaluateDistanceAlert,
  computeBackoffDelay,
  enforceWordLimit,
  parseDistanceJson,
} from './assistLogic';

test('validateEspHost accepts valid IPv4 and local hostnames and strips http scheme', () => {
  assert.deepEqual(validateEspHost('192.168.1.50'), {
    valid: true,
    normalized: '192.168.1.50',
    error: null,
  });
  assert.deepEqual(validateEspHost('http://192.168.4.1/'), {
    valid: true,
    normalized: '192.168.4.1',
    error: null,
  });
  assert.deepEqual(validateEspHost('esp32-cam.local'), {
    valid: true,
    normalized: 'esp32-cam.local',
    error: null,
  });
});

test('validateEspHost rejects out-of-range octets, paths, and unsafe schemes', () => {
  assert.equal(validateEspHost('').valid, false);
  assert.equal(validateEspHost('192.168.999.1').valid, false);
  assert.equal(validateEspHost('javascript:alert(1)').valid, false);
  assert.equal(validateEspHost('192.168.1.50/stream').valid, false);
  assert.equal(validateEspHost('user@192.168.1.50').valid, false);
});

test('parseVoiceCommand recognizes modes, pause/resume, and scan triggers', () => {
  assert.deepEqual(parseVoiceCommand('Switch to Navigation mode'), {
    type: 'mode',
    mode: 'navigation',
  });
  assert.deepEqual(parseVoiceCommand('please read that sign'), {
    type: 'mode',
    mode: 'reading',
  });
  assert.deepEqual(parseVoiceCommand('describe surroundings'), {
    type: 'mode',
    mode: 'surroundings',
  });
  assert.deepEqual(parseVoiceCommand('stop listening'), { type: 'pause_voice' });
  assert.deepEqual(parseVoiceCommand('resume listening'), { type: 'resume_voice' });
  assert.deepEqual(parseVoiceCommand('hello there'), null);
});

test('evaluateDistanceAlert fires strictly below 800mm and respects cooldown', () => {
  const first = evaluateDistanceAlert(620, 5000, 0);
  assert.equal(first.isDanger, true);
  assert.equal(first.shouldTriggerAlert, true);
  assert.equal(first.label, 'Stop, obstacle ahead');

  const throttled = evaluateDistanceAlert(500, 6200, 5000);
  assert.equal(throttled.isDanger, true);
  assert.equal(throttled.shouldTriggerAlert, false);

  const afterCooldown = evaluateDistanceAlert(799, 7300, 5000);
  assert.equal(afterCooldown.isDanger, true);
  assert.equal(afterCooldown.shouldTriggerAlert, true);

  const safe = evaluateDistanceAlert(800, 9000, 0);
  assert.equal(safe.isDanger, false);
  assert.equal(safe.severity, 'caution');

  const clear = evaluateDistanceAlert(1650, 9000, 0);
  assert.equal(clear.severity, 'clear');
});

test('computeBackoffDelay doubles exponentially and caps at maxMs', () => {
  assert.equal(computeBackoffDelay(1, 500, 4000), 500);
  assert.equal(computeBackoffDelay(2, 500, 4000), 1000);
  assert.equal(computeBackoffDelay(3, 500, 4000), 2000);
  assert.equal(computeBackoffDelay(4, 500, 4000), 4000);
  assert.equal(computeBackoffDelay(10, 500, 4000), 4000);
});

test('enforceWordLimit trims responses to at most 15 words', () => {
  const longText =
    'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen';
  assert.equal(enforceWordLimit(longText, 15).split(' ').length, 15);
  assert.equal(enforceWordLimit('  Clear path ahead.  ', 15), 'Clear path ahead.');
});

test('parseDistanceJson extracts valid millimeter readings and rejects malformed payloads', () => {
  assert.equal(parseDistanceJson('{"mm": 742.6}'), 743);
  assert.equal(parseDistanceJson('{"mm": -5}'), null);
  assert.equal(parseDistanceJson('{"cm": 50}'), null);
  assert.equal(parseDistanceJson('not-json'), null);
});
