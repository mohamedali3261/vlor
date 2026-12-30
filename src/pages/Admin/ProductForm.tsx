import { Button } from "@/components/ui/Button";
import { Portal } from "@/components/ui/Primitives";
import { ProductPhoto } from "@/components/product/ProductPhoto";
import { ProductCard } from "@/components/product/ProductCard";
import { formatPrice } from "@/lib/format";
import { Select } from "@/components/ui/Select";
import { Check, Plus, Trash, X } from "@/components/ui/icons";
import { useBodyLock } from "@/hooks/useUi";
import { useLang } from "@/i18n/LanguageContext";
import { ProductImagesEditor } from "@/pages/Admin/ProductImagesEditor";
import { productImages } from "@/lib/productImages";
import type { Category, Gender, Localized, Mood, Product, SizeOption } from "@/types";
import { cn } from "@/utils/cn";
import { useEffect, useState, type FormEvent } from "react";
import "@/styles/studio-product-form.css";

const genders: Gender[] = ["women", "men", "unisex"];

const emptyDraft = {
  nameEn: "",
  nameAr: "",
  slug: "",
  taglineEn: "",
  taglineAr: "",
  descEn: "",
  descAr: "",
  storyEn: "",
  storyAr: "",
  price: 150,
  compareAt: 0,
  category: "woody" as Category,
  gender: "unisex" as Gender,
  moods: ["warm"] as Mood[],
  topEn: "",
  topAr: "",
  heartEn: "",
  heartAr: "",
  baseEn: "",
  baseAr: "",
  images: [] as string[],
  legacyCutout: "",
  accent: "#D4A035",
  showOnHome: true,
  showOnShop: true,
  featured: false,
  isNew: true,
  bestseller: false,
  longevity: "8–10h",
  sillageEn: "Soft presence",
  sillageAr: "حضور ناعم",
  rating: 0,
  reviews: 0,
  sizes: [{ ml: 30, price: 150 }, { ml: 50, price: 180 }] as SizeOption[],
  stocks: [0, 0] as number[],
};

type Draft = typeof emptyDraft;

function toDraft(product: Product): Draft {
  return {
    nameEn: product.name.en,
    nameAr: product.name.ar,
    slug: product.slug,
    taglineEn: product.tagline.en,
    taglineAr: product.tagline.ar,
    descEn: product.description.en,
    descAr: product.description.ar,
    storyEn: product.story.en,
    storyAr: product.story.ar,
    price: product.price,
    compareAt: product.compareAt ?? 0,
    category: product.category,
    gender: product.gender,
    moods: product.moods,
    topEn: product.notes.top.map((note) => note.en).join(", "),
    topAr: product.notes.top.map((note) => note.ar).join(", "),
    heartEn: product.notes.heart.map((note) => note.en).join(", "),
    heartAr: product.notes.heart.map((note) => note.ar).join(", "),
    baseEn: product.notes.base.map((note) => note.en).join(", "),
    baseAr: product.notes.base.map((note) => note.ar).join(", "),
    images: productImages(product),
    legacyCutout: product.images.length > 0 ? product.cutout ?? "" : "",
    accent: product.accent,
    showOnHome: product.showOnHome !== false,
    showOnShop: product.showOnShop !== false,
    featured: Boolean(product.featured),
    isNew: Boolean(product.isNew),
    bestseller: Boolean(product.bestseller),
    longevity: product.longevity,
    sillageEn: product.sillage.en,
    sillageAr: product.sillage.ar,
    rating: product.rating,
    reviews: product.reviews,
    sizes: product.sizes.length > 0 ? product.sizes : [{ ml: 50, price: product.price }],
    stocks: product.sizes.map(() => 0),
  };
}

function parseNotes(en: string, ar: string): Localized[] {
  const enNotes = en.split(/[,،]/).map((note) => note.trim()).filter(Boolean);
  const arNotes = ar.split(/[,،]/).map((note) => note.trim()).filter(Boolean);
  const length = Math.max(enNotes.length, arNotes.length);
  return Array.from({ length }).map((_, index) => ({
    en: enNotes[index] || arNotes[index] || "",
    ar: arNotes[index] || enNotes[index] || "",
  })).filter((note) => note.en);
}

