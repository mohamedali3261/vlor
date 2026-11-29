/**
 * Order status emails: a minimal SMTP client plus the Arabic message builders.
 * The socket connect function is injected, so tests can simulate the whole
 * conversation without any network access or workerd-specific imports.
 */

export type MailConfig = {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  fromName: string;
};

export type PublicMailConfig = { enabled: boolean; host: string; port: number; user: string; from: string; fromName: string; hasPass: boolean };

export type MailMessage = { to: string; subject: string; text: string };

export type SmtpSocket = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  startTls(): Promise<SmtpSocket>;
  close(): void;
};

export type SocketConnect = (address: string, options: { secureTransport: 'on' | 'starttls'; allowHalfOpen: boolean }) => Promise<SmtpSocket>;

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function isValidEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length <= 254 && EMAIL_PATTERN.test(trimmed);
}

/** Parse and fully validate a stored configuration; null when unusable. */
export function parseMailConfig(input: unknown): MailConfig | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const text = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string).trim() : '');
  const host = text('host').toLowerCase();
  const user = text('user').toLowerCase();
  const from = text('from').toLowerCase();
  const pass = typeof raw.pass === 'string' ? raw.pass : '';
  const port = raw.port;
  const fromName = text('fromName').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 60) || 'VLOR';
  if (!HOST_PATTERN.test(host)) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!isValidEmail(user) || !isValidEmail(from) || !pass) return null;
  return { enabled: raw.enabled === true, host, port, user, pass, from, fromName };
}

/** Everything an admin may see — never the password. */
export function maskMailConfig(config: MailConfig | null): PublicMailConfig {
  if (!config) return emptyPublicMailConfig();
  const { pass, ...rest } = config;
  return { ...rest, hasPass: pass.length > 0 };
}

export function emptyPublicMailConfig(): PublicMailConfig {
  return { enabled: false, host: 'smtp.gmail.com', port: 465, user: '', from: '', fromName: 'VLOR', hasPass: false };
}

const encoder = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const utf8Base64 = (value: string) => toBase64(encoder.encode(value));
const encodedWord = (value: string) => `=?UTF-8?B?${utf8Base64(value)}?=`;

