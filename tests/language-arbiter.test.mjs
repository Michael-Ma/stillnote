import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  arbitrateOffline,
  chooseLanguage,
  createLiveArbiter,
  defaultMeetingLocale,
  judge,
  languageWrites,
  meetingLanguages,
  recognitionPlan,
  removeLanguage,
  switchPoints,
} from '../app/language-arbiter.mjs';
import { mean, scoreSentences } from '../scripts/language-score.mjs';

// Real SpeechTranscriber output (zh-CN and en-US) for macOS-voice fixtures, saved by
// `node scripts/language-eval.mjs --save-replay`.
const replay = JSON.parse(
  readFileSync(new URL('./fixtures/language-replay.json', import.meta.url), 'utf8'),
);
const languages = { zh: 'zh-CN', en: 'en-US' };
const run = (start, end, confidence, text) => [start, end, confidence, text];

for (const [name, { windows, candidates }] of Object.entries(replay.fixtures)) {
  test(`replay ${name}: every sentence comes out in its own language`, () => {
    const auto = arbitrateOffline(candidates, replay.locales);
    const sentences = scoreSentences(windows, auto, languages);
    assert.deepEqual(
      sentences.filter((s) => !s.languageCorrect).map((s) => s.reference),
      [],
      'sentences in the wrong language',
    );
    const fixed = (lang) =>
      scoreSentences(
        windows,
        candidates.filter((s) => s.locale === languages[lang]),
        languages,
      );
    const oracle = mean(windows.map((w, i) => fixed(w.lang)[i].error));
    assert.ok(
      mean(sentences.map((s) => s.error)) <= oracle + 0.04,
      'Auto stays close to choosing each sentence perfectly',
    );
    // The transcript reads forward: no overlapping rows, no repeated ids.
    for (let i = 1; i < auto.length; i++)
      assert.ok(auto[i].timestamp >= auto[i - 1].end - 0.35, `overlap at ${auto[i].timestamp}`);
    assert.equal(new Set(auto.map((s) => s.segmentId)).size, auto.length);
  });
}

test('a phrase that switches language inside is cut at the switch', () => {
  const zh = {
    locale: 'zh-CN',
    runs: [
      run(0, 0.3, 1, '今'),
      run(0.3, 0.6, 1, '天'),
      run(0.6, 0.9, 1, '开会'),
      run(1.2, 1.5, 0.6, ' Thanks'),
      run(1.5, 1.8, 0.6, ' for'),
      run(1.8, 2.2, 0.6, ' joining'),
    ],
  };
  assert.deepEqual(switchPoints(zh), [1.05]);
  const en = {
    locale: 'en-US',
    runs: [
      run(0, 0.5, 0.2, 'Jin'),
      run(0.5, 0.9, 0.1, ' tian'),
      run(1.2, 1.5, 0.95, ' Thanks'),
      run(1.5, 1.8, 0.97, ' for'),
    ],
  };
  assert.deepEqual(switchPoints(en), [1.05]);
});

test('English terms inside a Chinese sentence do not cut it', () => {
  const zh = {
    locale: 'zh-CN',
    runs: [
      run(0, 0.3, 1, '这'),
      run(0.3, 0.6, 1, '个'),
      run(0.6, 0.8, 0.9, ' fea'),
      run(0.8, 1, 0.9, 'ture'),
      run(1, 1.2, 1, '的'),
      run(1.2, 1.6, 0.9, ' deadline'),
      run(1.6, 1.8, 1, '是'),
      run(1.8, 2, 1, '周五'),
    ],
  };
  assert.deepEqual(switchPoints(zh), []);
});

test('a phrase one language won entirely keeps its own row and id', () => {
  const zh = {
    source: 'microphone',
    locale: 'zh-CN',
    segmentId: 'zh-1',
    text: '今天开会 我们看设计',
    timestamp: 0,
    end: 4,
    confidence: 0.95,
    runs: [run(0, 1, 0.95, '今天开会'), run(2, 4, 0.95, ' 我们看设计')],
  };
  // The English model breaks at 1.5 s, which cuts the Chinese phrase in two pieces.
  const en = [
    {
      source: 'microphone',
      locale: 'en-US',
      segmentId: 'en-1',
      text: 'Jin',
      timestamp: 0,
      end: 1.5,
      confidence: 0.2,
    },
    {
      source: 'microphone',
      locale: 'en-US',
      segmentId: 'en-2',
      text: 'women',
      timestamp: 1.5,
      end: 4,
      confidence: 0.2,
    },
  ];
  const auto = arbitrateOffline([zh, ...en], ['zh-CN', 'en-US']);
  assert.deepEqual(
    auto.map((s) => [s.segmentId, s.text, s.timestamp, s.end]),
    [['zh-1', '今天开会 我们看设计', 0, 4]],
  );
});

