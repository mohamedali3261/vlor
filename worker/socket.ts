/** Cloudflare Workers TCP sockets, loaded lazily so tests can bundle this module without workerd. */
export async function socketConnect(address: string, options: { secureTransport: 'on' | 'starttls'; allowHalfOpen: boolean }) {
  const { connect } = await import('cloudflare:sockets');
  return connect(address, options);
}
