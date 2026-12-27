#!/usr/bin/env tsx
/**
 * Integration test: workspaces, membership and roles against the TEST Postgres.
 *
 *  A. Seeded users: the owner and the partner each have one membership with the right role.
 *  B. Creating a workspace: owner membership, default categories, and it becomes active.
 *  C. Switching: allowed into your own workspaces, refused into someone else's.
 *  D. Access helpers only see the active workspace's accounts.
 *  E. A stale pointer (removed from the workspace) falls back to another membership, or to none.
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

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const { authUser, workspaces, workspaceMembers, categories, bankAccounts } = schema;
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
	if (created.length) {
		await db.delete(categories).where(inArray(categories.workspaceId, created));
		await db.delete(workspaces).where(inArray(workspaces.id, created));
	}
	await client.end();
}

console.log(failures === 0 ? '\n✓ PASS — workspaces (DB)\n' : `\n✗ FAIL — ${failures} check(s)\n`);
process.exit(failures === 0 ? 0 : 1);