test('speech only one language heard is kept only when it is not a guess', () => {
  const group = (confidence) => ({
    start: 0,
    end: 1,
    segments: [{ locale: 'en-US', text: 'hmm', start: 0, end: 1, confidence }],
  });
  assert.equal(judge(group(0.1), null), null);
  assert.equal(judge(group(0.8), null).locale, 'en-US');
  assert.equal(judge(group(undefined), null).locale, 'en-US', 'unknown confidence is kept');
});

// Real English meetings in Auto: short phrases the Chinese model wrote as Latin nonsense won
// over English ("woris" for "No worries"), and lone "。" rows appeared.
test('a Chinese model writing only Latin words is hearing English, however short', () => {
  const group = (zh, en) => ({
    start: 0,
    end: 1,
    segments: [
      { locale: 'zh-CN', text: zh, start: 0, end: 1, confidence: 0.6 },
      ...(en ? [{ locale: 'en-US', text: en, start: 0, end: 1, confidence: 0.5 }] : []),
    ],
  });
  const both = ['zh-CN', 'en-US'];
  assert.equal(judge(group('woris', 'No worries.'), 'zh-CN', both).locale, 'en-US');
  const sureLatin = group('so like', 'So, like');
  sureLatin.segments[0].confidence = 0.95;
  assert.equal(judge(sureLatin, 'zh-CN', both).locale, 'en-US', 'even when the Chinese is surer');
  assert.equal(judge(group('loking', 'looking'), null, both).locale, 'en-US');
  assert.equal(judge(group('好的 OK', 'Ok.'), null, both).locale, 'zh-CN', 'Chinese with a term');
  const sure = group('doing');
  sure.segments[0].confidence = 0.9;
  assert.equal(judge(sure, 'en-US', both), null, 'beside English, a lone Latin copy is dropped');
  assert.equal(judge(sure, 'zh-CN', ['zh-CN']).locale, 'zh-CN', 'kept when only Chinese runs');
  // Offline, a language that produced nothing for a source (it could not run) is not a rival.
  const [kept] = arbitrateOffline(
    [{ locale: 'zh-CN', segmentId: 'a', text: 'okay', timestamp: 0, end: 1, confidence: 0.9 }],
    both,
  );
  assert.equal(kept?.text, 'okay');
});

test('punctuation on its own never becomes a row', () => {
  const lone = {
    start: 0,
    end: 0.2,
    segments: [{ locale: 'zh-CN', text: '。', start: 0, end: 0.2, confidence: 0.9 }],
  };
  assert.equal(judge(lone, null), null);
  lone.segments.push({ locale: 'en-US', text: 'Yes.', start: 0, end: 0.2, confidence: 0.4 });
  assert.equal(judge(lone, 'zh-CN').locale, 'en-US');
});

test('near-ties keep the previous language, and old helpers without timing still work', () => {
  const tie = {
    start: 0,
    end: 3,
    segments: [
      { locale: 'en-US', text: 'okay okay okay', start: 0, end: 3, confidence: 0.8 },
      { locale: 'fr-FR', text: 'oké oké oké', start: 0, end: 3, confidence: 0.81 },
    ],
  };
  assert.equal(judge(tie, 'en-US').locale, 'en-US');
  assert.equal(judge(tie, 'fr-FR').locale, 'fr-FR');
  const untimed = arbitrateOffline(
    [
      { locale: 'zh-CN', segmentId: 'a', text: '你好', timestamp: 0, end: 1, confidence: 0.9 },
      { locale: 'en-US', segmentId: 'b', text: 'knee how', timestamp: 0, end: 1, confidence: 0.2 },
      {
        locale: 'zh-CN',
        segmentId: 'c',
        text: 'hello every',
        timestamp: 2,
        end: 3,
        confidence: 0.5,
      },
      {
        locale: 'en-US',
        segmentId: 'd',
        text: 'Hello everyone',
        timestamp: 2,
        end: 3,
        confidence: 0.95,
      },
    ],
    ['zh-CN', 'en-US'],
  );
  assert.deepEqual(
    untimed.map((s) => s.segmentId),
    ['a', 'd'],
  );
});

