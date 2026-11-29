import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { z } from 'zod';
import { ensureStoreReady } from './bootstrap';
import { buildOrderReceivedEmail, buildOrderStatusEmail, EMAIL_PATTERN, emptyPublicMailConfig, maskMailConfig, parseMailConfig, sendMail, type MailConfig, type OrderEmailOrder } from './email';
import { socketConnect } from './socket';

type Env = { Bindings: { DB: D1Database }, Variables: { adminId: string; role: "owner" | "orders"; mustChangePassword: boolean } };
const app = new Hono<Env>();
const text = (max: number) => z.string().trim().min(1).max(max);
const localized = z.object({ en: text(5000), ar: text(5000) });
const product = z.object({
  id: text(100).regex(/^[\w-]+$/), slug: text(100).regex(/^[a-z0-9-]+$/), name: localized, tagline: localized, description: localized, story: localized,
  price: z.number().int().min(0).max(10000000), compareAt: z.number().int().min(0).max(10000000).optional(),
  sizes: z.array(z.object({ ml: z.number().int().min(1).max(10000), price: z.number().int().min(0).max(10000000) })).min(1).max(30).refine(v => new Set(v.map(x => x.ml)).size === v.length),
  category: z.enum(['fresh','floral','woody','oriental']), gender: z.enum(['women','men','unisex']), moods: z.array(z.enum(['fresh','warm','bold','floral'])).max(4),
  notes: z.object({ top: z.array(localized).max(30), heart: z.array(localized).max(30), base: z.array(localized).max(30) }),
  images: z.array(z.string().max(2048)).max(20), cutout: z.string().max(2048).optional(), accent: text(50), showOnHome: z.boolean().optional(), showOnShop: z.boolean().optional(), featured: z.boolean().optional(), isNew: z.boolean().optional(), bestseller: z.boolean().optional(), rating: z.number().min(0).max(5), reviews: z.number().int().min(0), longevity: text(100), sillage: localized, createdAt: text(100)
}).strict();
const order = z.object({ expectedShipping: z.number().int().min(0).max(10000000), expectedDiscount: z.number().int().min(0).max(500000000), customer: z.object({ name: text(120).min(2), phone: text(30).regex(/^[+\d\s()-]{8,30}$/), additionalPhone: z.string().trim().max(30).refine(v => !v || (/^[+\d\s()-]+$/.test(v) && v.replace(/\D/g, "").length >= 8)).optional(), email: z.preprocess(v => typeof v === 'string' && !v.trim() ? undefined : v, z.string().trim().toLowerCase().max(254).regex(EMAIL_PATTERN).optional()), city: text(100), address: text(500).min(6), note: z.string().trim().max(1000) }), items: z.array(z.object({ productId: text(100), ml: z.number().int().positive(), qty: z.number().int().min(1).max(20), expectedPrice: z.number().int().min(0).max(10000000) })).min(1).max(50) }).strict();
const analyticsProfile = { profileToken:z.string().uuid().optional() };
const analyticsEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('page_view'), pagePath: text(180).regex(/^\/[a-z0-9/_-]*$/i), visitorId: z.string().uuid(), ...analyticsProfile }).strict(),
  z.object({ type: z.literal('product_click'), pagePath: text(180).regex(/^\/[a-z0-9/_-]*$/i), visitorId: z.string().uuid(), productSlug: z.string().regex(/^[a-z0-9-]{1,100}$/), ...analyticsProfile }).strict(),
  z.object({ type: z.literal('heartbeat'), pagePath: text(180).regex(/^\/[a-z0-9/_-]*$/i), visitorId: z.string().uuid(), ...analyticsProfile }).strict(),
  z.object({ type: z.literal('interaction'), pagePath: text(180).regex(/^\/[a-z0-9/_-]*$/i), visitorId: z.string().uuid(), action: z.string().max(108).regex(/^(?:open-cart|checkout|place-order|copy-order|add-to-cart|wishlist|choose-size|quantity|gallery|menu|language|filter|remove-from-cart|carousel|other-button|link-home|link-shop|link-wishlist|link-contact|link-track|link-other|social-whatsapp|social-instagram|social-facebook|social-tiktok|social-messenger|social-other|product:[a-z0-9-]{1,100})$/), ...analyticsProfile }).strict(),
]);
const encoder = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2,'0')).join('');
const sha = async (s: string) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(s)));
async function passwordHash(password: string, salt: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 100000 }, key, 256));
}
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2,'0')).join('');
const jsonBody = async (c: any) => { try { return await c.req.json(); } catch { return null; } };
function normalizeAnalyticsPath(input: string): string | null {
  const path = input.toLowerCase();
  if (/^\/(studio|admin)(\/|$)/.test(path)) return null;
  if (/^\/track(\/|$)/.test(path)) return '/track';
  if (path === '/favorites' || path === '/saved') return '/wishlist';
  if (/^\/product\/[a-z0-9-]{1,100}$/.test(path)) return path;
  if (['/', '/shop', '/wishlist', '/contact', '/profile'].includes(path)) return path;
  return '/404';
}
let analyticsCleanupDay = '';
async function pruneOldAnalytics(db: D1Database, today: string): Promise<void> {
  if (analyticsCleanupDay === today) return;
  analyticsCleanupDay = today;
  const cutoff = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
  const profileCutoff = new Date(Date.now() - 399 * 86_400_000).toISOString().slice(0, 10);
  try {
    await db.batch([db.prepare('DELETE FROM analytics_daily WHERE day < ?').bind(cutoff), db.prepare('DELETE FROM analytics_actions WHERE day < ?').bind(cutoff), db.prepare('DELETE FROM analytics_presence WHERE last_seen < ?').bind(Date.now()-300_000), db.prepare('DELETE FROM analytics_profile_events WHERE day < ?').bind(profileCutoff), db.prepare('DELETE FROM analytics_profiles WHERE last_seen < ?').bind(Date.now()-400*86_400_000), db.prepare('DELETE FROM analytics_profile_revocations WHERE deleted_at < ?').bind(Date.now()-400*86_400_000)]);
  } catch {
    analyticsCleanupDay = '';
  }
}
app.use('/api/*', async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff');
  if (!(c.req.method === 'GET' && c.req.path.startsWith('/api/images/'))) c.header('Cache-Control', 'no-store');
  if (!['GET','HEAD'].includes(c.req.method)) {
    const origin = c.req.header('Origin');
    if (!origin || origin !== new URL(c.req.url).origin) return c.json({ error: 'Invalid origin' }, 403);
    const size = Number(c.req.header('Content-Length') || 0);
    if (size > 6_000_000) return c.json({ error: 'Request too large' }, 413);
  }
  await ensureStoreReady(c.env.DB);
  await next();
});
app.post('/api/login', async c => {
  const data = z.object({ username: text(100), password: text(256) }).safeParse(await jsonBody(c));
  if (!data.success) return c.json({ error: 'Invalid credentials' }, 400);
  const ip = c.req.header('CF-Connecting-IP') || 'unknown';
  const key = await sha(ip); const now = Date.now();
  await c.env.DB.prepare('INSERT INTO login_attempts (key,count,expires_at) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count = CASE WHEN expires_at < ? THEN 1 ELSE count + 1 END, expires_at = CASE WHEN expires_at < ? THEN ? ELSE expires_at END').bind(key,now+900000,now,now,now+900000).run();
  const attempts = await c.env.DB.prepare('SELECT count FROM login_attempts WHERE key=?').bind(key).first<{count:number}>();
  if ((attempts?.count || 0) > 10) return c.json({ error: 'Too many attempts' }, 429);
  const admin = await c.env.DB.prepare('SELECT id,salt,password_hash,must_change_password FROM admins WHERE username=?').bind(data.data.username).first<{id:string,salt:string,password_hash:string,must_change_password:number}>();
  const hash = await passwordHash(data.data.password, admin?.salt || '00000000000000000000000000000000');
  let diff = 0; const expected = admin?.password_hash || '0'.repeat(64);
  for (let i = 0; i < 64; i++) diff |= hash.charCodeAt(i) ^ expected.charCodeAt(i);
  if (!admin || diff !== 0) return c.json({ error: 'Invalid credentials' }, 401);
  const token = random();
  await c.env.DB.prepare('INSERT INTO sessions (token_hash,admin_id,expires_at,last_seen) VALUES (?,?,?,?)').bind(await sha(token),admin.id,now+8*3600000,now).run();
  setCookie(c, '__Host-malika_session', token, { httpOnly:true, secure:true, sameSite:'Strict', path:'/', maxAge:28800 });
  return c.json({ ok:true, mustChangePassword: Boolean(admin.must_change_password) });
});
const adminGuard: MiddlewareHandler<Env> = async (c, next) => {
  const token = getCookie(c, '__Host-malika_session');
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return c.json({error:'Unauthorized'},401);
  const tokenHash = await sha(token), now = Date.now();
  const session = await c.env.DB.prepare('SELECT sessions.admin_id,admins.role,admins.must_change_password FROM sessions JOIN admins ON admins.id=sessions.admin_id WHERE token_hash=? AND expires_at>? AND last_seen>?').bind(tokenHash,now,now-30*60000).first<{admin_id:string,role:'owner'|'orders',must_change_password:number}>();
  if (!session) return c.json({error:'Unauthorized'},401);
  await c.env.DB.prepare('UPDATE sessions SET last_seen=? WHERE token_hash=? AND expires_at>? AND last_seen>?').bind(now,tokenHash,now,now-30*60000).run();
  c.set('adminId', session.admin_id); c.set('role', session.role); c.set('mustChangePassword', Boolean(session.must_change_password));
  if (session.must_change_password && !['/api/admin/session','/api/admin/logout','/api/admin/password'].includes(c.req.path)) return c.json({error:'Password change required',mustChangePassword:true},403);
  if (session.role === 'orders' && !(['/api/admin/session','/api/admin/logout','/api/admin/password','/api/admin/orders'].includes(c.req.path) || /^\/api\/admin\/orders\/[^/]+$/.test(c.req.path))) return c.json({error:'Forbidden'},403);
  await next();
};
app.use('/api/admin/*', adminGuard);
app.get('/api/admin/session', c => c.json({ok:true,role:c.get('role'),mustChangePassword:c.get('mustChangePassword')}));
app.get('/api/admin/analytics', async c => {
  const range = z.enum(['7','30','90','365','400']).safeParse(c.req.query('days') || '30');
  if (!range.success) return c.json({error:'Invalid analytics range'},400);
  const days = Number(range.data);
  const end = new Date();
  const endDay = end.toISOString().slice(0,10);
  const startDay = new Date(end.getTime() - (days - 1) * 86_400_000).toISOString().slice(0,10);
  const [summary, clickSummary, pages, products, active, total, actions] = await Promise.all([
    c.env.DB.prepare("SELECT COALESCE(SUM(event_count),0) AS page_views,COUNT(DISTINCT visitor_hash) AS visitors FROM analytics_daily WHERE event_type='page_view' AND day BETWEEN ? AND ?").bind(startDay,endDay).first<{page_views:number,visitors:number}>(),
    c.env.DB.prepare("SELECT COALESCE(SUM(event_count),0) AS clicks FROM analytics_daily WHERE event_type='product_click' AND day BETWEEN ? AND ?").bind(startDay,endDay).first<{clicks:number}>(),
    c.env.DB.prepare("SELECT page_path,COALESCE(SUM(event_count),0) AS views,COUNT(DISTINCT visitor_hash) AS visitors FROM analytics_daily WHERE event_type='page_view' AND day BETWEEN ? AND ? GROUP BY page_path ORDER BY views DESC,page_path ASC").bind(startDay,endDay).all<{page_path:string,views:number,visitors:number}>(),
    c.env.DB.prepare("SELECT p.slug,COALESCE(json_extract(p.data,'$.name.en'),p.slug) AS name_en,COALESCE(json_extract(p.data,'$.name.ar'),p.slug) AS name_ar,COALESCE(SUM(a.event_count),0) AS clicks,COUNT(DISTINCT a.visitor_hash) AS visitors,p.archived FROM products p LEFT JOIN analytics_daily a ON a.event_type='product_click' AND a.target_id=p.slug AND a.day BETWEEN ? AND ? GROUP BY p.id,p.slug,p.archived ORDER BY clicks DESC,p.slug ASC").bind(startDay,endDay).all<{slug:string,name_en:string,name_ar:string,clicks:number,visitors:number,archived:number}>(),
    c.env.DB.prepare("SELECT COUNT(*) AS visitors FROM analytics_presence WHERE last_seen>=?").bind(Date.now()-300_000).first<{visitors:number}>(),
    c.env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) AS visitors,COALESCE(SUM(event_count),0) AS views FROM analytics_daily WHERE event_type='page_view' AND day>=?").bind(new Date(end.getTime()-399*86_400_000).toISOString().slice(0,10)).first<{visitors:number,views:number}>(),
    c.env.DB.prepare("SELECT page_path,action,SUM(event_count) AS clicks,COUNT(DISTINCT visitor_hash) AS visitors FROM analytics_actions WHERE day BETWEEN ? AND ? GROUP BY page_path,action ORDER BY clicks DESC,page_path,action LIMIT 300").bind(startDay,endDay).all<{page_path:string,action:string,clicks:number,visitors:number}>(),
  ]);
  return c.json({
    period:{days,startDay,endDay},
    summary:{pageViews:summary?.page_views ?? 0,visitors:summary?.visitors ?? 0,productClicks:clickSummary?.clicks ?? 0},
    activeVisitors:active?.visitors ?? 0,
    retainedTotals:{visitors:total?.visitors ?? 0,pageViews:total?.views ?? 0},
    actions:actions.results.map(row=>({path:row.page_path,action:row.action,clicks:row.clicks,visitors:row.visitors})),
    pages:pages.results.map(row=>({path:row.page_path,views:row.views,visitors:row.visitors})),
    products:products.results.map(row=>({slug:row.slug,name:{en:row.name_en,ar:row.name_ar},clicks:row.clicks,visitors:row.visitors,archived:Boolean(row.archived)})),
  });
});
// Owner-only named profile reports use separate, opt-in counters, never the anonymous history.
app.get('/api/admin/analytics/profiles', async c => {
  const range=z.enum(['7','30','90','365','400']).safeParse(c.req.query('days') || '30');
  if(!range.success) return c.json({error:'Invalid analytics range'},400);
  const offset=z.coerce.number().int().min(0).max(10000000).safeParse(c.req.query('offset') || '0');if(!offset.success)return c.json({error:'Invalid offset'},400);
  const start=new Date(Date.now()-(Number(range.data)-1)*86_400_000).toISOString().slice(0,10);
  await pruneOldAnalytics(c.env.DB,new Date().toISOString().slice(0,10));
  const rows=await c.env.DB.prepare(`SELECT p.profile_hash AS id,p.name,p.last_seen,COALESCE(SUM(CASE WHEN e.kind='page_view' THEN e.event_count ELSE 0 END),0) AS views,COALESCE(SUM(CASE WHEN e.kind='interaction' THEN e.event_count ELSE 0 END),0) AS clicks,COALESCE(SUM(CASE WHEN e.kind='product_click' THEN e.event_count ELSE 0 END),0) AS product_clicks FROM analytics_profiles p LEFT JOIN analytics_profile_events e ON e.profile_hash=p.profile_hash AND e.day>=? GROUP BY p.profile_hash,p.name,p.last_seen ORDER BY p.last_seen DESC,p.profile_hash LIMIT 51 OFFSET ?`).bind(start,offset.data).all();
  return c.json({profiles:rows.results.slice(0,50),hasMore:rows.results.length>50});
});
app.get('/api/admin/analytics/profiles/:id', async c => {
  const id=c.req.param('id');const range=z.enum(['7','30','90','365','400']).safeParse(c.req.query('days') || '30');
  if(!/^[a-f0-9]{64}$/.test(id) || !range.success)return c.json({error:'Invalid report'},400);
  const exists=await c.env.DB.prepare('SELECT name,last_seen FROM analytics_profiles WHERE profile_hash=?').bind(id).first();
  if(!exists)return c.json({error:'Profile not found'},404);
  const offset=z.coerce.number().int().min(0).max(10000000).safeParse(c.req.query('offset') || '0');if(!offset.success)return c.json({error:'Invalid offset'},400);
  const start=new Date(Date.now()-(Number(range.data)-1)*86_400_000).toISOString().slice(0,10);
  const result=await c.env.DB.prepare('SELECT kind,page_path AS path,target,SUM(event_count) AS count FROM analytics_profile_events WHERE profile_hash=? AND day>=? GROUP BY kind,page_path,target ORDER BY count DESC,kind,page_path,target LIMIT 101 OFFSET ?').bind(id,start,offset.data).all();
  return c.json({profile:exists,events:result.results.slice(0,100),hasMore:result.results.length>100});
});
// Shared storefront configuration is stored independently from products and orders.
// Revision checks prevent an older studio session from overwriting newer edits.
const configLocal = z.object({en:z.string().max(5000), ar:z.string().max(5000)});
const storefrontSettings = z.object({whatsapp:z.string().max(2048), messenger:z.string().max(2048), instagram:z.string().max(2048), facebook:z.string().max(2048), youtube:z.string().max(2048), tiktok:z.string().max(2048), email:z.string().max(2048), phone:z.string().max(2048), freeShippingThreshold:z.number().finite().min(0).max(500000000), address:configLocal, hours:configLocal}).strict();
const storefrontContent = z.object({
  studioDeliveryTab:z.boolean(), announcements:z.array(configLocal).max(100),
  strips:z.object({announcement:z.object({enabled:z.boolean(),speed:z.number().finite().min(10).max(200),direction:z.enum(['left','right'])})}).passthrough(),
  theme:z.object({ink:z.string(),bone:z.string(),accent:z.string(),lilac:z.string(),productImageScale:z.number(),headingScale:z.number(),bodyScale:z.number(),sectionSpacing:z.number()}).passthrough(),
  sections:z.record(z.string(),z.boolean()),
}).passthrough().and(z.record(z.string(),z.json()));
app.get('/api/storefront-config', async c => {
  const rows=(await c.env.DB.prepare("SELECT key,value FROM store_meta WHERE key IN ('storefront_content_v1','storefront_settings_v1')").all<{key:string,value:string}>()).results;
  const read=(key:string) => { const row=rows.find(r=>r.key===key); if (!row) return null; try { return JSON.parse(row.value); } catch { return null; } };
  return c.json({content:read('storefront_content_v1'),settings:read('storefront_settings_v1')});
});
app.put('/api/admin/storefront-config/:kind', async c => {
  const kind=c.req.param('kind');
  if (kind!=='content' && kind!=='settings') return c.json({error:'Invalid configuration'},400);
  const body=z.object({version:z.string().uuid().nullable(),data:z.unknown()}).strict().safeParse(await jsonBody(c));
  if (!body.success) return c.json({error:'Invalid configuration'},400);
  const parsed=(kind==='content' ? storefrontContent : storefrontSettings).safeParse(body.data.data);
  if (!parsed.success || JSON.stringify(body.data.data).length>200000) return c.json({error:'Invalid configuration'},400);
  const version=crypto.randomUUID(), key=`storefront_${kind}_v1`, value=JSON.stringify({version,data:parsed.data});
  const result = body.data.version === null
    ? await c.env.DB.prepare('INSERT OR IGNORE INTO store_meta(key,value) VALUES (?,?)').bind(key,value).run()
    : await c.env.DB.prepare("UPDATE store_meta SET value=? WHERE key=? AND json_valid(value) AND json_extract(value,'$.version')=?").bind(value,key,body.data.version).run();
  if (!result.meta.changes) return c.json({error:'Configuration changed. Refresh and try again.'},409);
  return c.json({ok:true,version});
});
app.post('/api/admin/logout', async c => { const token = getCookie(c,'__Host-malika_session'); if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha(token)).run(); deleteCookie(c,'__Host-malika_session',{secure:true,path:'/'}); return c.json({ok:true}); });
app.post('/api/admin/password', async c => {
  const data = z.object({ currentPassword: z.string().max(256).optional(), newPassword: z.string().min(8).max(256) }).safeParse(await jsonBody(c));
  if (!data.success) return c.json({error:'New password must contain at least 8 characters'},400);
  const admin = await c.env.DB.prepare('SELECT salt,password_hash,must_change_password FROM admins WHERE id=?').bind(c.get('adminId')).first<{salt:string,password_hash:string,must_change_password:number}>();
  if (!admin) return c.json({error:'Unauthorized'},401);
  if (!admin.must_change_password) {
    if (!data.data.currentPassword) return c.json({error:'Current password required'},400);
    const hash = await passwordHash(data.data.currentPassword,admin.salt); let diff = 0;
    for (let i=0;i<64;i++) diff |= hash.charCodeAt(i) ^ admin.password_hash.charCodeAt(i);
    if (diff !== 0) return c.json({error:'Invalid credentials'},401);
  }
  const candidateOnOldSalt = await passwordHash(data.data.newPassword,admin.salt); let sameDiff = 0;
  for (let i=0;i<64;i++) sameDiff |= candidateOnOldSalt.charCodeAt(i) ^ admin.password_hash.charCodeAt(i);
  if (sameDiff === 0) return c.json({error:'Choose a new password different from the current password'},400);
  const salt = random().slice(0,32), newHash = await passwordHash(data.data.newPassword,salt);
  if (admin.must_change_password) {
    const token = random(), now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE admins SET salt=?,password_hash=?,must_change_password=0 WHERE id=?').bind(salt,newHash,c.get('adminId')),
      c.env.DB.prepare('DELETE FROM sessions WHERE admin_id=?').bind(c.get('adminId')),
      c.env.DB.prepare('INSERT INTO sessions (token_hash,admin_id,expires_at,last_seen) VALUES (?,?,?,?)').bind(await sha(token),c.get('adminId'),now+8*3600000,now),
      c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'password_changed',c.get('adminId'))
    ]);
    setCookie(c, '__Host-malika_session', token, { httpOnly:true, secure:true, sameSite:'Strict', path:'/', maxAge:28800 });
    return c.json({ok:true,stayedSignedIn:true});
  }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE admins SET salt=?,password_hash=?,must_change_password=0 WHERE id=?').bind(salt,newHash,c.get('adminId')),
    c.env.DB.prepare('DELETE FROM sessions WHERE admin_id=?').bind(c.get('adminId')),
    c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'password_changed',c.get('adminId'))
  ]);
  deleteCookie(c,'__Host-malika_session',{secure:true,path:'/'});
  return c.json({ok:true});
});
app.get('/api/admin/accounts', async c => c.json((await c.env.DB.prepare('SELECT id,username,role FROM admins ORDER BY username').all()).results));
app.post('/api/admin/accounts', async c => {
  const data=z.object({username:z.string().regex(/^[A-Za-z0-9_.-]{3,64}$/),password:z.string().min(8).max(256),role:z.enum(['orders'])}).safeParse(await jsonBody(c));
  if (!data.success) return c.json({error:'Invalid account'},400);
  const id=crypto.randomUUID(), salt=random().slice(0,32), hash=await passwordHash(data.data.password,salt);
  try { await c.env.DB.batch([c.env.DB.prepare('INSERT INTO admins(id,username,salt,password_hash,role) VALUES(?,?,?,?,?)').bind(id,data.data.username,salt,hash,data.data.role),c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'account_created',id)]); }
  catch { return c.json({error:'Account could not be created'},409); }
  return c.json({ok:true},201);
});
app.delete('/api/admin/accounts/:id', async c => {
  const id=c.req.param('id'); const user=await c.env.DB.prepare("SELECT id FROM admins WHERE id=? AND role='orders'").bind(id).first();
  if(!user) return c.json({error:'Not found'},404);
  await c.env.DB.batch([c.env.DB.prepare('DELETE FROM sessions WHERE admin_id=?').bind(id),c.env.DB.prepare("DELETE FROM admins WHERE id=? AND role='orders'").bind(id),c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'account_deleted',id)]);
  return c.json({ok:true});
});
app.get('/api/admin/audit', async c => c.json((await c.env.DB.prepare('SELECT id,admin_id,action,target_id,created_at FROM audit_log ORDER BY created_at DESC LIMIT 100').all()).results));
app.get('/api/categories', async c => c.json((await c.env.DB.prepare('SELECT * FROM categories ORDER BY id').all()).results));
const productOrderId = z.string().regex(/^[\w-]{1,100}$/);
const productOrderRecord = z.object({version:z.string().uuid(), ids:z.array(productOrderId).max(1000)}).strict();
app.get('/api/products', async c => {
  // Read both in one batch so the order version and catalogue describe the same snapshot.
  const [rows, meta] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT id,data FROM products WHERE archived=0 ORDER BY updated_at DESC'),
    c.env.DB.prepare("SELECT value FROM store_meta WHERE key='product_order_v1'"),
  ]);
  const products = rows.results as {id:string,data:string}[];
  let saved: z.infer<typeof productOrderRecord> | null = null;
  const raw = (meta.results[0] as {value:string} | undefined)?.value;
  if (raw) {
    try { const parsed = productOrderRecord.safeParse(JSON.parse(raw)); if (parsed.success && new Set(parsed.data.ids).size === parsed.data.ids.length) saved = parsed.data; }
    catch { /* Ignore corrupt ordering without hiding products. */ }
    if (!saved) c.header('X-Product-Order-Version','invalid');
  }
  if (saved) {
    const positions = new Map(saved.ids.map((id,index) => [id,index]));
    products.sort((a,b) => (positions.get(a.id) ?? saved!.ids.length) - (positions.get(b.id) ?? saved!.ids.length));
    c.header('X-Product-Order-Version', saved.version);
  }
  return c.json(products.map(row => JSON.parse(row.data)));
});

