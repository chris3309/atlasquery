import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  advanceConsole, analysisCards, confidenceMeter, consoleStatus, effectsKey, effectsPreference, formatElapsed,
  idleConsole, meterWidth, metadataNote, photoStages, stageRows, staggerDelay
} from '../public/photo-console.js';

const states = rows => Object.fromEntries(rows.map(row => [row.id, row.state]));
const run = (...events) => events.reduce(advanceConsole, idleConsole);

test('stages follow the events the analysis can observe', () => {
  assert.deepEqual(photoStages.map(stage => stage.label),
    ['Reading metadata', 'Sending photo', 'Waiting for model', 'Plotting candidates']);
  assert.deepEqual(states(stageRows(idleConsole)),
    { metadata: 'pending', sending: 'pending', waiting: 'pending', plotting: 'pending' });
  // fetch reports nothing between the upload and the answer, so both stages stay active together.
  assert.deepEqual(states(stageRows(run('request'))),
    { metadata: 'done', sending: 'active', waiting: 'active', plotting: 'pending' });
  assert.deepEqual(states(stageRows(run('request', 'response'))),
    { metadata: 'done', sending: 'done', waiting: 'done', plotting: 'active' });
  assert.deepEqual(states(stageRows(run('request', 'response', 'plotted'))),
    { metadata: 'done', sending: 'done', waiting: 'done', plotting: 'done' });
});

test('a failure marks the stages that were running and leaves later ones pending', () => {
  assert.deepEqual(states(stageRows(run('request', 'error'))),
    { metadata: 'done', sending: 'failed', waiting: 'failed', plotting: 'pending' });
  assert.deepEqual(states(stageRows(run('request', 'response', 'error'))),
    { metadata: 'done', sending: 'done', waiting: 'done', plotting: 'failed' });
  assert.equal(consoleStatus(run('request', 'error')), 'Analysis stopped.');
});

test('out-of-order events leave the console as it is', () => {
  assert.equal(advanceConsole(idleConsole, 'response'), idleConsole);
  assert.equal(advanceConsole(idleConsole, 'plotted'), idleConsole);
  assert.equal(advanceConsole(idleConsole, 'error'), idleConsole);
  const done = run('request', 'response', 'plotted');
  assert.equal(advanceConsole(done, 'error'), done);
  assert.equal(advanceConsole(done, 'unknown'), done);
  assert.deepEqual(run('request', 'reset'), idleConsole);
  assert.equal(run('request', 'reset', 'response').phase, 'idle');
  assert.equal(advanceConsole(done, 'request').phase, 'request');
});

test('the status line labels the wait honestly', () => {
  assert.equal(consoleStatus(idleConsole), '');
  assert.match(consoleStatus(run('request')), /waiting for the model\. It reports nothing until it answers/);
  assert.equal(consoleStatus(run('request', 'response')), 'Plotting candidates on the map.');
  assert.equal(consoleStatus(run('request', 'response', 'plotted')), 'Analysis complete.');
});

test('elapsed time reads in seconds, then minutes', () => {
  assert.equal(formatElapsed(0), '0 s');
  assert.equal(formatElapsed(8999), '8 s');
  assert.equal(formatElapsed(59999), '59 s');
  assert.equal(formatElapsed(65000), '1:05');
  assert.equal(formatElapsed(-50), '0 s');
  assert.equal(formatElapsed(NaN), '0 s');
});

test('the metadata stage says what the photo gave', () => {
  const location = { latitude: 1, longitude: 2, accuracy: null };
  const taken = { day: '2021-06-14', time: null, offset: null, inHistory: true };
  assert.equal(metadataNote({ location, taken }), 'GPS + time');
  assert.equal(metadataNote({ location, taken: null }), 'GPS');
  assert.equal(metadataNote({ location: null, taken }), 'Time');
  assert.equal(metadataNote({ location: null, taken: null }), 'None found');
  assert.equal(metadataNote(null), 'None found');
});

test('meter widths are clamped percentages', () => {
  assert.equal(meterWidth(2, 3), 66.7);
  assert.equal(meterWidth(1, 3), 33.3);
  assert.equal(meterWidth(3, 3), 100);
  assert.equal(meterWidth(5, 3), 100);
  assert.equal(meterWidth(-1, 3), 0);
  assert.equal(meterWidth(1, 0), 0);
  assert.equal(meterWidth(NaN, 3), 0);
});

test('confidence levels become a three-segment meter, nothing else does', () => {
  assert.deepEqual(confidenceMeter('low'), { level: 'low', label: 'Low confidence', filled: 1, segments: 3, width: 33.3 });
  assert.deepEqual(confidenceMeter('medium'), { level: 'medium', label: 'Medium confidence', filled: 2, segments: 3, width: 66.7 });
  assert.equal(confidenceMeter('high').width, 100);
  assert.equal(confidenceMeter('certain'), null);
  assert.equal(confidenceMeter(0.9), null);
  assert.equal(confidenceMeter(undefined), null);
});

const region = { place: 'Dinant, Namur, Belgium', latitude: 50.26, longitude: 4.91, radius_km: 20, confidence: 'medium' };
const huy = { place: 'Huy, Liège, Belgium', latitude: 50.5249, longitude: 5.2401, radius_km: 0.5 };
const namur = { place: 'Namur, Belgium', latitude: 50.4669, longitude: 4.8676, radius_km: 8 };

test('an analysis becomes a region card, evidence cards and ranked alternatives', () => {
  const cards = analysisCards({ region, alternatives: [huy, namur], evidence: ['French-language signs', 'Mosan Gothic church'] });
  assert.deepEqual(cards.region, {
    title: 'Dinant, Namur, Belgium', coordinates: '50.260, 4.910', radius: 'within 20 km',
    meter: confidenceMeter('medium'), location: region
  });
  assert.deepEqual(cards.evidence, [{ tag: 'E1', text: 'French-language signs' }, { tag: 'E2', text: 'Mosan Gothic church' }]);
  assert.deepEqual(cards.alternatives.map(card => [card.rank, card.tag, card.title, card.coordinates, card.radius]), [
    [1, '#1', 'Huy, Liège, Belgium', '50.525, 5.240', 'within 0.5 km'],
    [2, '#2', 'Namur, Belgium', '50.467, 4.868', 'within 8 km']
  ]);
  // The response gives no likelihood for alternatives, so they carry no meter.
  assert.ok(cards.alternatives.every(card => card.meter === null));
  assert.equal(cards.alternatives[0].location, huy);
});

test('missing parts of an analysis give empty cards', () => {
  assert.deepEqual(analysisCards(null), { region: null, evidence: [], alternatives: [] });
  const unnamed = analysisCards({ region: { ...region, place: null }, alternatives: [], evidence: [] });
  assert.equal(unnamed.region.title, 'Approximate area on the map');
  const none = analysisCards({ region: null, alternatives: [], evidence: ['Snow on the peaks'] });
  assert.equal(none.region, null);
  assert.equal(none.evidence.length, 1);
});

test('stagger delays grow per card and stop growing', () => {
  assert.deepEqual([0, 1, 2, 8, 20].map(index => staggerDelay(index)), [0, 70, 140, 560, 560]);
  assert.equal(staggerDelay(-3), 0);
  assert.equal(staggerDelay(3, 50, 2), 100);
});

test('effects are opt-in: off unless this browser turned them on', () => {
  assert.equal(effectsKey, 'atlas-query-photo-effects');
  assert.equal(effectsPreference(null), false);
  assert.equal(effectsPreference('junk'), false);
  assert.equal(effectsPreference('on'), true);
  assert.equal(effectsPreference('off'), false);
});
