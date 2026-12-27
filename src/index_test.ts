import {
	afterEach,
	describe,
	expect,
	spyOn,
	test,
} from "bun:test";

import { decode } from "@msgpack/msgpack";
import log4js from "log4js";
// @ts-ignore: missing type definitions
import clustering from "log4js/lib/clustering.js";
// @ts-ignore: missing type definitions
import LoggingEvent from "log4js/lib/LoggingEvent.js";

import {
	type Config,
	configure,
} from "./index.js";

/**
 * Local stand-in for the ingesting host, collects the received logs
 */
function startBetterStack(handler?: () => Promise<Response>) {
	const logs: any[] = [];
	const tokens: (string | null)[] = [];
	const server = Bun.serve({
		port: 0,
		async fetch(req) {
			const body = Bun.gunzipSync(await req.arrayBuffer());
			logs.push(...decode(body) as any[]);
			tokens.push(req.headers.get("authorization"));

			return handler ? handler() : new Response(null, { status: 202 });
		},
	});

	stop = () => server.stop(true);

	return {
		logs: logs,
		tokens: tokens,
		endpoint: `http://127.0.0.1:${server.port}`,
	};
}

function configureLog4js(
	config: Partial<Config> & Pick<Config, "endpoint">,
	enableCallStack = false,
): log4js.Logger {
	log4js.configure({
		appenders: {
			betterstack: {
				type: { configure: configure },
				sourceToken: "token",
				...config,
			},
		},
		categories: {
			default: {
				level: "all",
				appenders: ["betterstack"],
				enableCallStack: enableCallStack,
			},
		},
		levels: {
			AUDIT: { value: 25_000, colour: "blue" },
		},
	});

	return log4js.getLogger("app");
}

function shutdown(): Promise<Error | undefined> {
	return new Promise((resolve) => log4js.shutdown(resolve));
}

/**
 * Sends one log call and returns the log Better Stack received
 */
async function receive(args: unknown[], config: Partial<Config> = {}): Promise<any> {
	const { logs, endpoint } = startBetterStack();
	const log = configureLog4js({ endpoint: endpoint, ...config });

	log.info(args[0], ...args.slice(1));
	await shutdown();

	expect(logs).toHaveLength(1);

	return logs[0];
}

/**
 * Fields the caller passed, without those every log has
 */
function callFields(received: any): Record<string, unknown> {
	const { dt, level, message, category, context, ...fields } = received;

	return fields;
}

let stop: (() => void) | undefined;

afterEach(() => {
	stop?.();
	stop = undefined;
});

describe("message and fields", () => {
	class Order {
		id = 7;
	}

	const bare = Object.assign(Object.create(null), { a: 1 });

	test.each<[string, unknown[], string, Record<string, unknown>]>([
		["object", ["User logged in", { id: 1 }], "User logged in", { id: 1 }],
		["placeholder", ["User %s logged in", "john", { id: 1 }], "User john logged in", { id: 1 }],
		["consumed object", ["Config %j", { a: 1 }], 'Config {"a":1}', {}],
		["object only", [{ a: 1 }], "{ a: 1 }", { a: 1 }],
		["more objects", ["Paid", { a: 1, b: 1 }, { b: 2 }], "Paid", { a: 1, b: 2 }],
		["object without prototype", ["Paid", bare], "Paid", { a: 1 }],
		["%% consumes nothing", ["%d%% of %s", 90, "disk", { a: 1 }], "90% of disk", { a: 1 }],
		["%% before fields", ["Disk at 90%%", { a: 1 }], "Disk at 90%", { a: 1 }],
		["%% alone", ["Disk at 90%%"], "Disk at 90%%", {}],
		["missing argument", ["User %s"], "User %s", {}],
		["unknown placeholder", ["GET /%x", { a: 1 }], "GET /%x", { a: 1 }],
		["primitives", ["Retry", 3, true, null, undefined], "Retry 3 true null undefined", {}],
		["later format string", ["Path", "/%s", { a: 1 }], "Path /%s", { a: 1 }],
		["number first", [42, "%s", { a: 1 }], "42 %s", { a: 1 }],
		["array", ["Ids", [1, 2]], "Ids [ 1, 2 ]", {}],
		["map", ["Map", new Map([["a", 1]])], "Map Map(1) { 'a' => 1 }", {}],
		["date", ["At", new Date(0)], "At 1970-01-01T00:00:00.000Z", {}],
		["class instance", ["Order", new Order()], "Order Order { id: 7 }", {}],
	])("%s", async (_name, args, message, fields) => {
		const received = await receive(args);

		expect(received.message).toBe(message);
		expect(callFields(received)).toEqual(fields);
	});

	test("error is printed without the stack, which is in the error field", async () => {
		const err = new TypeError("card declined");

		const received = await receive(["Payment failed", err, { order: 7 }]);

		expect(received.message).toBe("Payment failed TypeError: card declined");
		expect(callFields(received)).toEqual({
			error: {
				name: "TypeError",
				message: "card declined",
				stack: err.stack,
			},
			order: 7,
		});
	});

	test("error consumed by a placeholder keeps the error field", async () => {
		const err = new Error("card declined");

		const received = await receive(["Payment failed: %s", err]);

		expect(received.message).toBe("Payment failed: Error: card declined");
		expect(received.error.stack).toBe(err.stack);
	});

	test("text of an error is not a format string", async () => {
		const received = await receive([new Error("GET /%d0%bf"), 5, { a: 1 }]);

		expect(received.message).toBe("Error: GET /%d0%bf 5");
		expect(received.a).toBe(1);
	});

	test("layout replaces only the message", async () => {
		const received = await receive(["Paid", { order: 7 }], {
			layout: {
				type: "pattern",
				pattern: "[%p] %c",
			},
		});

		expect(received.message).toBe("[INFO] app");
		expect(received.order).toBe(7);
	});
});

