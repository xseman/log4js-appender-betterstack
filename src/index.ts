// NOTE: log4js appenders must be written in CommonJS

import { fileURLToPath } from "node:url";
import { format } from "node:util";

import { Logtail } from "@logtail/node";
import { serializeError } from "serialize-error";

import type {
	AppenderFunction,
	Layout,
	LayoutsParam,
	LoggingEvent,
} from "log4js";

/**
 * Derived from the client, its options type lives in a package this one does not depend on
 */
type ClientOptions = NonNullable<ConstructorParameters<typeof Logtail>[1]>;

export interface Config extends Omit<ClientOptions, "captureStackContext"> {
	/**
	 * Source token, shown on the Configure page of the source in Better Stack
	 */
	sourceToken: string;
	/**
	 * Ingesting host of the source, shown next to the source token
	 */
	endpoint: string;
	/**
	 * Layout of the `message` field, the other fields stay the same
	 */
	layout?: Layout;
	/**
	 * Maximum time in milliseconds `log4js.shutdown` waits for queued logs
	 */
	shutdownTimeout?: number;
}

/**
 * Declared here because `Config` inside the log4js module is its own type, an alias of `any`
 */
interface BetterStackAppenderConfig extends Config {
	type: "log4js-appender-betterstack";
}

declare module "log4js" {
	interface Appenders {
		BetterStackAppender: BetterStackAppenderConfig;
	}
}

/**
 * Leaves time for all attempts of the client during an outage, 4 requests with
 * 1 second between them take 5.5 seconds from Europe to a US region. Stays below
 * the 10 seconds after which Docker kills a stopping container.
 */
const DEFAULT_SHUTDOWN_TIMEOUT = 8_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null) {
		return false;
	}

	const prototype = Object.getPrototypeOf(value);

	return prototype === Object.prototype || prototype === null;
}

/**
 * Errors are printed without the stack, it is sent in the `error` field
 */
function printable(value: unknown): unknown {
	return value instanceof Error ? String(value) : value;
}

/**
 * Number of leading arguments `util.format` prints through the format string,
 * including the format string itself
 */
function countFormatted(data: unknown[]): number {
	const [first] = data;
	if (typeof first !== "string") {
		return 0;
	}

	const placeholders = first.match(/%[sdifjoOc%]/g) ?? [];
	const consuming = placeholders.filter((placeholder) => placeholder !== "%%");

	return Math.min(1 + consuming.length, data.length);
}

/**
 * Prints the arguments of a log call like `util.format`, except for plain
 * objects not consumed by a placeholder, those are sent as fields
 */
function formatMessage(data: unknown[]): string {
	const [first] = data;
	const formatted = countFormatted(data);
	const parts: string[] = [];

	if (typeof first === "string" && formatted === 1 && data.length > 1) {
		// `util.format` leaves a string without arguments as it is, `%%` included
		parts.push(first.replaceAll("%%", "%"));
	} else if (formatted > 0) {
		const args = data.slice(0, formatted).map(printable);
		parts.push(format(...args));
	}

	// each argument is formatted alone, so its text is never taken for a format string
	for (const arg of data.slice(formatted)) {
		if (!isPlainObject(arg)) {
			const text = format(printable(arg));
			parts.push(text);
		}
	}

	// a log of objects only would have an empty message, unreadable in Live tail
	return parts.join(" ") || format(...data);
}

/**
 * log4js reports the caller as a file URL in ES modules and as a path in CommonJS
 */
function filePath(fileName: string): string {
	return fileName.startsWith("file://") ? fileURLToPath(fileName) : fileName;
}

function eventFields(event: LoggingEvent): Record<string, unknown> {
	const objects = event.data.slice(countFormatted(event.data)).filter(isPlainObject);

	// Taken from the event, not from the stack of the client: in a cluster the
	// primary process sends the logs of its workers.
	const runtime = event.fileName && {
		file: filePath(event.fileName),
		line: event.lineNumber,
		column: event.columnNumber,
		function: event.functionName,
	};

	// what the caller passed wins over what is derived from the event
	return Object.assign(
		{
			category: event.categoryName,
			context: {
				runtime: runtime,
				system: { pid: event.pid },
			},
			error: event.data.find((arg) => arg instanceof Error),
		},
		event.context,
		...objects,
	);
}

/**
 * `layouts` is optional only for the type of `type: { configure }` in log4js, which always passes it
 */
export function configure(config: Config, layouts?: LayoutsParam): AppenderFunction {
	const { sourceToken, layout: layoutConfig, shutdownTimeout, ...options } = config;

	const client = new Logtail(sourceToken, {
		...options,
		captureStackContext: false,
	});

	const layout = layoutConfig
		// @ts-expect-error: log4js types the config of every layout as PatternToken
		? layouts!.layout(layoutConfig.type, layoutConfig)
		: (event: LoggingEvent) => formatMessage(event.data);

	const pending = new Set<Promise<void>>();

	async function send(event: LoggingEvent): Promise<void> {
		const level = event.level.levelStr.toLowerCase();

		// The client does not clean the properties of an error. One it cannot encode,
		// such as a BigInt, would lose the whole batch.
		const fields = serializeError(eventFields(event));

		// Better Stack interprets `dt`, `level` and `message`, so fields of the
		// caller must not replace them. The client itself sets `message` last.
		await client.log(layout(event), level, {
			...fields,
			dt: event.startTime,
			level: level,
		});
	}

	function appender(event: LoggingEvent): void {
		// Logging must not crash the application. Not reported through log4js, the
		// error would come back to this appender.
		const sending = send(event)
			.catch((err) => {
				console.error("log4js-appender-betterstack:", err);
			})
			.finally(() => {
				pending.delete(sending);
			});

		pending.add(sending);
	}

	/**
	 * `client.flush` alone returns while a batch that failed during it is still being retried
	 */
	async function flush(): Promise<void> {
		await client.flush();
		await Promise.all(pending);
	}

	/**
	 * log4js.shutdown waits until every appender calls `done`. Without the
	 * timeout a hanging connection would block it for minutes.
	 */
	appender.shutdown = (done: (error?: Error) => void) => {
		const timeout = shutdownTimeout ?? DEFAULT_SHUTDOWN_TIMEOUT;

		let timer: NodeJS.Timeout;
		const expired = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => {
				reject(new Error(`Better Stack did not accept all logs within ${timeout} ms`));
			}, timeout);
		});

		Promise.race([flush(), expired])
			.finally(() => {
				clearTimeout(timer);
			})
			.then(() => done(), done);
	};

	return appender;
}
