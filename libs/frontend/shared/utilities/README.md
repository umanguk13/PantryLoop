# libs/frontend/shared/utilities

## Responsibility

Pure functions: id/correlation-id generation, retry/backoff decision function, redaction function.

## Public API

`src/index.ts` exports `REDACTED`, `isSensitiveKey`, `redact`, `redactString`, `generateCorrelationId`, `decideRetry`, and the types `RetryDecision`, `RetryInput`, `RetryOutcome`, `RetryPolicy`.

## Allowed dependencies

`shared/models`.

## Forbidden dependencies

`@angular/*`.

## App-specific or reusable

Reusable

## Testing expectations

Unit and property tests.