test('each source is judged on its own', () => {
  const auto = arbitrateOffline(
    [
      {
        source: 'microphone',
        locale: 'zh-CN',
        segmentId: 'm-zh',
        text: '你好',
        timestamp: 0,
        end: 1,
        confidence: 0.9,
      },
      {
        source: 'microphone',
        locale: 'en-US',
        segmentId: 'm-en',
        text: 'knee',
        timestamp: 0,
        end: 1,
        confidence: 0.1,
      },
      {
        source: 'system',
        locale: 'zh-CN',
        segmentId: 's-zh',
        text: 'hello',
        timestamp: 0,
        end: 1,
        confidence: 0.4,
      },
      {
        source: 'system',
        locale: 'en-US',
        segmentId: 's-en',
        text: 'Hello',
        timestamp: 0,
        end: 1,
        confidence: 0.97,
      },
    ],
    ['zh-CN', 'en-US'],
  );
  assert.deepEqual(auto.map((s) => s.segmentId).sort(), ['m-zh', 's-en']);
});

// Replays saved candidates as a live stream: each final phrase arrives a little after its audio
// ends (the Chinese model finalizes later), with ticks in between, then the recording stops.
function streamLive(candidates, locales, delay = { 'zh-CN': 1.6, 'en-US': 0.7 }) {
  const arbiter = createLiveArbiter({ locales, startedAt: 0 });
  // Each phrase updates its provisional text every second from half a second in, as the
  // transcribers do, then sends its final after the delay.
  const arrivals = candidates
    .flatMap((s) => {
      const final = (s.end ?? s.timestamp) + (delay[s.locale] ?? 1);
      const updates = [];
      // Like the real models, a growing phrase reports a later and later provisional start.
      for (let at = s.timestamp + 0.5; at < final; at += 1)
        updates.push({
          s: {
            ...s,
            type: 'partial',
            text: s.text.slice(0, 4),
            timestamp: Math.min(s.end ?? s.timestamp, s.timestamp + (at - s.timestamp) * 0.7),
          },
          at,
        });
      return [...updates, { s: { ...s, type: 'segment' }, at: final }];
    })
    .sort((a, b) => a.at - b.at);
  const rows = new Map(),
    shown = new Map();
  const apply = (actions) => {
    for (const action of actions)
      if (action.type === 'segment') rows.set(action.segment.segmentId, action.segment);
      else if (action.type === 'partial') shown.set(action.event.segmentId, action.event);
      else for (const id of action.segmentIds) shown.delete(id);
  };
  let t = 0;
  for (const { s, at } of arrivals) {
    for (; t < at; t += 0.25) apply(arbiter.tick(t * 1000));
    apply(arbiter.push(s, at * 1000));
  }
  apply(arbiter.flush((t + 10) * 1000));
  for (const id of rows.keys()) shown.delete(id);
  return { rows: [...rows.values()].sort((a, b) => a.timestamp - b.timestamp), shown };
}

for (const [name, { windows, candidates }] of Object.entries(replay.fixtures)) {
  test(`live ${name}: decides like the offline arbiter while speech streams in`, () => {
    const { rows, shown } = streamLive(candidates, replay.locales);
    const live = scoreSentences(windows, rows, languages);
    const offline = scoreSentences(
      windows,
      arbitrateOffline(candidates, replay.locales),
      languages,
    );
    assert.deepEqual(
      live.map((s) => s.locale),
      offline.map((s) => s.locale),
    );
    assert.ok(mean(live.map((s) => s.error)) <= mean(offline.map((s) => s.error)) + 0.03);
    assert.equal(shown.size, 0, 'no provisional text is left after stop');
    for (let i = 1; i < rows.length; i++)
      assert.ok(rows[i].timestamp >= rows[i - 1].end - 0.35, `overlap at ${rows[i].timestamp}`);
  });
}

