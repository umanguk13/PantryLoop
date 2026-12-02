import type { EventEnvelope } from "@pantryloop/contracts";

/**
 * The part of the PL-000 `HandlerContext` that matching handlers use. `correlationId` is the value of the
 * AMQP `correlationId` header (EVT-006).
 */
export interface EventHandlerContext {
  readonly correlationId: string;
}

/** A consumed-event handler. Resolving acknowledges the message, throwing dead-letters it. */
export type EventHandler = (
  event: EventEnvelope,
  ctx: EventHandlerContext,
) => Promise<void>;
