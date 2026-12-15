/**
 * Creates the first owner account and workspace.
 * Run once after the first DB migration:
 *   npx tsx scripts/seed-owner.ts --email=you@example.com --name="Your Name" --password=yourpassword
 */

// Load .env file (Node 20.12+ built-in)
try {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	(process as any).loadEnvFile('.env');
} catch {
	// Env vars may already be set in the shell
}

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
	console.error('Error: DATABASE_URL is not set. Make sure .env is present.');
	process.exit(1);
}

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { eq } from 'drizzle-orm';

// Dynamic imports after env check
const { betterAuth } = await import('better-auth');
const { drizzleAdapter } = await import('better-auth/adapters/drizzle');

// Parse CLI args
const args = Object.fromEntries(
	process.argv
		.slice(2)
		.filter((a) => a.startsWith('--'))
		.map((a) => {
			const [key, ...rest] = a.slice(2).split('=');
			return [key, rest.join('=')];
		})
);

const email = args['email'];
const name = args['name'];
const password = args['password'];

if (!email || !name || !password) {
	console.error('Usage: npx tsx scripts/seed-owner.ts --email=... --name=... --password=...');
	process.exit(1);
}

// Set up DB client
const client = postgres(DATABASE_URL);
const { authUser, authSession, authAccount, authVerification, workspaces, categories } =
	await import('../src/lib/server/db/schema.js');
const db = drizzle(client, { schema: { authUser, workspaces } });

// Minimal auth instance for the seed script — must match auth.ts schema mapping
const auth = betterAuth({
	database: drizzleAdapter(db as never, {
		provider: 'pg',
		schema: {
			user: authUser,
			session: authSession,
			account: authAccount,
			verification: authVerification
		}
	}),
	emailAndPassword: { enabled: true },
	user: {
		additionalFields: {
			workspaceId: { type: 'string', required: false, input: false },
			role: { type: 'string', required: false, defaultValue: 'member', input: false }
		}
	}
});

console.log(`Creating owner account for ${email}...`);

try {
	await auth.api.signUpEmail({ body: { email, password, name } });
} catch (err: unknown) {
	const message = err instanceof Error ? err.message : String(err);
	if (
		message.toLowerCase().includes('already exists') ||
		message.toLowerCase().includes('duplicate')
	) {
		console.log('User already exists, continuing to workspace setup...');
	} else {
		console.error('Failed to create user:', message);
		process.exit(1);
	}
}

// Fetch the created user
const createdUser = await db.query.authUser.findFirst({ where: eq(authUser.email, email) });
if (!createdUser) {
	console.error('Could not find user after creation. Aborting.');
	process.exit(1);
}

// Create workspace if not already set
let workspaceId = createdUser.workspaceId;
if (!workspaceId) {
	const [ws] = await db
		.insert(workspaces)
		.values({ name: `${name}'s workspace`, ownerId: createdUser.id })
		.returning({ id: workspaces.id });
	workspaceId = ws.id;

	// Seed default categories for the new workspace
	await db.insert(categories).values([
		{ workspaceId, name: 'Restaurants', color: '#f97316', kind: 'expense', sortOrder: 0 },
		{ workspaceId, name: 'Coffee', color: '#a16207', kind: 'expense', sortOrder: 1 },
		{ workspaceId, name: 'Groceries', color: '#16a34a', kind: 'expense', sortOrder: 2 },
		{ workspaceId, name: 'Transport', color: '#2563eb', kind: 'expense', sortOrder: 3 },
		{ workspaceId, name: 'Travel', color: '#7c3aed', kind: 'expense', sortOrder: 4 },
		{ workspaceId, name: 'Sports', color: '#0891b2', kind: 'expense', sortOrder: 5 },
		{ workspaceId, name: 'Health', color: '#dc2626', kind: 'expense', sortOrder: 6 },
		{ workspaceId, name: 'Subscriptions', color: '#9333ea', kind: 'expense', sortOrder: 7 },
		{ workspaceId, name: 'Transfers', color: '#6b7280', kind: 'expense', sortOrder: 8 },
		{ workspaceId, name: 'Savings', color: '#15803d', kind: 'investment', sortOrder: 9 },
		{ workspaceId, name: 'Shopping', color: '#db2777', kind: 'expense', sortOrder: 10 },
		{ workspaceId, name: 'Utilities', color: '#b45309', kind: 'expense', sortOrder: 11 },
		{ workspaceId, name: 'Income', color: '#059669', kind: 'income', sortOrder: 12 },
		{ workspaceId, name: 'Other', color: '#78716c', kind: 'expense', sortOrder: 13 }
	]);
	console.log('  Default categories seeded.');
}

// Set role=owner and workspaceId on the user
await db
	.update(authUser)
	.set({ role: 'owner', workspaceId })
	.where(eq(authUser.id, createdUser.id));

console.log(`\nOwner account created successfully!`);
console.log(`  Name:        ${name}`);
console.log(`  Email:       ${email}`);
console.log(`  User ID:     ${createdUser.id}`);
console.log(`  Workspace:   ${workspaceId}`);
console.log(`\nYou can now log in at http://localhost:5173/login`);

await client.end();