// A real Auto recording (macOS voices played into the microphone). The Chinese model's first
// phrase runs on to 7.92 s although its last word ends at 6.12 s, and the English sentence that
// follows opens with two unsure words: both used to cost "The pricing".
const boundary = JSON.parse(
  readFileSync(new URL('./fixtures/language-boundary.json', import.meta.url), 'utf8'),
);
const englishText = (rows) =>
  rows
    .filter((s) => s.locale === 'en-US')
    .map((s) => s.text)
    .join(' ');

test('the first words after a language switch are kept', () => {
  const auto = arbitrateOffline(boundary.candidates, boundary.locales);
  assert.match(englishText(auto), /^The pricing page launches/);
  assert.match(auto[0].text, /^今天我们讨论一下/);
  const { rows } = streamLive(boundary.candidates, boundary.locales);
  assert.match(englishText(rows), /^The pricing page launches/);
});

test('live: only the leading language shows provisional text, and a dropped one is ignored', () => {
  const arbiter = createLiveArbiter({ locales: ['zh-CN', 'en-US'], startedAt: 0 });
  const partial = (locale, segmentId, text) => ({
    type: 'partial',
    source: 'microphone',
    locale,
    segmentId,
    text,
    timestamp: 0,
    end: 1,
  });
  assert.deepEqual(arbiter.push(partial('en-US', 'e1', 'Hello'), 100), []);
  assert.deepEqual(
    arbiter.push(partial('zh-CN', 'z1', '你好'), 100).map((a) => [a.type, a.event.segmentId]),
    [['partial', 'z1']],
  );
  const dropped = arbiter.drop('microphone', 'zh-CN', 200);
  assert.deepEqual(dropped[0], { type: 'discard', segmentIds: ['z1'] });
  assert.deepEqual(
    dropped.slice(1).map((a) => [a.type, a.event.segmentId]),
    [['partial', 'e1']],
    'the remaining language takes over the live text',
  );
  assert.deepEqual(arbiter.push({ ...partial('zh-CN', 'z2', '再见'), type: 'segment' }, 300), []);
  const done = arbiter.flush(400);
  assert.deepEqual(
    done.filter((a) => a.type === 'segment').map((a) => a.segment.text),
    ['Hello'],
  );
});

test('live: a language that hears nothing does not hold the transcript back', () => {
  const arbiter = createLiveArbiter({ locales: ['zh-CN', 'en-US'], startedAt: 0, settle: 3500 });
  const english = {
    type: 'segment',
    source: 'system',
    locale: 'en-US',
    segmentId: 'e1',
    text: 'Hello everyone',
    timestamp: 0,
    end: 2,
    confidence: 0.95,
  };
  const early = arbiter.push(english, 2500);
  assert.equal(early.filter((a) => a.type === 'segment').length, 0, 'waits for Chinese first');
  const later = arbiter.tick(4000);
  assert.deepEqual(
    later.filter((a) => a.type === 'segment').map((a) => a.segment.segmentId),
    ['e1'],
  );
});

test('live: with watermarks, a slow language is waited for instead of assumed silent', () => {
  const arbiter = createLiveArbiter({ locales: ['zh-CN', 'en-US'], startedAt: 0 });
  const progress = (locale, through, now) =>
    arbiter.push({ type: 'recognition-progress', source: 'microphone', locale, through }, now);
  const english = {
    type: 'segment',
    source: 'microphone',
    locale: 'en-US',
    segmentId: 'e1',
    text: 'Jin tian kai hui',
    timestamp: 0,
    end: 3,
    confidence: 0.2,
  };
  progress('en-US', 3, 3500);
  progress('zh-CN', 0.5, 3500); // the Chinese model is still loading
  const early = arbiter.push(english, 4000);
  assert.equal(early.filter((a) => a.type === 'segment').length, 0);
  assert.equal(
    arbiter.tick(9000).filter((a) => a.type === 'segment').length,
    0,
    'waits past the old 3.5 s silence rule while Chinese keeps reporting progress',
  );
  progress('zh-CN', 1, 9000);
  const chinese = arbiter.push(
    {
      type: 'segment',
      source: 'microphone',
      locale: 'zh-CN',
      segmentId: 'z1',
      text: '今天开会',
      timestamp: 0,
      end: 3,
      confidence: 0.95,
    },
    12000,
  );
  assert.deepEqual(
    chinese.filter((a) => a.type === 'segment').map((a) => a.segment.segmentId),
    ['z1'],
  );
});

