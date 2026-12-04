import type { Logger } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { consumeDonationEvent } from "../../modules/matching/application/consume-donation-event.ts";
import { EventSchemaInvalidError } from "../../modules/matching/application/consume-event-common.ts";
import {
  DONATION_EVENT_TYPES,
  isDonationEventType,
} from "../../modules/matching/infrastructure/adapters/donation-event-mapper.ts";
import type { MatchingUnitOfWork } from "../../modules/matching/infrastructure/prisma/repositories.ts";
import { withBoundedRetry, type RetryOptions } from "../consumer-retry.ts";
import type { EventHandler } from "./handler.ts";

export { DONATION_EVENT_TYPES, isDonationEventType };

export interface DonationEventsConsumerDeps {
  readonly uow: MatchingUnitOfWork;
  readonly logger: Logger;
  readonly retry?: Omit<RetryOptions, "logger">;
}

/**
 * Handler of the seven Donation events (task 7.2, FR-003, FR-005, FR-006). Same pattern as the Organization
 * handler. `DonationReserved` and `DonationCompleted` are validated against a local fixture schema in the
 * mapper (BLOCKED on PL-007/PL-008).
 */
export function createDonationEventHandler(
  deps: DonationEventsConsumerDeps,
): EventHandler {
  const { logger } = deps;
  return withBoundedRetry(
    async (event: EventEnvelope, ctx) => {
      try {
        const outcome = await consumeDonationEvent(
          deps,
          event,
          ctx.correlationId,
        );
        logger.info("donation event consumed", {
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
          logger.warn("donation event schema-invalid, dead-lettering", {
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
