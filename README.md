# log4js appender - Better Stack

Sends logging events to [Better Stack][better_stack] Telemetry. This appender
integrates [@logtail/node][logtail_js], the official client, which takes care of
batching, compression and retries.

[better_stack]: https://betterstack.com/telemetry
[logtail_js]: https://github.com/logtail/logtail-js

```mermaid
%%{init: {"theme": "base", "themeVariables": {
    "actorBkg": "#eef2f8", "actorBorder": "#b4c2da", "actorTextColor": "#2f3b52",
    "actorLineColor": "#9aa3b5", "signalColor": "#7d869a", "signalTextColor": "#2f3b52",
    "noteBkgColor": "#fdf3d7", "noteBorderColor": "#e8d49a", "noteTextColor": "#2f3b52"
}}}%%
sequenceDiagram
    participant App as app
    participant L as log4js
    participant A as log4js-appender-betterstack
    participant B as Better Stack

    rect rgb(232, 245, 233)
        App->>L: log4js.configure()
        L->>A: configure()
        Note over A: new Logtail()
    end

    rect rgb(252, 232, 236)
        App->>L: log.info()
        L->>A: logging event
        Note over A: queue the log
        A-)B: batch of logs, every second
    end

    rect rgb(237, 231, 246)
        App->>L: log4js.shutdown(cb)
        L->>A: shutdown(done)
        A->>B: queued logs
        B-->>A: accepted or timeout
        A-->>L: done()
        L-->>App: cb()
    end
```

## Installation

```sh
npm install log4js-appender-betterstack
# or
bun add log4js-appender-betterstack
```

## Configuration

### TypeScript

If you're using TypeScript, importing this library as a side effect will
automatically merge the log4js interface `Appenders`. This merging enables
autocomplete for the appenders configuration, providing convenient access to its
properties.

```ts
import "log4js-appender-betterstack";
```

log4js also accepts any object with a `type` as a custom appender, so a missing or
misspelled option is reported only with `satisfies`:

```ts
const betterstack = {
	type: "log4js-appender-betterstack",
	sourceToken: "<source token>",
	endpoint: "https://<ingesting host>",
} satisfies log4js.Appenders["BetterStackAppender"];
```

### Example

```ts
import log4js from "log4js";

import "log4js-appender-betterstack";

log4js.configure({
	appenders: {
		betterstack: {
			type: "log4js-appender-betterstack",
			sourceToken: "<source token>",
			endpoint: "https://<ingesting host>",
		},
	},
	categories: {
		default: {
			level: "debug",
			appenders: [
				"betterstack",
			],
		},
	},
});

const log = log4js.getLogger();
// ...
```

### Shutdown

Logs are sent in batches, so call `log4js.shutdown` before the process exits, it
sends the queued ones. The callback runs once the queue is empty, at the latest
after [`shutdownTimeout`](#shutdowntimeout), then with an error.

```ts
process.on("SIGTERM", () => {
	log4js.shutdown(() => process.exit(0));
});
```

## Log structure

Text goes to `message`, plain objects become fields you can search by:

| Call                                               | `message`                             | Fields                                        |
| -------------------------------------------------- | ------------------------------------- | --------------------------------------------- |
| `log.info("User logged in", { id: 1 })`            | `User logged in`                      | `id: 1`                                       |
| `log.info("User %s logged in", "john", { id: 1 })` | `User john logged in`                 | `id: 1`                                       |
| `log.info("Config %j", { a: 1 })`                  | `Config {"a":1}`                      |                                               |
| `log.error("Payment failed", err, { order: 7 })`   | `Payment failed Error: card declined` | `error: { name, message, stack }`, `order: 7` |
| `log.info({ a: 1 })`                               | `{ a: 1 }`                            | `a: 1`                                        |

Arrays, dates, maps and class instances stay in the text, formatted by
[`util.format`][util_format]. The `error` field is the first error of the call.

Values of fields are sent as JSON, so a `Map` or a `Set` in a field is empty. In
a cluster log4js passes logs of workers to the primary process as JSON too, there
a class instance becomes a plain object and every error has the name `Error`.

Better Stack itself moves JSON at the end of the text to `message_json`, see
[JSON extraction][json_extraction].

[util_format]: https://nodejs.org/api/util.html#utilformatformat-args
[json_extraction]: https://betterstack.com/docs/logs/ingesting-data/http/logs/string-and-json-format/

Every log also has:

- `dt`, the time of the call
- `level`, the log4js level in lowercase, custom levels included
- `category`, the log4js category
- `context.system.pid`, the process that logged, in a cluster the worker
- `context.runtime` with `file`, `line`, `column` and `function`, only with
  [`enableCallStack`][enable_call_stack] on the category

[enable_call_stack]: https://log4js-node.github.io/log4js-node/api.html#configuration-object

When names collide, the later one wins: `category`, `context` and `error`, then
fields from `logger.addContext`, then objects of the call from left to right.
`dt`, `level` and `message` are reserved, a field with one of these names is
dropped.

## Options

Any other [client option][client_options] (`batchInterval`, `retryCount`,
`burstProtectionMax`, ...) is passed to the client. Only
`captureStackContext` is not, use `enableCallStack` of log4js instead.

By default the client drops logs over 10,000 in 5 seconds and reports it to the
console, raise `burstProtectionMax` for more.

[client_options]: https://github.com/logtail/logtail-js/blob/master/packages/types/src/types.ts

### type

_Required_\
Type: log4js-appender-betterstack

The type of the appender. Must be set to `log4js-appender-betterstack`.

### sourceToken

_Required_\
Type: `string`

Source token, shown on the Configure page of the source in Better Stack.

### endpoint

_Required_\
Type: `string`

Ingesting host of the source, shown next to the source token.

### layout

_Optional_\
Type: `Layout`

A log4js [layout][log4js_layouts] for the text of `message`, fields are sent the
same way.

[log4js_layouts]: https://log4js-node.github.io/log4js-node/layouts.html

### shutdownTimeout

_Optional_\
Type: `number`\
Default: `8000`

Maximum time in milliseconds `log4js.shutdown` waits for queued logs to be sent
to Better Stack. The client retries a failed batch 3 times, `batchInterval`
apart. The default leaves time for all of them, so raise it together with
`batchInterval`.
