import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anthropicProxy, claudeOAuthBody } from "../src/anthropic";
import { beginLogin, completeLoginWithCode, refreshCredential } from "../src/oauth";
import { PROVIDERS } from "../src/providers";
import { deleteCredential, loadCredentials, saveCredential } from "../src/store";

const originalFetch = globalThis.fetch;
const originalPath = process.env.CREDENTIALS_PATH;
const originalDurable = process.env.CREDENTIALS_REQUIRE_DURABLE;
const key = "fixture-inference-key-with-at-least-32-characters";
const initial = { access: "fixture-anthropic-access", refresh: "fixture-refresh", expires: Date.now() + 3600_000 };
let directory: string;
let path: string;

beforeAll(async () => {
	directory = await mkdtemp(join(tmpdir(), "tokengateway-anthropic-test-"));
	path = join(directory, "credentials.json");
	process.env.CREDENTIALS_PATH = path;
	process.env.CREDENTIALS_REQUIRE_DURABLE = "1";
});
beforeEach(async () => {
	await writeFile(path, "{}");
	await deleteCredential("anthropic");
	await saveCredential("anthropic", initial);
	globalThis.fetch = mock(() => { throw new Error("Unexpected network request"); }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; });
afterAll(async () => {
	await writeFile(path, "{}");
	await deleteCredential("anthropic");
	if (originalPath === undefined) delete process.env.CREDENTIALS_PATH;
	else process.env.CREDENTIALS_PATH = originalPath;
	if (originalDurable === undefined) delete process.env.CREDENTIALS_REQUIRE_DURABLE;
	else process.env.CREDENTIALS_REQUIRE_DURABLE = originalDurable;
	await rm(directory, { recursive: true, force: true });
});

test("concurrent refreshes exchange a rotating token once and persist the result privately", async () => {
	globalThis.fetch = mock(async (url: unknown) => {
		expect(String(url)).toBe(PROVIDERS.anthropic.tokenUrl);
		await Bun.sleep(15);
		return Response.json({ access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600 });
	}) as unknown as typeof fetch;
	const results = await Promise.all([refreshCredential("anthropic", initial), refreshCredential("anthropic", initial)]);
	expect(results[0]).toEqual(results[1]);
	expect(globalThis.fetch).toHaveBeenCalledTimes(1);
	expect(JSON.parse(await readFile(path, "utf8")).anthropic.refresh).toBe("rotated-refresh");
	expect((await stat(path)).mode & 0o777).toBe(0o600);
	expect((await refreshCredential("anthropic", initial)).access).toBe("rotated-access");
	expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});

test("logout during refresh cannot resurrect the session", async () => {
	let release!: () => void;
	let started!: () => void;
	const ready = new Promise<void>(resolve => { started = resolve; });
	const gate = new Promise<void>(resolve => { release = resolve; });
	globalThis.fetch = mock(async () => {
		started(); await gate;
		return Response.json({ access_token: "late-access", refresh_token: "late-refresh", expires_in: 3600 });
	}) as unknown as typeof fetch;
	const flight = refreshCredential("anthropic", initial);
	await ready;
	await deleteCredential("anthropic");
	release();
	await expect(flight).rejects.toThrow("logged out during refresh");
	expect((await loadCredentials()).anthropic).toBeUndefined();
});

test("an unreadable credential store cannot be silently overwritten", async () => {
	await writeFile(path, "{broken");
	await expect(saveCredential("anthropic", initial)).rejects.toThrow("refusing to overwrite");
	expect(await readFile(path, "utf8")).toBe("{broken");
});

test("OAuth system identity preserves client instructions, tool schemas, and tool results", () => {
	const input = { model: "claude-sonnet-5", system: "Keep the project conventions", max_tokens: 40,
		messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "call-1", content: "done" }] }],
		tools: [{ name: "read", input_schema: { type: "object", properties: { path: { type: "string" } } } }],
	};
	const body = claudeOAuthBody(input);
	expect(body.system).toEqual([{ type: "text", text: "You are a Claude agent, built on Anthropic's Claude Agent SDK." }]);
	expect(body.tools).toEqual(input.tools);
	const content = (body.messages as any[])[0].content;
	expect(content[0]).toEqual({ type: "text", text: input.system });
	expect(content[1]).toEqual({ ...input.messages[0].content[0], cache_control: { type: "ephemeral" } });
	expect(input.messages[0].content).toHaveLength(1);
	expect(input.messages[0].content[0]).not.toHaveProperty("cache_control");
});

