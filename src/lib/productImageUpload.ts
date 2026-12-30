/** What a single prepared upload resolves to (see uploadImageToD1). */
export type UploadedImage = { id: string; url: string; originalBytes: number; uploadedBytes: number };

export type UploadOutcome = {
  /** Images placed into the product list, in upload order. */
  added: number;
  /** Images ignored because the product reached its image cap. */
  skipped: number;
  /** Images that failed to upload; the rest still succeed. */
  failed: number;
  /** First failure reason, for the studio's error message. */
  error?: string;
};

/**
 * Upload a batch of picked files one by one, placing each into the product list
 * as soon as it lands. A failing file never aborts the rest of the batch: the
 * studio reports how many failed and keeps every successful upload. Files past
 * the product's remaining capacity are skipped rather than blocking the batch.
 * The first file of a "main" pick replaces the primary image even when the list
 * is full; the rest append like extra images.
 */
export async function uploadProductImages(files: File[], opts: {
  main: boolean;
  capacity: number;
  upload: (file: File) => Promise<UploadedImage>;
  onUploaded: (image: UploadedImage, index: number) => void;
}): Promise<UploadOutcome> {
  const outcome: UploadOutcome = { added: 0, skipped: 0, failed: 0 };
  let appended = 0;
  for (let index = 0; index < files.length; index++) {
    const isPrimarySlot = opts.main && index === 0 && outcome.added === 0;
    if (!isPrimarySlot && appended >= opts.capacity) {
      outcome.skipped += files.length - index;
      break;
    }
    try {
      const image = await opts.upload(files[index]);
      opts.onUploaded(image, index);
      outcome.added += 1;
      if (!isPrimarySlot) appended += 1;
    } catch (err) {
      outcome.failed += 1;
      if (!outcome.error && err instanceof Error) outcome.error = (err as Error & { code?: string }).code || err.message;
    }
  }
  return outcome;
}

/** User-facing reason for a failed batch, shared by the studio editors. */
export function uploadFailureMessage(error: string | undefined, failed: number, ar: boolean): string {
  if (error === "input-size") return ar
    ? `تعذر رفع ${failed === 1 ? "صورة" : `${failed} صور`}: حجم الصورة الأصلية يتجاوز 15 ميجابايت. الصور التي رُفعت بنجاح محفوظة في القائمة.`
    : `${failed === 1 ? "One image" : `${failed} images`} could not be uploaded: the original exceeds 15 MB. Successfully uploaded images remain in the list.`;
  if (error === "size") return ar
    ? `تعذر رفع ${failed === 1 ? "صورة" : `${failed} صور`}: أكبر من 1 ميجابايت بعد الضغط. الصور التي رُفعت بنجاح محفوظة في القائمة.`
    : `${failed === 1 ? "One image" : `${failed} images`} exceed 1 MB after compression. Successfully uploaded images remain in the list.`;
  return ar
    ? `تعذر رفع ${failed === 1 ? "صورة" : `${failed} صور`}. الصور التي رُفعت بنجاح محفوظة في القائمة.`
    : `${failed === 1 ? "An image" : `${failed} images`} could not be uploaded. Successfully uploaded images remain in the list.`;
}
