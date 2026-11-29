import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');

// 1. Every product-card list honours the studio "product card images" scale —
//    shop list, related scents, wishlist and the homepage cards share one control.
for (const file of ['src/pages/Shop/ProductGrid.tsx', 'src/pages/Product/RelatedScents.tsx', 'src/pages/Wishlist/WishlistPage.tsx', 'src/pages/Home/HomePage.tsx']) {
  assert.ok(read(file).includes('--shop-grid-product-image-scale'), `${file} must scope the shared card image scale`);
}

// 2. On phones the studio scale is what you see: activation and focus keep the tilt but never add their own shrink.
const css = read('src/styles/product-card.css');
const phoneBlock = css.match(/@media \(max-width: 639px\) \{[\s\S]*?\n\}/);
assert.ok(phoneBlock, 'phone media block exists');
assert.doesNotMatch(phoneBlock[0], /\.pc-user-image[^}]*scale:\s*0\.85/, 'phone states must not shrink card images beyond the studio scale');
assert.match(phoneBlock[0], /\.pc-card\.pc-scroll-active\s+\.pc-user-image\s*\{\s*rotate:\s*var\(--pc-photo-tilt\)/, 'phones keep the activation tilt');
assert.match(phoneBlock[0], /\.pc-card:focus-within\s+\.pc-user-image\s*\{\s*rotate:\s*var\(--pc-photo-tilt\)/, 'phones keep the focus tilt');

// 3. Desktop hover keeps its designed tilt + shrink, with the studio scale multiplying on top.
assert.match(css, /@media \(hover: hover\)\s*\{\s*\.pc-card:hover \.pc-user-image \{ rotate: var\(--pc-photo-tilt\); scale: 0\.85; \}\s*\}/);

// 4. The studio-controlled scale itself is untouched.
assert.match(read('src/components/product/ProductPhoto.tsx'), /transform:\s*"scale\(var\(--product-image-scale, 1\)\)"/);

console.log('Studio card-image scale reaches every card list and reads true on phones.');
