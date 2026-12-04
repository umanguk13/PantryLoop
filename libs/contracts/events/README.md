# Event payload schemas

One JSON Schema per event payload, named `<EventType>.v<schemaVersion>.schema.json` (for example `FulfillmentPickedUp.v1.schema.json`). They are added with the owning service spec. `scripts/validate-contracts.ts` compiles every `*.schema.json` here.

Payloads must not contain private addresses or contact details. The envelope validator rejects them.
