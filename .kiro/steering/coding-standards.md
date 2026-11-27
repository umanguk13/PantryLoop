# Coding Standards

Items marked (proposal) are not in the blueprint and need Product Owner acceptance. Others follow the blueprint.

- TypeScript strict mode everywhere. No `any` without a justified comment.
- Formatting and lint are enforced in CI. Do not reformat unrelated files.
- Validate all external input at the boundary. Zod in Node and Pydantic in Python (proposal).
- Use one safe error envelope with stable error codes. No stack traces or private data in responses.
- Domain layer has no framework or ORM imports. State machines are pure and unit-tested.
- Retry-prone writes are idempotent through idempotency keys.
- Structured JSON logs with a correlation ID. Never log tokens, private addresses, phone numbers or emails.
- Correlation ID travels in the HTTP header `x-correlation-id` and in the RabbitMQ message header `correlationId` and the envelope field of the same name (proposal for header names).
- Store UTC. Display in local time, Asia/Kolkata for the demo (proposal).
- UI text uses translation keys. Content is Unicode-safe. Components are accessible.
- Keep tasks and commits small and verifiable. No unrequested refactors.
- Migrations are reviewed, tested against PostgreSQL/PostGIS, and run with the migration role. Runtime services use the runtime role.
- Python: type hints, ruff (proposal), explicit provider abstraction with timeouts.

## Naming
Use `fulfillment` (double l) in code, paths, schema names, event names and internal identifiers. Example: `fulfillment-service`, schema `fulfillment`, event `FulfillmentPickedUp`. The blueprint prose spells it "Fulfilment"; this is the same concept. Enum values such as `NGO_SELF_PICKUP` are unchanged.