function mimeMessage(config: MailConfig, message: MailMessage, timestamp: number): string {
  const body = utf8Base64(message.text);
  const bodyLines: string[] = [];
  for (let i = 0; i < body.length; i += 76) bodyLines.push(body.slice(i, i + 76));
  return [
    `From: ${encodedWord(config.fromName)} <${config.from}>`,
    `To: <${message.to}>`,
    `Subject: ${encodedWord(message.subject)}`,
    `Date: ${new Date(timestamp).toUTCString().replace(/ GMT$/, ' +0000')}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    ...bodyLines,
  ].join('\r\n');
}

type Reply = { code: number; text: string };

/** Buffered reply reader and command writer over one socket stream. */
class SmtpSession {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private decoder = new TextDecoder();
  private pending = '';
  private constructor(socket: SmtpSocket) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }
  static open(socket: SmtpSocket) {
    return new SmtpSession(socket);
  }
  private async nextLine(deadline: number): Promise<string> {
    for (;;) {
      const end = this.pending.indexOf('\r\n');
      if (end !== -1) {
        const line = this.pending.slice(0, end);
        this.pending = this.pending.slice(end + 2);
        return line;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('SMTP reply timeout');
      const chunk = await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SMTP reply timeout')), remaining);
        this.reader.read().then(
          (result) => { clearTimeout(timer); resolve(result); },
          (error) => { clearTimeout(timer); reject(error); },
        );
      });
      if (chunk.done) throw new Error('SMTP connection closed unexpectedly');
      this.pending += this.decoder.decode(chunk.value, { stream: true });
    }
  }
  /** Wait for one complete reply; multiline replies collapse into one text block. */
  async reply(deadline: number): Promise<Reply> {
    const lines: string[] = [];
    for (;;) {
      const line = await this.nextLine(deadline);
      const code = /^(\d{3})/.exec(line)?.[1];
      if (!code) throw new Error(`Unexpected SMTP response: ${line.slice(0, 100)}`);
      const text = line.slice(4);
      if (line.startsWith(`${code}-`)) { lines.push(text); continue; }
      if (line === code || line.startsWith(`${code} `)) {
        lines.push(text);
        return { code: Number(code), text: lines.join('\n') };
      }
      throw new Error(`Unexpected SMTP response: ${line.slice(0, 100)}`);
    }
  }
  async send(command: string): Promise<void> {
    await this.writer.write(encoder.encode(`${command}\r\n`));
  }
  async sendRaw(message: string): Promise<void> {
    // RFC 5321 dot-stuffing: a leading '.' on any transmitted line is doubled.
    await this.writer.write(encoder.encode(`${message.replace(/(^|\r\n)\./g, '$1..')}\r\n`));
  }
}

/**
 * Send one message over SMTP. Port 465 uses implicit TLS; every other port
 * upgrades with STARTTLS and refuses servers that do not offer it.
 */
export async function sendMail(config: MailConfig, message: MailMessage, connect: SocketConnect, now: () => number = Date.now): Promise<void> {
  const deadline = now() + 30_000;
  const ehloDomain = config.from.split('@')[1] || 'vlor.store';
  let socket = await connect(`${config.host}:${config.port}`, { secureTransport: config.port === 465 ? 'on' : 'starttls', allowHalfOpen: false });
  try {
    let session = SmtpSession.open(socket);
    const expect = async (codes: number[], stage: string): Promise<Reply> => {
      const reply = await session.reply(deadline);
      if (!codes.includes(reply.code)) throw new Error(`SMTP ${stage} failed (${reply.code})`);
      return reply;
    };
    const handshake = async (): Promise<string> => {
      await session.send(`EHLO ${ehloDomain}`);
      return (await expect([250], 'EHLO')).text;
    };
    await expect([220], 'greeting');
    let capabilities = await handshake();
    if (config.port !== 465) {
      if (!/\bSTARTTLS\b/i.test(capabilities)) throw new Error('SMTP server does not advertise STARTTLS');
      await session.send('STARTTLS');
      await expect([220], 'STARTTLS');
      socket = await socket.startTls();
      session = SmtpSession.open(socket);
      capabilities = await handshake();
    }
    if (!/\bAUTH\b/i.test(capabilities)) throw new Error('SMTP server does not advertise AUTH');
    await session.send('AUTH LOGIN');
    await expect([334], 'AUTH username prompt');
    await session.send(utf8Base64(config.user));
    await expect([334], 'AUTH password prompt');
    await session.send(utf8Base64(config.pass));
    await expect([235], 'AUTH');
    await session.send(`MAIL FROM:<${config.from}>`);
    await expect([250], 'MAIL FROM');
    await session.send(`RCPT TO:<${message.to}>`);
    await expect([250, 251], 'RCPT TO');
    await session.send('DATA');
    await expect([354], 'DATA');
    await session.sendRaw(mimeMessage(config, message, now()));
    await session.send('.');
    await expect([250], 'message acceptance');
    await session.send('QUIT');
  } finally {
    try { socket.close(); } catch { /* already closed */ }
  }
}

const STATUS_LABELS: Record<string, { ar: string; en: string }> = {
  new: { ar: 'جديد — بانتظار التأكيد', en: 'New — awaiting confirmation' },
  confirmed: { ar: 'مؤكد', en: 'Confirmed' },
  shipped: { ar: 'تم الشحن', en: 'Shipped' },
  completed: { ar: 'مكتمل', en: 'Completed' },
  cancelled: { ar: 'ملغى', en: 'Cancelled' },
};

export type OrderEmailOrder = {
  id: string;
  customerName: string;
  phone: string;
  city: string;
  address: string;
  subtotal: number;
  shipping: number;
  discount: number;
  items: { name: string; ml: number; qty: number; price: number }[];
  /** Only known when the order is being placed; older status emails explain where to find the link. */
  trackingUrl?: string | null;
};

const egp = (value: number) => `${value} ج.م`;

/** Sent right after the order is stored. */
export function buildOrderReceivedEmail(order: OrderEmailOrder, supportUrl: string | null): { subject: string; text: string } {
  const items = order.items.map((item, index) => `${index + 1}. ${item.name} — ${item.ml} مل × ${item.qty} = ${egp(item.price * item.qty)}`);
  const text = [
    `أهلًا ${order.customerName} 🌿`,
    '',
    'تم استلام طلبك في VLOR، وسيتم التواصل معك لتأكيد الطلب.',
    '',
    `رقم الطلب: ${order.id}`,
    `الحالة الآن: ${STATUS_LABELS.new.ar}`,
    '',
    '— تفاصيل الطلب —',
    ...items,
    '',
    `المجموع: ${egp(order.subtotal)}`,
    `الشحن: ${egp(order.shipping)}`,
    `الخصم: ${egp(order.discount)}`,
    `الإجمالي شامل الشحن: ${egp(order.subtotal - order.discount + order.shipping)}`,
    '',
    'بيانات التوصيل:',
    `الاسم: ${order.customerName}`,
    `الموبيل: ${order.phone}`,
    `المحافظة: ${order.city}`,
    `العنوان: ${order.address}`,
    ...(order.trackingUrl ? ['', 'تابع حالة طلبك من الرابط ده:', order.trackingUrl] : []),
    '',
    'هتبعتلك على نفس الإيميل ده رسالة بأي تغيير في حالة طلبك 📩',
    ...(supportUrl ? ['', `لأي استفسار: ${supportUrl}`] : []),
    '',
    'VLOR 🌿',
  ].join('\n');
  return { subject: `تم استلام طلبك في VLOR — ${order.id.slice(0, 8)}`, text };
}

/** Sent whenever an admin changes the order status. */
export function buildOrderStatusEmail(order: OrderEmailOrder, status: string, supportUrl: string | null): { subject: string; text: string } {
  const label = STATUS_LABELS[status]?.ar ?? status;
  const text = [
    `أهلًا ${order.customerName} 🌿`,
    '',
    'تغيّرت حالة طلبك في VLOR:',
    '',
    `رقم الطلب: ${order.id}`,
    `الحالة الجديدة: ${label}`,
    '',
    `الإجمالي شامل الشحن: ${egp(order.subtotal - order.discount + order.shipping)}`,
    ...(order.trackingUrl ? ['', 'تابع طلبك من الرابط ده:', order.trackingUrl] : ['', 'افتح رابط التتبع اللي وصلك عند تسجيل الطلب لمتابعة حالته.']),
    ...(supportUrl ? ['', `لأي استفسار: ${supportUrl}`] : []),
    '',
    'VLOR 🌿',
  ].join('\n');
  return { subject: `تحديث حالة طلبك في VLOR — ${label}`, text };
}
