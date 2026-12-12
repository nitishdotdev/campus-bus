import type { Config } from '../config.js';

/** Do not surface provider exceptions or response bodies: they can contain secrets. */
export async function sendAccountEmail(
  mail: NonNullable<Config['accountMail']>, to: string, subject: string, text: string
): Promise<boolean> {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
      headers: { authorization: `Bearer ${mail.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: mail.from, to: [to], subject, text })
    });
    return response.ok;
  } catch {
    return false;
  }
}
