import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const worker = readFileSync('worker/index.ts', 'utf8');
const emailModule = readFileSync('worker/email.ts', 'utf8');
const socketModule = readFileSync('worker/socket.ts', 'utf8');

// ---- Static wiring checks -------------------------------------------------
assert.ok(readFileSync('migrations/0027_order_email.sql', 'utf8').includes('ALTER TABLE orders ADD COLUMN customer_email'), 'migration adds customer_email');
assert.match(worker, /email: z\.preprocess\(/, 'order schema accepts an optional email');
assert.match(worker, /INSERT INTO orders\(id,customer_name,phone,customer_email/, 'orders INSERT stores customer_email');
assert.match(worker, /customer_email LIKE \? ESCAPE/, 'studio order search covers the email');
assert.match(worker, /app\.get\('\/api\/admin\/order-email'/, 'settings read endpoint');
assert.match(worker, /app\.put\('\/api\/admin\/order-email'/, 'settings write endpoint');
assert.match(worker, /app\.post\('\/api\/admin\/order-email\/test'/, 'settings test-send endpoint');
for (const action of ['order_email_sent', 'order_email_failed', 'order_email_config_updated', 'order_email_test_sent']) assert.ok(worker.includes(`'${action}'`), `audit trail logs ${action}`);
assert.match(worker, /queueEmailTask\(c, async \(\) =>/, 'emails are queued off the response path');
assert.ok(worker.includes('buildOrderReceivedEmail') && worker.includes('buildOrderStatusEmail'), 'received + status emails are sent');
assert.ok(!/from 'cloudflare:sockets'/.test(emailModule), 'email module stays pure and testable');
assert.match(socketModule, /await import\('cloudflare:sockets'\)/, 'worker connects through workerd sockets');

const checkout = readFileSync('src/components/cart/CheckoutSheet.tsx', 'utf8');
for (const part of ['type="email"', 'isValidEmail', 'الإيميل (اختياري)', 'autoComplete="email"', 'email:(customer.email', '📩']) assert.ok(checkout.includes(part), `checkout collects the email (${part})`);
const profile = readFileSync('src/lib/localProfile.ts', 'utf8');
assert.match(profile, /email:string/, 'profile details carry the email');
assert.match(profile, /key === 'email' && \(value === undefined/, 'profiles saved before the email field stay valid');
const messaging = readFileSync('src/lib/messaging.ts', 'utf8');
assert.match(messaging, /email\?: string/, 'OrderCustomer carries an email');
assert.match(messaging, /الإيميل: \$\{customer\.email/, 'copied orders include the email');
const orders = readFileSync('src/pages/Admin/Orders.tsx', 'utf8');
assert.ok(orders.includes('customer_email') && orders.includes('mailto:'), 'studio orders show the email');
const settingsUi = readFileSync('src/pages/Admin/OrderEmailSettings.tsx', 'utf8');
for (const part of ['/api/admin/order-email', 'App Password', 'كلمات مرور التطبيقات', 'رسالة تجريبية']) assert.ok(settingsUi.includes(part), `studio email settings include ${part}`);
assert.ok(readFileSync('src/pages/Admin/AdminPage.tsx', 'utf8').includes('<OrderEmailSettings />'), 'settings tab renders the email section');

// ---- Unit tests over the real email module --------------------------------
const bundled = await build({ entryPoints: ['worker/email.ts'], bundle: true, platform: 'neutral', format: 'esm', write: false });
const email = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

const config = { enabled: true, host: 'smtp.gmail.com', port: 587, user: 'store@gmail.com', pass: 'apppassword1234', from: 'store@gmail.com', fromName: 'VLOR' };
const parsed = email.parseMailConfig({ ...config });
assert.ok(parsed && parsed.enabled && parsed.port === 587);
for (const broken of [
  { ...config, host: 'not a host' },
  { ...config, port: 0 },
  { ...config, user: 'nope' },
  { ...config, pass: '' },
  { ...config, from: 'store@ gmail.com' },
  null,
]) assert.equal(email.parseMailConfig(broken), null, 'invalid configs are rejected');
assert.equal(email.maskMailConfig(config).hasPass, true);
assert.equal('pass' in email.maskMailConfig(config), false, 'password is never returned');
assert.equal(email.maskMailConfig(null).host, 'smtp.gmail.com');

const order = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', customerName: 'منة', phone: '01012345678',
  city: 'Cairo', address: 'شارع التسعين شقة 4', subtotal: 300, shipping: 30, discount: 20,
  items: [{ name: 'ورد ليلي', ml: 50, qty: 2, price: 150 }], trackingUrl: 'https://vlor.test/#/track/tok',
};
const received = email.buildOrderReceivedEmail(order, 'https://wa.me/201276163222');
assert.ok(received.subject.includes('aaaaaaaa'), 'received subject carries the order id');
assert.ok(received.text.includes('تم استلام طلبك') && received.text.includes('310 ج.م') && received.text.includes(order.trackingUrl) && received.text.includes('https://wa.me/201276163222'), 'received body is complete');
const status = email.buildOrderStatusEmail({ ...order, trackingUrl: null }, 'shipped', null);
assert.ok(status.subject.includes('تم الشحن') && status.text.includes('رقم الطلب') && status.text.includes('رابط التتبع'), 'status email carries the label and a tracking hint');
const cancelled = email.buildOrderStatusEmail(order, 'cancelled', null);
assert.ok(cancelled.text.includes('ملغى'));

// A scripted SMTP server simulating Gmail over STARTTLS.
const enc = new TextEncoder(), dec = new TextDecoder();
function simulateServer({ authOk = true } = {}) {
  const state = { written: [], closed: 0, tlsUpgrades: 0 };
  const respond = (text) => {
    const cmd = text.replace(/\r?\n$/, '');
    if (cmd.startsWith('EHLO')) return '250-vlor.test greets you\r\n250-SIZE 35882577\r\n250-AUTH LOGIN PLAIN\r\n250-STARTTLS\r\n250 SMTPUTF8';
    if (cmd === 'STARTTLS') return '220 2.0.0 Ready to start TLS';
    if (cmd === 'AUTH LOGIN') return '334 VXNlcm5hbWU6';
    if (cmd === btoa(config.user)) return '334 UGFzc3dvcmQ6';
    if (cmd === btoa(config.pass)) return authOk ? '235 2.7.0 Accepted' : '535 5.7.8 Bad credentials';
    if (cmd.startsWith('MAIL FROM')) return '250 2.1.0 OK';
    if (cmd.startsWith('RCPT TO')) return '250 2.1.5 OK';
    if (cmd === 'DATA') return '354 go ahead';
    if (cmd === '.') return '250 2.0.0 queued';
    if (cmd === 'QUIT') return '221 2.0.0 bye';
    return undefined; // the MIME body itself gets no reply
  };
  const makeSide = ({ greet = false } = {}) => {
    let controller;
    const readable = new ReadableStream({ start(c) { controller = c; if (greet) c.enqueue(enc.encode('220 vlor.test ESMTP ready\r\n')); } });
    const writable = new WritableStream({ write(chunk) {
      state.written.push(dec.decode(chunk));
      const reply = respond(dec.decode(chunk));
      if (reply !== undefined) controller.enqueue(enc.encode(`${reply}\r\n`));
    } });
    const socket = {
      readable, writable,
      startTls: async () => { state.tlsUpgrades++; return makeSide().socket; },
      close() { state.closed++; },
    };
    return { socket, controller };
  };
  return { state, connect: async () => makeSide({ greet: true }).socket };
}

const { state, connect } = simulateServer();
await email.sendMail(config, { to: 'customer@gmail.com', subject: 'تحديث حالة طلبك في VLOR — تم الشحن', text: 'أهلًا 🌿\nتم الشحن.' }, connect);
const commands = state.written.map((entry) => entry.replace(/\r\n$/, ''));
const mime = commands.find((entry) => entry.includes('Subject:'));
assert.deepEqual(commands, [
  'EHLO gmail.com', 'STARTTLS', 'EHLO gmail.com', 'AUTH LOGIN',
  btoa(config.user), btoa(config.pass), `MAIL FROM:<${config.from}>`, 'RCPT TO:<customer@gmail.com>', 'DATA', mime, '.', 'QUIT',
], 'the SMTP conversation follows RFC order with STARTTLS');
assert.equal(state.tlsUpgrades, 1, 'the socket upgrades to TLS before AUTH');
assert.equal(state.closed, 1, 'the socket closes afterwards');
assert.ok(mime && mime.startsWith('From: =?UTF-8?B?') && mime.includes('To: <customer@gmail.com>') && mime.includes('Content-Transfer-Encoding: base64'), 'MIME headers are well formed');

// Implicit TLS (port 465) skips STARTTLS.
const direct = simulateServer();
await email.sendMail({ ...config, port: 465 }, { to: 'customer@gmail.com', subject: 'x', text: 'y' }, direct.connect);
assert.equal(direct.state.tlsUpgrades, 0, 'port 465 never calls STARTTLS');
assert.ok(!direct.state.written.some((entry) => entry.startsWith('STARTTLS')), 'no STARTTLS command on implicit TLS');

// Bad credentials surface as a rejected promise.
const bad = simulateServer({ authOk: false });
await assert.rejects(
  () => email.sendMail(config, { to: 'customer@gmail.com', subject: 'x', text: 'y' }, bad.connect),
  /SMTP AUTH failed \(535\)/,
  'auth failures are reported clearly',
);

console.log('Order emails: schema, storage, studio settings, SMTP conversation, TLS modes and Arabic content passed.');
