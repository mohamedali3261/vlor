import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The second requested-scents batch: six perfumes the owner asked for, bilingual
// profiles, real prices (150/180) and starter stock — reachable on live stores
// through the bootstrap requested_scents_v3 backfill, which also normalises
// the owner-requested genders (madawi -> unisex, hugo-black -> men).
const products = JSON.parse(readFileSync('worker/newProducts.json', 'utf8'));
const expected = {
  'black-afgano': { en: 'Black Afgano', ar: 'بلاك أفغانو', gender: 'men', category: 'oriental' },
  'lacoste-white': { en: 'Lacoste White', ar: 'لاكوست وايت', gender: 'men', category: 'fresh' },
  'bleu-chanel': { en: 'Bleu Chanel', ar: 'بلو شانل', gender: 'men', category: 'woody' },
  'yara-candy': { en: 'Yara Candy', ar: 'يارا كاندي', gender: 'women', category: 'floral' },
  'pink-sugar': { en: 'Pink Sugar', ar: 'بينك شوجر', gender: 'women', category: 'floral' },
  'hugo-black': { en: 'Hugo Black', ar: 'هوجو بلاك', gender: 'men', category: 'woody' },
};
assert.equal(products.length, 14, 'eight earlier requested scents plus the new six');
for (const [id, want] of Object.entries(expected)) {
  const p = products.find((x) => x.id === id);
  assert.ok(p, `${id} exists`);
  assert.equal(p.slug, id);
  assert.deepEqual([p.name.en, p.name.ar], [want.en, want.ar]);
  assert.equal(p.gender, want.gender);
  assert.equal(p.category, want.category);
  assert.deepEqual(p.sizes, [{ ml: 30, price: 150 }, { ml: 50, 'price': 180 }]);
  assert.equal(p.price, 150);
  assert.equal(p.isNew, true);
  assert.equal(p.showOnHome, true);
  assert.equal(p.showOnShop, true);
  assert.deepEqual(p.images, []);
  assert.ok(p.notes.top.length && p.notes.heart.length && p.notes.base.length, `${id} has a note pyramid`);
  assert.ok(p.description.ar && p.description.en, `${id} is bilingual`);
  assert.ok(p.description.ar.includes('طابع'), `${id} description follows the profile wording`);
}

// The bootstrap backfill runs this batch on stores where migration 0015 already
// applied: marker bumped to v2 and the new scents get starter stock (5 per size).
const bootstrap = readFileSync('worker/bootstrap.ts', 'utf8');
assert.ok(bootstrap.includes("key='requested_scents_v3'"), 'backfill marker is v3');
assert.ok(!bootstrap.includes("requested_scents_v1"), 'the v1 marker must not gate the new batch');
assert.match(bootstrap, /const starterStock = REQUESTED_SCENTS_V2\.map/, 'the new batch ships with starter stock');
assert.match(bootstrap, /const REQUESTED_GENDER_FIXES/, 'the backfill carries the owner-requested gender fixes');
assert.match(bootstrap, /madawi/, 'madawi gender is corrected on live stores');
assert.match(bootstrap, /json_extract\(data, '\$\.gender'\) IS NOT \?/, 'gender fixes only run when the stored gender differs');
for (const gender of ['men', 'unisex']) assert.ok(bootstrap.includes(`"${gender}"`), `bootstrap knows gender ${gender}`);
assert.match(bootstrap, /UPDATE inventory SET quantity = 5 WHERE quantity = 0/, 'starter stock only fills empty rows');
for (const id of Object.keys(expected)) assert.ok(bootstrap.includes(`"${id}"`), `bootstrap knows ${id}`);
const migration = readFileSync('migrations/0015_requested_scents.sql', 'utf8');
for (const id of Object.keys(expected)) assert.ok(migration.includes(`"${id}"`), 'migration 0015 carries the new batch');
assert.match(migration, /requested_scents_v3/, 'migration notes the bootstrap marker for the second batch');

console.log('Six requested perfumes ship bilingual with real prices, starter stock and a v2 live backfill.');
