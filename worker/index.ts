import { EmailMessage } from 'cloudflare:email';
import { createMimeMessage } from 'mimetext';

interface Env {
  ASSETS: Fetcher;
  COOKIE_MAIL: SendEmail;
  FINISH_LIMIT: RateLimit;
  // Set with `wrangler secret put`, so neither address lives in the repo.
  MAIL_FROM: string;
  MAIL_TO: string;
}

// Tells the owner, by email, that a visitor ate the whole cookie.
async function notifyFinished(request: Request, env: Env): Promise<void> {
  if (!env.MAIL_FROM || !env.MAIL_TO) {
    throw new Error('MAIL_FROM or MAIL_TO is not set; add them with `wrangler secret put`');
  }
  const cf = request.cf as IncomingRequestCfProperties | undefined;
  const where = [cf?.city, cf?.region, cf?.country].filter(Boolean).join(', ') || 'somewhere';
  const msg = createMimeMessage();
  msg.setSender({ name: 'Snickerdoodle', addr: env.MAIL_FROM });
  msg.setRecipient(env.MAIL_TO);
  msg.setSubject('Someone finished the snickerdoodle 🍪');
  msg.addMessage({
    contentType: 'text/plain',
    data: [
      'Every last bite, gone.',
      '',
      `When: ${new Date().toUTCString()}`,
      `Where: ${where}`,
      `Browser: ${request.headers.get('user-agent') ?? 'unknown'}`,
    ].join('\n'),
  });
  await env.COOKIE_MAIL.send(new EmailMessage(env.MAIL_FROM, env.MAIL_TO, msg.asRaw()));
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/api/finished') return env.ASSETS.fetch(request);
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });

    // At most one email per visitor a minute; past that, quietly drop it.
    const { success } = await env.FINISH_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' });
    if (success) {
      ctx.waitUntil(notifyFinished(request, env).catch((error) => console.error("Finish email failed:", error?.message, error?.code, error?.stack))
    );
    }
    return new Response(null, { status: 204 });
  },
} satisfies ExportedHandler<Env>;