function Field({ label, children, hint, full }: { label: string; children: React.ReactNode; hint?: string; full?: boolean }) {
  return (
    <label className={cn("block", full && "sm:col-span-2")}>
      <span className="mb-1.5 block text-[9px] font-bold uppercase tracking-[0.14em] text-mist">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[9px] text-mist/80">{hint}</span>}
    </label>
  );
}

export function ProductForm({
  open,
  initial,
  onClose,
  onSave,
}: {
  open: boolean;
  initial: Product | null;
  onClose: () => void;
  onSave: (product: Product, stocks: number[]) => void | Promise<void>;
}) {
  const { t, l, lang } = useLang();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [inventoryError, setInventoryError] = useState(false);
  const [inventoryAttempt, setInventoryAttempt] = useState(0);
  useBodyLock(open);

  useEffect(() => {
    if (!open) return;
    setDraft(initial ? toDraft(initial) : emptyDraft);
    setError("");
    setUploading(false);
  }, [open, initial]);

  // Do not submit zero stock if the existing quantities failed to load.
  useEffect(() => {
    if (!open || !initial) { setInventoryLoading(false); setInventoryError(false); return; }
    let cancelled = false;
    setInventoryLoading(true);
    setInventoryError(false);
    fetch('/api/admin/inventory').then(async (response) => {
      if (!response.ok) throw new Error('Inventory unavailable');
      return response.json() as Promise<{product_id: string; size: number; quantity: number}[]>;
    }).then((rows) => {
      if (cancelled) return;
      const map = new Map(rows.filter((row) => row.product_id === initial.id).map((row) => [row.size, row.quantity] as const));
      setDraft((prev) => ({ ...prev, stocks: prev.sizes.map((size) => map.get(size.ml) ?? 0) }));
    }).catch(() => { if (!cancelled) setInventoryError(true); })
      .finally(() => { if (!cancelled) setInventoryLoading(false); });
    return () => { cancelled = true; };
  }, [open, initial, inventoryAttempt]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const setSize = (index: number, key: keyof SizeOption, value: number) => {
    update(
      "sizes",
      draft.sizes.map((size, sizeIndex) => (sizeIndex === index ? { ...size, [key]: value } : size))
    );
  };
  const setStock = (index: number, value: number) => {
    const next=[...draft.stocks];
    while (next.length < draft.sizes.length) next.push(0);
    next[index]=Number.isFinite(value) ? Math.max(0, Math.min(1000000, Math.trunc(value))) : 0;
    update("stocks", next);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (uploading || inventoryLoading || inventoryError) return;
    if (!draft.nameEn.trim() || !draft.slug.trim()) {
      setError(lang === "ar" ? "الاسم الإنجليزي والرابط مطلوبان." : "English name and slug are required.");
      return;
    }
    const sizes = draft.sizes.filter((size) => size.ml > 0 && size.price > 0);
    if (sizes.length === 0) {
      setError(lang === "ar" ? "أضف حجماً وسعراً صحيحاً." : "Add at least one valid size and price.");
      return;
    }

    const notes = {
      top: parseNotes(draft.topEn, draft.topAr),
      heart: parseNotes(draft.heartEn, draft.heartAr),
      base: parseNotes(draft.baseEn, draft.baseAr),
    };

    const product: Product = {
      id: initial?.id ?? `${draft.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-")}-${Date.now().toString(36).slice(-4)}`,
      slug: draft.slug.trim().toLowerCase().replace(/\s+/g, "-"),
      name: { en: draft.nameEn.trim(), ar: draft.nameAr.trim() || draft.nameEn.trim() },
      tagline: { en: draft.taglineEn.trim(), ar: draft.taglineAr.trim() || draft.taglineEn.trim() },
      description: { en: draft.descEn.trim(), ar: draft.descAr.trim() || draft.descEn.trim() },
      story: { en: draft.storyEn.trim() || draft.descEn.trim(), ar: draft.storyAr.trim() || draft.descAr.trim() || draft.descEn.trim() },
      price: Number(draft.price) || sizes[0].price,
      compareAt: draft.compareAt > 0 ? Number(draft.compareAt) : undefined,
      sizes,
      category: draft.category,
      gender: draft.gender,
      moods: draft.moods.length > 0 ? draft.moods : ["warm"],
      notes,
      images: draft.images,
      cutout: draft.images.length ? draft.legacyCutout || undefined : undefined,
      accent: draft.accent,
      showOnHome: draft.showOnHome,
      showOnShop: draft.showOnShop,
      featured: draft.featured,
      isNew: draft.isNew,
      bestseller: draft.bestseller,
      rating: Number(draft.rating) || 0,
      reviews: Number(draft.reviews) || 0,
      longevity: draft.longevity,
      sillage: { en: draft.sillageEn || "Soft", ar: draft.sillageAr || "ناعم" },
      createdAt: initial?.createdAt ?? new Date().toISOString().slice(0, 10),
    };
    await onSave(product, draft.stocks);
  };

  if (!open) return null;

  const preview: Product = {
    ...(initial ?? ({} as Product)),
    id: "preview",
    slug: draft.slug,
    name: { en: draft.nameEn || "New scent", ar: draft.nameAr || draft.nameEn || "عطر جديد" },
    tagline: { en: draft.taglineEn || "Signature scent", ar: draft.taglineAr || "عطر مميز" },
    description: { en: draft.descEn, ar: draft.descAr },
    story: { en: draft.storyEn, ar: draft.storyAr },
    price: Number(draft.price) || 0,
    compareAt: draft.compareAt > 0 ? draft.compareAt : undefined,
    sizes: draft.sizes,
    category: draft.category,
    gender: draft.gender,
    moods: draft.moods,
    notes: { top: [], heart: [], base: [] },
    images: draft.images,
    cutout: draft.images.length ? draft.legacyCutout || undefined : undefined,
    accent: draft.accent,
    showOnHome: draft.showOnHome,
    showOnShop: draft.showOnShop,
    featured: draft.featured,
    isNew: draft.isNew,
    bestseller: draft.bestseller,
    rating: draft.rating,
    reviews: draft.reviews,
    longevity: draft.longevity,
    sillage: { en: draft.sillageEn, ar: draft.sillageAr },
    createdAt: "2026-01-01",
  };

  return (
    <Portal>
    <div className="fixed inset-0 z-[115]" role="dialog" aria-modal="true" aria-labelledby="studio-product-title">
      <div onClick={onClose} className="anim-fade absolute inset-0 bg-ink/55 backdrop-blur-sm" />
      <div className="studio-product-form absolute inset-y-0 end-0 flex w-full max-w-2xl flex-col bg-bone shadow-2xl">
        <div className="studio-product-form__header flex items-center justify-between border-b border-ink/10 px-5 py-4">
          <div>
            <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-mist">{t("admin.tab.products")}</p>
            <h2 id="studio-product-title" className="font-display text-2xl">{initial ? t("admin.edit") : t("admin.newProduct")}</h2>
            <p className="mt-1 text-xs text-mist">{lang === "ar" ? "أضف البيانات والصور وشاهد الكارت مباشرة قبل الحفظ." : "Add details and images, then preview your card before saving."}</p>
          </div>
          <button onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full border border-ink/15 transition hover:bg-ink hover:text-bone" aria-label={t("nav.close")}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={submit} className="flex-1 overflow-y-auto px-5 py-5">
          {/* The preview reflects the same primary photo and card styling as the storefront. */}
          <section className="studio-preview mb-6" aria-label={lang === "ar" ? "معاينة المنتج" : "Product preview"}>
            <div className="studio-preview__summary">
              <div className="studio-preview__photo studio-image-thumb">
                <ProductPhoto src={preview.images[0]} alt={l(preview.name)} className="h-full w-full object-contain" fallback={<span>{lang === "ar" ? "أضف صورة" : "Add photo"}</span>} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="studio-preview__eyebrow">{lang === "ar" ? "معاينة مباشرة" : "Live preview"}</p>
                <p className="truncate text-base font-bold">{l(preview.name)}</p>
                <p className="truncate text-xs text-mist">{l(preview.tagline)}</p>
                <p className="mt-2 text-sm font-bold">{formatPrice((preview.sizes.find((size) => size.ml === 50) ?? preview.sizes[0])?.price ?? preview.price, lang)}</p>
              </div>
            </div>
            <details className="studio-preview__details">
              <summary>{lang === "ar" ? "استعراض كارت المنتج" : "Preview product card"}</summary>
              <div className="studio-preview__card" inert aria-hidden="true"><ProductCard product={preview} /></div>
              <p className="text-center text-[11px] text-mist">{lang === "ar" ? "معاينة فقط؛ لا تضيف المنتج للسلة." : "Preview only; no items are added to the bag."}</p>
            </details>
          </section>

          <div className="studio-product-form__section-heading mb-3">
            <span>01</span><h3>{lang === "ar" ? "بيانات المنتج" : "Product details"}</h3>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={lang === "ar" ? "الاسم بالإنجليزية *" : "Name (English) *"}>
              <input value={draft.nameEn} onChange={(event) => update("nameEn", event.target.value)} className="field" dir="ltr" placeholder="Nuit Blanche" />
            </Field>
            <Field label={lang === "ar" ? "الاسم بالعربية" : "Name (Arabic)"}>
              <input value={draft.nameAr} onChange={(event) => update("nameAr", event.target.value)} className="field" dir="rtl" placeholder="نوي بلانش" />
            </Field>
            <Field label={lang === "ar" ? "رابط المنتج (بالإنجليزية) *" : "Slug / URL *"} full hint={lang === "ar" ? "عنوان صفحة المنتج: /#/product/your-slug" : "Stored at /#/product/your-slug"}>
              <input value={draft.slug} onChange={(event) => update("slug", event.target.value)} className="field" dir="ltr" placeholder="nuit-blanche" />
            </Field>
            <Field label={lang === "ar" ? "الوصف المختصر بالإنجليزية" : "Tagline (English)"}>
              <input value={draft.taglineEn} onChange={(event) => update("taglineEn", event.target.value)} className="field" dir="ltr" placeholder="Iris · Musk · Cedar" />
            </Field>
            <Field label={lang === "ar" ? "الوصف المختصر بالعربية" : "Tagline (Arabic)"}>
              <input value={draft.taglineAr} onChange={(event) => update("taglineAr", event.target.value)} className="field" dir="rtl" placeholder="سوسن · مسك · أرز" />
            </Field>
            <Field label={lang === "ar" ? "الوصف بالإنجليزية" : "Description (English)"} full>
              <textarea value={draft.descEn} onChange={(event) => update("descEn", event.target.value)} rows={2} className="field resize-none" dir="ltr" />
            </Field>
            <Field label={lang === "ar" ? "الوصف بالعربية" : "Description (Arabic)"} full>
              <textarea value={draft.descAr} onChange={(event) => update("descAr", event.target.value)} rows={2} className="field resize-none" dir="rtl" />
            </Field>

            <div className="sm:col-span-2 my-1 border-t border-ink/10 pt-4">
              <div className="studio-product-form__section-heading"><span>02</span><h3>{lang === "ar" ? "السعر والحجم والمخزون" : "Pricing, sizes & stock"}</h3></div>
            </div>
            <Field label={lang === "ar" ? "السعر (جنيه)" : "Price (EGP)"}>
              <input type="number" min={0} value={draft.price} onChange={(event) => update("price", Number(event.target.value))} className="field" dir="ltr" />
            </Field>
            <Field label={lang === "ar" ? "السعر قبل الخصم (اختياري)" : "Compare-at price (optional)"}>
              <input type="number" min={0} value={draft.compareAt} onChange={(event) => update("compareAt", Number(event.target.value))} className="field" dir="ltr" />
            </Field>
            <Field label={lang === "ar" ? "الفئة" : "Audience"}>
              <Select
                value={draft.gender}
                onChange={(value) => update("gender", value as Gender)}
                options={genders.map((gender) => ({ value: gender, label: t(`shop.${gender}`) }))}
                ariaLabel={lang === "ar" ? "الفئة المستهدفة" : "Audience"}
                dir={lang === "ar" ? "rtl" : "ltr"}
              />
            </Field>

            <div className="sm:col-span-2">
              <span className="mb-1.5 block text-[9px] font-bold uppercase tracking-[0.14em] text-mist">{t("product.size")} · {lang === "ar" ? "المخزون" : "Stock"}</span>
              <p className="mb-2 text-[10px] leading-relaxed text-mist">{lang === "ar" ? "حدد الكمية الأولية لكل حجم. للمنتج الجديد تُضاف الكمية بعد الإنشاء. عند التعديل يتم تعديل الكمية للوصول للقيمة المطلوبة." : "Set initial quantity per size. For new products quantity is added after creation. When editing, stock is adjusted to reach the desired value."}</p>
              {inventoryLoading && <p role="status" className="mb-2 text-xs text-mist">{lang === "ar" ? "جاري تحميل المخزون…" : "Loading stock…"}</p>}
              {inventoryError && <p role="alert" className="mb-2 text-xs text-rose-700">{lang === "ar" ? "تعذر تحميل المخزون؛ أعد المحاولة قبل الحفظ." : "Could not load stock; retry before saving."} <button type="button" className="font-bold underline" onClick={() => setInventoryAttempt((value) => value + 1)}>{lang === "ar" ? "إعادة المحاولة" : "Retry"}</button></p>}
              <fieldset disabled={inventoryLoading || inventoryError} className="space-y-2 disabled:opacity-60">
                {draft.sizes.map((size, index) => (
                  <div key={index} className="grid grid-cols-2 gap-2 rounded-xl border border-ink/10 bg-surface/40 p-2 sm:grid-cols-[auto_1fr_auto_auto] sm:items-center sm:flex-wrap sm:gap-2">
                    <div className="flex items-center gap-1.5">
                      <input type="number" min={1} value={size.ml} onChange={(event) => setSize(index, "ml", Number(event.target.value))} className="field h-10 w-full text-center sm:w-20" aria-label={lang === "ar" ? "الحجم بالملليلتر" : "Size in ml"} />
                      <span className="text-[10px] font-bold text-mist">{lang === "ar" ? "مل" : "ml"}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input type="number" min={0} value={size.price} onChange={(event) => setSize(index, "price", Number(event.target.value))} className="field h-10 w-full min-w-0 flex-1 text-center" aria-label={lang === "ar" ? "السعر" : "Price"} />
                      <span className="text-[10px] font-bold text-mist">{lang === "ar" ? "ج.م" : "EGP"}</span>
                    </div>
                    <div className="flex flex-col items-stretch gap-1 sm:flex-row sm:items-center sm:gap-1.5">
                      <span className="text-[9px] font-bold uppercase tracking-widest text-mist sm:hidden">{lang === "ar" ? "المخزون" : "Qty"}</span>
                      <input type="number" min={0} max={1000000} value={draft.stocks[index] ?? 0} onChange={(event) => setStock(index, Number(event.target.value))} className="field h-10 w-full text-center font-bold sm:w-[92px]" aria-label={lang === "ar" ? "المخزون" : "Stock"} placeholder="0" />
                    </div>
                    <button type="button" onClick={() => { update("sizes", draft.sizes.filter((_, i) => i !== index)); update("stocks", draft.stocks.filter((_, i) => i !== index)); }} className="grid h-10 w-10 place-items-center self-center justify-self-end rounded-full border border-ink/10 text-mist hover:text-rose-500 sm:h-9 sm:w-9 sm:justify-self-auto" aria-label={lang === "ar" ? "حذف الحجم" : "Remove size"}>
                      <Trash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </fieldset>
              <button type="button" disabled={inventoryLoading || inventoryError} onClick={() => { update("sizes", [...draft.sizes, { ml: 100, price: Math.round(draft.price * 1.4) }]); update("stocks", [...draft.stocks, 0]); }} className="mt-2 inline-flex items-center gap-1 text-[10px] font-bold text-plum">
                <Plus className="h-3 w-3" /> {lang === "ar" ? "إضافة حجم" : "Add size"}
              </button>
            </div>

            <ProductImagesEditor images={draft.images} uploading={uploading} setUploading={setUploading} excludeId={initial?.id}
              onChange={(images) => setDraft((prev) => ({ ...prev, images, legacyCutout: images.length ? prev.legacyCutout : "" }))} />

            <Field label={lang === "ar" ? "لون إبراز العطر (في صفحات العرض)" : "Product accent (showcase and product pages)"} hint={lang === "ar" ? "درجات البنفسجي تُعرض بلون تمييز الموقع." : "Purple tones are displayed using the site accent."}>
              <div className="flex items-center gap-2">
                <input type="color" value={draft.accent} onChange={(event) => update("accent", event.target.value)} className="h-10 w-12 cursor-pointer rounded-lg border border-ink/15 bg-surface p-1" />
                <input value={draft.accent} onChange={(event) => update("accent", event.target.value)} className="field" dir="ltr" />
              </div>
            </Field>
            <div className="sm:col-span-2 space-y-4">
              <div className="rounded-2xl border border-ink/10 bg-surface/45 p-4">
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-mist">
                  {lang === "ar" ? "مكان ظهور بطاقة العطر" : "Show this scent card on"}
                </p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {[
                    {
                      key: "showOnHome" as const,
                      title: lang === "ar" ? "الصفحة الرئيسية" : "Homepage",
                      description: lang === "ar" ? "إظهار العطر ضمن بطاقات الرئيسية." : "Include this scent in the home product cards.",
                    },
                    {
                      key: "showOnShop" as const,
                      title: lang === "ar" ? "المتجر" : "Shop",
                      description: lang === "ar" ? "إظهار بطاقة العطر في قائمة المتجر." : "Include this card in the shop catalogue.",
                    },
                  ].map((page) => (
                    <button
                      key={page.key}
                      type="button"
                      role="switch"
                      aria-checked={draft[page.key]}
                      onClick={() => update(page.key, !draft[page.key])}
                      className={cn(
                        "flex items-center justify-between gap-3 rounded-xl border p-3 text-start transition",
                        draft[page.key] ? "border-ink bg-ink text-bone" : "border-ink/10 bg-bone/60 text-ink hover:border-ink/25"
                      )}
                    >
                      <span>
                        <span className="block text-[12px] font-bold">{page.title}</span>
                        <span className={cn("mt-0.5 block text-[10px] leading-relaxed", draft[page.key] ? "text-bone/60" : "text-mist")}>{page.description}</span>
                      </span>
                      <span className={cn("relative h-5 w-9 shrink-0 rounded-full transition-colors", draft[page.key] ? "bg-acid" : "bg-ink/15")}>
                        <span className={cn("absolute top-0.5 h-4 w-4 rounded-full transition-all", draft[page.key] ? "start-[18px] bg-ink" : "start-0.5 bg-surface")} />
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="mb-1.5 block text-[9px] font-bold uppercase tracking-[0.14em] text-mist">
                  {lang === "ar" ? "التصنيفات والإبراز" : t("admin.badges")}
                </span>
                <div className="flex flex-wrap gap-2">
                  {[
                    { key: "featured" as const, label: t("admin.featured") },
                    { key: "isNew" as const, label: t("product.new") },
                    { key: "bestseller" as const, label: t("product.bestseller") },
                  ].map((badge) => (
                    <button
                      key={badge.key}
                      type="button"
                      onClick={() => update(badge.key, !draft[badge.key])}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10px] font-bold transition",
                        draft[badge.key] ? "border-acid-deep bg-acid text-ink" : "border-ink/15 text-ink/60"
                      )}
                    >
                      {draft[badge.key] && <Check className="h-3 w-3" />} {badge.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {error && <p className="mt-4 rounded-xl bg-rose-100 px-3 py-2 text-[11px] font-semibold text-rose-700">{error}</p>}

          <div className="studio-product-form__actions sticky bottom-0 mt-6 flex flex-wrap gap-2 border-t border-ink/10 bg-bone py-4">
            <Button type="button" variant="outline" onClick={onClose} className="min-w-[96px]">{t("admin.cancel")}</Button>
            <Button type="submit" variant="acid" full disabled={uploading || inventoryLoading || inventoryError} icon={<Check className="h-4 w-4" />} iconPosition="start">
              {initial ? t("admin.update") : t("admin.create")}
            </Button>
          </div>
        </form>
      </div>
    </div>
    </Portal>
  );
}
