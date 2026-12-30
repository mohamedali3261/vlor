import { useLang } from "@/i18n/LanguageContext";
import { productImages, appendProductImages } from "@/lib/productImages";
import { countDirtyDrafts } from "@/lib/studioDrafts";
import { useState } from "react";
import type { Product } from "@/types";

type Props = { products: Product[]; reloadProducts: () => Promise<void>; saveProduct: (product: Product) => Promise<void>; disabled?: boolean };

/** Add one product's images to a selection of products without replacing anything. */
export function CopyProductImages({ products, reloadProducts, saveProduct, disabled = false }: Props) {
  const { lang, l } = useLang();
  const ar = lang === "ar";
  const [sourceId, setSourceId] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const source = products.find((product) => product.id === sourceId);
  const sourceImages = source ? productImages(source) : [];
  const targets = products.filter((product) => product.id !== sourceId);
  const toggle = (id: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const copy = async () => {
    if (busy || disabled || !source || sourceImages.length === 0 || selected.size === 0) return;
    if (countDirtyDrafts()) { setMessage(ar ? "احفظ تعديلاتك المفتوحة أولًا ثم حاول مجددًا." : "Save your open edits first, then try again."); return; }
    const question = ar
      ? `إضافة ${sourceImages.length} ${sourceImages.length === 1 ? "صورة" : "صور"} من «${l(source.name)}» إلى ${selected.size} ${selected.size === 1 ? "منتج" : "منتجات"}؟ الصور تُضاف إلى صورهم الحالية دون استبدال أو حذف، والصور الموجودة مسبقًا لن تتكرر، والحد الأقصى 20 صورة للمنتج. الأسعار والمخزون لا تتغير.`
      : `Add ${sourceImages.length} image(s) from “${l(source.name)}” to ${selected.size} product(s)? Images are appended, never replaced or deleted; links a product already has are not duplicated; the maximum is 20 images per product. Prices and stock are unchanged.`;
    if (!window.confirm(question)) return;
    setBusy(true); setMessage("");
    let copied = 0, untouched = 0, failed = 0;
    for (const id of selected) {
      const target = products.find((product) => product.id === id);
      if (!target) { failed += 1; continue; }
      const { images: next, added } = appendProductImages(target.images ?? [], sourceImages);
      if (!added) { untouched += 1; continue; }
      try {
        await saveProduct({ ...target, images: next });
        copied += 1;
      } catch { failed += 1; }
    }
    try { await reloadProducts(); } catch { /* The list refreshes on the next visit. */ }
    const parts = [
      copied ? (ar ? `أُضيفت الصور إلى ${copied} ${copied === 1 ? "منتج" : "منتجات"}.` : `Images added to ${copied} product(s).`) : "",
      untouched ? (ar ? `${untouched} ${untouched === 1 ? "منتج لديه الصور بالفعل" : "منتجات لديها الصور بالفعل"} أو وصلت الحد الأقصى.` : `${untouched} product(s) already had them or are full.`) : "",
      failed ? (ar ? `تعذر حفظ ${failed} ${failed === 1 ? "منتج" : "منتجات"}؛ حدّث الصفحة وحاول مجددًا.` : `${failed} product(s) could not be saved; refresh and retry.`) : "",
    ].filter(Boolean);
    setMessage(parts.length ? parts.join(" ") : (ar ? "لم يوجد ما يُضاف." : "Nothing to add."));
    setBusy(false);
  };
  return (
    <section className="mb-5 rounded-2xl border border-ink/10 bg-surface/70 p-4" aria-labelledby="copy-images-title">
      <h3 id="copy-images-title" className="text-sm font-bold">{ar ? "نسخ صور منتج إلى منتجات مختارة" : "Copy a product's images to selected products"}</h3>
      <p className="mt-1 text-xs leading-relaxed text-mist">{ar ? "اختر المنتج مصدر الصور، ثم حدّد المنتجات التي ستُضاف إليها صوره — مثل نسخ صور «خمرة» إلى العطور المضافة حديثًا. الصور تُضاف إلى الصور الموجودة دون استبدال، ولا تتكرر إذا كانت موجودة مسبقًا، والأسعار والمخزون لا تتغير. احفظ التبويب مفتوحًا حتى انتهاء التنفيذ." : "Pick the source product, then tick the products that should receive its images — e.g. copy Khamrah's photos to the newly added perfumes. Images are appended, never replaced; existing links are not duplicated; prices and stock are unchanged."}</p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="min-w-[180px] flex-1 text-xs font-bold">{ar ? "المنتج مصدر الصور" : "Source product"}
          <select className="field mt-1" value={sourceId} disabled={busy || disabled} onChange={(e) => { setSourceId(e.target.value); setMessage(""); }}>
            <option value="">{ar ? "اختر منتجًا" : "Choose a product"}</option>
            {products.map((product) => <option key={product.id} value={product.id}>{l(product.name)}</option>)}
          </select>
        </label>
        <div className="flex gap-2">
          <button type="button" disabled={busy || disabled || !source} onClick={() => setSelected(new Set(targets.map((product) => product.id)))} className="rounded-full border border-ink/15 px-4 py-3 text-xs font-bold disabled:opacity-40">{ar ? "تحديد الكل" : "Select all"}</button>
          <button type="button" disabled={busy || disabled || selected.size === 0} onClick={() => setSelected(new Set())} className="rounded-full border border-ink/15 px-4 py-3 text-xs font-bold disabled:opacity-40">{ar ? "إلغاء التحديد" : "Clear"}</button>
        </div>
      </div>
      {source && <p className="mt-2 text-xs text-mist">{sourceImages.length
        ? (ar ? `${sourceImages.length} ${sourceImages.length === 1 ? "صورة" : "صور"} ستُضاف إلى المنتجات المحددة.` : `${sourceImages.length} image(s) will be added to the selected products.`)
        : (ar ? "هذا المنتج ليس له صور." : "This product has no images.")}</p>}
      {source && sourceImages.length > 0 && (
        <fieldset disabled={busy} className="mt-3 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
          {targets.map((product) => (
            <label key={product.id} className="flex items-center gap-2 rounded-xl border border-ink/10 bg-bone/60 px-3 py-2 text-xs font-bold">
              <input type="checkbox" className="accent-ink" checked={selected.has(product.id)} onChange={() => toggle(product.id)} />
              <span className="truncate">{l(product.name)}</span>
            </label>
          ))}
        </fieldset>
      )}
      <button type="button" disabled={busy || disabled || !source || sourceImages.length === 0 || selected.size === 0} onClick={() => void copy()} className="mt-3 rounded-full bg-ink px-5 py-3 text-xs font-bold text-bone disabled:opacity-40">
        {busy ? (ar ? "جاري النسخ…" : "Copying…") : (ar ? `إضافة الصور إلى ${selected.size || ""} ${selected.size === 1 ? "منتج" : "المنتجات المحددة"}` : `Add images to ${selected.size || ""} selected product(s)`)}
      </button>
      {message && <p role="status" className="mt-3 text-xs font-bold text-ink">{message}</p>}
    </section>
  );
}