test("native thinking configuration passes through the OAuth identity bridge", () => {
	const input = {
		model: "claude-sonnet-5",
		system: "Keep the project conventions",
		thinking: { type: "adaptive" },
		output_config: { effort: "high" },
		max_tokens: 400,
		messages: [{ role: "user", content: "Solve this carefully" }],
	};
	const body = claudeOAuthBody(input);
	expect(body.thinking).toEqual(input.thinking);
	expect(body.output_config).toEqual(input.output_config);
	expect(body.system).toEqual([{ type: "text", text: "You are a Claude agent, built on Anthropic's Claude Agent SDK." }]);
	expect((body.messages as any[])[0].content[0]).toEqual({ type: "text", text: input.system });
});

test("OAuth bridge anchors the last two cacheable conversation turns", () => {
	const input = {
		model: "claude-opus-5",
		system: "Keep the project conventions",
		max_tokens: 400,
		messages: [
			{ role: "user", content: "Inspect the deployment" },
			{ role: "assistant", content: [{ type: "text", text: "I will inspect it" }, { type: "thinking", thinking: "hidden" }] },
			{ role: "user", content: [{ type: "tool_result", tool_use_id: "call-1", content: "replicas: 2" }] },
		],
	};
	const body = claudeOAuthBody(input);
	const messages = body.messages as any[];

	expect(messages[0].content).toEqual([{ type: "text", text: input.system }, { type: "text", text: input.messages[0].content }]);
	expect(messages[0].content.some((block: any) => block.cache_control)).toBe(false);
	expect(messages[1].content[0].cache_control).toEqual({ type: "ephemeral" });
	expect(messages[1].content[1].cache_control).toBeUndefined();
	expect(messages[2].content[0].cache_control).toEqual({ type: "ephemeral" });
	expect(input.messages[1].content[0]).not.toHaveProperty("cache_control");
});

test("OAuth bridge never exceeds Anthropic's four cache breakpoints", () => {
	const existing = { type: "text", text: "cached", cache_control: { type: "ephemeral" } };
	const body = claudeOAuthBody({
		model: "claude-opus-5",
		max_tokens: 40,
		messages: [
			{ role: "user", content: [existing, existing, existing] },
			{ role: "assistant", content: "latest answer" },
			{ role: "user", content: "latest question" },
		],
	});
	const markers = JSON.stringify(body).match(/cache_control/g) || [];
	expect(markers).toHaveLength(4);
});

test("cache breakpoints on tools count toward the limit and the oldest message marks are trimmed first", () => {
	const mark = { type: "ephemeral" };
	const tool = { name: "read", input_schema: { type: "object" }, cache_control: mark };
	const result = { type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "nested", cache_control: mark }] };
	const body = claudeOAuthBody({
		model: "claude-opus-5-6",
		max_tokens: 40,
		tools: [tool],
		messages: [
			{ role: "user", content: [{ type: "text", text: "first", cache_control: mark }] },
			{ role: "assistant", content: [{ type: "text", text: "second", cache_control: mark }] },
			{ role: "user", content: [result, { type: "text", text: "third", cache_control: mark }] },
		],
	}) as { tools: Record<string, unknown>[]; messages: { content: Record<string, unknown>[] }[] };
	expect(JSON.stringify(body).match(/cache_control/g) || []).toHaveLength(4);
	expect(body.tools[0]).toHaveProperty("cache_control");
	expect(body.messages[0].content[0]).not.toHaveProperty("cache_control");
	expect(body.messages[2].content[1]).toHaveProperty("cache_control");
});

test("native clients sending more than four cache breakpoints are trimmed instead of rejected upstream", () => {
	const mark = { type: "ephemeral" };
	const block = (text: string) => ({ type: "text", text, cache_control: mark });
	const body = claudeOAuthBody({
		model: "claude-opus-5-6",
		max_tokens: 40,
		messages: [
			{ role: "user", content: [block("1"), block("2"), block("3")] },
			{ role: "user", content: [block("4"), block("5"), block("6")] },
		],
	}, true) as { messages: { content: Record<string, unknown>[] }[] };
	expect(JSON.stringify(body).match(/cache_control/g) || []).toHaveLength(4);
	expect(body.messages[1].content[2]).toHaveProperty("cache_control");
});

