#!/usr/bin/env tsx
/**
 * Unit test: the email module without Resend.
 *
 *  A. Without RESEND_API_KEY the email is printed to the console and reported as not sent.
 *  B. User-supplied text is escaped in the HTML; the text part keeps it verbatim.
 *  C. The invite email names the inviter, the workspace, the link and the expiry.
 *
 * Run: npx tsx tests/email/run.ts   (driven by `npm run test:all`)
 */
export {};

process.env.RESEND_API_KEY = '';

const { sendEmail, actionEmail, sendInviteEmail } = await import('../../src/lib/server/email.js');

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

const logged: string[] = [];
const info = console.info;
console.info = (...args: unknown[]) => void logged.push(args.join(' '));

console.log('A. No API key');
const result = await sendEmail({ to: 'a@example.com', subject: 'Hi', html: '<p>x</p>', text: 'x' });
check('not sent, not configured', !result.sent && result.reason === 'not_configured');
check(
	'printed to the console',
	logged.some((l) => l.includes('[email:dev] To: a@example.com'))
);

console.log('B. Escaping');
const e = actionEmail({
	title: '<b>Tom & Jerry</b>',
	intro: 'Say "hi"',
	cta: 'Go',
	url: 'https://example.com/?a=1&b=2',
	footer: 'f'
});
check('title escaped', e.html.includes('&#60;b&#62;Tom &#38; Jerry&#60;/b&#62;'));
check('no raw tag', !e.html.includes('<b>Tom'));
check('url escaped in href', e.html.includes('href="https://example.com/?a=1&#38;b=2"'));
check(
	'text keeps the raw words and link',
	e.text.includes('<b>Tom & Jerry</b>') && e.text.includes('Go: https://example.com/?a=1&b=2')
);
const noButton = actionEmail({ title: 't', intro: 'i', footer: 'f' });
check('no button without cta', !noButton.html.includes('<a '));

console.log('C. Invite email');
logged.length = 0;
const invite = await sendInviteEmail({
	to: 'jamie@example.com',
	inviterName: 'Adri',
	workspaceName: 'Household',
	url: 'http://localhost:5174/invite/abc',
	expiresInDays: 7
});
check('reported as not sent', !invite.sent);
const printed = logged.join('\n');
check(
	'subject names inviter and workspace',
	printed.includes('Adri invited you to Household on Clair')
);
check('link in the text', printed.includes('http://localhost:5174/invite/abc'));
check('expiry in the text', printed.includes('expires in 7 days'));

console.info = info;
console.log(failures === 0 ? '\n✓ PASS — email\n' : `\n✗ FAIL — ${failures} check(s)\n`);
process.exit(failures === 0 ? 0 : 1);
