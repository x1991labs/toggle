import { exec, query } from '../../db.ts';
import { config, PRODUCT } from '../../env.ts';
import { newId } from '../../ids.ts';

export interface OutboxEmailInput {
  template: string;
  toEmail: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
}

export async function enqueueEmail(input: OutboxEmailInput): Promise<void> {
  const now = Date.now();
  await exec(
    `INSERT INTO x1991.email_outbox (id, product, template, to_email, payload, idempotency_key, status, next_attempt_at, provider, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'queued', $7, $8, $7, $7)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [
      newId('eml'),
      PRODUCT,
      input.template,
      input.toEmail,
      JSON.stringify(input.payload),
      input.idempotencyKey,
      now,
      config.emailProvider,
    ],
  );
}

export async function flushDueEmails(limit = 20): Promise<{ sent: number; failed: number }> {
  const now = Date.now();
  const rows = await query<{
    id: string;
    template: string;
    to_email: string;
    payload: Record<string, unknown>;
  }>(
    `SELECT id, template, to_email, payload
       FROM x1991.email_outbox
      WHERE product = $1 AND status = 'queued' AND next_attempt_at <= $2
      ORDER BY next_attempt_at ASC
      LIMIT $3`,
    [PRODUCT, now, limit],
  );

  let sent = 0;
  let failed = 0;

  for (const row of rows) {
    if (config.emailProvider === 'local' || !config.resendApiKey) {
      await exec(
        `UPDATE x1991.email_outbox SET status = 'sent', provider = 'local', attempts = attempts + 1, updated_at = $2 WHERE id = $1`,
        [row.id, Date.now()],
      );
      sent++;
      continue;
    }

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: config.emailFrom,
          to: [row.to_email],
          subject: `[Toggle] ${String(row.payload.subject ?? row.template)}`,
          text: String(row.payload.text ?? JSON.stringify(row.payload)),
        }),
      });
      if (!res.ok) throw new Error(`Resend HTTP ${res.status}`);
      const data = (await res.json()) as { id?: string };
      await exec(
        `UPDATE x1991.email_outbox
            SET status = 'sent', provider = 'resend', provider_message_id = $2, attempts = attempts + 1, updated_at = $3
          WHERE id = $1`,
        [row.id, data.id ?? null, Date.now()],
      );
      sent++;
    } catch (err) {
      await exec(
        `UPDATE x1991.email_outbox
            SET status = CASE WHEN attempts >= 4 THEN 'failed' ELSE 'queued' END,
                attempts = attempts + 1,
                next_attempt_at = $2,
                last_error = $3,
                updated_at = $4
          WHERE id = $1`,
        [row.id, Date.now() + 60_000, err instanceof Error ? err.message : 'send_failed', Date.now()],
      );
      failed++;
    }
  }

  return { sent, failed };
}
