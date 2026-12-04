import type { EventEnvelope } from "@pantryloop/contracts";
import type { InboxStore } from "@pantryloop/backend-common";
import { consumeDonationCompleted } from "../modules/donation/application/consume-donation-completed.ts";
import { consumeDonationReserved } from "../modules/donation/application/consume-donation-reserved.ts";
import { consumeIncidentOpened } from "../modules/donation/application/consume-incident-opened.ts";
import { consumeIncidentResolved } from "../modules/donation/application/consume-incident-resolved.ts";
import { consumeOrganizationReactivated } from "../modules/donation/application/consume-organization-reactivated.ts";
import { consumeOrganizationSuspended } from "../modules/donation/application/consume-organization-suspended.ts";
import { consumeReservationReleased } from "../modules/donation/application/consume-reservation-released.ts";
import type {
  ConsumeOutcome,
  ConsumerDeps,
} from "../modules/donation/application/consumer-common.ts";

/**
 * Wiring of the donation-service event consumers to the PL-000 consumer mechanism (EVT-007).
 *
 * Idempotency: every handler records `(eventId, "donation-service")` in `donation.inbox` on its own
 * transaction, so the inbox row and the state change commit together. The PL-000 `AmqpConsumer` also wants an
 * `InboxStore`. Give it `transactionalInboxStore`, which records nothing itself: if it recorded first, the
 * handler's own insert would see a duplicate and skip the work.
 *
 * Emitted events (`ReservationRejectedByDonation`) go through the outbox on the handler's transaction and
 * carry the consumed event's `correlationId` and `causationId = eventId`. The `AmqpConsumer` has already put
 * the same correlation ID in the logging context.
 */

export type ConsumedEventHandler = (
  deps: ConsumerDeps,
  event: EventEnvelope,
) => Promise<ConsumeOutcome>;

/** Event types handled. */
export const CONSUMER_HANDLERS: Readonly<Record<string, ConsumedEventHandler>> =
  {
    DonationReserved: consumeDonationReserved,
    ReservationCancelled: consumeReservationReleased,
    ReservationExpired: consumeReservationReleased,
    DonationCompleted: consumeDonationCompleted,
    OrganizationSuspended: consumeOrganizationSuspended,
    OrganizationReactivated: consumeOrganizationReactivated,
    IncidentOpened: consumeIncidentOpened,
    IncidentResolved: consumeIncidentResolved,
  };

export function consumedEventTypes(): string[] {
  return Object.keys(CONSUMER_HANDLERS);
}

/** Inbox store for `AmqpConsumer` when handlers own the inbox write: never a duplicate, nothing to forget. */
export const transactionalInboxStore: InboxStore = {
  tryRecord: () => Promise.resolve(true),
  forget: () => Promise.resolve(),
};

/**
 * Handler for `AmqpConsumer.handler`. Unknown event types are ignored (acknowledged without effect). A thrown
 * error (invalid payload, database failure) propagates so the consumer retries and then dead-letters.
 */
export function createDonationEventHandler(
  deps: ConsumerDeps,
): (event: EventEnvelope) => Promise<void> {
  return async (event) => {
    const handler = Object.hasOwn(CONSUMER_HANDLERS, event.eventType)
      ? CONSUMER_HANDLERS[event.eventType]
      : undefined;
    if (handler === undefined) {
      deps.logger?.info("donation event ignored: unknown type", {
        eventId: event.eventId,
        eventType: event.eventType,
        correlationId: event.correlationId,
      });
      return;
    }
    await handler(deps, event);
  };
}
