import type { Product } from "@/types";

/** The first gallery image is the primary image everywhere. Older cutout-only products still work. */
export function productImages(product: Pick<Product, "images" | "cutout">): string[] {
  const images = (product.images ?? []).filter((src) => typeof src === "string" && src.trim().length > 0);
  return images.length ? images : product.cutout ? [product.cutout] : [];
}

export function primaryProductImage(product: Pick<Product, "images" | "cutout">): string | undefined {
  return productImages(product)[0];
}

export function setPrimaryImage(images: string[], src: string): string[] {
  return [src, ...images.slice(1)];
}
export function removeProductImage(images: string[], index: number): string[] {
  return images.filter((_, i) => i !== index);
}
export function promoteProductImage(images: string[], index: number): string[] {
  if (index <= 0 || index >= images.length) return images;
  return [images[index], ...images.filter((_, i) => i !== index)];
}
export const MAX_PRODUCT_IMAGES = 20;

/** Append another product's images to this list: existing links are never
 * duplicated, blanks are ignored, and the product cap is respected. */
export function appendProductImages(target: string[], source: string[], cap: number = MAX_PRODUCT_IMAGES): { images: string[]; added: number } {
  const images = target.filter((src) => typeof src === "string" && src.trim().length > 0);
  let added = 0;
  for (const src of source) {
    if (images.length >= cap) break;
    if (typeof src !== "string" || !src.trim().length || images.includes(src)) continue;
    images.push(src);
    added += 1;
  }
  return { images, added };
}
