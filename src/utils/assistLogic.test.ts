import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateEspHost,
  parseVoiceCommand,
  extractWakeWord,
  computeAdaptiveVadThreshold,
  cleanSttTranscript,
  pickBestRecognitionAlternative,
  evaluateUtteranceWithWakeWord,
  shouldSkipDuplicateReading,
  isLikelyTtsEcho,
  isInterruptVoiceAction,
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

test('parseVoiceCommand handles stop reading / pause / quiet BEFORE mode keywords', () => {
  const stopPhrases = [
    'stop reading',
    'Stop reading please',
    'pause reading',
    "don't read that",
    'do not read',
    'quit reading',
    'cancel reading',
    'stop talking',
    'stop speaking',
    'be quiet',
    'shut up',
    'stop',
    'pause',
    'stop navigation',
    'stop scanning',
  ];
  for (const phrase of stopPhrases) {
    const parsed = parseVoiceCommand(phrase);
    assert.equal(parsed?.type, 'stop_reading', `Expected "${phrase}" -> stop_reading, got ${JSON.stringify(parsed)}`);
    assert.equal(isInterruptVoiceAction(parsed), true);
  }
});

test('parseVoiceCommand handles start reading, modes, audio, and utility commands', () => {
  assert.deepEqual(parseVoiceCommand('start reading'), {
    type: 'mode',
    mode: 'reading',
    startLoop: true,
    autoScan: true,
  });
  assert.deepEqual(parseVoiceCommand('please read that sign'), {
    type: 'mode',
    mode: 'reading',
    startLoop: false,
    autoScan: true,
  });
  assert.deepEqual(parseVoiceCommand('Switch to Navigation mode'), {
    type: 'mode',
    mode: 'navigation',
    startLoop: false,
    autoScan: false,
  });
  assert.deepEqual(parseVoiceCommand('start navigation'), {
    type: 'mode',
    mode: 'navigation',
    startLoop: true,
    autoScan: true,
  });
  assert.deepEqual(parseVoiceCommand('describe surroundings'), {
    type: 'mode',
    mode: 'surroundings',
    startLoop: false,
    autoScan: true,
  });
  assert.deepEqual(parseVoiceCommand('stop listening'), { type: 'pause_voice' });
  assert.deepEqual(parseVoiceCommand('resume listening'), { type: 'resume_voice' });
  assert.deepEqual(parseVoiceCommand('mute audio'), { type: 'set_audio', enabled: false });
  assert.deepEqual(parseVoiceCommand('unmute'), { type: 'set_audio', enabled: true });
  assert.deepEqual(parseVoiceCommand('say that again'), { type: 'repeat_last' });
  assert.deepEqual(parseVoiceCommand('how far is the obstacle'), { type: 'read_distance' });
  assert.deepEqual(parseVoiceCommand('am i on the yellow path'), { type: 'read_path' });
  assert.deepEqual(parseVoiceCommand('what is ahead'), { type: 'analyze_now' });
  assert.equal(parseVoiceCommand('hello friend'), null);
});

test('isLikelyTtsEcho suppresses own spoken speech (including 6s rolling history) but allows stop reading barge-in', () => {
  const appUtterance = 'Pharmacy open 8am to 9pm, exit platform 2.';
  assert.equal(isLikelyTtsEcho('pharmacy open 8am', appUtterance, true), true);
  assert.equal(isLikelyTtsEcho('stop reading', appUtterance, true), false);
  assert.equal(isLikelyTtsEcho('shut up', appUtterance, true), false);
  assert.equal(isLikelyTtsEcho('pharmacy open 8am', appUtterance, false), false);
  // Suppresses exact echo of our own confirmation phrase
  assert.equal(isLikelyTtsEcho('stopped reading', 'Stopped reading', true), true);
  // Suppresses delayed async transcription matching an earlier utterance in history
  assert.equal(
    isLikelyTtsEcho('standing by', ['Listening', 'Standing by'], true),
    true
  );
});

test('extractWakeWord strictly requires hey/ok/okay + AARIVA and rejects casual lookalikes', () => {
  const validVariants = [
    'Hey AARIVA',
    'hey ariva',
    'hey arriva',
    'hey areeva',
    'hey areva',
    'hey a riva',
    'hey a reeva',
    'hey ariba',
    'ok aariva',
    'okay aariva',
  ];
  for (const phrase of validVariants) {
    const res = extractWakeWord(phrase);
    assert.equal(res.detected, true, `Expected wake word in "${phrase}"`);
    assert.equal(res.remainder, '');
  }

  const falsePositives = [
    'AARIVA',
    'AARIVA listening',
    'hello friend how are you',
    'a river',
    'hey a river',
    'hey river',
    'hey arena',
    'hey aviva',
    'hey are you there',
    'hey arrive early',
    'i arrived at home',
    'hi there',
    'yo bro',
    'standing by',
    'start reading',
    'nice weather outside',
  ];
  for (const phrase of falsePositives) {
    assert.equal(
      extractWakeWord(phrase).detected,
      false,
      `Expected FALSE positive rejection for "${phrase}"`
    );
  }

  const compound = extractWakeWord('Hey Ariva start reading please');
  assert.equal(compound.detected, true);
  assert.equal(compound.remainder, 'start reading please');
});

