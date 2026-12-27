# Log structure

Text goes to `message`, plain objects become fields:

| Call                                               | `message`                             | Fields                                        |
| -------------------------------------------------- | ------------------------------------- | --------------------------------------------- |
| `log.info("User logged in", { id: 1 })`            | `User logged in`                      | `id: 1`                                       |
| `log.info("User %s logged in", "john", { id: 1 })` | `User john logged in`                 | `id: 1`                                       |
| `log.info("Config %j", { a: 1 })`                  | `Config {"a":1}`                      |                                               |
| `log.error("Payment failed", err, { order: 7 })`   | `Payment failed Error: card declined` | `error: { name, message, stack }`, `order: 7` |
| `log.info({ a: 1 })`                               | `{ a: 1 }`                            | `a: 1`                                        |

## Message

Arrays, dates, maps and class instances stay in the text, formatted by
[`util.format`][util_format]. A plain object printed by a placeholder is not sent
as fields.

Better Stack itself moves JSON at the end of the text to `message_json`, see
[JSON extraction][json_extraction].

[util_format]: https://nodejs.org/api/util.html#utilformatformat-args
[json_extraction]: https://betterstack.com/docs/logs/ingesting-data/http/logs/string-and-json-format/

## Fields

Every log has:

- `dt`, the time of the call
- `level`, the log4js level in lowercase, custom levels included
- `category`, the log4js category
- `context.system.pid`, the process that logged, in a cluster the worker
- `context.runtime` with `file`, `line`, `column` and `function`, only with
  [`enableCallStack`][enable_call_stack] on the category

The `error` field is the first error of the call.

Values of fields are sent as JSON, so a `Map` or a `Set` in a field is empty.

[enable_call_stack]: https://log4js-node.github.io/log4js-node/api.html#configuration-object

## Name collisions

The later one wins:

1. `category`, `context` and `error`
2. fields from `logger.addContext`
3. objects of the call, from left to right

`dt`, `level` and `message` are reserved, a field with one of these names is
dropped.

## Cluster

log4js passes logs of workers to the primary process as JSON:

- a class instance becomes a plain object, so it is sent as fields
- the content of a `Map` or a `Set` is lost
- every error has the name `Error`