// Ordering is a separate versioned record: no product, image, inventory or order is rewritten.
app.put('/api/admin/product-order', async c => {
  const input = z.object({version:z.string().uuid().nullable(), ids:z.array(productOrderId).min(1).max(1000)}).strict().safeParse(await jsonBody(c));
  if (!input.success || new Set(input.data.ids).size !== input.data.ids.length) return c.json({error:'Invalid product order'},400);
  const ids=JSON.stringify(input.data.ids), version=crypto.randomUUID(), value=JSON.stringify({version,ids:input.data.ids});
  // The active-ID check and version comparison happen within the same SQL write.
  const activeMatches = `(SELECT count(*) FROM products WHERE archived=0)=json_array_length(?)
    AND NOT EXISTS (SELECT 1 FROM products p WHERE p.archived=0 AND NOT EXISTS (SELECT 1 FROM json_each(?) i WHERE i.value=p.id))`;
  const result = input.data.version === null
    ? await c.env.DB.prepare(`INSERT OR IGNORE INTO store_meta(key,value) SELECT 'product_order_v1',? WHERE ${activeMatches}`).bind(value,ids,ids).run()
    : await c.env.DB.prepare(`UPDATE store_meta SET value=? WHERE key='product_order_v1' AND json_valid(value) AND json_extract(value,'$.version')=? AND ${activeMatches}`).bind(value,input.data.version,ids,ids).run();
  if (!result.meta.changes) return c.json({error:'Product order or catalogue changed. Refresh and try again.'},409);
  return c.json({ok:true,version});
});
app.post('/api/analytics/profile', async c => {
  const input=z.object({token:z.string().uuid(),name:z.string().trim().min(1).max(80)}).strict().safeParse(await jsonBody(c));
  if(!input.success)return c.json({error:'Invalid profile'},400);
  const hash=await sha(`analytics-profile-v1:${input.data.token}`);
  const result=await c.env.DB.prepare('INSERT INTO analytics_profiles(profile_hash,name,last_seen) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM analytics_profile_revocations WHERE profile_hash=?) ON CONFLICT(profile_hash) DO UPDATE SET name=excluded.name,last_seen=excluded.last_seen').bind(hash,input.data.name,Date.now(),hash).run();
  if(!result.meta.changes)return c.json({error:'Profile deleted'},410);
  return c.json({ok:true});
});
app.post('/api/analytics/profile/delete', async c => {
  const input=z.object({token:z.string().uuid()}).strict().safeParse(await jsonBody(c));
  if(!input.success)return c.json({error:'Invalid profile'},400);
  const hash=await sha(`analytics-profile-v1:${input.data.token}`);
  await c.env.DB.batch([c.env.DB.prepare('INSERT INTO analytics_profile_revocations(profile_hash,deleted_at) VALUES(?,?) ON CONFLICT(profile_hash) DO UPDATE SET deleted_at=excluded.deleted_at').bind(hash,Date.now()),c.env.DB.prepare('DELETE FROM analytics_profile_events WHERE profile_hash=?').bind(hash),c.env.DB.prepare('DELETE FROM analytics_profiles WHERE profile_hash=?').bind(hash)]);
  return c.json({ok:true});
});
app.post('/api/analytics/event', async c => {
  const input = analyticsEvent.safeParse(await jsonBody(c));
  if (!input.success) return c.json({error:'Invalid analytics event'},400);
  const pagePath = normalizeAnalyticsPath(input.data.pagePath);
  if (!pagePath) return c.json({ok:true,ignored:true});

  let targetId = '';
  if (input.data.type === 'product_click') {
    const found = await c.env.DB.prepare('SELECT id FROM products WHERE slug=? AND archived=0').bind(input.data.productSlug).first<{id:string}>();
    if (!found) return c.json({error:'Product not found'},404);
    targetId = input.data.productSlug;
  }

  const today = new Date().toISOString().slice(0,10);
  await pruneOldAnalytics(c.env.DB,today);
  const visitorHash = await sha(`analytics-v1:${input.data.visitorId}`);
  const recordProfile=async (kind:string,target:string) => {
    if(!input.data.profileToken)return;
    const hash=await sha(`analytics-profile-v1:${input.data.profileToken}`);
    const now=Date.now();
    if(kind==='heartbeat') { await c.env.DB.prepare('UPDATE analytics_profiles SET last_seen=? WHERE profile_hash=?').bind(now,hash).run();return; }
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO analytics_profile_events(profile_hash,day,kind,page_path,target,event_count) SELECT profile_hash,?,?,?,?,1 FROM analytics_profiles WHERE profile_hash=? ON CONFLICT(profile_hash,day,kind,page_path,target) DO UPDATE SET event_count=event_count+1`).bind(today,kind,pagePath,target,hash),
      c.env.DB.prepare('UPDATE analytics_profiles SET last_seen=? WHERE profile_hash=?').bind(now,hash),
    ]);
  };
  if (input.data.type === 'heartbeat') {
    const now = Date.now();
    await c.env.DB.batch([c.env.DB.prepare('DELETE FROM analytics_presence WHERE last_seen < ?').bind(now-300_000), c.env.DB.prepare('INSERT INTO analytics_presence(visitor_hash,last_seen) VALUES (?,?) ON CONFLICT(visitor_hash) DO UPDATE SET last_seen=excluded.last_seen').bind(visitorHash,now)]);
    await recordProfile('heartbeat','');
    return c.json({ok:true});
  }
  if (input.data.type === 'interaction') {
    if (input.data.action.startsWith('product:')) {
      const found = await c.env.DB.prepare('SELECT id FROM products WHERE slug=?').bind(input.data.action.slice(8)).first();
      if (!found) return c.json({error:'Product not found'},404);
    }
    await c.env.DB.prepare('INSERT INTO analytics_actions(day,page_path,action,visitor_hash,event_count) VALUES(?,?,?,?,1) ON CONFLICT(day,page_path,action,visitor_hash) DO UPDATE SET event_count=analytics_actions.event_count+1').bind(today,pagePath,input.data.action,visitorHash).run();
    await recordProfile('interaction',input.data.action);
    return c.json({ok:true});
  }
  await c.env.DB.prepare("INSERT INTO analytics_daily(day,event_type,page_path,target_id,visitor_hash,event_count) VALUES(?,?,?,?,?,1) ON CONFLICT(day,event_type,page_path,target_id,visitor_hash) DO UPDATE SET event_count=analytics_daily.event_count+1")
    .bind(today,input.data.type,pagePath,targetId,visitorHash)
    .run();
  await recordProfile(input.data.type,targetId);
  return c.json({ok:true});
});
app.post('/api/admin/products/import', async c => {
  const body = z.object({products:z.array(product).min(1).max(100)}).safeParse(await jsonBody(c));
  if (!body.success) return c.json({error:'Invalid catalogue', issues:body.error.issues.slice(0,20).map(i=>({path:i.path,message:i.message}))},400);
  const products=body.data.products;
  if (new Set(products.map(p=>p.id)).size!==products.length || new Set(products.map(p=>p.slug)).size!==products.length) return c.json({error:'Duplicate IDs or slugs'},400);
  try {
    await c.env.DB.batch([...products.map(p=>c.env.DB.prepare('INSERT INTO products(id,slug,category_id,data,archived) VALUES (?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET slug=excluded.slug, category_id=excluded.category_id,data=excluded.data,archived=0,updated_at=CURRENT_TIMESTAMP').bind(p.id,p.slug,p.category,JSON.stringify(p))),c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'catalogue_imported',String(products.length))]);
  } catch { return c.json({error:'Import failed; check for conflicting slugs'},409); }
  return c.json({ok:true,count:products.length});
});
// Apply only images from the selected product. The complete image snapshot prevents
// overwriting a concurrent image edit, product addition, or archive after confirmation.
app.post('/api/admin/products/unify-images', async c => {
  const snapshotItem=z.object({id:text(100).regex(/^[\w-]+$/),images:z.array(z.string().max(2048)).max(20),cutout:z.string().max(2048).nullable()}).strict();
  const input=z.object({sourceId:text(100).regex(/^[\w-]+$/),products:z.array(snapshotItem).min(2).max(500)}).strict().safeParse(await jsonBody(c));
  if (!input.success || new Set(input.data.products.map(p=>p.id)).size !== input.data.products.length) return c.json({error:'Invalid product snapshot'},400);
  const source=input.data.products.find(p=>p.id===input.data.sourceId);
  if (!source) return c.json({error:'Source unavailable'},400);
  const images=source.images.filter(image=>image.trim().length>0);
  if (!images.length && source.cutout?.trim()) images.push(source.cutout);
  if (!images.length) return c.json({error:'Source has no images'},400);
  const expected=JSON.stringify(input.data.products);
  try {
    const [result]=await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE products AS p SET data=json_remove(json_set(p.data, '$.images', json(?)), '$.cutout'), updated_at=CURRENT_TIMESTAMP
        WHERE p.archived=0 AND p.id<>?
          AND (SELECT count(*) FROM products WHERE archived=0)=json_array_length(?)
          AND NOT EXISTS (
            SELECT 1 FROM products current LEFT JOIN json_each(?) expected ON json_extract(expected.value,'$.id')=current.id
            WHERE current.archived=0 AND (expected.value IS NULL
              OR COALESCE(json(json_extract(current.data,'$.images')),'[]') != json(json_extract(expected.value,'$.images'))
              OR COALESCE(json_extract(current.data,'$.cutout'),'') != COALESCE(json_extract(expected.value,'$.cutout'),''))
          )`).bind(JSON.stringify(images),input.data.sourceId,expected,expected),
      c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) SELECT ?,?,?,? WHERE changes()>0').bind(crypto.randomUUID(),c.get('adminId'),'product_images_unified',input.data.sourceId),
    ]);
    if (!result.meta.changes) return c.json({error:'Product images changed; refresh and try again'},409);
    return c.json({ok:true,count:result.meta.changes});
  } catch { return c.json({error:'Could not apply images; check image availability'},422); }
});
app.put('/api/admin/products/:id', async c => {
  const data = product.safeParse(await jsonBody(c));
  if (!data.success || data.data.id !== c.req.param('id')) return c.json({error:'Invalid product'},400);
  const p=data.data;
  try { await c.env.DB.prepare('INSERT INTO products(id,slug,category_id,data,archived) VALUES (?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET slug=excluded.slug, category_id=excluded.category_id,data=excluded.data,archived=products.archived,updated_at=CURRENT_TIMESTAMP').bind(p.id,p.slug,p.category,JSON.stringify(p)).run(); }
  catch { return c.json({error:'Product could not be saved; check slug'},409); }
  await c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'product_saved',p.id).run();
  return c.json({ok:true});
});
app.delete('/api/admin/products/:id', async c => { const result=await c.env.DB.prepare('UPDATE products SET archived=1 WHERE id=? AND archived=0').bind(c.req.param('id')).run(); if (!result.meta.changes) return c.json({error:'Not found'},404); await c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'product_archived',c.req.param('id')).run(); return c.json({ok:true}); });
// Image availability is manual display information and never reserves order stock.
app.get('/api/products/:id/image-stock', async c => {
  const id=z.string().regex(/^[\w-]{1,100}$/).safeParse(c.req.param('id')); if (!id.success) return c.json({error:'Invalid product'},400);
  const rows=await c.env.DB.prepare(`SELECT s.image_url AS image,s.size,CASE WHEN s.quantity=0 THEN 0 ELSE 1 END AS available FROM image_stock s JOIN products p ON p.id=s.product_id WHERE s.product_id=? AND p.archived=0 AND s.quantity IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(p.data,'$.sizes') n WHERE json_extract(n.value,'$.ml')=s.size) AND (EXISTS (SELECT 1 FROM json_each(p.data,'$.images') j WHERE j.value=s.image_url) OR (NOT EXISTS (SELECT 1 FROM json_each(p.data,'$.images') valid WHERE valid.type='text' AND length(trim(valid.value))>0) AND json_extract(p.data,'$.cutout')=s.image_url))`).bind(id.data).all();
  return c.json(rows.results);
});
app.get('/api/admin/products/:id/image-stock', async c => {
  const id=z.string().regex(/^[\w-]{1,100}$/).safeParse(c.req.param('id')); if(!id.success) return c.json({error:'Invalid product'},400);
  const exists=await c.env.DB.prepare('SELECT 1 FROM products WHERE id=? AND archived=0').bind(id.data).first();
  if(!exists)return c.json({error:'Product unavailable'},404);
  return c.json((await c.env.DB.prepare('SELECT image_url AS image,size,quantity FROM image_stock WHERE product_id=?').bind(id.data).all()).results);
});
app.put('/api/admin/products/:id/image-stock', async c => {
  const id=z.string().regex(/^[\w-]{1,100}$/).safeParse(c.req.param('id'));
  const entry=z.object({size:z.number().int().min(1).max(10000),quantity:z.number().int().min(0).max(1000000).nullable(),expected:z.number().int().min(0).max(1000000).nullable()}).strict();
  const input=z.object({image:z.string().min(1).max(2048),sizes:z.array(entry).min(1).max(30)}).strict().safeParse(await jsonBody(c));
  if(!id.success || !input.success || new Set(input.data.sizes.map(s=>s.size)).size!==input.data.sizes.length) return c.json({error:'Invalid image stock'},400);
  const {image,sizes}=input.data, expected=JSON.stringify(sizes);
  const [result]=await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO image_stock(product_id,image_url,size,quantity)
      SELECT ?,?,CAST(json_extract(item.value,'$.size') AS INTEGER),json_extract(item.value,'$.quantity') FROM json_each(?) item
      WHERE EXISTS (SELECT 1 FROM products p WHERE p.id=? AND p.archived=0 AND (EXISTS (SELECT 1 FROM json_each(p.data,'$.images') img WHERE img.value=?) OR (NOT EXISTS (SELECT 1 FROM json_each(p.data,'$.images') valid WHERE valid.type='text' AND length(trim(valid.value))>0) AND json_extract(p.data,'$.cutout')=?)))
      AND (SELECT count(*) FROM products p,json_each(p.data,'$.sizes') size WHERE p.id=?)=json_array_length(?)
      AND NOT EXISTS (SELECT 1 FROM json_each(?) wanted WHERE
        NOT EXISTS (SELECT 1 FROM products p,json_each(p.data,'$.sizes') size WHERE p.id=? AND json_extract(size.value,'$.ml')=json_extract(wanted.value,'$.size'))
        OR (SELECT s.quantity FROM image_stock s WHERE s.product_id=? AND s.image_url=? AND s.size=json_extract(wanted.value,'$.size')) IS NOT json_extract(wanted.value,'$.expected'))
      ON CONFLICT(product_id,image_url,size) DO UPDATE SET quantity=excluded.quantity`).bind(id.data,image,expected,id.data,image,image,id.data,expected,expected,id.data,id.data,image),
    c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) SELECT ?,?,?,? WHERE changes()>0').bind(crypto.randomUUID(),c.get('adminId'),'image_stock_updated',id.data),
  ]);
  if(result.meta.changes !== sizes.length) return c.json({error:'Image, sizes or quantities changed; refresh'},409);
  return c.json({ok:true});
});
app.get('/api/admin/inventory', async c => {
  const rows = await c.env.DB.prepare("SELECT i.product_id,i.size,i.quantity,p.data FROM inventory i JOIN products p ON p.id=i.product_id WHERE p.archived=0 AND EXISTS (SELECT 1 FROM json_each(p.data,'$.sizes') s WHERE json_extract(s.value,'$.ml')=i.size) ORDER BY p.slug,i.size").all<{product_id:string,size:number,quantity:number,data:string}>();
  return c.json(rows.results.map(({data,...row}) => ({...row,name:JSON.parse(data).name})));
});
app.put('/api/admin/inventory/:id/:size', async c => {
  const parsed=z.object({quantity:z.number().int().min(0).max(1000000),expectedQuantity:z.number().int().min(0).max(1000000)}).safeParse(await jsonBody(c));
  const size=Number(c.req.param('size'));
  if (!parsed.success || !Number.isInteger(size) || size <= 0) return c.json({error:'Invalid stock'},400);
  const result=await c.env.DB.prepare("UPDATE inventory SET quantity=? WHERE product_id=? AND size=? AND quantity=? AND EXISTS (SELECT 1 FROM products p, json_each(p.data,'$.sizes') s WHERE p.id=inventory.product_id AND p.archived=0 AND json_extract(s.value,'$.ml')=inventory.size)").bind(parsed.data.quantity,c.req.param('id'),size,parsed.data.expectedQuantity).run();
  if (!result.meta.changes) return c.json({error:'Stock changed or product unavailable; reload'},409);
  await c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'stock_updated',`${c.req.param('id')}:${size}`).run();
  return c.json({ok:true});
});
app.post('/api/admin/inventory/:id/:size/add', async c => {
  const parsed=z.object({amount:z.number().int().min(-1000000).max(1000000).refine(v=>v!==0,{message:'Amount cannot be zero'})}).safeParse(await jsonBody(c));
  const size=Number(c.req.param('size'));
  if (!parsed.success || !Number.isInteger(size) || size <= 0) return c.json({error:'Invalid increment'},400);
  const amount=parsed.data.amount;
  const result=await c.env.DB.prepare("UPDATE inventory SET quantity=quantity+? WHERE product_id=? AND size=? AND quantity+? BETWEEN 0 AND 1000000 AND EXISTS (SELECT 1 FROM products p, json_each(p.data,'$.sizes') s WHERE p.id=inventory.product_id AND p.archived=0 AND json_extract(s.value,'$.ml')=inventory.size)").bind(amount,c.req.param('id'),size,amount,amount).run();
  if (!result.meta.changes) return c.json({error:'Product unavailable or quantity would be out of range (0-1000000)'},409);
  await c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'), amount>0 ? 'stock_added' : 'stock_removed', `${c.req.param('id')}:${size}:${amount}`).run();
  const updated=await c.env.DB.prepare('SELECT quantity FROM inventory WHERE product_id=? AND size=?').bind(c.req.param('id'),size).first<{quantity:number}>();
  return c.json({ok:true, quantity: updated?.quantity ?? 0});
});
const shippingSchema = z.object({city:text(100),amount:z.number().int().min(0).max(10000000),freeThreshold:z.number().int().min(0).max(500000000).nullable()});
app.get('/api/admin/shipping', async c => c.json((await c.env.DB.prepare('SELECT city,amount,free_threshold FROM shipping_rates ORDER BY city').all()).results));
app.put('/api/admin/shipping', async c => {
  const value=shippingSchema.safeParse(await jsonBody(c)); if(!value.success) return c.json({error:'Invalid shipping rate'},400);
  const v=value.data;
  await c.env.DB.batch([c.env.DB.prepare('INSERT INTO shipping_rates VALUES(?,?,?) ON CONFLICT(city) DO UPDATE SET amount=excluded.amount,free_threshold=excluded.free_threshold').bind(v.city,v.amount,v.freeThreshold),c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'shipping_updated',v.city)]);
  return c.json({ok:true});
});
app.delete('/api/admin/shipping/:city', async c => {
  const city=text(100).safeParse(c.req.param('city')); if(!city.success) return c.json({error:'Invalid city'},400);
  const [result]=await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM shipping_rates WHERE city=?').bind(city.data),
    c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) SELECT ?,?,?,? WHERE changes()>0').bind(crypto.randomUUID(),c.get('adminId'),'shipping_deleted',city.data),
  ]);
  if(!result.meta.changes) return c.json({error:'Not found'},404);
  return c.json({ok:true});
});
const discountRule = z.object({id:z.string().uuid(),kind:z.enum(['quantity','amount']),threshold:z.number().int().min(1).max(10000000),discountAmount:z.number().int().min(1).max(10000000),enabled:z.boolean()}).strict();
app.get('/api/discount-rules', async c => c.json((await c.env.DB.prepare('SELECT id,kind,threshold,discount_amount AS discountAmount FROM discount_amount_rules WHERE enabled=1 ORDER BY kind,threshold').all()).results));
app.get('/api/admin/discount-rules', async c => c.json((await c.env.DB.prepare('SELECT id,kind,threshold,discount_amount AS discountAmount,legacy_percent AS legacyPercent,enabled FROM discount_amount_rules ORDER BY kind,threshold').all()).results));
app.put('/api/admin/discount-rules', async c => {
  const rule=discountRule.safeParse(await jsonBody(c)); if(!rule.success) return c.json({error:'Invalid discount rule'},400);
  const r=rule.data;
  await c.env.DB.batch([c.env.DB.prepare('INSERT INTO discount_amount_rules(id,kind,threshold,discount_amount,enabled) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,threshold=excluded.threshold,discount_amount=excluded.discount_amount,legacy_percent=NULL,enabled=excluded.enabled').bind(r.id,r.kind,r.threshold,r.discountAmount,r.enabled?1:0),c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'discount_rule_updated',r.id)]);
  return c.json({ok:true});
});
app.delete('/api/admin/discount-rules/:id', async c => {
  const id=z.string().uuid().safeParse(c.req.param('id')); if(!id.success) return c.json({error:'Invalid rule'},400);
  const [result]=await c.env.DB.batch([c.env.DB.prepare('DELETE FROM discount_amount_rules WHERE id=?').bind(id.data),c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) SELECT ?,?,?,? WHERE changes()>0').bind(crypto.randomUUID(),c.get('adminId'),'discount_rule_deleted',id.data)]);
  return result.meta.changes ? c.json({ok:true}) : c.json({error:'Not found'},404);
});
// Quotes are previews only; the order and database triggers revalidate everything.
async function quote(db:D1Database, city:string, subtotal:number, quantity:number) {
  const rate=await db.prepare('SELECT amount,free_threshold FROM shipping_rates WHERE city=?').bind(city).first<{amount:number,free_threshold:number|null}>();
  if (!rate) return null;
  const rule=await db.prepare("SELECT MAX(discount_amount) AS amount FROM discount_amount_rules WHERE enabled=1 AND ((kind='quantity' AND threshold<=?) OR (kind='amount' AND threshold<=?))").bind(quantity,subtotal).first<{amount:number|null}>();
  const discount=Math.min(subtotal,rule?.amount || 0);
  const shipping=rate.free_threshold!==null && subtotal-discount>=rate.free_threshold ? 0 : rate.amount;
  return {discount,shipping,total:subtotal-discount+shipping};
}

// ---- Order status emails -------------------------------------------------
// Credentials live in a dedicated store_meta key that is never exposed through
// the public storefront-config endpoint. Emails never block or fail a request.
const mailKey = 'order_email_config_v1';
const itemName = (raw: string) => { try { const parsed = JSON.parse(raw); return parsed.ar || parsed.en || raw; } catch { return raw; } };
async function readMailConfig(db: D1Database): Promise<MailConfig | null> {
  try {
    const row = await db.prepare('SELECT value FROM store_meta WHERE key=?').bind(mailKey).first<{ value: string }>();
    if (!row) return null;
    return parseMailConfig(JSON.parse(row.value));
  } catch { return null; }
}
async function auditAction(db: D1Database, action: string, targetId: string): Promise<void> {
  try { await db.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(), 'system', action, targetId.slice(0, 500)).run(); } catch { /* logging must never break a response */ }
}
async function supportContact(db: D1Database): Promise<string | null> {
  try {
    const row = await db.prepare("SELECT value FROM store_meta WHERE key='storefront_settings_v1'").first<{ value: string }>();
    const data = row ? JSON.parse(row.value)?.data as { whatsapp?: string } | undefined : undefined;
    const phone = typeof data?.whatsapp === 'string' ? data.whatsapp.replace(/\D/g, '') : '';
    return phone ? `https://wa.me/${phone}` : null;
  } catch { return null; }
}
function queueEmailTask(c: Context<Env>, task: () => Promise<void>): void {
  const run = task().catch(() => {});
  try { c.executionCtx.waitUntil(run); } catch { void run; }
}
async function dispatchOrderEmail(db: D1Database, config: MailConfig, to: string, content: { subject: string; text: string }, orderId: string): Promise<void> {
  try {
    await sendMail(config, { to, ...content }, socketConnect);
    await auditAction(db, 'order_email_sent', orderId);
  } catch (error) {
    await auditAction(db, 'order_email_failed', `${orderId}:${String(error).replace(/\s+/g, ' ').slice(0, 120)}`);
  }
}
app.post('/api/quote', async c => {
  const input=z.object({city:text(100),items:z.array(z.object({productId:text(100),ml:z.number().int().positive(),qty:z.number().int().min(1).max(20)})).min(1).max(50)}).strict().safeParse(await jsonBody(c));
  if(!input.success) return c.json({error:'Invalid quote'},400);
  let subtotal=0; const seen=new Set<string>(); const prices=[];
  for (const item of input.data.items) {
    const k=`${item.productId}:${item.ml}`;if(seen.has(k))return c.json({error:'Duplicate item'},400);seen.add(k);
    const row=await c.env.DB.prepare('SELECT data FROM products WHERE id=? AND archived=0').bind(item.productId).first<{data:string}>();
    if(!row)return c.json({error:'Product unavailable'},400);
    const p=product.safeParse(JSON.parse(row.data)); const size=p.success && p.data.sizes.find(s=>s.ml===item.ml);
    if(!size)return c.json({error:'Size unavailable'},400);
    subtotal+=size.price*item.qty;prices.push({productId:item.productId,ml:item.ml,price:size.price});
  }
  const value=await quote(c.env.DB,input.data.city,subtotal,input.data.items.reduce((sum,item)=>sum+item.qty,0));
  if(!value)return c.json({error:'Shipping unavailable'},400);
  return c.json({subtotal,...value,prices});
});
app.post('/api/track', async c => {
  const data=z.object({token:z.string().uuid()}).safeParse(await jsonBody(c)); if(!data.success) return c.json({error:'Not found'},404);
  const row=await c.env.DB.prepare("SELECT id,status,created_at, EXISTS(SELECT 1 FROM audit_log WHERE action='order_status:confirmed' AND target_id=orders.id) AS confirmed FROM orders WHERE tracking_hash=?").bind(await sha('track:'+data.data.token)).first();
  return row ? c.json(row) : c.json({error:'Not found'},404);
});
app.post('/api/orders', async c => {
  const key = c.req.header('Idempotency-Key');
  if (!key || !/^[a-f0-9-]{36}$/i.test(key)) return c.json({error:'Idempotency key required'},400);
  const data=order.safeParse(await jsonBody(c)); if (!data.success) return c.json({error:'Invalid order'},400);
  const requestHash = await sha(JSON.stringify(data.data));
  const previous = await c.env.DB.prepare('SELECT id,subtotal,shipping,discount,request_hash FROM orders WHERE idempotency_key=?').bind(key).first<{id:string,subtotal:number,shipping:number,discount:number,request_hash:string}>();
  if (previous) return previous.request_hash === requestHash ? c.json({id:previous.id,subtotal:previous.subtotal,shipping:previous.shipping,discount:previous.discount,total:previous.subtotal-previous.discount+previous.shipping,trackingToken:key},200) : c.json({error:'Idempotency key reused'},409);
  const seen = new Set<string>(); const rows: {id:string;name:string;ml:number;price:number;qty:number}[] = [];
  const changed: {productId:string;ml:number;price:number}[] = [];
  for (const item of data.data.items) {
    const itemKey = `${item.productId}:${item.ml}`; if(seen.has(itemKey)) return c.json({error:'Duplicate item'},400); seen.add(itemKey);
    const row=await c.env.DB.prepare('SELECT data FROM products WHERE id=? AND archived=0').bind(item.productId).first<{data:string}>();
    if (!row) return c.json({error:'Product unavailable'},400);
    const p=product.safeParse(JSON.parse(row.data)); const size=p.success && p.data.sizes.find(x=>x.ml===item.ml);
    if (!p.success || !size) return c.json({error:'Size unavailable'},400);
    if (item.expectedPrice !== size.price) changed.push({productId:item.productId,ml:item.ml,price:size.price});
    rows.push({id:item.productId,name:JSON.stringify(p.data.name),ml:item.ml,price:size.price,qty:item.qty});
  }
  if (changed.length) return c.json({error:'Prices changed',changed},409);
  const id=crypto.randomUUID(), customer=data.data.customer, subtotal=rows.reduce((sum,x)=>sum+x.price*x.qty,0);
  const calculated=await quote(c.env.DB,customer.city,subtotal,rows.reduce((sum,item)=>sum+item.qty,0));
  if (!calculated || calculated.shipping!==data.data.expectedShipping || calculated.discount!==data.data.expectedDiscount) return c.json({error:'Shipping or discount changed'},409);
  try {
    await c.env.DB.batch([c.env.DB.prepare('INSERT INTO checkout_amount_context(order_id,quantity) VALUES (?,?)').bind(id,rows.reduce((sum,item)=>sum+item.qty,0)), c.env.DB.prepare('INSERT INTO orders(id,customer_name,phone,customer_email,city,address,note,subtotal,idempotency_key,request_hash,stock_reserved,shipping,discount,coupon_code,tracking_hash) VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?,NULL,?)').bind(id,customer.name,customer.phone,customer.email ?? null,customer.city,customer.address,customer.note,subtotal,key,requestHash,calculated.shipping,calculated.discount,await sha('track:'+key)), ...(customer.additionalPhone ? [c.env.DB.prepare('INSERT INTO order_contacts(order_id,additional_phone) VALUES (?,?)').bind(id,customer.additionalPhone)] : []), ...rows.map(x=>c.env.DB.prepare('INSERT INTO order_items VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,x.id,x.name,x.ml,x.price,x.qty)), c.env.DB.prepare('DELETE FROM checkout_amount_context WHERE order_id=?').bind(id)]);
  } catch (error) {
    const existing = await c.env.DB.prepare('SELECT id,subtotal,shipping,discount,request_hash FROM orders WHERE idempotency_key=?').bind(key).first<{id:string,subtotal:number,shipping:number,discount:number,request_hash:string}>();
    if (!existing) { const message=String(error); if (message.includes('insufficient_stock')) return c.json({error:'Insufficient stock',code:'OUT_OF_STOCK'},409); if (message.includes('product_changed') || message.includes('discount_changed') || message.includes('shipping_changed')) return c.json({error:'Product price, shipping or discount changed'},409); throw error; }
    return existing.request_hash === requestHash ? c.json({id:existing.id,subtotal:existing.subtotal,shipping:existing.shipping,discount:existing.discount,total:existing.subtotal-existing.discount+existing.shipping,trackingToken:key},200) : c.json({error:'Idempotency key reused'},409);
  }
  // Order-received email: queued after the response so it can never delay or fail the order.
  if (customer.email) {
    const orderEmail: OrderEmailOrder = {
      id, customerName: customer.name, phone: customer.phone, city: customer.city, address: customer.address,
      subtotal, shipping: calculated.shipping, discount: calculated.discount,
      items: rows.map(x => ({ name: itemName(x.name), ml: x.ml, qty: x.qty, price: x.price })),
      trackingUrl: `${new URL(c.req.url).origin}/#/track/${key}`,
    };
    queueEmailTask(c, async () => {
      const config = await readMailConfig(c.env.DB);
      if (!config?.enabled) return;
      const support = await supportContact(c.env.DB);
      await dispatchOrderEmail(c.env.DB, config, customer.email, buildOrderReceivedEmail(orderEmail, support), id);
    });
  }
  return c.json({id,subtotal,...calculated,trackingToken:key},201);
});
app.get('/api/admin/orders', async c => {
  const page = Math.min(Math.max(Number.parseInt(c.req.query('page') || '1',10) || 1,1),10000);
  const status = c.req.query('status') || '', q = (c.req.query('q') || '').trim().slice(0,100);
  if (status && !['new','confirmed','shipped','completed','cancelled'].includes(status)) return c.json({error:'Invalid status'},400);
  const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const filter = "WHERE NOT EXISTS (SELECT 1 FROM hidden_studio_orders h WHERE h.order_id=orders.id) AND (?='' OR status=?) AND (?='' OR id LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR customer_email LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM order_contacts WHERE order_id=orders.id AND additional_phone LIKE ? ESCAPE '\\'))";
  const orders=(await c.env.DB.prepare(`SELECT orders.*, (SELECT additional_phone FROM order_contacts WHERE order_id=orders.id) AS additional_phone FROM orders ${filter} ORDER BY created_at DESC,id DESC LIMIT 21 OFFSET ?`).bind(status,status,q,pattern,pattern,pattern,pattern,(page-1)*20).all()).results;
  const hasMore = orders.length > 20; if (hasMore) orders.pop();
  const ids=orders.map(o=>o.id); const items=ids.length ? (await c.env.DB.prepare(`SELECT * FROM order_items WHERE order_id IN (${ids.map(()=>'?').join(',')})`).bind(...ids).all()).results : [];
  return c.json({orders,items,page,hasMore});
});
// Hiding is owner-only and deliberately leaves the order, stock and tracking intact.
app.delete('/api/admin/orders/:id', async c => {
  if (c.get('role') !== 'owner') return c.json({error:'Forbidden'},403);
  const id=z.string().regex(/^[\w-]{1,100}$/).safeParse(c.req.param('id'));
  if (!id.success) return c.json({error:'Invalid order'},400);
  const [result]=await c.env.DB.batch([
    c.env.DB.prepare('INSERT OR IGNORE INTO hidden_studio_orders(order_id) SELECT id FROM orders WHERE id=?').bind(id.data),
    c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) SELECT ?,?,?,? WHERE changes()>0').bind(crypto.randomUUID(),c.get('adminId'),'order_hidden',id.data),
  ]);
  return result.meta.changes ? c.json({ok:true}) : c.json({error:'Not found or already hidden'},404);
});
app.patch('/api/admin/orders/:id', async c => {
  const data=z.object({status:z.enum(['new','confirmed','shipped','completed','cancelled'])}).safeParse(await jsonBody(c)); if(!data.success) return c.json({error:'Invalid status'},400);
  let r; try { [r]=await c.env.DB.batch([
    c.env.DB.prepare('UPDATE orders SET status=? WHERE id=? AND NOT EXISTS (SELECT 1 FROM hidden_studio_orders WHERE order_id=orders.id)').bind(data.data.status,c.req.param('id')),
    c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) SELECT ?,?,?,? WHERE changes()>0').bind(crypto.randomUUID(),c.get('adminId'),`order_status:${data.data.status}`,c.req.param('id')),
  ]); } catch (error) { if (String(error).includes('cancelled_order_is_final')) return c.json({error:'Cancelled orders cannot be reopened'},409); throw error; }
  if (!r.meta.changes) return c.json({error:'Not found'},404);
  // Status-update email: queued so the admin response stays instant.
  queueEmailTask(c, async () => {
    const order = await c.env.DB.prepare('SELECT id, customer_name, phone, city, address, customer_email, subtotal, shipping, discount FROM orders WHERE id=?').bind(c.req.param('id')).first<{ id: string; customer_name: string; phone: string; city: string; address: string; customer_email: string | null; subtotal: number; shipping: number; discount: number }>();
    if (!order?.customer_email) return;
    const config = await readMailConfig(c.env.DB);
    if (!config?.enabled) return;
    const items = await c.env.DB.prepare('SELECT name,size,unit_price,quantity FROM order_items WHERE order_id=?').bind(order.id).all<{ name: string; size: number; unit_price: number; quantity: number }>();
    const orderEmail: OrderEmailOrder = {
      id: order.id, customerName: order.customer_name, phone: order.phone, city: order.city, address: order.address,
      subtotal: order.subtotal, shipping: order.shipping, discount: order.discount,
      items: items.results.map(row => ({ name: itemName(row.name), ml: row.size, qty: row.quantity, price: row.unit_price })),
    };
    const support = await supportContact(c.env.DB);
    await dispatchOrderEmail(c.env.DB, config, order.customer_email, buildOrderStatusEmail(orderEmail, data.data.status, support), order.id);
  });
  return c.json({ok:true});
});
// ---- Studio email (SMTP) settings: owner-managed, never publicly readable ----
const mailConfigInput = z.object({
  enabled: z.boolean(),
  host: z.string().trim().max(200).toLowerCase().regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/),
  port: z.number().int().min(1).max(65535),
  user: z.string().trim().max(254).toLowerCase().regex(EMAIL_PATTERN),
  pass: z.string().max(200),
  from: z.string().trim().max(254).toLowerCase().regex(EMAIL_PATTERN),
  fromName: z.string().trim().max(60),
}).strict();
app.get('/api/admin/order-email', async c => c.json(maskMailConfig(await readMailConfig(c.env.DB))));
app.put('/api/admin/order-email', async c => {
  const input = mailConfigInput.safeParse(await jsonBody(c));
  if (!input.success) return c.json({ error: 'Invalid email settings' }, 400);
  const data = input.data;
  let pass = data.pass;
  if (!pass) {
    // An empty password keeps the stored one so other fields can be edited freely.
    const existing = await readMailConfig(c.env.DB);
    if (!existing?.pass) return c.json({ error: 'SMTP password required' }, 400);
    pass = existing.pass;
  }
  const config: MailConfig = { enabled: data.enabled, host: data.host, port: data.port, user: data.user, pass, from: data.from, fromName: data.fromName.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || 'VLOR' };
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO store_meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(mailKey, JSON.stringify(config)),
    c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(), c.get('adminId'), 'order_email_config_updated', data.host),
  ]);
  return c.json({ ok: true, ...maskMailConfig(config) });
});
app.post('/api/admin/order-email/test', async c => {
  const input = z.object({ to: z.string().trim().max(254).regex(EMAIL_PATTERN) }).strict().safeParse(await jsonBody(c));
  if (!input.success) return c.json({ error: 'Invalid email address' }, 400);
  const config = await readMailConfig(c.env.DB);
  if (!config) return c.json({ error: 'Save the email settings first' }, 400);
  try {
    await sendMail(config, { to: input.data.to, subject: 'رسالة تجريبية من VLOR 🌿', text: 'دي رسالة تجريبية للتأكد إن إعدادات إيميل الطلبات شغالة.\nتحديثات حالة الطلبات هتوصلك على البريد ده.\n\nVLOR 🌿' }, socketConnect);
  } catch (error) {
    await auditAction(c.env.DB, 'order_email_test_failed', String(error).replace(/\s+/g, ' ').slice(0, 120));
    return c.json({ error: 'SMTP test failed' }, 502);
  }
  await auditAction(c.env.DB, 'order_email_test_sent', input.data.to);
  return c.json({ ok: true });
});
const imageKey = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const maxImageBytes = 1_000_000;
const maxMultipartBytes = 1_050_000;
const toBase64 = (bytes: Uint8Array): string => {
  const native = (bytes as unknown as { toBase64?: () => string }).toBase64;
  if (typeof native === 'function') return native.call(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const fromBase64 = (b64: string): Uint8Array<ArrayBuffer> => {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (typeof native === 'function') {
    const decoded = native.call(Uint8Array, b64);
    const out = new Uint8Array(decoded.byteLength);
    out.set(decoded);
    return out;
  }
  const binary = atob(b64), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};
app.get('/api/admin/images', async c => {
  const cursor=c.req.query('cursor') || '';
  if (cursor && !imageKey.test(cursor)) return c.json({error:'Invalid cursor'},400);
  const rows=(await c.env.DB.prepare(`SELECT key,size,created_at AS uploaded, EXISTS(SELECT 1 FROM image_variants v WHERE v.image_key=images.key AND v.variant='small-v1') AS has_small, EXISTS(SELECT 1 FROM image_variants v WHERE v.image_key=images.key AND v.variant='large-v1') AS has_large FROM images WHERE key>? ORDER BY key LIMIT 101`).bind(cursor).all<{key:string,size:number,uploaded:string}>()).results;
  const more=rows.length>100;
  if (more) rows.pop();
  return c.json({images:rows,cursor:more ? rows[rows.length-1].key : null});
});
const detectImageType = (bytes:Uint8Array):string|null => bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff ? 'image/jpeg' : bytes[0]===0x89 && bytes[1]===0x50 && bytes[2]===0x4e && bytes[3]===0x47 && bytes[4]===0x0d && bytes[5]===0x0a && bytes[6]===0x1a && bytes[7]===0x0a ? 'image/png' : String.fromCharCode(...bytes.slice(0,4))==='RIFF' && String.fromCharCode(...bytes.slice(8,12))==='WEBP' ? 'image/webp' : null;
const edgeCache = (): Cache | undefined => (typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined);
const deleteImage = async (c: Context<Env>) => {
  const key=c.req.param('key') ?? ''; if(!imageKey.test(key)) return c.json({error:'Invalid key'},400);
  // The reference check, tombstone, audit entry and deletion share one D1
  // transaction. Product triggers prevent later references to a tombstoned key.
  const results=await c.env.DB.batch([
    c.env.DB.prepare("INSERT OR IGNORE INTO deleted_images(key) SELECT ? WHERE EXISTS (SELECT 1 FROM images WHERE key=?) AND NOT EXISTS (SELECT 1 FROM products p WHERE instr(COALESCE(json_extract(p.data,'$.cutout'),''),'/api/images/' || ?)>0 OR EXISTS (SELECT 1 FROM json_each(p.data,'$.images') j WHERE instr(j.value,'/api/images/' || ?)>0))").bind(key,key,key,key),
    c.env.DB.prepare("INSERT INTO audit_log(id,admin_id,action,target_id) SELECT ?,?,'image_deleted',? WHERE EXISTS (SELECT 1 FROM images WHERE key=?) AND EXISTS (SELECT 1 FROM deleted_images WHERE key=?)").bind(crypto.randomUUID(),c.get('adminId'),key,key,key),
    c.env.DB.prepare('DELETE FROM images WHERE key=? AND EXISTS (SELECT 1 FROM deleted_images WHERE key=?)').bind(key,key)
  ]);
  if (results[2].meta.changes) {
    await edgeCache()?.delete(new Request(new URL(`/api/images/${key}`, c.req.url).toString(), { method: 'GET' }));
    return c.json({ok:true});
  }
  const existing=await c.env.DB.prepare('SELECT key FROM images WHERE key=?').bind(key).first();
  return existing ? c.json({error:'Image is referenced by a product'},409) : c.json({error:'Not found'},404);
};
app.delete('/api/admin/images/:key', deleteImage);
app.delete('/api/images/:key', adminGuard, deleteImage);
const uploadImage = async (c: Context<Env>) => {
  if (!c.req.header('Content-Type')?.toLowerCase().startsWith('multipart/form-data;')) return c.json({error:'Invalid upload'},400);
  const contentLength = Number(c.req.header('Content-Length') || 0);
  if (contentLength > maxMultipartBytes) return c.json({error:'Image upload too large (max 1 MB)'},413);
  // Enforce the limit while reading, including for requests without Content-Length.
  const reader=c.req.raw.body?.getReader();
  if (!reader) return c.json({error:'Invalid upload'},400);
  const chunks: Uint8Array[]=[]; let length=0;
  try {
    for (;;) {
      const {done,value}=await reader.read(); if(done) break;
      length+=value.byteLength;
      if(length>maxMultipartBytes) { await reader.cancel(); return c.json({error:'Image upload too large (max 1 MB)'},413); }
      chunks.push(value);
    }
  } catch { return c.json({error:'Invalid upload'},400); }
  const body=new Uint8Array(length); let offset=0;
  for(const chunk of chunks) {body.set(chunk,offset);offset+=chunk.byteLength;}
  let form: FormData;
  try { form=await new Response(body,{headers:{'Content-Type':c.req.header('Content-Type')!}}).formData(); }
  catch { return c.json({error:'Invalid upload'},400); }
  const files=form.getAll('file'); const file=files[0];
  if (files.length!==1 || !(file instanceof File) || file.size<12) return c.json({error:'Invalid image'},400);
  if (file.size>maxImageBytes) return c.json({error:'Image exceeds 1 MB limit'},413);
  const bytes=new Uint8Array(await file.arrayBuffer());
  const type=detectImageType(bytes);
  if (!type) return c.json({error:'Only JPEG, PNG and WebP are supported'},400);
  const key=crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO images(key,content_type,data_base64,size) VALUES(?,?,?,?)').bind(key,type,toBase64(bytes),bytes.length),
    c.env.DB.prepare('INSERT INTO audit_log(id,admin_id,action,target_id) VALUES(?,?,?,?)').bind(crypto.randomUUID(),c.get('adminId'),'image_uploaded',key)
  ]);
  return c.json({id:key,url:`/api/images/${key}`},201);
};
app.post('/api/admin/images', uploadImage);
app.post('/api/images', adminGuard, uploadImage);
// Immutable, owner-generated derivatives are additive; originals and product URLs never change.
app.put('/api/admin/images/:key/variants/:variant', async c => {
  const key=c.req.param('key'), variant=c.req.param('variant');
  if (!imageKey.test(key) || !['small-v1','large-v1'].includes(variant)) return c.json({error:'Invalid image variant'},400);
  const max=350000;
  if (Number(c.req.header('Content-Length') || 0)>max) return c.json({error:'Variant too large'},413);
  const reader=c.req.raw.body?.getReader(); if(!reader)return c.json({error:'Invalid image'},400);
  const parts:Uint8Array[]=[];let length=0;
  try { for (;;) {const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>max){await reader.cancel();return c.json({error:'Variant too large'},413);}parts.push(value);} }
  catch { return c.json({error:'Invalid image'},400); }
  const bytes=new Uint8Array(length);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}
  const type=length>=12 ? detectImageType(bytes) : null;
  if(!type)return c.json({error:'Invalid image'},400);
  const result=await c.env.DB.prepare(`INSERT INTO image_variants(image_key,variant,content_type,data_base64,size)
    SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM images WHERE key=? AND size>?) AND NOT EXISTS (SELECT 1 FROM deleted_images WHERE key=?)
    ON CONFLICT(image_key,variant) DO NOTHING`).bind(key,variant,type,toBase64(bytes),length,key,length,key).run();
  if(result.meta.changes)return c.json({ok:true},201);
  const existing=await c.env.DB.prepare('SELECT 1 FROM images WHERE key=? AND NOT EXISTS (SELECT 1 FROM deleted_images WHERE key=?)').bind(key,key).first();
  return existing ? c.json({ok:true}) : c.json({error:'Image not found'},404);
});
app.get('/api/images/:key', async c => {
  const key=c.req.param('key');
  if(!imageKey.test(key)) { c.header('Cache-Control','no-store'); return c.notFound(); }
  // Check tombstones before the edge cache, including images removed in bulk.
  const deleted = await c.env.DB.prepare('SELECT 1 FROM deleted_images WHERE key=?').bind(key).first();
  if (deleted) { c.header('Cache-Control','no-store'); return c.notFound(); }
  const variant=c.req.query('variant');
  if(variant && !['small-v1','large-v1'].includes(variant)) { c.header('Cache-Control','no-store');return c.json({error:'Invalid image variant'},400); }
  const cacheUrl = new URL(`/api/images/${key}`, c.req.url);
  if(variant)cacheUrl.searchParams.set('variant',variant);
  const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
  const cache = edgeCache();
  const cached = await cache?.match(cacheKey);
  if (cached) return cached;
  const image=variant ? await c.env.DB.prepare('SELECT content_type,data_base64 FROM image_variants WHERE image_key=? AND variant=?').bind(key,variant).first<{content_type:string,data_base64:string}>() : null;
  const chosen=image ?? await c.env.DB.prepare('SELECT content_type,data_base64 FROM images WHERE key=?').bind(key).first<{content_type:string,data_base64:string}>();
  if(!chosen) { c.header('Cache-Control','no-store'); return c.notFound(); }
  // Never cache a missing derivative: it may be generated later.
  const bytes=fromBase64(chosen.data_base64);
  const res = new Response(bytes, {
    headers: {
      'Content-Type': chosen.content_type,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': variant && !image ? 'no-store' : 'public, max-age=31536000, immutable',
    },
  });
  if (cache && (!variant || image)) await cache.put(cacheKey, res.clone());
  return res;
});
app.all('/api/*', c => c.json({error:'Not found'},404));
export default app;
