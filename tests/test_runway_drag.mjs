import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

// ---- Pure flick logic ------------------------------------------------------
const compiled = await build({ entryPoints: ['src/lib/runwayScroll.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { runwayFlick, runwayWheel } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString('base64')}`);

assert.deepEqual(runwayWheel(0, 7, -50), { target: 0, consume: false });
assert.deepEqual(runwayWheel(7, 7, 50), { target: 7, consume: false });
// A slow drag always snaps to the nearest scent.
assert.equal(runwayFlick(3.4, 9, 0.02, 40), 3);
assert.equal(runwayFlick(3.6, 9, 0.02, 40), 4);
// A quick flick travels one extra scent in the drag direction.
assert.equal(runwayFlick(3.2, 9, 1.1, 30), 4);
assert.equal(runwayFlick(3.2, 9, -0.9, 30), 2);
// Tiny gestures are taps, not drags.
assert.equal(runwayFlick(2.4, 9, 8, 4), 2);
// Never passes the first or last scent.
assert.equal(runwayFlick(0.3, 9, -1.2, 30), 0);
assert.equal(runwayFlick(8.9, 9, 1.2, 30), 9);
assert.equal(runwayFlick(9, 0, 1.2, 30), 0);

// ---- Wiring: draggable cards + stage look ---------------------------------
const tsx = readFileSync('src/pages/Home/RunwayLookbook.tsx', 'utf8');
for (const part of [
  'runwayFlick', 'is-dragging', 'suppress', 'onClickCapture', '--rl-accent',
  'rl-counter', 'rl-hint--stage', 'rl-hint--rail', 'rl-progress-fill',
  'productAccent', 'hasDragged', 'is-gone',
]) assert.ok(tsx.includes(part), `runway wires up ${part}`);
assert.match(tsx, /s\.lv = s\.lv \* 0\.6/, 'drag velocity is smoothed for flick detection');
assert.match(tsx, /setPointerCapture/, 'drag keeps the pointer even off the element');
// Mobile: the rail cards are almost entirely links and buttons, so the drag must
// start from them too — otherwise swiping on a card does nothing. The tap-vs-drag
// distinction is handled by the moved<6 threshold plus click suppression.
const railStart = tsx.indexOf('className="rl-rail"');
const railBlock = tsx.slice(railStart, tsx.indexOf('onClickCapture', railStart));
assert.ok(railStart > 0, 'rail block found');
assert.ok(!railBlock.includes('closest("a, button")'), 'rail drags start on links too, not only on the gaps');
assert.match(railBlock, /onPointerDown/, 'rail owns its drag start');

const css = readFileSync('src/styles/runway-lookbook.css', 'utf8');
for (const part of [
  '@property --rl-accent', 'transition: --rl-accent', '.rl-stage::before', '.rl-stage::after',
  '.rl-counter', '.rl-hint', '.rl-hint.is-gone', '.rl-hint--stage', '.rl-hint--rail',
  '.rl-progress-fill', 'cursor: grab', 'cursor: grabbing', '.is-dragging',
]) assert.ok(css.includes(part), `runway styles include ${part}`);
// The runway sizes every photo into precise slots: the studio image scale must stay
// neutral here, otherwise scaled photos render past their slots and overlap.
assert.match(css, /\.rl-section \{[^}]*--product-image-scale: 1;/, 'runway neutralises the studio image scale');
assert.match(css, /\.rl-card \{[^}]*overflow: hidden/, 'rail cards clip their photos');
// Rail photos are fully visible, never cropped: the photo box is anchored with
// absolute insets (no chained percentages) and the image always contains.
assert.match(css, /\.rl-card \{[^}]*height: calc\(100% \/ 3\)/, 'cards have a CSS-guaranteed slot height');
assert.match(css, /\.rl-shot \{[^}]*position: relative/, 'shot anchors the photo box');
assert.match(css, /\.rl-shot \.loading-image \{[^}]*position: absolute;[^}]*inset:/, 'photo box is sized by absolute insets');
assert.match(css, /\.rl-shot img \{[^}]*width: 100%;[^}]*height: 100%;[^}]*object-fit: contain/, 'image always contains, fully visible');
assert.doesNotMatch(css, /\.rl-shot img \{[^}]*width: auto/, 'no natural-size image fallback in rail cards');
// Touch ergonomics: horizontal card drags on phones, vertical on the desktop rail, page scroll preserved.
assert.match(css, /\.rl-rail \{[\s\S]*?touch-action: pan-y pinch-zoom/);
assert.match(css, /@media \(min-width: 821px\)\s*\{\s*\.rl-rail \{\s*touch-action: pan-x pinch-zoom/);
assert.match(css, /\.rl-stage \{[\s\S]*?touch-action: pan-y pinch-zoom/);
assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.rl-progress-fill/);
// The active card now follows the live accent instead of the old fixed gold.
assert.doesNotMatch(css, /#d5a044 8%/);
assert.match(css, /\.rl-card\.is-active \{[\s\S]*?var\(--rl-accent\)/);

console.log('Runway slider: flick momentum, drag suppression, grab affordance, accent lighting and progress checks passed.');
