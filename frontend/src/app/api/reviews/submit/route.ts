/**
 * Public entry point for review submissions.
 *
 * Everything else under /api goes through the plain rewrite in next.config.ts.
 * This one is a handler because the backend needs the real visitor IP for its
 * limits, and only accepts it together with REVIEWS_PROXY_SECRET.
 */

const MAX_BODY_BYTES = 8 * 1024;

function fail(status: number, code: string) {
  return Response.json({ error: code, code }, { status });
}

/**
 * Cloudflare (in front of Render) overwrites CF-Connecting-IP, so visitors can't forge it.
 * Elsewhere take the last X-Forwarded-For entry: the one added by our own proxy.
 */
function visitorIp(headers: Headers): string {
  return (
    headers.get('cf-connecting-ip') ?? headers.get('x-forwarded-for')?.split(',').at(-1) ?? ''
  ).trim();
}

/** Reads the body but gives up as soon as it exceeds the limit. */
async function readLimited(request: Request): Promise<string | null> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

export async function POST(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    return fail(415, 'UNSUPPORTED_MEDIA_TYPE');
  }
  const body = await readLimited(request);
  if (body === null) return fail(413, 'TOO_LARGE');

  const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:3000';
  try {
    const res = await fetch(`${backendUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-IP': visitorIp(request.headers),
        'X-Proxy-Secret': process.env.REVIEWS_PROXY_SECRET ?? '',
      },
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    });
    return new Response(await res.text(), {
      status: res.status,
      headers: { 'Content-Type': res.headers.get('content-type') ?? 'application/json' },
    });
  } catch (err) {
    console.error('[reviews/submit] backend unreachable:', err);
    return fail(502, 'BAD_GATEWAY');
  }
}
