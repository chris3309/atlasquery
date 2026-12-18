import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approach, cubicBezier, easeOut, fitLevel, legendEntries, legendOpen, mixColor, pinPalette, pinStyle, popOut,
  pulseRings, revealAt, revealLength, rgba, shapeStyle, staggerSchedule
} from '../public/pin-style.js';

test('mixColor blends #rrggbb colors and clamps the amount', () => {
  assert.equal(mixColor('#000000', '#ffffff', 0), '#000000');
  assert.equal(mixColor('#000000', '#ffffff', 1), '#ffffff');
  assert.equal(mixColor('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(mixColor('#102030', '#305070', 2), '#305070');
  assert.equal(mixColor('#102030', '#305070', NaN), '#102030');
  assert.throws(() => mixColor('teal', '#fff', 0.5));
  assert.equal(rgba('#5ce4c8', 0.5), 'rgba(92, 228, 200, 0.5)');
});

test('clue fit becomes a brightness level in eighths', () => {
  assert.equal(fitLevel(100), 1);
  assert.equal(fitLevel(0), 0);
  assert.equal(fitLevel(50), 0.5);
  assert.equal(fitLevel(130), 1);
  assert.equal(fitLevel(-5), 0);
  assert.equal(fitLevel(undefined), 0);
  assert.equal(fitLevel(Number(null) / 0), 0);
  assert.equal(fitLevel(30), 0.25);
});

test('plain results are teal pins with a halo three times the core', () => {
  const style = pinStyle();
  assert.equal(style.color, pinPalette.accent);
  assert.equal(style.color, '#5ce4c8');
  assert.ok(Math.abs(style.halo - style.radius * 3) < 1e-3);
  assert.equal(style.coreAlpha, 0.95);
  assert.equal(style.haloAlpha, 0.5);
  assert.equal(style.dashed, false);
});

test('time machine changes pick the pin color and Gone pins are dashed', () => {
  assert.equal(pinStyle({ change: 'added' }).color, pinPalette.added);
  assert.equal(pinStyle({ change: 'changed' }).color, pinPalette.changed);
  const gone = pinStyle({ change: 'removed' });
  assert.equal(gone.color, pinPalette.removed);
  assert.equal(gone.dashed, true);
  const same = pinStyle({ change: 'unchanged' });
  assert.ok(same.coreAlpha < pinStyle({ change: 'added' }).coreAlpha);
  assert.ok(same.haloAlpha < pinStyle({ change: 'added' }).haloAlpha);
  assert.equal(pinStyle({ change: 'bogus' }).color, pinPalette.accent);
  assert.notEqual(pinStyle({ change: 'added' }).key, pinStyle({ change: 'removed' }).key);
});

test('a better clue fit makes a brighter, larger pin', () => {
  const poor = pinStyle({ ranked: true, score: 5 });
  const good = pinStyle({ ranked: true, score: 95 });
  assert.equal(good.color, pinPalette.bright);
  assert.equal(poor.color, pinPalette.dim);
  assert.ok(good.radius > poor.radius);
  assert.ok(good.coreAlpha > poor.coreAlpha);
  assert.ok(good.haloAlpha > poor.haloAlpha);
  // A missing score in a ranked search counts as the poorest fit.
  assert.deepEqual(pinStyle({ ranked: true }), pinStyle({ ranked: true, score: 0 }));
  // With a comparison too, the change picks the color and the fit only the brightness.
  const added = pinStyle({ ranked: true, score: 10, change: 'added' });
  assert.equal(added.color, pinPalette.added);
  assert.ok(added.coreAlpha < pinStyle({ ranked: true, score: 90, change: 'added' }).coreAlpha);
});

test('hovering lifts a pin: larger, with a stronger halo and a solid core', () => {
  for (const look of [{}, { change: 'unchanged' }, { ranked: true, score: 20 }]) {
    const base = pinStyle(look);
    const hover = pinStyle(look, 'hover');
    assert.equal(hover.color, base.color);
    assert.ok(hover.radius > base.radius);
    assert.ok(hover.halo > base.halo);
    assert.ok(hover.haloAlpha > base.haloAlpha && hover.haloAlpha <= 0.85);
    assert.equal(hover.coreAlpha, 1);
    assert.notEqual(hover.key, base.key);
  }
});

test('lines and areas get a matching glow that grows on hover and selection', () => {
  const base = shapeStyle({ change: 'added' });
  assert.equal(base.color, pinPalette.added);
  assert.equal(base.fillColor, pinPalette.added);
  assert.equal(base.dashArray, null);
  assert.ok(base.glow > 0);
  assert.match(base.glowColor, /^rgba\(123, 227, 143, /);
  const hover = shapeStyle({ change: 'added' }, 'hover');
  const selected = shapeStyle({ change: 'added' }, 'selected');
  assert.ok(hover.weight > selected.weight && selected.weight > base.weight);
  assert.ok(hover.glow > selected.glow && selected.glow > base.glow);
  assert.ok(hover.fillOpacity > base.fillOpacity);
  assert.equal(hover.opacity, 1);
  assert.equal(shapeStyle({ change: 'removed' }).dashArray, '5 5');
  assert.equal(shapeStyle({}, 'hover', { glow: false }).glow, 0);
  assert.equal(shapeStyle({ change: 'unchanged' }).fillOpacity, 0.06);
});

test('cubicBezier matches the CSS easing end points and shape', () => {
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  assert.equal(easeOut(-1), 0);
  assert.equal(easeOut(2), 1);
  const linear = cubicBezier(0, 0, 1, 1);
  for (const t of [0.1, 0.25, 0.5, 0.9]) assert.ok(Math.abs(linear(t) - t) < 1e-4);
  // cubic-bezier(.2,.8,.2,1) is a strong ease-out: most of the motion is done early.
  assert.ok(easeOut(0.25) > 0.6);
  let previous = 0;
  for (let t = 0.05; t <= 1; t += 0.05) {
    const value = easeOut(t);
    assert.ok(value >= previous - 1e-9);
    previous = value;
  }
});

test('popOut overshoots a little and settles at 1', () => {
  assert.equal(popOut(0), 0);
  assert.equal(popOut(1), 1);
  const peak = Math.max(...Array.from({ length: 101 }, (_, index) => popOut(index / 100)));
  assert.ok(peak > 1.03 && peak < 1.08);
});

test('the reveal ripples out from the center, nearest pins first', () => {
  const schedule = staggerSchedule([30, 0, 10, 20]);
  assert.deepEqual(schedule.map(item => item.delay), [72, 0, 24, 48]);
  assert.ok(schedule.every(item => item.duration === 420));
  assert.equal(revealLength(schedule), 72 + 420);
});

test('the reveal stays within its spread and ties keep result order', () => {
  const schedule = staggerSchedule(Array(101).fill(5), { spread: 500 });
  assert.equal(schedule[0].delay, 0);
  assert.equal(schedule[100].delay, 500);
  for (let index = 1; index < schedule.length; index++) assert.ok(schedule[index].delay >= schedule[index - 1].delay);
});

test('only the first 300 pins animate, and off-screen pins appear at once', () => {
  const distances = Array.from({ length: 1000 }, (_, index) => index);
  distances[0] = Infinity;
  const schedule = staggerSchedule(distances);
  const animated = schedule.filter(item => item.duration > 0);
  assert.equal(animated.length, 300);
  assert.deepEqual(schedule[0], { delay: 0, duration: 0 });
  assert.equal(schedule[1].delay, 0);
  assert.ok(schedule[300].duration > 0);
  assert.deepEqual(schedule[301], { delay: 0, duration: 0 });
  assert.ok(revealLength(schedule) <= 540 + 420);
});

test('reduced motion and empty sets skip the stagger', () => {
  const schedule = staggerSchedule([1, 2, 3], { reduced: true });
  assert.ok(schedule.every(item => item.delay === 0 && item.duration === 0));
  assert.equal(revealLength(schedule), 0);
  assert.deepEqual(staggerSchedule([]), []);
  assert.equal(revealLength([]), 0);
  assert.deepEqual(staggerSchedule([5]), [{ delay: 0, duration: 420 }]);
});

test('revealAt scales and fades a pin in over its slot', () => {
  const timing = { delay: 100, duration: 400 };
  assert.deepEqual(revealAt(50, timing), { scale: 0, alpha: 0 });
  assert.deepEqual(revealAt(100, timing), { scale: 0, alpha: 0 });
  const middle = revealAt(300, timing);
  assert.ok(middle.scale > 0.3 && middle.scale < 1.1);
  assert.ok(middle.alpha > 0.9);
  assert.deepEqual(revealAt(500, timing), { scale: 1, alpha: 1 });
  assert.deepEqual(revealAt(9999, timing), { scale: 1, alpha: 1 });
  assert.deepEqual(revealAt(0, { delay: 0, duration: 0 }), { scale: 1, alpha: 1 });
});

test('the selection pulse is two rings half a period apart, or one still ring', () => {
  const rings = pulseRings(0, { radius: 4, period: 1000 });
  assert.equal(rings.length, 2);
  assert.equal(rings[0].radius, 7);
  assert.equal(rings[0].alpha, 0.75);
  assert.ok(rings[1].radius > rings[0].radius && rings[1].alpha < rings[0].alpha);
  assert.deepEqual(pulseRings(1000, { radius: 4, period: 1000 }), rings);
  const late = pulseRings(990, { radius: 4, period: 1000 })[0];
  assert.ok(late.radius > 21 && late.alpha < 0.01);
  assert.deepEqual(pulseRings(1234, { radius: 4, reduced: true }), [{ radius: 8, alpha: 0.75 }]);
});

test('approach moves toward the target without overshooting', () => {
  assert.equal(approach(0, 1, 80, 160), 0.5);
  assert.equal(approach(0.9, 1, 80, 160), 1);
  assert.equal(approach(1, 0, 40, 160), 0.75);
  assert.equal(approach(0.1, 0, 80, 160), 0);
  assert.equal(approach(0.3, 1, 10, 0), 1);
});

test('legend lists each change present in table order with counts', () => {
  const entries = legendEntries({ changes: ['unchanged', 'added', undefined, 'added', 'removed', 'nonsense'] });
  assert.deepEqual(entries, [
    { kind: 'swatch', key: 'added', label: 'Added', color: pinPalette.added, count: 2 },
    { kind: 'swatch', key: 'removed', label: 'Gone', color: pinPalette.removed, count: 1 },
    { kind: 'swatch', key: 'unchanged', label: 'Same', color: pinPalette.unchanged, count: 1 }
  ]);
});

test('legend adds a clue fit ramp and is empty when nothing is color coded', () => {
  assert.deepEqual(legendEntries({ changes: [undefined, undefined] }), []);
  assert.deepEqual(legendEntries(), []);
  const ranked = legendEntries({ ranked: true });
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].kind, 'ramp');
  assert.equal(ranked[0].from, pinPalette.dim);
  assert.equal(ranked[0].to, pinPalette.bright);
  const both = legendEntries({ changes: ['changed'], ranked: true });
  assert.deepEqual(both.map(entry => entry.key), ['changed', 'fit']);
});

test('the legend starts folded unless it was opened', () => {
  assert.equal(legendOpen(null), false);
  assert.equal(legendOpen('junk'), false);
  assert.equal(legendOpen('open'), true);
  assert.equal(legendOpen('closed'), false);
});

test('recolors pins for a theme and restores the original palette', async () => {
  const { pinPalette, setPinPalette, mixColor } = await import('../public/pin-style.js');
  const original = { ...pinPalette };
  const themed = setPinPalette({ pin: ' #86B1FF', ok: '#7fd19b', danger: '#f08a7e', warn: '#e8c06a', muted: '#9ba2ac', background: '#121417', text: '#e6e8eb' });
  assert.equal(pinPalette.accent, '#86b1ff');
  assert.equal(pinPalette.added, '#7fd19b');
  assert.equal(pinPalette.removed, '#f08a7e');
  assert.equal(pinPalette.changed, '#e8c06a');
  assert.equal(pinPalette.unchanged, '#9ba2ac');
  assert.equal(pinPalette.dim, mixColor('#86b1ff', '#121417', 0.55));
  assert.equal(pinPalette.bright, mixColor('#86b1ff', '#e6e8eb', 0.6));
  assert.deepEqual(themed, { ...pinPalette });
  // A color that isn't #rrggbb keeps the original one.
  setPinPalette({ pin: 'var(--x)', ok: '' });
  assert.equal(pinPalette.accent, original.accent);
  assert.equal(pinPalette.added, original.added);
  setPinPalette(null);
  assert.deepEqual({ ...pinPalette }, original);
});
