# Configuration

All options are listed in the [README](../README.md#options).

## Type checking

Importing the library merges its config into the log4js interface `Appenders`,
which enables autocomplete. log4js also accepts any object with a `type` as a
custom appender, so a missing or misspelled option is reported only with
`satisfies`:

```ts
const betterstack = {
	type: "log4js-appender-betterstack",
	sourceToken: "<source token>",
	endpoint: "https://<ingesting host>",
} satisfies log4js.Appenders["BetterStackAppender"];
```

## Client options

Every [client option][client_options] (`batchInterval`, `retryCount`,
`burstProtectionMax`, ...) can be set next to the options of the appender. Only
`captureStackContext` is ignored, use [`enableCallStack`][enable_call_stack] of
log4js instead.

[client_options]: https://github.com/logtail/logtail-js/blob/master/packages/types/src/types.ts
[enable_call_stack]: https://log4js-node.github.io/log4js-node/api.html#configuration-object

### Burst protection

By default the client drops logs over 10,000 in 5 seconds and reports it to the
console. Raise `burstProtectionMax` for more.

## Shutdown timeout

Logs are sent in batches, so some are still queued when the process is about to
exit. `log4js.shutdown` sends them and runs its callback once the queue is empty.
After [`shutdownTimeout`](../README.md#shutdowntimeout) it stops waiting and the
callback gets an error.

The client retries a failed batch 3 times, `batchInterval` (1 second) apart. All
4 attempts take about 5.5 seconds from Europe to a US region. The default of 8
seconds leaves time for them and stays below the 10 seconds after which Docker
kills a stopping container. With a longer `batchInterval`, raise
`shutdownTimeout` too.