test('live: provisional text the helper withdraws, or that goes stale, is never saved', () => {
  const arbiter = createLiveArbiter({ locales: ['zh-CN', 'en-US'], startedAt: 0 });
  const event = (type, locale, segmentId, text, timestamp, end, confidence) => ({
    type,
    source: 'microphone',
    locale,
    segmentId,
    text,
    timestamp,
    end,
    confidence,
  });
  const segments = (actions) =>
    actions.filter((a) => a.type === 'segment').map((a) => a.segment.segmentId);
  // A cough the Chinese model first heard as 嗯, then revised to nothing.
  arbiter.push(event('partial', 'zh-CN', 'cough', '嗯', 0.5, 0.8), 1000);
  arbiter.push(event('segment', 'zh-CN', 'z1', '今天开会', 1, 3, 0.95), 3000);
  arbiter.push(event('segment', 'en-US', 'e1', 'Jin tian', 1, 3, 0.2), 3000);
  for (const locale of ['zh-CN', 'en-US'])
    arbiter.push({ type: 'recognition-progress', source: 'microphone', locale, through: 4 }, 3200);
  assert.deepEqual(segments(arbiter.tick(3500)), [], 'the cough holds the decision back');
  const withdrawn = arbiter.discard({ source: 'microphone', segmentIds: ['cough'] }, 3600);
  assert.deepEqual(
    withdrawn.filter((a) => a.type === 'discard').map((a) => a.segmentIds),
    [['cough']],
  );
  assert.deepEqual(segments(withdrawn), ['z1'], 'decided as soon as it is withdrawn');
  // Provisional text the helper never finalizes or withdraws expires after `stall`.
  arbiter.push(event('partial', 'zh-CN', 'stale', '那个', 5, 5.4), 5000);
  const expired = arbiter.tick(5000 + 15000);
  assert.deepEqual(
    expired.filter((a) => a.type === 'discard').map((a) => a.segmentIds),
    [['stale']],
  );
  assert.deepEqual(segments(arbiter.flush(21000)), [], 'nothing withdrawn is saved at stop');
});

// What the renderer would show after applying the arbiter's actions.
function screen() {
  const shown = new Map();
  return {
    shown,
    apply(actions) {
      for (const a of actions)
        if (a.type === 'partial') shown.set(a.event.segmentId, a.event.text);
        else if (a.type === 'discard') for (const id of a.segmentIds) shown.delete(id);
        else shown.delete(a.segment.segmentId);
      return actions;
    },
  };
}

test('live: a phrase cut into pieces shows once, and waiting pieces are not resent', () => {
  const arbiter = createLiveArbiter({ locales: ['zh-CN', 'en-US'], startedAt: 0 });
  const view = screen();
  view.apply(
    arbiter.push(
      {
        type: 'segment',
        source: 'microphone',
        locale: 'en-US',
        segmentId: 'E1',
        text: 'Jin tian',
        timestamp: 0,
        end: 1.25,
        confidence: 0.2,
        runs: [run(0, 0.6, 0.2, 'Jin'), run(0.6, 1.25, 0.2, ' tian')],
      },
      1500,
    ),
  );
  view.apply(
    arbiter.push(
      {
        type: 'partial',
        source: 'microphone',
        locale: 'en-US',
        segmentId: 'E2',
        text: 'kai',
        timestamp: 1.1,
        end: 2,
      },
      2000,
    ),
  );
  view.apply(
    arbiter.push(
      {
        type: 'segment',
        source: 'microphone',
        locale: 'zh-CN',
        segmentId: 'A',
        text: '今天开会讨论设计',
        timestamp: 0,
        end: 4,
        confidence: 0.95,
        runs: [
          run(0, 1, 0.95, '今天'),
          run(1, 2, 0.95, '开会'),
          run(2, 3, 0.95, '讨论'),
          run(3, 4, 0.95, '设计'),
        ],
      },
      4200,
    ),
  );
  assert.deepEqual([...view.shown.values()], ['今天', '开会讨论设计']);
  const again = view.apply(arbiter.tick(4600));
  assert.equal(
    again.filter((a) => a.type === 'partial').length,
    0,
    'unchanged pieces are not resent',
  );
});

