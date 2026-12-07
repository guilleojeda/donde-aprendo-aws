# Private audience metrics read contract

The private audience reader is a read-only `GET` at
`https://dondeaprendoaws.com/api/internal/audience-metrics/`. It accepts exactly
one `start` and one `end` query parameter. They are UTC calendar dates in
`YYYY-MM-DD` format; `start` is inclusive, `end` is exclusive, and the range is
limited to 366 days. A leap-year interval such as `2024-01-01` through
`2025-01-01` is valid. No other query parameter is accepted.

Each request must carry the server-managed `x-api-key` header. The raw random
key is held in AWS Secrets Manager under
`donde-aprendo-aws/audience-metrics/api-key`; it must never be put in a URL,
client bundle, log, error, or example. The route performs the key check before
reading DynamoDB or Cognito. Authentication failures are `401`; malformed
requests are `400`; unsupported methods are `405` with `Allow: GET`; and
secret, database, malformed-record, provider, timeout, or incomplete-page
failures are the sanitized `503` response. Every success and failure is
`Cache-Control: private, no-store` and `X-Robots-Tag: noindex, nofollow`.

## JSON Schema

This is the versioned public response schema (`schemaVersion: 1`). It contains
aggregate values only: no email, provider subject, account identifier, session,
token, or raw Cognito response is returned.

The machine-readable source of truth is [audience-metrics.schema.json](audience-metrics.schema.json); the sanitized fixture is [audience-metrics.example.json](audience-metrics.example.json). Both files are validated in the route test.
`daily` has exactly one row for every requested UTC date. A `complete` row is
the authoritative gross count and is safe to upsert by date. Missing day
records are zero only when the day is fully covered. A `partial` row carries
the count observed by the writer plus the actual observation bounds; it is not
an exact whole-day total. An `unknown` row always has `count: null`. When a
positive day record exists without enough coverage to prove a whole-day total,
`observedCount` is a lower bound; it must not be turned into a daily total.
Absent coverage metadata means history is unknown. The first capture day,
current day, and any day touched by an operational gap are therefore partial
or unknown. A malformed record or an uncompleted bounded read fails the whole
response rather than silently reporting zero.

The `SIGNUP_COVERAGE` operator record supplies `earliestReliableAt` and
optional gap intervals. Gaps never imply a complete zero. The consumer should
upsert a complete observation or replace a partial observation for the same
UTC date when a later read supplies stronger coverage; repeating a read creates
no activity.

`observationWindow` brackets the reads; it is not an atomic snapshot. The
`generatedAt` and inventory `observedAt` values are the window end, so a
consumer must not infer that the daily and inventory reads happened at the
same instant. `inventory` is the current observation, independent of the requested dates.
It counts every currently present Cognito pool user whose returned
`email_verified` attribute is exactly `"true"`, including disabled,
administrator-created, seeded/test, and other verified accounts. Cognito's
eventual consistency applies. Deleted users are absent from the inventory but
their historical gross signup rows are retained. The reader walks all
`ListUsers` pages (60 users per page, at most 1,000 pages, with a five-second
per-page bound), requests no optional attribute projection, and fails closed if
the page bound or timeout is reached. A later poll can therefore lower
`inventory.verifiedCount` after deletion while leaving a dated gross row
unchanged; repeating a poll is read-only and cannot increment it.

The sanitized example is maintained as [audience-metrics.example.json](audience-metrics.example.json); it demonstrates a fully covered zero, a known daily total, a partial current day, and a future unknown day.

All accounts use the `accountLanguage` value `unassigned` because the pool
does not record a personal language preference. Public GA4 content language
is measured separately. `coverage.olderDailyTotals` is `unavailable` for
dates before `earliestReliableAt`. A dated positive observation there is a
lower bound and has no bearing on whether the rest of that day was observed.

## Operating the producer

The existing Cognito post-confirmation Lambda records an eligible confirmed
signup and verified-email attribute in the accounts table. Its timestamp is the
instant the handler observed the signal. Its conditional marker and UTC counter
commit together. A retry with a later clock preserves a prior committed
observation. If the first invocation never committed, a later delivery can
record a later date. Cognito does not guarantee replay after every failure.
Keep a lost or ambiguous time window open until independent confirmation
evidence resolves it. A password-reset error also makes the shared function's
capture health uncertain, conservatively.

After deploying the stack, check that the pool points to the intended Lambda,
the deployed code hash matches the packaged artifact, and the function and
stack have finished updating. Allow the provider's configuration propagation
period. Establish the first reliable time once in the private account-table row
`pk=SIGNUP_COVERAGE`, field `startedAt` (UTC ISO timestamp), using a
conditional write that preserves an existing start.

Two fixed CloudWatch reads check this Lambda's Errors and Throttles in UTC.
The newest 15 minutes are provisional. A day with an error or throttle and
its neighboring days lose exact coverage because a retry can cross midnight.
The report also applies known operational gaps. Record a gap when the trigger
is bypassed, misconfigured or unavailable, including failures that never invoke
the Lambda. The operator updates `gaps` as half-open `{start,end}` intervals
using a conditional write against the previously read record. A null end keeps
the gap open. Restore collection and verify it before closing the interval.
Use retained provider evidence to reconcile positives or certify a period.
Extend `reviewedThrough` only after recording remaining gaps. This preserves
coverage decisions when CloudWatch's metric history expires. The absence of an
error datapoint cannot prove that every expected provider invocation occurred.

Provision the consumer from a trusted backend role. In source account
`719535286359`, region `us-east-1`, resolve the ARN for
`donde-aprendo-aws/audience-metrics/api-key` with Secrets Manager
`DescribeSecret`. Grant `secretsmanager:GetSecretValue` on that exact ARN to
the approved same-account reader. For a consumer in another account, an
authorized provisioning process can read the source value into memory and
pass it to `PutSecretValue` on the dashboard's managed secret. Keep the
value out of command-line arguments, console output, source files and browser
requests. The dashboard server reads its secret and sends the header over
HTTPS. Coordinate source and consumer updates when rotating the key.
