# log4js appender - Better Stack

Sends logging events to [Better Stack][better_stack]. This appender integrates
[@logtail/node][logtail_js].

[better_stack]: https://betterstack.com/telemetry
[logtail_js]: https://github.com/logtail/logtail-js

```mermaid
%%{init: {"sequence": {"mirrorActors": false, "messageMargin": 28, "height": 40}}}%%
sequenceDiagram
    participant App as app
    participant L as log4js + appender
    participant B as Better Stack

    App->>L: log.info()
    L-)B: batch of logs, every second
    App->>L: log4js.shutdown(cb)
    L->>B: queued logs
    B-->>L: accepted or timeout
    L-->>App: cb()
```

## Installation

```sh
npm install log4js-appender-betterstack
# or
bun add log4js-appender-betterstack
```

## Configuration

The import is only for TypeScript, it adds the appender to the log4js types. To
have every option checked, see [type checking][type_checking].

[type_checking]: https://github.com/xseman/log4js-appender-betterstack/blob/master/docs/configuration.md#type-checking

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
		default: { level: "debug", appenders: ["betterstack"] },
	},
});
```

### Shutdown

Call `log4js.shutdown` before the process exits, it sends the queued logs. The
callback runs at the latest after [`shutdownTimeout`](#shutdowntimeout).

```ts
process.on("SIGTERM", () => {
	log4js.shutdown(() => process.exit(0));
});
```

## Log structure

Text goes to `message`, plain objects become fields you can search by:

```ts
log.info("User %s logged in", "john", { id: 1 });
// message: "User john logged in", id: 1
```

See [log structure][log_structure] for errors, other values and the fields every
log has.

[log_structure]: https://github.com/xseman/log4js-appender-betterstack/blob/master/docs/log-structure.md

## Options

Any other option is passed to the client, see [client options][client_options].

[client_options]: https://github.com/xseman/log4js-appender-betterstack/blob/master/docs/configuration.md#client-options

### type

_Required_\
Type: `log4js-appender-betterstack`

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

A log4js [layout][log4js_layouts] for the text of `message`, fields stay the same.

[log4js_layouts]: https://log4js-node.github.io/log4js-node/layouts.html

### shutdownTimeout

_Optional_\
Type: `number`\
Default: `8000`

Maximum time in milliseconds `log4js.shutdown` waits for queued logs. Raise it
together with `batchInterval`.
