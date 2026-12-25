/**
 * Who a request came from, for Better Auth's rate limiter, which reads only `X-Forwarded-For`. A
 * caller can send any value there, so the entrypoint has to put the real peer address in it.
 */
import type { Context, MiddlewareHandler } from 'hono';

/**
 * Proxies whose `X-Forwarded-For` entries are believed, from `TRUSTED_PROXIES` (comma-separated IPs
 * or CIDR ranges). Empty means clients connect directly.
 */
export function trustedProxies(): string[] {
  return (process.env.TRUSTED_PROXIES ?? '')
    .split(',')
    .map((proxy) => proxy.trim())
    .filter(Boolean);
}

/**
 * Records the connecting address in `X-Forwarded-For`, as one more proxy would. With trusted proxies
 * the address is appended, and Better Auth walks the chain from the right past the trusted ones, so
 * an untrusted peer is still identified by its own address. Without any, whatever the caller sent is
 * replaced.
 */
export function recordClientAddress(
  peerAddress: (c: Context) => string | undefined,
): MiddlewareHandler {
  return async (c, next) => {
    const { headers } = c.req.raw;
    const peer = peerAddress(c);
    const claimed = trustedProxies().length > 0 ? headers.get('x-forwarded-for') : null;
    // No known peer (the socket has closed) means nothing in the header can be believed.
    if (!peer) headers.delete('x-forwarded-for');
    else headers.set('x-forwarded-for', claimed ? `${claimed}, ${peer}` : peer);
    await next();
  };
}
