import { Resend } from 'resend';
import { env } from '$env/dynamic/private';

/**
 * Transactional email through Resend.
 *
 * Without RESEND_API_KEY (test env, a fresh clone) the email is printed to the server console
 * instead, so every flow keeps working offline. With Resend's test sender (onboarding@resend.dev)
 * mail only reaches the email that owns the Resend account; sending to anyone else needs a domain
 * verified in Resend and EMAIL_FROM on it.
 */

export interface Email {
	to: string;
	subject: string;
	html: string;
	text: string;
}

export type SendResult = { sent: true } | { sent: false; reason: 'not_configured' | 'failed' };

const DEFAULT_FROM = 'Clair <onboarding@resend.dev>';

let client: Resend | undefined;
let clientKey: string | undefined;

export async function sendEmail(email: Email): Promise<SendResult> {
	const apiKey = env.RESEND_API_KEY;
	if (!apiKey) {
		console.info(
			`\n[email:dev] To: ${email.to}\n[email:dev] Subject: ${email.subject}\n${email.text}\n`
		);
		return { sent: false, reason: 'not_configured' };
	}
	if (!client || clientKey !== apiKey) {
		client = new Resend(apiKey);
		clientKey = apiKey;
	}
	try {
		const { error } = await client.emails.send({
			from: env.EMAIL_FROM || DEFAULT_FROM,
			to: email.to,
			subject: email.subject,
			html: email.html,
			text: email.text
		});
		if (error) {
			console.error('[email] Resend refused the email:', error.message);
			return { sent: false, reason: 'failed' };
		}
		return { sent: true };
	} catch (err) {
		console.error('[email] Resend request failed:', err);
		return { sent: false, reason: 'failed' };
	}
}

export function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Clair's one email layout: a white card, the pink wordmark, optionally one pink button. */
export function actionEmail({
	title,
	intro,
	cta,
	url,
	footer
}: {
	title: string;
	intro: string;
	/** Button label and link: both or neither. */
	cta?: string;
	url?: string;
	footer: string;
}): Pick<Email, 'html' | 'text'> {
	const button =
		cta && url
			? `<tr><td style="padding-top:28px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#ec4899;color:#ffffff;font-weight:600;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:10px">${escapeHtml(cta)}</a></td></tr>`
			: '';
	const html = `<!doctype html>
<html lang="en"><body style="margin:0;background:#f9fafb;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;color:#111827">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;padding:32px">
<tr><td><span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:7px;background:#ec4899;color:#ffffff;font-weight:700;font-size:13px">C</span> <span style="font-weight:600;font-size:16px;vertical-align:middle">Clair</span></td></tr>
<tr><td style="padding-top:24px;font-size:22px;font-weight:700">${escapeHtml(title)}</td></tr>
<tr><td style="padding-top:12px;font-size:15px;line-height:1.55;color:#374151">${escapeHtml(intro)}</td></tr>
${button}
<tr><td style="padding-top:28px;font-size:13px;line-height:1.5;color:#6b7280">${escapeHtml(footer)}</td></tr>
</table></td></tr></table></body></html>`;
	const text = [title, intro, cta && url ? `${cta}: ${url}` : null, footer]
		.filter(Boolean)
		.join('\n\n');
	return { html, text };
}

/** The invitation to join a workspace. Never throws; the result says whether it went out. */
export function sendInviteEmail({
	to,
	inviterName,
	workspaceName,
	url,
	expiresInDays
}: {
	to: string;
	inviterName: string;
	workspaceName: string;
	url: string;
	expiresInDays: number;
}): Promise<SendResult> {
	return sendEmail({
		to,
		subject: `${inviterName} invited you to ${workspaceName} on Clair`,
		...actionEmail({
			title: `Join ${workspaceName}`,
			intro: `${inviterName} invited you to share accounts and insights in Clair, a personal finance app for the money you manage together.`,
			cta: `Join ${workspaceName}`,
			url,
			footer: `The link works once and expires in ${expiresInDays} days. If you weren't expecting this, ignore this email.`
		})
	});
}
