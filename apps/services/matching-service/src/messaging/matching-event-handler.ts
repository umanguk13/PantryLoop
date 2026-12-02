import {
  createDonationEventHandler,
  isDonationEventType,
  type DonationEventsConsumerDeps,
} from "./consumers/donation-events.consumer.ts";
import type { EventHandler } from "./consumers/handler.ts";
import {
  createOrganizationEventHandler,
  isOrganizationEventType,
  type OrganizationEventsConsumerDeps,
} from "./consumers/organization-events.consumer.ts";

/** Event types matching-service consumes (EVT-001). Anything else is acknowledged and ignored. */
export type MatchingEventHandlerDeps = OrganizationEventsConsumerDeps &
  DonationEventsConsumerDeps;

/**
 * One handler for the single `matching.events` queue: routes each event by type to the Organization or the
 * Donation handler. A type that neither handles is acknowledged without effect, because the queue's bindings
 * decide what arrives and EVT-001 allows no other type.
 */
export function createMatchingEventHandler(
  deps: MatchingEventHandlerDeps,
): EventHandler {
  const organization = createOrganizationEventHandler(deps);
  const donation = createDonationEventHandler(deps);
  return async (event, ctx) => {
    if (isOrganizationEventType(event.eventType)) {
      await organization(event, ctx);
    } else if (isDonationEventType(event.eventType)) {
      await donation(event, ctx);
    } else {
      deps.logger.info("event ignored: type not consumed by matching-service", {
        eventId: event.eventId,
        eventType: event.eventType,
        correlationId: ctx.correlationId,
      });
    }
  };
}
