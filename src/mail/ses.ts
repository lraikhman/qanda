import { AwsClient } from 'aws4fetch';
import type { Env } from '../env';
import { HttpError, now } from '../http';
import { getSettings } from '../settings';

export interface EmailConfig { region: string; accessKeyId: string; secretAccessKey: string; fromAddress: string; fromName: string; replyTo: string; configSet: string }

export async function loadEmailConfig(env: Env): Promise<EmailConfig | null> {
  const s = await getSettings(env, 'email.');
  if (!s.region || !s.access_key_id || !s.secret_access_key || !s.from_address) return null;
  return { region: s.region, accessKeyId: s.access_key_id, secretAccessKey: s.secret_access_key, fromAddress: s.from_address, fromName: s.from_name || '', replyTo: s.reply_to || '', configSet: s.config_set || '' };
}

const header = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/"/g, "'");

/** Send one message through SES v2. Throws HttpError(502) with SES's own explanation if it refuses. */
export async function sendMail(env: Env, cfg: EmailConfig, msg: { to: string; cc?: string[]; subject: string; html: string; text: string }): Promise<void> {
  const aws = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region, service: 'ses' });
  const endpoint = (env.SES_ENDPOINT || `https://email.${cfg.region}.amazonaws.com`).replace(/\/+$/, '');
  const from = cfg.fromName ? `"${header(cfg.fromName)}" <${cfg.fromAddress}>` : cfg.fromAddress;
  const body: Record<string, unknown> = {
    FromEmailAddress: from,
    Destination: { ToAddresses: [msg.to], ...(msg.cc?.length ? { CcAddresses: msg.cc } : {}) },
    Content: { Simple: { Subject: { Data: header(msg.subject), Charset: 'UTF-8' }, Body: { Html: { Data: msg.html, Charset: 'UTF-8' }, Text: { Data: msg.text, Charset: 'UTF-8' } } } },
  };
  if (cfg.replyTo) body.ReplyToAddresses = [cfg.replyTo];
  if (cfg.configSet) body.ConfigurationSetName = cfg.configSet;
  let r: Response;
  try {
    r = await aws.fetch(`${endpoint}/v2/email/outbound-emails`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch (e) {
    throw new HttpError(502, 'Could not reach SES: ' + (e as Error).message);
  }
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    let m = t;
    try { const j = JSON.parse(t) as { message?: string; Message?: string }; m = j.message || j.Message || t; } catch { /* keep text */ }
    throw new HttpError(502, `SES refused the message (${r.status}): ${m.slice(0, 300)}`);
  }
}

/** Send and record the outcome. Returns an error string or null; never throws, so one bad address does not stop a batch. */
export async function sendAndLog(env: Env, cfg: EmailConfig | null, msg: { to: string; cc?: string[]; subject: string; html: string; text: string }, meta: { assessmentId?: string; respondentId?: string; kind: string }): Promise<string | null> {
  let err: string | null = null;
  if (!cfg) err = 'Email (SES) is not set up yet. Open Settings, then Email.';
  else {
    try { await sendMail(env, cfg, msg); } catch (e) { err = (e as Error).message; }
  }
  await env.DB.prepare('INSERT INTO email_log (at, assessment_id, respondent_id, to_email, kind, ok, error) VALUES (?,?,?,?,?,?,?)')
    .bind(now(), meta.assessmentId ?? null, meta.respondentId ?? null, msg.to, meta.kind, err ? 0 : 1, err ?? '').run();
  return err;
}
