import { ImageSizeComparison, type ImageSizes } from "@/pages/Admin/ImageSizeComparison";
import { SmartImage } from "@/components/ui/Primitives";
import { useLang } from "@/i18n/LanguageContext";
import { useStore } from "@/context/StoreContext";
import { ImageError, uploadImageToD1 } from "@/lib/image";
import { uploadFailureMessage, uploadProductImages } from "@/lib/productImageUpload";
import { appendProductImages, MAX_PRODUCT_IMAGES, productImages, promoteProductImage, removeProductImage, setPrimaryImage } from "@/lib/productImages";
import { useEffect, useRef, useState } from "react";

/** First image is the product/card photo; the remaining images form its gallery. */
export function ProductImagesEditor({ images, onChange, uploading, setUploading, excludeId }: {
  images: string[];
  onChange: (images: string[]) => void;
  uploading: boolean;
  setUploading: (uploading: boolean) => void;
  /** The edited product, excluded from the clone-source list. */
  excludeId?: string;
}) {
  const { lang, l } = useLang();
  const { products } = useStore();
  const ar = lang === "ar";
  const [mainUrl, setMainUrl] = useState("");
  const [extraUrls, setExtraUrls] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [cloneFrom, setCloneFrom] = useState("");
  const [sizesByUrl, setSizesByUrl] = useState<Record<string, ImageSizes>>({});
  const current = useRef(images);
  const alive = useRef(true);
  current.current = images;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const commit = (next: string[]) => {
    current.current = next;
    setSizesByUrl((previous) => Object.fromEntries(Object.entries(previous).filter(([url]) => next.includes(url))));
    onChange(next);
  };

  const addLinks = (main: boolean) => {
    const values = (main ? [mainUrl.trim()] : extraUrls.split(/\n/).map((v) => v.trim())).filter(Boolean);
    if (!values.length) return;
    if (values.some((value) => value.length > 2048)) { setError(ar ? "رابط الصورة طويل جداً." : "An image URL is too long."); return; }
    const next = main ? setPrimaryImage(current.current, values[0]) : [...current.current, ...values];
    if (next.length > MAX_PRODUCT_IMAGES) { setError(ar ? "الحد الأقصى 20 صورة للمنتج." : "Maximum 20 images per product."); return; }
    commit(next); setError(""); setNotice("");
    if (main) setMainUrl(""); else setExtraUrls("");
  };

  const upload = async (files: File[], main: boolean) => {
    if (!files.length) return;
    setError(""); setNotice("");
    setUploading(true);
    try {
      // Every picked file is attempted on its own: two files that happen to
      // share a name both land, and one failure never drops the rest.
      const outcome = await uploadProductImages(files, {
        main,
        capacity: Math.max(0, MAX_PRODUCT_IMAGES - current.current.length),
        upload: (file) => uploadImageToD1(file, { product: true }),
        onUploaded: (result, index) => {
          if (!alive.current) return;
          commit(main && index === 0 ? setPrimaryImage(current.current, result.url) : [...current.current, result.url]);
          setSizesByUrl((previous) => ({ ...previous, [result.url]: { originalBytes: result.originalBytes, uploadedBytes: result.uploadedBytes } }));
        },
      });
      if (!alive.current) return;
      if (outcome.failed) setError(uploadFailureMessage(outcome.error, outcome.failed, ar));
      if (outcome.skipped) setNotice(ar
        ? `أُضيفت ${outcome.added} ${outcome.added === 1 ? "صورة" : "صور"}، و${outcome.skipped === 1 ? "صورة واحدة تجاوزت" : `${outcome.skipped} صور تجاوزت`} الحد الأقصى 20 صورة للمنتج.`
        : `${outcome.added} image(s) added; ${outcome.skipped} skipped — the maximum is 20 images per product.`);
    } catch (err) {
      if (alive.current) setError(err instanceof ImageError && err.code === "input-size"
        ? (ar ? "حجم الصورة الأصلية يتجاوز 15 ميجابايت." : "The original image exceeds 15 MB.")
        : err instanceof ImageError && err.code === "size"
        ? (ar ? "الصورة أكبر من 1 ميجابايت بعد الضغط." : "Image exceeds 1 MB after compression.")
        : (ar ? "تعذر رفع إحدى الصور. الصور التي رُفعت بنجاح محفوظة في القائمة." : "An image could not be uploaded. Successfully uploaded images remain in the list."));
    } finally { if (alive.current) setUploading(false); }
  };

  const cloneSource = products.find((product) => product.id === cloneFrom && product.id !== excludeId);
  const cloneImages = () => {
    if (!cloneSource) return;
    const sourceImages = productImages(cloneSource);
    if (!sourceImages.length) { setNotice(ar ? `«${l(cloneSource.name)}» ليس له صور.` : `“${l(cloneSource.name)}” has no images.`); return; }
    const { images: next, added } = appendProductImages(current.current, sourceImages);
    if (!added) {
      setNotice(current.current.length >= MAX_PRODUCT_IMAGES
        ? (ar ? "الحد الأقصى 20 صورة للمنتج." : "The maximum is 20 images per product.")
        : (ar ? "صور هذا المنتج موجودة بالفعل في القائمة." : "This product's images are already in the list."));
      return;
    }
    commit(next);
    const skipped = sourceImages.length - added;
    setNotice(ar
      ? `تم استنساخ ${added} ${added === 1 ? "صورة" : "صور"} من «${l(cloneSource.name)}»${skipped ? "، والباقي موجود بالفعل أو تجاوز الحد الأقصى 20 صورة" : ""}. احفظ المنتج لتثبيت الصور.`
      : `${added} image(s) cloned from “${l(cloneSource.name)}”${skipped ? "; the rest were already present or exceeded the 20-image cap" : ""}. Save the product to keep them.`);
    setCloneFrom("");
  };

  return (
    <div className="product-images-editor sm:col-span-2 rounded-2xl border border-ink/10 bg-surface/45 p-4">
      <h3 className="text-sm font-bold">{ar ? "صور المنتج" : "Product images"}</h3>
      <p className="mt-1 text-xs leading-relaxed text-mist">{ar ? "الصورة الأساسية تظهر على الكارت وفي المتجر والتفاصيل. الصور الإضافية تظهر في صفحة التفاصيل. يمكنك إضافة حتى 20 صورة." : "The main image appears on the card, in the shop and on the product page. Extra images appear in the gallery. Up to 20 images."}</p>
      <p className="mt-1 text-xs text-mist">{ar ? "إزالة صورة محفوظة تزيل أيضًا كميات العرض المسجلة لها، دون تغيير مخزون المنتج." : "Removing a saved image also removes its display quantities, without changing product stock."}</p>
      <p className="product-images-editor__tip">{ar ? "نحتفظ بالصورة المرفوعة إذا كانت في حدود 1 ميجابايت، ونجهز نسخًا أخف للعرض مع الحفاظ على الخلفية الشفافة. الصور الأكبر تُضغط قبل الحفظ. الصور المضافة بروابط خارجية لا تُضغط." : "Uploads up to 1 MB are kept intact and lighter display copies preserve transparency. Larger photos are compressed before storage; external links are not compressed."}</p>
      <p className="mt-2 text-[11px] text-mist">{ar ? "يظهر حجم كل صورة قبل الضغط وبعده لهذه الرفعة فقط." : "Before and after sizes are shown for images uploaded in this session."}</p>
      <fieldset disabled={uploading} className="mt-4 space-y-4 disabled:opacity-60">
        <div>
          <label className="block text-xs font-bold" htmlFor="product-main-upload">{ar ? "صورة المنتج الأساسية" : "Main product image"}</label>
          <input id="product-main-upload" className="product-images-editor__file mt-2 block w-full text-xs" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(e) => { const files = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void upload(files, true); }} />
          <p className="mt-1 text-[11px] text-mist">{ar ? "يمكنك اختيار أكثر من صورة: الأولى تصبح الأساسية والباقي يُضاف كصور إضافية." : "Pick several images: the first becomes primary, the rest join the gallery."}</p>
          <div className="mt-2 flex gap-2"><input value={mainUrl} onChange={(e) => setMainUrl(e.target.value)} className="field min-w-0 flex-1" dir="ltr" placeholder={ar ? "أو رابط الصورة الأساسية" : "Or paste the main image URL"} aria-label={ar ? "رابط الصورة الأساسية" : "Main image URL"} /><button type="button" onClick={() => addLinks(true)} className="rounded-lg border border-ink/20 px-3 text-xs font-bold">{ar ? "إضافة" : "Add"}</button></div>
        </div>
        <div>
          <label className="block text-xs font-bold" htmlFor="product-extra-upload">{ar ? "صور إضافية" : "Additional images"}</label>
          <input id="product-extra-upload" className="product-images-editor__file mt-2 block w-full text-xs" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(e) => { const files = Array.from(e.currentTarget.files ?? []); e.currentTarget.value = ""; void upload(files, false); }} />
          <div className="mt-2 flex items-start gap-2"><textarea value={extraUrls} onChange={(e) => setExtraUrls(e.target.value)} rows={2} className="field min-w-0 flex-1" dir="ltr" placeholder={ar ? "أو روابط إضافية، كل رابط في سطر" : "Or additional image URLs, one per line"} aria-label={ar ? "روابط الصور الإضافية" : "Additional image URLs"} /><button type="button" onClick={() => addLinks(false)} className="rounded-lg border border-ink/20 px-3 py-2 text-xs font-bold">{ar ? "إضافة" : "Add"}</button></div>
        </div>
        <div className="rounded-xl border border-ink/10 bg-bone/60 p-3">
          <label className="block text-xs font-bold" htmlFor="clone-images-source">{ar ? "استنساخ كل الصور من منتج آخر" : "Clone all images from another product"}</label>
          <p className="mt-1 text-[11px] leading-relaxed text-mist">{ar ? "اختر المنتج الذي تريد استنساخ صوره، وستُضاف كل صورته إلى هذا المنتج — دون استبدال أو حذف، والصور الموجودة مسبقًا لا تتكرر، والحد الأقصى 20 صورة." : "Pick the product whose images should be cloned; they are appended to this product — never replaced or deleted, existing links are not duplicated, and the maximum is 20 images."}</p>
          <div className="mt-2 flex gap-2">
            <select id="clone-images-source" className="field min-w-0 flex-1" value={cloneFrom} disabled={uploading} onChange={(e) => { setCloneFrom(e.target.value); setNotice(""); }}>
              <option value="">{ar ? "اختر المنتج المصدر" : "Choose the source product"}</option>
              {products.filter((product) => product.id !== excludeId).map((product) => <option key={product.id} value={product.id}>{l(product.name)}</option>)}
            </select>
            <button type="button" onClick={cloneImages} disabled={uploading || !cloneFrom} className="shrink-0 rounded-lg bg-ink px-3 py-2 text-xs font-bold text-bone disabled:opacity-40">{ar ? "استنساخ الصور" : "Clone images"}</button>
          </div>
        </div>
        {images.length > 0 && <div className="space-y-2">{images.map((src, index) => <div key={`${src}-${index}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-ink/10 bg-bone/60 p-2">
          <SmartImage src={src} alt={ar ? `صورة المنتج ${index + 1}` : `Product image ${index + 1}`} className="studio-image-thumb h-16 w-16 shrink-0 rounded-lg" />
          <div className="min-w-40 flex-1"><p className="text-xs font-bold">{index === 0 ? (ar ? "الصورة الأساسية" : "Main image") : (ar ? `صورة إضافية ${index}` : `Extra image ${index}`)}</p><p className="mt-1 truncate text-[10px] text-mist" dir="ltr">{src}</p>
            {sizesByUrl[src] && <ImageSizeComparison sizes={sizesByUrl[src]} lang={lang} />}
          </div>
          <div className="flex items-center gap-3 sm:ms-auto">
            {index > 0 && <button type="button" onClick={() => commit(promoteProductImage(current.current, index))} className="rounded-lg px-2 py-1.5 text-xs font-bold underline" aria-label={ar ? `جعل الصورة ${index + 1} أساسية` : `Make image ${index + 1} primary`}>{ar ? "أساسية" : "Set main"}</button>}
            <button type="button" onClick={() => commit(removeProductImage(current.current, index))} className="rounded-lg px-2 py-1.5 text-xs font-bold text-rose-700 underline" aria-label={ar ? `حذف الصورة ${index + 1}` : `Remove image ${index + 1}`}>{ar ? "حذف" : "Remove"}</button>
          </div>
        </div>)}</div>}
      </fieldset>
      {uploading && <p role="status" className="mt-3 text-xs text-mist">{ar ? "جاري ضغط الصور ورفعها…" : "Optimising and uploading images…"}</p>}
      {notice && <p role="status" className="mt-3 text-xs font-bold text-ink">{notice}</p>}
      {error && <p role="alert" className="mt-3 text-xs text-rose-700">{error}</p>}
    </div>
  );
}