describe("event fields", () => {
	test("category, time, lowercase level and pid", async () => {
		const { logs, tokens, endpoint } = startBetterStack();
		const log = configureLog4js({ endpoint: endpoint });
		const before = Date.now();

		log.warn("warn");
		log.mark("mark");
		log.log("AUDIT", "custom");
		await shutdown();

		expect(tokens).toEqual(["Bearer token"]);
		expect(logs.map((received) => received.level)).toEqual(["warn", "mark", "audit"]);
		expect(logs[0].category).toBe("app");
		expect(logs[0].context).toEqual({ system: { pid: process.pid } });
		expect(Date.parse(logs[0].dt)).toBeWithin(before, Date.now() + 1);
	});

	test("explicit fields win, except for the reserved ones", async () => {
		const { logs, endpoint } = startBetterStack();
		const log = configureLog4js({ endpoint: endpoint });
		log.addContext("requestId", "r1");
		log.addContext("tenant", "context");

		log.info("Paid", {
			category: "shoes",
			tenant: "call",
			dt: "yesterday",
			level: "gold",
			message: "hidden",
		});
		await shutdown();

		expect(logs[0]).toMatchObject({
			category: "shoes",
			requestId: "r1",
			tenant: "call",
			level: "info",
			message: "Paid",
		});
		expect(Date.parse(logs[0].dt)).not.toBeNaN();
	});

	test("call stack points at the caller of the logger", async () => {
		const { logs, endpoint } = startBetterStack();
		const log = configureLog4js({ endpoint: endpoint }, true);

		function checkout() {
			log.info("Paid");
		}
		checkout();
		await shutdown();

		expect(logs[0].context.runtime).toEqual({
			file: __filename,
			line: expect.any(Number),
			column: expect.any(Number),
			function: "checkout",
		});
	});

	test("caller in an ES module is a path, not a file URL", async () => {
		const { logs, endpoint } = startBetterStack();
		configureLog4js({ endpoint: endpoint });
		const location = { fileName: "file:///srv/my%20app/index.mjs" };
		const event = new LoggingEvent("app", log4js.levels.INFO, ["Paid"], {}, location);

		clustering.send(event);
		await shutdown();

		expect(logs[0].context.runtime.file).toBe("/srv/my app/index.mjs");
	});

	test("pid is the process that logged, not the one that sends", async () => {
		const { logs, endpoint } = startBetterStack();
		const log = configureLog4js({ endpoint: endpoint });
		const event = new LoggingEvent(log.category, log4js.levels.INFO, ["Paid"], {});
		event.pid = 4242;

		clustering.send(LoggingEvent.deserialise(event.serialise()));
		await shutdown();

		expect(logs[0].context.system.pid).toBe(4242);
	});
});

