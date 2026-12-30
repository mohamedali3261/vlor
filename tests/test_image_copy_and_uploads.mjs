import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const lib = await build({ entryPoints: ['src/lib/productImageUpload.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { uploadProductImages, uploadFailureMessage } = await import(`data:text/javascript;base64,${Buffer.from(lib.outputFiles[0].contents).toString('base64')}`);

const helpers = await build({ entryPoints: ['src/lib/productImages.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { appendProductImages, MAX_PRODUCT_IMAGES } = await import(`data:text/javascript;base64,${Buffer.from(helpers.outputFiles[0].contents).toString('base64')}`);

// ---- appendProductImages: copy Khamrah's images onto other products --------
const khamrah = ['/api/images/a', '/api/images/b', '/api/images/c'];
const first = appendProductImages(['/api/images/x'], khamrah);
assert.deepEqual(first.images, ['/api/images/x', '/api/images/a', '/api/images/b', '/api/images/c']);
assert.equal(first.added, 3, 'all source images appended');
const rerun = appendProductImages(first.images, khamrah);
assert.equal(rerun.added, 0, 're-running never duplicates links');
assert.deepEqual(rerun.images, first.images);
const capped = appendProductImages(Array.from({ length: 20 }, (_, i) => `/api/images/p${i}`), khamrah);
assert.equal(capped.added, 0, 'a full product receives nothing');
assert.equal(capped.images.length, MAX_PRODUCT_IMAGES);
const partial = appendProductImages(Array.from({ length: 19 }, (_, i) => `/api/images/p${i}`), khamrah);
assert.equal(partial.added, 1, 'a nearly-full product takes images up to the cap');
assert.equal(partial.images.length, 20);
const blanks = appendProductImages([], ['', '  ', '/api/images/a', '/api/images/a']);
assert.deepEqual(blanks.images, ['/api/images/a'], 'blank and duplicate source links ignored');
assert.equal(blanks.added, 1);

// ---- uploadProductImages: same-name files both land, failures never abort ---
const file = (name) => new File([new Uint8Array(16)], name, { type: 'image/jpeg' });
const twoSameName = [file('IMG_2519.jpeg'), file('IMG_2519.jpeg')];
let counter = 0;
const placed = [];
const outcome = await uploadProductImages(twoSameName, {
  main: false,
  capacity: 20,
  upload: async (f) => ({ id: `k-${++counter}`, url: `/api/images/k-${counter}`, originalBytes: f.size, uploadedBytes: f.size }),
  onUploaded: (image) => placed.push(image.url),
});
assert.equal(outcome.added, 2, 'two files with the same name are both added');
assert.equal(outcome.failed, 0);
assert.equal(new Set(placed).size, 2, 'each upload gets its own stored image');

// A failure in the middle no longer drops the remaining files.
const calls = [];
const mixed = await uploadProductImages([file('a.jpg'), file('bad.jpg'), file('c.jpg')], {
  main: false,
  capacity: 20,
  upload: async (f) => { calls.push(f.name); if (f.name === 'bad.jpg') throw Object.assign(new Error('upload_failed'), { code: 'size' }); return { id: f.name, url: `/api/images/${f.name}`, originalBytes: f.size, uploadedBytes: f.size }; },
  onUploaded: () => {},
});
assert.deepEqual(calls, ['a.jpg', 'bad.jpg', 'c.jpg'], 'every file is attempted');
assert.equal(mixed.added, 2);
assert.equal(mixed.failed, 1);
assert.equal(mixed.error, 'size');
assert.match(uploadFailureMessage('size', 1, true), /1 ميجابايت/);
assert.match(uploadFailureMessage(undefined, 2, true), /صور/);

// Capacity: extra files past the cap are skipped, not fatal; main slot always fits.
const full = await uploadProductImages([file('1.jpg'), file('2.jpg'), file('3.jpg')], {
  main: false, capacity: 2,
  upload: async (f) => ({ id: f.name, url: `/api/images/${f.name}`, originalBytes: f.size, uploadedBytes: f.size }),
  onUploaded: () => {},
});
assert.deepEqual({ added: full.added, skipped: full.skipped, failed: full.failed }, { added: 2, skipped: 1, failed: 0 });
const mainFull = await uploadProductImages([file('new-main.jpg')], {
  main: true, capacity: 0,
  upload: async (f) => ({ id: f.name, url: `/api/images/${f.name}`, originalBytes: f.size, uploadedBytes: f.size }),
  onUploaded: () => {},
});
assert.equal(mainFull.added, 1, 'a main pick replaces the primary slot even on a full product');

// ---- Wiring ----------------------------------------------------------------
const editor = readFileSync('src/pages/Admin/ProductImagesEditor.tsx', 'utf8');
assert.match(editor, /uploadProductImages/, 'the editor drives uploads through the shared helper');
assert.doesNotMatch(editor, /files\.slice\(0, 1\)/, 'the main picker no longer drops extra files');
assert.match(editor, /id="product-main-upload"[^>]*multiple/, 'the main image picker accepts several files');
assert.match(editor, /uploadFailureMessage/, 'batch failures are reported per count');
// One-click clone: a button in the editor appends another product's images to
// the product being edited, via the shared append helper.
assert.match(editor, /استنساخ كل الصور من منتج آخر/, 'the editor offers the clone-images button');
assert.match(editor, /استنساخ الصور/, 'the clone button is labelled');
assert.match(editor, /const \{ images: next, added \} = appendProductImages\(current\.current, sourceImages\)/, 'cloning appends through the shared helper');
assert.match(editor, /excludeId/, 'the edited product cannot clone from itself');
const form = readFileSync('src/pages/Admin/ProductForm.tsx', 'utf8');
assert.match(form, /excludeId=\{initial\?\.id\}/, 'the form passes the edited product id');
const panel = readFileSync('src/pages/Admin/CopyProductImages.tsx', 'utf8');
assert.match(panel, /appendProductImages/, 'the copy panel uses the shared append helper');
assert.match(panel, /countDirtyDrafts/, 'the copy panel refuses to run over dirty drafts');
const adminPage = readFileSync('src/pages/Admin/AdminPage.tsx', 'utf8');
assert.match(adminPage, /<CopyProductImages products=\{products\} reloadProducts=\{reloadProducts\} saveProduct=\{saveProduct\}/, 'the copy panel is wired into the studio products tab');
const libFile = readFileSync('src/lib/productImages.ts', 'utf8');
assert.match(libFile, /export function appendProductImages/, 'the append helper lives with the other image helpers');

console.log('Same-name uploads both land, failures never abort, and image copy to selected products works.');
