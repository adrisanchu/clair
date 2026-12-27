#!/usr/bin/env tsx
/**
 * Integration test: workspaces, membership and roles against the TEST Postgres.
 *
 *  A. Seeded users: the owner and the partner each have one membership with the right role.
 *  B. Creating a workspace: owner membership, default categories, and it becomes active.
 *  C. Switching: allowed into your own workspaces, refused into someone else's.
 *  D. Access helpers only see the active workspace's accounts.
 *  E. A stale pointer (removed from the workspace) falls back to another membership, or to none.
 *  F. Invites: validation, member cap (pending invites count), duplicates, existing members,
 *     revoke, accept (right email only, once), expiry, and the sign-up gate's lookup.
 *  G. Removing members: owner only, never the last owner, not while they own accounts; their
 *     joint-account and per-transaction shares go, explicit splits reset to equal.
 *  H. Deleting a workspace: owner only, refused while it has bank accounts; you land elsewhere.
 *
 * Needs the seeded owner + partner (npm run test:db:reset). Cleans up what it creates.
 *
 * Run: npx tsx tests/workspaces/db-test.ts   (driven by `npm run test:all`)
 */
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { and, eq, inArray } from 'drizzle-orm';

const ws = await import('../../src/lib/server/workspaces.js');
const access = await import('../../src/lib/server/db/access.js');
const { DEFAULT_CATEGORIES } = await import('../../src/lib/server/workspace-setup.js');
const inv = await import('../../src/lib/server/invites.js');

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const {
	authUser,
	workspaces,
	workspaceMembers,
	categories,
	bankAccounts,
	bankAccountMembers,
	transactions,
	transactionShares,
	invites
} = schema;
const db = drizzle(client, { schema });

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

const me = await db.query.authUser.findFirst({ where: eq(authUser.email, 'test@test.com') });
const partner = await db.query.authUser.findFirst({
	where: eq(authUser.email, 'partner@test.com')
});
if (!me?.workspaceId || !partner) {
	console.error('Seeded test user + partner not found — run: npm run test:db:reset first');
	await client.end();
	process.exit(1);
}
const home = me.workspaceId;
const created: string[] = [];
const accountIds: string[] = [];

async function account(workspaceId: string, owner: string, name: string) {
	const [a] = await db
		.insert(bankAccounts)
		.values({
			ownerUserId: owner,
			workspaceId,
			displayName: `__WS__${name}`,
			institutionName: 'Test',
			bankProfileId: 'caixabank_es',
			currency: 'EUR',
			visibility: 'full'
		})
		.returning({ id: bankAccounts.id });
	accountIds.push(a.id);
	return a.id;
}