describe("shutdown", () => {
	test("gives up after shutdownTimeout when Better Stack does not respond", async () => {
		const { endpoint } = startBetterStack(() => new Promise(() => {}));
		const log = configureLog4js({
			endpoint: endpoint,
			shutdownTimeout: 100,
		});
		log.info("Paid");

		const start = performance.now();
		const error = await shutdown();

		expect(error?.message).toBe("Better Stack did not accept all logs within 100 ms");
		expect(performance.now() - start).toBeLessThan(1_000);
	});

	test("waits for a batch the client is already retrying", async () => {
		let requests = 0;
		let accepted = 0;
		const { endpoint } = startBetterStack(async () => {
			requests += 1;

			if (requests === 1) {
				await Bun.sleep(100);

				return new Response(null, { status: 503 });
			}

			await Bun.sleep(300);
			accepted += 1;

			return new Response(null, { status: 202 });
		});
		const log = configureLog4js({
			endpoint: endpoint,
			batchInterval: 100,
		});

		log.info("sent before the shutdown, fails during it");
		await Bun.sleep(150);
		log.info("queued");
		const error = await shutdown();

		expect(error).toBeUndefined();
		expect(accepted).toBe(2);
	});

	test("calls done once, even when the send fails later", async () => {
		const pending = Promise.withResolvers<Response>();
		const { endpoint } = startBetterStack(() => pending.promise);
		const appender = configure({
			sourceToken: "token",
			endpoint: endpoint,
			shutdownTimeout: 50,
			retryCount: 0,
			ignoreExceptions: true,
		});
		let calls = 0;

		appender(new LoggingEvent("app", log4js.levels.INFO, ["Paid"], {}));
		// @ts-ignore: log4js does not type the shutdown property of an appender
		appender.shutdown(() => {
			calls += 1;
		});
		await Bun.sleep(100);
		pending.resolve(new Response(null, { status: 500 }));
		await Bun.sleep(50);

		expect(calls).toBe(1);
	});
});

describe("failures do not reach the application", () => {
	test.each<[string, unknown[]]>([
		["field getter throws", ["Paid", {
			get total() {
				throw new Error("broken getter");
			},
		}]],
		["nested getter throws", ["Paid", {
			order: {
				get total() {
					throw new Error("broken getter");
				},
			},
		}]],
		["placeholder cannot print the argument", ["Paid %j", { total: 1n }]],
	])("%s", async (_name, args) => {
		const { logs, endpoint } = startBetterStack();
		const log = configureLog4js({ endpoint: endpoint });
		const consoleError = spyOn(console, "error").mockImplementation(() => {});

		log.info(args[0], ...args.slice(1));
		log.info("next");
		await shutdown();
		const reported = consoleError.mock.calls;
		consoleError.mockRestore();

		expect(reported).toEqual([["log4js-appender-betterstack:", expect.any(Error)]]);
		expect(logs.map((received) => received.message)).toEqual(["next"]);
	});

	test.each<[string, (err: Error) => unknown]>([
		["error", (err) => err],
		["error in a field", (err) => ({ err: err })],
	])("%s with a property the client cannot encode", async (_name, toArgument) => {
		const { logs, endpoint } = startBetterStack();
		const log = configureLog4js({ endpoint: endpoint });
		const err = Object.assign(new Error("card declined"), { amount: 5n });

		log.info("before");
		log.error("Payment failed", toArgument(err));
		await shutdown();

		expect(logs).toHaveLength(2);
		expect(logs[1].error ?? logs[1].err).toEqual({
			name: "Error",
			message: "card declined",
			stack: err.stack,
			amount: "<omitted unserializable bigint>",
		});
	});

	test("rejected send with throwExceptions", async () => {
		const { endpoint } = startBetterStack(async () => new Response(null, { status: 500 }));
		const log = configureLog4js({
			endpoint: endpoint,
			retryCount: 0,
			throwExceptions: true,
		});
		const consoleError = spyOn(console, "error").mockImplementation(() => {});

		log.info("Paid");
		await shutdown();
		const reported = consoleError.mock.calls;
		consoleError.mockRestore();

		expect(reported).toEqual([["log4js-appender-betterstack:", expect.any(Error)]]);
	});
});

describe("configure", () => {
	test("log4js knows the type of the config", () => {
		const valid = {
			type: "log4js-appender-betterstack",
			sourceToken: "token",
			endpoint: "https://example.com",
		} satisfies log4js.Appenders["BetterStackAppender"];

		// checked by typecheck:test, `any` in the module augmentation would accept it
		// @ts-expect-error: sourceToken is missing
		({ type: valid.type, endpoint: valid.endpoint }) satisfies typeof valid;
	});

	test.each([
		["source token", { sourceToken: "", endpoint: "https://example.com" }],
		["endpoint", { sourceToken: "token", endpoint: "" }],
	])("reports a missing %s", (name, config) => {
		expect(() => configureLog4js(config)).toThrow(`Better Stack ${name} missing`);
	});
});