test('computeAdaptiveVadThreshold ignores low ambient hum and scales in loud rooms', () => {
  assert.equal(computeAdaptiveVadThreshold(0), 0.032);
  assert.equal(computeAdaptiveVadThreshold(0.004), 0.032);
  const moderate = computeAdaptiveVadThreshold(0.015);
  assert.ok(moderate >= 0.055 && moderate <= 0.065, `unexpected moderate threshold: ${moderate}`);
  assert.equal(computeAdaptiveVadThreshold(0.25), 0.14);
  assert.equal(computeAdaptiveVadThreshold(Number.NaN), 0.032);
});

test('cleanSttTranscript strips silence tags and punctuation-only hallucinations', () => {
  assert.equal(cleanSttTranscript('[silence]'), '');
  assert.equal(cleanSttTranscript('(background noise)'), '');
  assert.equal(cleanSttTranscript('  ...  '), '');
  assert.equal(cleanSttTranscript('"[breathing] Hey AARIVA start reading"'), 'Hey AARIVA start reading');
});

test('pickBestRecognitionAlternative prioritizes high-confidence wake word and ignores low-confidence noise', () => {
  assert.equal(
    pickBestRecognitionAlternative([
      { transcript: 'hey arena start reading', confidence: 0.72 },
      { transcript: 'hey areva start reading', confidence: 0.65 },
    ]),
    'hey areva start reading'
  );
  // Rejects low-confidence alt[1] wake hallucination
  assert.equal(
    pickBestRecognitionAlternative([
      { transcript: 'hey are you ready', confidence: 0.88 },
      { transcript: 'hey ariva ready', confidence: 0.18 },
    ]),
    'hey are you ready'
  );
  assert.equal(
    pickBestRecognitionAlternative(['top leading', 'stop reading']),
    'stop reading'
  );
  assert.equal(pickBestRecognitionAlternative(['hello world', 'hello word']), 'hello world');
});

test('evaluateUtteranceWithWakeWord gates standby chatter but allows Hey AARIVA and stop barge-in', () => {
  // Standby ignores non-urgent command or bare name without explicit greeting
  for (const phrase of ['start reading', 'AARIVA', 'hey are you there', 'hey arena start reading']) {
    const ignored = evaluateUtteranceWithWakeWord(phrase, {
      requireWakeWord: true,
      isAwake: false,
    });
    assert.equal(ignored.shouldRunCommand, false, `Should ignore "${phrase}" in standby`);
    assert.equal(ignored.wokeNow, false);
  }

  // Standby wakes immediately on Hey AARIVA alone
  const wokeOnly = evaluateUtteranceWithWakeWord('Hey AARIVA', {
    requireWakeWord: true,
    isAwake: false,
  });
  assert.equal(wokeOnly.wokeNow, true);
  assert.deepEqual(wokeOnly.action, { type: 'wake_aariva' });

  // Standby wakes AND executes compound command in one breath
  const wokeAndRead = evaluateUtteranceWithWakeWord('Hey Arriva start reading', {
    requireWakeWord: true,
    isAwake: false,
  });
  assert.equal(wokeAndRead.wokeNow, true);
  assert.deepEqual(wokeAndRead.action, {
    type: 'mode',
    mode: 'reading',
    startLoop: true,
    autoScan: true,
  });

  // Urgent "stop reading" ALWAYS barges in even while in standby
  const urgentStop = evaluateUtteranceWithWakeWord('stop reading', {
    requireWakeWord: true,
    isAwake: false,
  });
  assert.equal(urgentStop.shouldRunCommand, true);
  assert.equal(urgentStop.action?.type, 'stop_reading');

  // Sleep returns to standby
  assert.deepEqual(parseVoiceCommand('Hey AARIVA go to sleep'), { type: 'sleep_aariva' });
});

test('shouldSkipDuplicateReading avoids repeating identical text within cooldown window', () => {
  const t0 = 10_000;
  assert.equal(
    shouldSkipDuplicateReading(
      'Pharmacy open 8am to 9pm.',
      'Pharmacy open 8am to 9pm',
      t0 + 2000,
      t0
    ),
    true
  );
  assert.equal(
    shouldSkipDuplicateReading(
      'Pharmacy open 8am to 9pm.',
      'Exit platform 2 ahead.',
      t0 + 2000,
      t0
    ),
    false
  );
  assert.equal(
    shouldSkipDuplicateReading(
      'Pharmacy open 8am to 9pm.',
      'Pharmacy open 8am to 9pm.',
      t0 + 7000,
      t0
    ),
    false
  );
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
