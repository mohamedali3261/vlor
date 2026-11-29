import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const form = readFileSync('src/pages/Admin/ProductForm.tsx', 'utf8');
const css = readFileSync('src/styles/studio-product-form.css', 'utf8');
const images = readFileSync('src/pages/Admin/ProductImagesEditor.tsx', 'utf8');

// Size/stock rows collapse into a two-column grid on phones and stay one row on desktop.
assert.match(form, /grid grid-cols-2 gap-2 rounded-xl border border-ink\/10 bg-surface\/40 p-2 sm:grid-cols-\[auto_1fr_auto_auto\]/, 'size rows use a responsive grid');
assert.ok(form.includes('w-full text-center sm:w-20'), 'size inputs stretch on phones, fixed on desktop');
assert.ok(form.includes('المخزون" : "Qty"}</span>'), 'phones get a visible stock label');
assert.match(form, /text-\[9px\] font-bold uppercase tracking-widest text-mist sm:hidden/, 'the stock label is mobile-only');

// The save bar clears the iOS home indicator and the header drops its long hint on phones.
assert.ok(form.includes('studio-product-form__actions sticky bottom-0'), 'save bar carries the actions class');
assert.match(css, /@media \(max-width: 767px\)\s*\{\s*\.studio-product-form__actions \{ padding-bottom: max\(1rem, env\(safe-area-inset-bottom\)\); \}/, 'safe-area padding for the save bar');
assert.match(css, /\.studio-product-form__header p\.mt-1 \{ display: none; \}/, 'compact header on phones');

// Image rows wrap so the remove/make-primary actions stay tappable instead of squeezing.
assert.match(images, /flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-ink\/10 bg-bone\/60 p-2/, 'image rows wrap on narrow screens');
assert.match(images, /className="flex items-center gap-3 sm:ms-auto"/, 'image actions group to their own wrapped row');
assert.ok(images.includes('px-2 py-1.5 text-xs font-bold underline'), 'image actions have real tap targets');

// The existing structure survives: preview, images editor and guards stay in place.
assert.match(form, /<details className="studio-preview__details">/);
assert.match(form, /disabled=\{uploading \|\| inventoryLoading \|\| inventoryError\}/);

console.log('Studio product form: mobile sheet, stock grid, safe-area save bar and image row checks passed.');
