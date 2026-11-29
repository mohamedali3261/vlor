import { Button } from "@/components/ui/Button";
import { Check } from "@/components/ui/icons";
import { useLang } from "@/i18n/LanguageContext";
import { isValidEmail } from "@/lib/messaging";
import { useEffect, useState } from "react";

type PublicConfig = { enabled: boolean; host: string; port: number; user: string; from: string; fromName: string; hasPass: boolean };
type Draft = PublicConfig & { pass: string };

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[9px] font-bold uppercase tracking-[0.14em] text-mist">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[9px] text-mist/80">{hint}</span>}
    </label>
  );
}

/** Studio controls for the SMTP account that emails order status updates to customers. */
export function OrderEmailSettings() {
  const { lang } = useLang();
  const ar = lang === "ar";
  const [draft, setDraft] = useState<Draft>({ enabled: false, host: "smtp.gmail.com", port: 465, user: "", pass: "", from: "", fromName: "VLOR", hasPass: false });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    let stopped = false;
    fetch("/api/admin/order-email").then((r) => (r.ok ? r.json() : null)).then((data) => {
      if (stopped || !data) return;
      setDraft((previous) => ({ ...previous, ...data, pass: "" }));
    }).catch(() => {}).finally(() => { if (!stopped) setDraft((previous) => ({ ...previous })); });
    return () => { stopped = true; };
  }, []);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => { setMessage(null); setDraft((previous) => ({ ...previous, [key]: value })); };

  const save = async () => {
    if (saving) return;
    setMessage(null);
    if (!draft.host.trim() || !isValidEmail(draft.user) || !isValidEmail(draft.from)) {
      setMessage({ kind: "error", text: ar ? "اكتب إيميل صحيح في خانة الحساب ومن الإيميل." : "Enter a valid account email and from address." });
      return;
    }
    if (!draft.pass && !draft.hasPass) {
      setMessage({ kind: "error", text: ar ? "اكتب كلمة مرور التطبيقات (App Password) أول مرة." : "Enter an app password the first time." });
      return;
    }
    setSaving(true);
    try {
      const response = await fetch("/api/admin/order-email", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: draft.enabled, host: draft.host.trim(), port: draft.port, user: draft.user.trim(), pass: draft.pass, from: draft.from.trim(), fromName: draft.fromName.trim() }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        setMessage({ kind: "error", text: ar ? (result?.error === "SMTP password required" ? "اكتب كلمة مرور التطبيقات (App Password) أول مرة." : "تعذر حفظ الإعدادات. راجع البيانات وحاول مجددًا.") : "Could not save the settings." });
        return;
      }
      setDraft((previous) => ({ ...previous, ...result, pass: "", hasPass: true }));
      setMessage({ kind: "ok", text: ar ? "تم حفظ إعدادات إيميل الطلبات." : "Order email settings saved." });
    } catch {
      setMessage({ kind: "error", text: ar ? "تعذر حفظ الإعدادات. حاول مجددًا." : "Could not save the settings. Please retry." });
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    if (testing) return;
    setMessage(null);
    if (!isValidEmail(testTo)) {
      setMessage({ kind: "error", text: ar ? "اكتب إيميل صحيح للاختبار." : "Enter a valid test email." });
      return;
    }
    setTesting(true);
    try {
      const response = await fetch("/api/admin/order-email/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: testTo.trim() }) });
      const result = await response.json().catch(() => null);
      setMessage(response.ok
        ? { kind: "ok", text: ar ? `تم إرسال رسالة تجريبية إلى ${testTo.trim()}. راجع صندوق الوارد وسبام.` : `Test email sent to ${testTo.trim()}.` }
        : { kind: "error", text: ar ? (result?.error === "Save the email settings first" ? "احفظ الإعدادات الأول." : "تعذر الإرسال. راجع البيانات وكلمة مرور التطبيقات وحاول مجددًا.") : "Could not send the test email." });
    } catch {
      setMessage({ kind: "error", text: ar ? "تعذر الإرسال. حاول مجددًا." : "Could not send the test email." });
    } finally {
      setTesting(false);
    }
  };

  return (
    <fieldset className="mt-4 max-w-3xl rounded-2xl border border-ink/10 bg-surface/40 p-5" disabled={saving}>
      <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-mist">{ar ? "إيميل تحديثات الطلبات" : "Order status emails"}</p>
      <p className="mt-1 text-[11px] leading-relaxed text-mist">
        {ar
          ? "العميل يقدر يكتب جيميله عند الطلب، وأي تغيير في حالة الطلب يوصله رسالة على إيميله من حسابك هنا."
          : "Customers can add their Gmail at checkout, and every order status change is emailed to them from your account."}
      </p>

      <label className="mt-3 flex items-center gap-2 text-xs font-bold">
        <input type="checkbox" checked={draft.enabled} onChange={(event) => set("enabled", event.target.checked)} className="h-4 w-4 accent-ink" />
        {ar ? "تشغيل إرسال تحديثات الحالة على الإيميل" : "Send order status emails"}
      </label>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label={ar ? "سيرفر SMTP" : "SMTP host"}>
          <input value={draft.host} onChange={(event) => set("host", event.target.value)} className="field" dir="ltr" placeholder="smtp.gmail.com" />
        </Field>
        <Field label={ar ? "البورت" : "Port"} hint={ar ? "465 للاتصال المباشر، أو 587 مع STARTTLS" : "465 for implicit TLS, or 587 with STARTTLS"}>
          <select value={draft.port} onChange={(event) => set("port", Number(event.target.value))} className="field" dir="ltr">
            <option value={465}>465 (SSL)</option>
            <option value={587}>587 (STARTTLS)</option>
          </select>
        </Field>
        <Field label={ar ? "حساب الجيميل" : "Gmail account"} hint={ar ? "مثال: store@gmail.com" : "e.g. store@gmail.com"}>
          <input value={draft.user} onChange={(event) => set("user", event.target.value)} className="field" dir="ltr" inputMode="email" autoComplete="off" placeholder="store@gmail.com" />
        </Field>
        <Field label={ar ? "كلمة مرور التطبيقات (App Password)" : "App password"} hint={draft.hasPass ? (ar ? "محفوظة — اتركها فارغة للاحتفاظ بها." : "Saved — leave empty to keep it.") : (ar ? "16 حرف من إعدادات جوجل، وليست كلمة المرور العادية." : "16 characters from your Google account, not your normal password.")}>
          <input type="password" value={draft.pass} onChange={(event) => set("pass", event.target.value)} className="field" dir="ltr" autoComplete="new-password" placeholder={draft.hasPass ? "••••••••" : "abcd efgh ijkl mnop"} />
        </Field>
        <Field label={ar ? "الإرسال من (الإيميل الظاهر)" : "From address"}>
          <input value={draft.from} onChange={(event) => set("from", event.target.value)} className="field" dir="ltr" inputMode="email" placeholder="store@gmail.com" />
        </Field>
        <Field label={ar ? "اسم المُرسل الظاهر" : "Sender name"}>
          <input value={draft.fromName} onChange={(event) => set("fromName", event.target.value)} className="field" maxLength={60} placeholder="VLOR" />
        </Field>
      </div>

      <details className="mt-3 rounded-xl border border-ink/10 bg-bone/60 p-3 text-[11px] leading-relaxed text-mist">
        <summary className="cursor-pointer font-bold text-ink">{ar ? "إزاي أجيب كلمة مرور التطبيقات من جوجل؟" : "How do I get a Google app password?"}</summary>
        <ol className="mt-2 list-decimal space-y-1 ps-5">
          <li>{ar ? "افتح حساب جوجل بتاعك → الأمان (Security)." : "Open your Google account → Security."}</li>
          <li>{ar ? "فعّل التحقق بخطوتين لو مش مفعّل (إجباري لكلمات مرور التطبيقات)." : "Turn on 2-Step Verification if it is off (required for app passwords)."}</li>
          <li>{ar ? "ابحث عن \"كلمات مرور التطبيقات\" (App passwords) وأنشئ كلمة مرور جديدة." : "Search for \"App passwords\" and create a new one."}</li>
          <li>{ar ? "انسخ الـ 16 حرف وحطهم هنا، وبعدين اضغط حفظ وجرّب الإرسال." : "Copy the 16 characters here, save, then send a test email."}</li>
        </ol>
      </details>

      {message && <p role="status" className={`mt-3 rounded-xl px-3 py-2 text-xs font-bold ${message.kind === "ok" ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-700"}`}>{message.text}</p>}

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <Button onClick={save} variant="acid" icon={<Check className="h-4 w-4" />} iconPosition="start" disabled={saving}>{saving ? (ar ? "جاري الحفظ…" : "Saving…") : (ar ? "حفظ إعدادات الإيميل" : "Save email settings")}</Button>
        <div className="flex items-end gap-2">
          <Field label={ar ? "جرّب الإرسال إلى" : "Send test to"}>
            <input value={testTo} onChange={(event) => setTestTo(event.target.value)} className="field h-10" dir="ltr" inputMode="email" placeholder="you@gmail.com" />
          </Field>
          <Button onClick={sendTest} variant="outline" size="md" disabled={testing || saving}>{testing ? (ar ? "جاري الإرسال…" : "Sending…") : (ar ? "رسالة تجريبية" : "Send test")}</Button>
        </div>
      </div>
    </fieldset>
  );
}