test("duplicate tool_result blocks for one tool_use collapse to the last one on both client paths", () => {
	const input = () => ({
		model: "claude-sonnet-5-6",
		max_tokens: 40,
		messages: [
			{ role: "assistant", content: [{ type: "tool_use", id: "toolu_a", name: "read", input: {} }, { type: "tool_use", id: "toolu_b", name: "read", input: {} }] },
			{ role: "user", content: [
				{ type: "tool_result", tool_use_id: "toolu_a", content: "stale" },
				{ type: "tool_result", tool_use_id: "toolu_b", content: "b" },
				{ type: "tool_result", tool_use_id: "toolu_a", content: "fresh" },
				{ type: "text", text: "go on" },
			] },
		],
	});
	for (const native of [false, true]) {
		const content = (claudeOAuthBody(input(), native) as { messages: { content: Record<string, unknown>[] }[] }).messages[1].content;
		expect(content.filter(block => block.type === "tool_result").map(block => `${block.tool_use_id}:${block.content}`)).toEqual(["toolu_b:b", "toolu_a:fresh"]);
		expect(content.some(block => block.type === "text")).toBe(true);
	}
});

function messageRequest(headers: Record<string, string> = { "x-api-key": key }) {
	return new Request("http://localhost/anthropic/v1/messages", { method: "POST", headers,
		body: JSON.stringify({ model: "claude-sonnet-5", messages: [{ role: "user", content: "hello" }], max_tokens: 40, stream: true }),
	});
}