try {
	console.log('A. Seeded memberships');
	const mine = await ws.listMyWorkspaces(me.id);
	check('owner has one workspace', mine.length === 1, `${mine.length}`);
	check('owner role', mine[0]?.role === 'owner' && mine[0]?.id === home);
	check('member count 2', mine[0]?.memberCount === 2, `${mine[0]?.memberCount}`);
	const theirs = await ws.listMyWorkspaces(partner.id);
	check(
		'partner is a member of the same workspace',
		theirs[0]?.id === home && theirs[0]?.role === 'member'
	);

	console.log('B. Create a workspace');
	check('name cleaning', ws.cleanWorkspaceName('  My   Business ') === 'My Business');
	check('empty name refused', ws.cleanWorkspaceName('   ') === null);
	check('long name refused', ws.cleanWorkspaceName('x'.repeat(61)) === null);
	const biz = await ws.createWorkspace(me.id, '__WS__Business');
	created.push(biz);
	const bizRole = await ws.getMembership(me.id, biz);
	check('creator is owner', bizRole?.role === 'owner');
	const cats = await db.select().from(categories).where(eq(categories.workspaceId, biz));
	check('default categories seeded', cats.length === DEFAULT_CATEGORIES.length, `${cats.length}`);
	const after = await db.query.authUser.findFirst({ where: eq(authUser.id, me.id) });
	check('new workspace is active', after?.workspaceId === biz);

	console.log('C. Switching');
	check('partner cannot switch into Business', !(await ws.switchWorkspace(partner.id, biz)));
	const partnerNow = await db.query.authUser.findFirst({ where: eq(authUser.id, partner.id) });
	check('partner pointer unchanged', partnerNow?.workspaceId === home);

	console.log('D. Access follows the active workspace');
	const homeAccounts = await db
		.select({ id: bankAccounts.id })
		.from(bankAccounts)
		.where(eq(bankAccounts.workspaceId, home));
	check('fixture accounts exist at home', homeAccounts.length > 0);
	const inBiz = await access.getAccessibleAccountIds(me.id);
	check('none of home accounts visible from Business', inBiz.length === 0, `${inBiz.length}`);
	check(
		'cannot upload to a home account from Business',
		!(await access.canUploadToAccount(me.id, homeAccounts[0].id))
	);
	check('switch back home', await ws.switchWorkspace(me.id, home));
	const atHome = await access.getAccessibleAccountIds(me.id);
	check('home accounts visible again', atHome.length >= homeAccounts.length);

	console.log('E. Stale pointer');
	// Pretend the partner was removed from home but kept a pointer to it.
	const extra = await ws.createWorkspace(partner.id, '__WS__Partner own');
	created.push(extra);
	await db.update(authUser).set({ workspaceId: home }).where(eq(authUser.id, partner.id));
	await db
		.delete(workspaceMembers)
		.where(and(eq(workspaceMembers.workspaceId, home), eq(workspaceMembers.userId, partner.id)));
	check(
		'removed member sees no accounts',
		(await access.getAccessibleAccountIds(partner.id)).length === 0
	);
	const resolved = await ws.resolveActiveWorkspace(partner.id, home);
	check('falls back to their other workspace', resolved?.id === extra && resolved.role === 'owner');
	const moved = await db.query.authUser.findFirst({ where: eq(authUser.id, partner.id) });
	check('pointer moved', moved?.workspaceId === extra);
	await db.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, extra));
	check('no membership → null', (await ws.resolveActiveWorkspace(partner.id, extra)) === null);
	const cleared = await db.query.authUser.findFirst({ where: eq(authUser.id, partner.id) });
	check('pointer cleared', cleared?.workspaceId === null);
	// Back home for the invite checks.
	await db
		.insert(workspaceMembers)
		.values({ workspaceId: home, userId: partner.id, role: 'member' })
		.onConflictDoNothing();

	console.log('F. Invites');
	const full = await inv.createInvite(home, me.id, 'new@example.com');
	check('home (2 members) is full', !full.ok && full.error === 'cap_reached');
	const room = await ws.createWorkspace(me.id, '__WS__Invites');
	created.push(room);
	const bad = await inv.createInvite(room, me.id, 'not-an-email');
	check('invalid email refused', !bad.ok && bad.error === 'invalid_email');
	const self = await inv.createInvite(room, me.id, 'TEST@test.com');
	check('existing member refused', !self.ok && self.error === 'already_member');
	const first = await inv.createInvite(room, me.id, '  Partner@Test.com ');
	check('invite created, email normalised', first.ok && first.email === 'partner@test.com');
	if (!first.ok) throw new Error('invite not created');
	const stored = await db.query.invites.findFirst({ where: eq(invites.id, first.id) });
	check(
		'only the token hash is stored',
		stored?.tokenHash === inv.hashToken(first.token) && stored?.tokenHash !== first.token
	);
	const dup = await inv.createInvite(room, me.id, 'partner@test.com');
	check('duplicate pending refused', !dup.ok && dup.error === 'already_invited');
	const capped = await inv.createInvite(room, me.id, 'third@example.com');
	check('pending invite counts against the cap', !capped.ok && capped.error === 'cap_reached');
	check('sign-up gate sees the invite', await inv.hasPendingInviteFor('PARTNER@test.com'));
	check('no invite, no sign-up', !(await inv.hasPendingInviteFor('stranger@example.com')));

	const wrong = await inv.acceptInvite(first.token, { id: me.id, email: me.email });
	check('wrong account refused', !wrong.ok && wrong.error === 'wrong_account');
	const joined = await inv.acceptInvite(first.token, { id: partner.id, email: partner.email });
	check('invited user joins', joined.ok && joined.workspaceId === room);
	const partnerRole = await ws.getMembership(partner.id, room);
	check(
		'as member, and it is now open',
		partnerRole?.role === 'member' &&
			(await db.query.authUser.findFirst({ where: eq(authUser.id, partner.id) }))?.workspaceId ===
				room
	);
	const again = await inv.acceptInvite(first.token, { id: partner.id, email: partner.email });
	check('a link works once', !again.ok && again.error === 'invalid');
	check(
		'used invite reads as used',
		inv.inviteState(await inv.findInviteByToken(first.token)) === 'used'
	);
	check(
		'unknown token reads as missing',
		inv.inviteState(await inv.findInviteByToken('f'.repeat(64))) === 'missing'
	);
	check('malformed token reads as missing', (await inv.findInviteByToken('nope')) === null);

	// Expiry and revoke, in a third workspace with room.
	const spare = await ws.createWorkspace(me.id, '__WS__Spare');
	created.push(spare);
	const old = await inv.createInvite(spare, me.id, 'late@example.com');
	if (!old.ok) throw new Error('invite not created');
	await db
		.update(invites)
		.set({ expiresAt: new Date(Date.now() - 1000) })
		.where(eq(invites.id, old.id));
	check(
		'expired invite reads as expired',
		inv.inviteState(await inv.findInviteByToken(old.token)) === 'expired'
	);
	check(
		'expired invite cannot be accepted',
		!(await inv.acceptInvite(old.token, { id: partner.id, email: 'late@example.com' })).ok
	);
	check('expired invite frees the seat', (await inv.seatsTaken(spare)) === 1);
	check(
		'expired invite does not open sign-up',
		!(await inv.hasPendingInviteFor('late@example.com'))
	);
	const fresh = await inv.createInvite(spare, me.id, 'late@example.com');
	check('re-invite after expiry', fresh.ok);
	if (fresh.ok) {
		check(
			'listed as pending',
			(await inv.listPendingInvites(spare)).some((i) => i.id === fresh.id)
		);
		check('revoke', await inv.revokeInvite(spare, fresh.id));
		check(
			'revoked link is gone',
			inv.inviteState(await inv.findInviteByToken(fresh.token)) === 'missing'
		);
		check('revoke from another workspace refused', !(await inv.revokeInvite(home, old.id)));
	}

	console.log('G. Removing members');
	const OWNER = { userId: me.id, role: 'owner' as const };
	check(
		'a member cannot remove the owner',
		(await ws.removeMember(home, me.id, { userId: partner.id, role: 'member' })).ok === false
	);
	check('the last owner cannot leave', (await ws.removeMember(room, me.id, OWNER)).ok === false);
	const theirs2 = await account(room, partner.id, 'Partner card');
	const blockedRemoval = await ws.removeMember(room, partner.id, OWNER);
	check(
		'refused while they own an account',
		!blockedRemoval.ok &&
			blockedRemoval.error === 'owns_accounts' &&
			blockedRemoval.accounts[0] === '__WS__Partner card'
	);
	await db.delete(bankAccounts).where(eq(bankAccounts.id, theirs2));

	const joint = await account(room, me.id, 'Joint');
	await db.insert(bankAccountMembers).values([
		{ bankAccountId: joint, userId: me.id, share: '0.7000' },
		{ bankAccountId: joint, userId: partner.id, share: '0.3000' }
	]);
	const [tx1] = await db
		.insert(transactions)
		.values({
			bankAccountId: joint,
			payerUserId: me.id,
			accountingDate: new Date('2026-06-01T00:00:00'),
			amount: '-40.0000',
			currency: 'EUR',
			description: '__WS__DINNER',
			status: 'posted'
		})
		.returning({ id: transactions.id });
	await db.insert(transactionShares).values([
		{ transactionId: tx1.id, userId: me.id, share: '0.5000' },
		{ transactionId: tx1.id, userId: partner.id, share: '0.5000' }
	]);
	const removed = await ws.removeMember(room, partner.id, OWNER);
	check('owner removes the member', removed.ok);
	check('membership gone', (await ws.getMembership(partner.id, room)) === null);
	const left = await db
		.select()
		.from(bankAccountMembers)
		.where(eq(bankAccountMembers.bankAccountId, joint));
	check(
		'joint account keeps only me, split reset',
		left.length === 1 && left[0].userId === me.id && left[0].share === null
	);
	const sharesLeft = await db
		.select()
		.from(transactionShares)
		.where(eq(transactionShares.transactionId, tx1.id));
	check('transaction override dropped', sharesLeft.length === 0);
	check('not a member any more', !(await ws.removeMember(room, partner.id, OWNER)).ok);

	console.log('H. Deleting a workspace');
	const withAccounts = await ws.deleteWorkspace(room, me.id);
	check('refused while it has accounts', !withAccounts.ok && withAccounts.error === 'has_accounts');
	const notOwner = await ws.deleteWorkspace(spare, partner.id);
	check('refused for a non-owner', !notOwner.ok && notOwner.error === 'forbidden');
	await ws.switchWorkspace(me.id, spare);
	const gone = await ws.deleteWorkspace(spare, me.id);
	check('empty workspace deleted', gone.ok);
	check(
		'workspace row gone',
		!(await db.query.workspaces.findFirst({ where: eq(workspaces.id, spare) }))
	);
	const landed = await db.query.authUser.findFirst({ where: eq(authUser.id, me.id) });
	check(
		'owner lands on another workspace',
		gone.ok && landed?.workspaceId === gone.nextWorkspaceId && gone.nextWorkspaceId !== spare
	);
} finally {
	// Restore the seeded state: partner back in home as member, both pointing home.
	await db
		.insert(workspaceMembers)
		.values({ workspaceId: home, userId: partner.id, role: 'member' })
		.onConflictDoNothing();
	await db
		.update(authUser)
		.set({ workspaceId: home })
		.where(inArray(authUser.id, [me.id, partner.id]));
	if (accountIds.length) {
		await db.delete(transactions).where(inArray(transactions.bankAccountId, accountIds));
		await db.delete(bankAccounts).where(inArray(bankAccounts.id, accountIds));
	}
	if (created.length) {
		await db.delete(invites).where(inArray(invites.workspaceId, created));
		await db.delete(categories).where(inArray(categories.workspaceId, created));
		await db.delete(workspaces).where(inArray(workspaces.id, created));
	}
	await client.end();
}

console.log(failures === 0 ? '\n✓ PASS — workspaces (DB)\n' : `\n✗ FAIL — ${failures} check(s)\n`);
process.exit(failures === 0 ? 0 : 1);