test('live: after the leading language switches, its waiting sentences show', () => {
  const arbiter = createLiveArbiter({ locales: ['zh-CN', 'en-US'], startedAt: 0 });
  const view = screen();
  const progress = (locale, through, now) =>
    view.apply(
      arbiter.push({ type: 'recognition-progress', source: 'microphone', locale, through }, now),
    );
  const segment = (locale, segmentId, text, from, to, confidence) => ({
    type: 'segment',
    source: 'microphone',
    locale,
    segmentId,
    text,
    timestamp: from,
    end: to,
    confidence,
    runs: [
      run(from, (from + to) / 2, confidence, text.split(' ')[0]),
      run((from + to) / 2, to, confidence, ' ' + text.split(' ')[1]),
    ],
  });
  progress('zh-CN', 0.1, 500);
  progress('en-US', 0.1, 500);
  view.apply(arbiter.push(segment('en-US', 'E1', 'Hello everyone', 0, 2, 0.95), 2500));
  view.apply(arbiter.push(segment('en-US', 'E2', 'Next topic', 3, 5, 0.95), 5500));
  progress('en-US', 5, 5600);
  const decided = view.apply(arbiter.push(segment('zh-CN', 'Z1', '哈 喽', 0, 2, 0.3), 5700));
  assert.deepEqual(
    decided.filter((a) => a.type === 'segment').map((a) => a.segment.segmentId),
    ['E1'],
  );
  assert.deepEqual(
    [...view.shown.values()],
    ['Next topic'],
    'English leads, so its next sentence shows',
  );
});

test('live: a late phrase trimmed away at a seam does not switch the leading language', () => {
  const arbiter = createLiveArbiter({ locales: ['zh-CN', 'en-US'], startedAt: 0 });
  const view = screen();
  const at = (locale, through, now) =>
    view.apply(
      arbiter.push({ type: 'recognition-progress', source: 'microphone', locale, through }, now),
    );
  const final = (locale, segmentId, text, runs, confidence) => ({
    type: 'segment',
    source: 'microphone',
    locale,
    segmentId,
    text,
    timestamp: runs[0][0],
    end: runs.at(-1)[1],
    confidence,
    runs,
  });
  const first = view.apply(
    arbiter.push(
      final(
        'en-US',
        'E1',
        'Hello there',
        [run(0, 1, 0.95, 'Hello'), run(1, 2, 0.95, ' there')],
        0.95,
      ),
      2500,
    ),
  );
  first.push(
    ...view.apply(arbiter.push(final('zh-CN', 'Z1', '哈喽', [run(0, 2, 0.3, '哈喽')], 0.3), 2600)),
    ...at('en-US', 3, 2700),
    ...at('zh-CN', 3, 2700),
  );
  assert.deepEqual(
    first.filter((a) => a.type === 'segment').map((a) => a.segment.segmentId),
    ['E1'],
  );
  // The Chinese model's late, confident version of "there" is dropped at the seam.
  const late = view.apply(
    arbiter.push(final('zh-CN', 'Z2', '的儿', [run(1.6, 1.95, 0.9, '的儿')], 0.9), 4000),
  );
  assert.equal(late.filter((a) => a.type === 'segment').length, 0);
  view.apply(
    arbiter.push(
      {
        type: 'partial',
        source: 'microphone',
        locale: 'en-US',
        segmentId: 'E2',
        text: 'Next',
        timestamp: 3.2,
        end: 3.5,
      },
      4200,
    ),
  );
  assert.deepEqual([...view.shown.values()], ['Next'], 'English still leads');
});

test('flush returns expired partial discards even without an intervening timer tick', () => {
  const arbiter = createLiveArbiter({ locales: ['en-US', 'zh-CN'], startedAt: 0 });
  const pending = new Map();
  const apply = (actions) => {
    for (const action of actions) {
      if (action.type === 'discard') for (const id of action.segmentIds) pending.delete(id);
      else if (action.event) pending.set(action.event.segmentId, action.event);
    }
  };
  apply(
    arbiter.push(
      {
        type: 'partial',
        source: 'microphone',
        locale: 'en-US',
        segmentId: 'expired',
        text: 'obsolete',
        timestamp: 0,
      },
      0,
    ),
  );
  assert.equal(pending.size, 1);
  apply(arbiter.flush(16_000));
  assert.equal(pending.size, 0);
});

