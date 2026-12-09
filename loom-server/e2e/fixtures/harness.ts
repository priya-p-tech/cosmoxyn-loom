import {
	type APIResponse,
	type BrowserContext,
	test as base,
	expect,
} from "@playwright/test";
import {
	type E2EState,
	e2eState,
	type SeededUser,
	seedApiKey,
	seedUser,
	seedWebSession,
} from "./seed.js";

export { expect };

function randomIp(): string {
	const part = () => Math.floor(Math.random() * 250) + 1;
	return `10.${part()}.${part()}.${part()}`;
}

export interface Person extends SeededUser {
	apiKey: string;
	cookie: string;
}

export async function signInContext(
	context: BrowserContext,
	baseUrl: string,
	email: string,
	name: string | null = null,
): Promise<Person> {
	const user = await seedUser({ email, name });
	const session = await seedWebSession(user.id);
	await context.addCookies([
		{
			name: session.name,
			value: session.value,
			url: baseUrl,
			httpOnly: true,
			sameSite: "Lax",
		},
	]);
	const apiKey = await seedApiKey(user.id);
	return { ...user, apiKey, cookie: session.value };
}

export async function personWithKey(
	email: string,
	name: string | null = null,
): Promise<SeededUser & { apiKey: string }> {
	const user = await seedUser({ email, name });
	return { ...user, apiKey: await seedApiKey(user.id) };
}

export function bearer(key: string): Record<string, string> {
	return { authorization: `Bearer ${key}` };
}

export async function bodyText(response: APIResponse): Promise<string> {
	return (await response.body()).toString("utf8");
}

interface Fixtures {
	e2e: E2EState;
	forwardedFor: string;
}

export const test = base.extend<Fixtures>({
	e2e: async ({ baseURL }, use) => {
		const state = e2eState();
		expect(state.baseUrl).toBe(baseURL);
		await use(state);
	},
	forwardedFor: async ({ e2e: _e2e }, use) => {
		await use(randomIp());
	},
	extraHTTPHeaders: async ({ forwardedFor }, use) => {
		await use({ "x-forwarded-for": forwardedFor });
	},
});