test("native Claude Code preserves attribution, safeguards, tool IDs and cache markers", async () => {
	const input = {
		model: "claude-sonnet-5", max_tokens: 100, stream: true,
		system: [{ type: "text", text: "x-anthropic-billing-header: fixture" },
			{ type: "text", text: "You are Claude Code", cache_control: { type: "ephemeral", ttl: "1h" } }],
		messages: [{ role: "assistant", content: [{ type: "tool_use", id: "toolu_original", name: "Read", input: {} }] },
			{ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_original", content: "fixture" }] }],
		tools: [{ name: "Read", input_schema: { type: "object" }, strict: true }],
		safeguards: [{ type: "fixture-review" }], future_field: { retained: true },
	};
	const wire = 'event: message_delta\ndata: {"type":"message_delta","delta":{"safeguard_results":[{"tool_use_id":"toolu_original","fixture":true}]}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
	globalThis.fetch = mock(async (_url: unknown, options?: RequestInit) => {
		expect(JSON.parse(String(options?.body))).toEqual(input);
		const headers = new Headers(options?.headers);
		expect(headers.get("anthropic-future-capability")).toBe("fixture-capability");
		expect(headers.get("x-claude-code-session-id")).toBe("fixture-session");
		expect(headers.get("anthropic-beta")).toContain("fixture-future-beta");
		expect(headers.has("x-api-key")).toBe(false);
		return new Response(wire, { headers: { "content-type": "text/event-stream", "x-should-retry": "false" } });
	}) as unknown as typeof fetch;
	const req = new Request("http://localhost/anthropic/v1/messages?beta=true", { method: "POST",
		headers: { "x-api-key": key, "anthropic-beta": "fixture-future-beta", "anthropic-future-capability": "fixture-capability", "x-claude-code-session-id": "fixture-session" },
		body: JSON.stringify(input) });
	const response = await anthropicProxy(key)(req, new URL(req.url));
	expect(response.status).toBe(200);
	expect(await response.text()).toBe(wire);
	expect(response.headers.get("x-should-retry")).toBe("false");
});

test("Claude Code attribution preserves the body even without safeguards or session headers", async () => {
	const input = { model: "claude-sonnet-5", max_tokens: 40,
		system: [{ type: "text", text: "x-anthropic-billing-header: fixture" }, { type: "text", text: "Instructions" }],
		messages: [{ role: "user", content: "hello" }] };
	globalThis.fetch = mock(async (_url: unknown, options?: RequestInit) => {
		expect(JSON.parse(String(options?.body))).toEqual(input);
		return Response.json({ type: "message", safeguard_results: [{ fixture: true }] });
	}) as unknown as typeof fetch;
	const req = new Request("http://localhost/anthropic/v1/messages", { method: "POST", headers: { "x-api-key": key }, body: JSON.stringify(input) });
	expect(await (await anthropicProxy(key)(req, new URL(req.url))).json()).toEqual({ type: "message", safeguard_results: [{ fixture: true }] });
});

test("native safeguards preserve their body and upstream capability errors", async () => {
	const input = { model: "claude-sonnet-5", max_tokens: 40, safeguards: [], system: "Instructions", messages: [{ role: "user", content: "hello" }] };
	const error = '{"type":"error","error":{"type":"invalid_request_error","message":"fixture capability rejected"}}';
	globalThis.fetch = mock(async (_url: unknown, options?: RequestInit) => {
		expect(JSON.parse(String(options?.body))).toEqual(input);
		return new Response(error, { status: 400, headers: { "x-should-retry": "false" } });
	}) as unknown as typeof fetch;
	const req = new Request("http://localhost/anthropic/v1/messages", { method: "POST", headers: { "x-api-key": key }, body: JSON.stringify(input) });
	const response = await anthropicProxy(key)(req, new URL(req.url));
	expect(response.status).toBe(400);
	expect(await response.text()).toBe(error);
});

test("inference uses a separate key and never forwards it or dashboard auth upstream", async () => {
	const proxy = anthropicProxy(key);
	const request = messageRequest({ Authorization: "Basic dashboard-credentials" });
	expect((await proxy(request, new URL(request.url))).status).toBe(401);
	expect(globalThis.fetch).not.toHaveBeenCalled();
});

test("native streaming and usage pass through without buffering or chat conversion", async () => {
	const wire = 'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":7}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
	globalThis.fetch = mock(async (url: unknown, options?: RequestInit) => {
		expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
		const headers = new Headers(options?.headers);
		expect(headers.get("Authorization")).toBe(`Bearer ${initial.access}`);
		expect(headers.has("x-api-key")).toBe(false);
		expect(headers.get("anthropic-beta")).toContain("oauth-2025-04-20");
		expect(JSON.parse(String(options?.body)).stream).toBe(true);
		return new Response(wire, { headers: { "content-type": "text/event-stream", "content-encoding": "gzip" } });
	}) as unknown as typeof fetch;
	const req = messageRequest();
	const response = await anthropicProxy(key)(req, new URL(req.url));
	expect(response.headers.get("content-type")).toBe("text/event-stream");
	expect(response.headers.has("content-encoding")).toBe(false);
	expect(await response.text()).toBe(wire);
});

test("429 passes through with Retry-After and does not consume a refresh token", async () => {
	globalThis.fetch = mock(async () => new Response('{"error":{"type":"rate_limit_error"}}', { status: 429, headers: { "retry-after": "30" } })) as unknown as typeof fetch;
	const req = messageRequest();
	const response = await anthropicProxy(key)(req, new URL(req.url));
	expect(response.status).toBe(429);
	expect(response.headers.get("retry-after")).toBe("30");
	expect(globalThis.fetch).toHaveBeenCalledTimes(1);
	expect((await loadCredentials()).anthropic?.refresh).toBe(initial.refresh);
});

test("401 retries once with the centrally refreshed credential", async () => {
	let calls = 0;
	globalThis.fetch = mock(async (url: unknown, options?: RequestInit) => {
		calls++;
		if (String(url) === PROVIDERS.anthropic.tokenUrl) return Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 });
		if (calls === 1) return new Response("revoked", { status: 401 });
		expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer new-access");
		return Response.json({ type: "message", content: [], usage: { input_tokens: 2, output_tokens: 1 } });
	}) as unknown as typeof fetch;
	const req = messageRequest();
	const response = await anthropicProxy(key)(req, new URL(req.url));
	expect(response.status).toBe(200);
	expect(calls).toBe(3);
	expect(JSON.parse(await readFile(path, "utf8")).anthropic.refresh).toBe("new-refresh");
});

test("pasted OAuth code rejects a wrong state and shares one code exchange", async () => {
	const port = PROVIDERS.anthropic.callbackPort;
	PROVIDERS.anthropic.callbackPort = 0;
	try {
		const login = await beginLogin("anthropic");
		const state = new URL(login.url).searchParams.get("state")!;
		globalThis.fetch = mock(async (_url: unknown, options?: RequestInit) => {
			expect(JSON.parse(String(options?.body)).state).toBe(state);
			return Response.json({ access_token: "login-access", refresh_token: "login-refresh", expires_in: 3600 });
		}) as unknown as typeof fetch;
		await expect(completeLoginWithCode("anthropic", "fixture#wrong-state")).rejects.toThrow("state mismatch");
		expect(globalThis.fetch).not.toHaveBeenCalled();
		await completeLoginWithCode("anthropic", `fixture#${state}`);
		await login.completion;
		expect(globalThis.fetch).toHaveBeenCalledTimes(1);
		expect((await loadCredentials()).anthropic?.access).toBe("login-access");
	} finally { PROVIDERS.anthropic.callbackPort = port; }
});