test('meetings default to Auto (中文 + English) until a language is chosen', () => {
  assert.deepEqual(recognitionPlan(), { label: 'auto', locales: ['zh-CN', 'en-US'] });
  assert.deepEqual(recognitionPlan({ locale: undefined, autoLocales: ['en-US', 'ja-JP'] }), {
    label: 'auto',
    locales: ['en-US', 'ja-JP'],
  });
  assert.deepEqual(recognitionPlan({ locale: 'zh-CN' }), { label: 'zh-CN', locales: ['zh-CN'] });
});

test('the meeting language picker edits one or two languages', () => {
  assert.deepEqual(meetingLanguages({ locale: 'en-US' }), ['en-US']);
  assert.deepEqual(meetingLanguages({ locale: 'auto', autoLocales: ['en-US', 'ja-JP'] }), [
    'en-US',
    'ja-JP',
  ]);
  assert.deepEqual(meetingLanguages(), ['zh-CN', 'en-US']);

  // Replacing, swapping, adding, and the two-language cap.
  assert.deepEqual(chooseLanguage(['en-US'], 0, 'fr-FR'), ['fr-FR']);
  assert.deepEqual(chooseLanguage(['en-US'], 1, 'zh-CN'), ['en-US', 'zh-CN']);
  assert.deepEqual(chooseLanguage(['en-US'], 1, 'en-US'), ['en-US']);
  assert.deepEqual(chooseLanguage(['en-US', 'zh-CN'], 0, 'zh-CN'), ['zh-CN', 'en-US']);
  assert.deepEqual(chooseLanguage(['en-US', 'zh-CN'], 1, 'ja-JP'), ['en-US', 'ja-JP']);
  assert.deepEqual(chooseLanguage(['en-US', 'zh-CN'], 2, 'ja-JP'), ['en-US', 'zh-CN']);
  assert.deepEqual(chooseLanguage(['en-US', 'zh-CN'], 1, 'zh-CN'), ['en-US', 'zh-CN']);
  for (const [index, code] of [
    [0, ''],
    [-1, 'fr-FR'],
    [3, 'fr-FR'],
  ])
    assert.deepEqual(chooseLanguage(['en-US'], index, code), ['en-US']);

  // Removing either of two leaves the other; the last one stays.
  assert.deepEqual(removeLanguage(['en-US', 'zh-CN'], 0), ['zh-CN']);
  assert.deepEqual(removeLanguage(['en-US', 'zh-CN'], 1), ['en-US']);
  assert.deepEqual(removeLanguage(['en-US'], 0), ['en-US']);

  // Two languages store the pair before switching to Auto.
  assert.deepEqual(languageWrites(['zh-CN']), [['locale', 'zh-CN']]);
  assert.deepEqual(languageWrites(['en-US', 'zh-CN']), [
    ['autoLocales', ['en-US', 'zh-CN']],
    ['locale', 'auto'],
  ]);
});

test('a new notebook starts in the Mac language when it can be transcribed', () => {
  const supported = ['de-DE', 'en-GB', 'en-US', 'es-ES', 'fr-CA', 'yue-CN', 'zh-CN', 'zh-TW'];
  for (const [languages, expected] of [
    [['zh-Hans-CN', 'en-US'], 'zh-CN'],
    [['zh-Hant-TW'], 'zh-TW'],
    [['zh-Hant-HK'], 'zh-TW'],
    [['zh-Hans-SG'], 'zh-CN'],
    [['en-GB'], 'en-GB'],
    [['en'], 'en-US'],
    [['en-FR'], 'en-US'],
    [['fr-FR'], 'fr-CA'],
    [['yue-Hant-HK'], 'yue-CN'],
    [['ru-RU', 'de-AT'], 'de-DE'],
    [['ru-RU'], 'en-US'],
    [['not a tag', 'es'], 'es-ES'],
    [[], 'en-US'],
  ])
    assert.equal(defaultMeetingLocale(languages, supported), expected, languages.join());
  assert.equal(defaultMeetingLocale(['ru-RU'], ['ja-JP', 'ko-KR']), 'ja-JP');
  assert.equal(defaultMeetingLocale(['en-US'], []), null);
});
