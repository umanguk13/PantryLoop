import type { Logger } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  consumeOrganizationEvent,
  isOrganizationEventType,
  ORGANIZATION_EVENT_TYPES,
} from "../../modules/matching/application/consume-organization-event.ts";
import { EventSchemaInvalidError } from "../../modules/matching/application/consume-event-common.ts";
import type { MatchingUnitOfWork } from "../../modules/matching/infrastructure/prisma/repositories.ts";
import { withBoundedRetry, type RetryOptions } from "../consumer-retry.ts";
import type { EventHandler } from "./handler.ts";

export { ORGANIZATION_EVENT_TYPES, isOrganizationEventType };

export interface OrganizationEventsConsumerDeps {
  readonly uow: MatchingUnitOfWork;
  readonly logger: Logger;
  readonly retry?: Omit<RetryOptions, "logger">;
}

/**
 * Handler of the four Organization events (task 7.1, FR-004 to FR-006). It validates the payload against its
 * registered schema, then applies it inside one transaction with the inbox row. A schema-invalid payload is
 * rethrown at once so the consumer dead-letters it. Any other failure is retried with bounded backoff, then
 * rethrown, so the consumer dead-letters it after the limit (task 7.3).
 */
export function createOrganizationEventHandler(
  deps: OrganizationEventsConsumerDeps,
): EventHandler {
  const { logger } = deps;
  return withBoundedRetry(
    async (event: EventEnvelope, ctx) => {
      try {
        const outcome = await consumeOrganizationEvent(
          deps,
          event,
          ctx.correlationId,
        );
        logger.info("organization event consumed", {
          eventId: event.eventId,
          eventType: event.eventType,
          correlationId: ctx.correlationId,
          outcome: outcome.outcome,
          ...(outcome.outcome === "NEEDS_SNAPSHOT"
            ? { reason: outcome.reason }
            : {}),
        });
      } catch (error) {
        if (error instanceof EventSchemaInvalidError) {
          logger.warn("organization event schema-invalid, dead-lettering", {
            eventId: event.eventId,
            eventType: event.eventType,
            correlationId: ctx.correlationId,
            issues: error.issues,
          });
        }
        throw error;
      }
    },
    { ...deps.retry, logger },
  );
}
