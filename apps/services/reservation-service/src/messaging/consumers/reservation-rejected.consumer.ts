import {
  AmqpConsumer,
  type InboxStore,
  type Logger,
  type MessagePublisher,
} from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  consumeDonationProjection,
  DONATION_PROJECTION_EVENT_TYPES,
  type DonationProjectionRepositories,
} from "../../modules/reservation/application/consume-donation-projection.ts";
import {
  consumeDonationRejected,
  type DonationRejectedRepositories,
} from "../../modules/reservation/application/consume-donation-rejected.ts";
import type { UnitOfWork } from "../../modules/reservation/infrastructure/prisma/unit-of-work.ts";

/**
 * Messaging entry point of the reserve-saga compensation (FR-021, AC-011) and of the display-only donation
 * projection (FR-022, FR-023). It wires the application handlers to the PL-000 `AmqpConsumer`, which
 *
 * - reads the `correlationId` message header into the logging context,
 * - validates the envelope and dead-letters an invalid message,
 * - retries a throwing handler with bounded exponential backoff, then rejects without requeue so the queue's
 *   dead-letter exchange routes it to `reservation.events.dlq`.
 *
 * Idempotency: each handler records `(eventId, consumer)` in `reservation.inbox` in the same transaction as
 * its effect. The `AmqpConsumer` therefore gets `transactionalInboxStore`, which records nothing itself.
 * A malformed payload throws `InvalidConsumedEventError`, which is retried and then dead-lettered.
 * Event types this task does not handle are acknowledged and ignored.
 */

/** Queue of this service in `infrastructure/rabbitmq/definitions.json`. */
export const RESERVATION_EVENTS_QUEUE = "reservation.events";
export const RESERVATION_CONSUMER_NAME = "reservation-service";

export type ReservationConsumerRepositories = DonationRejectedRepositories &
  DonationProjectionRepositories;

export const RESERVATION_REJECTED_EVENT_TYPE = "ReservationRejectedByDonation";

/** Inbox store for `AmqpConsumer` when the handlers own the inbox write: never a duplicate, nothing to forget. */
export const transactionalInboxStore: InboxStore = {
  tryRecord: () => Promise.resolve(true),
  forget: () => Promise.resolve(),
};

export function consumedEventTypes(): string[] {
  return [RESERVATION_REJECTED_EVENT_TYPE, ...DONATION_PROJECTION_EVENT_TYPES];
}

/** Handler for `AmqpConsumer.handler`. A thrown error propagates so the consumer retries and dead-letters. */
export function createReservationEventHandler<Tx>(
  uow: UnitOfWork<ReservationConsumerRepositories, Tx>,
  logger?: Logger,
): (event: EventEnvelope) => Promise<void> {
  return async (event) => {
    if (event.eventType === RESERVATION_REJECTED_EVENT_TYPE) {
      const outcome = await consumeDonationRejected(uow, event);
      logger?.info("reservation rejection consumed", {
        eventId: event.eventId,
        correlationId: event.correlationId,
        outcome,
      });
      return;
    }
    if (
      (DONATION_PROJECTION_EVENT_TYPES as readonly string[]).includes(
        event.eventType,
      )
    ) {
      const outcome = await consumeDonationProjection(uow, event);
      logger?.info("donation projection consumed", {
        eventId: event.eventId,
        correlationId: event.correlationId,
        outcome,
      });
      return;
    }
    logger?.info("reservation event ignored: unhandled type", {
      eventId: event.eventId,
      eventType: event.eventType,
      correlationId: event.correlationId,
    });
  };
}

type ChannelModel = ConstructorParameters<typeof AmqpConsumer>[0]["connection"];

export interface ReservationConsumerOptions<Tx> {
  readonly connection: ChannelModel;
  readonly publisher: MessagePublisher;
  readonly uow: UnitOfWork<ReservationConsumerRepositories, Tx>;
  readonly logger: Logger;
  /** Defaults to `reservation.events`. Tests use an isolated queue. */
  readonly queue?: string;
  /** Total handler attempts before dead-lettering. Defaults to the PL-000 value (3). */
  readonly maxAttempts?: number;
  readonly backoffMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Builds the `AmqpConsumer` for the reservation queue. The caller calls `start()` and `stop()`. */
export function createReservationConsumer<Tx>(
  options: ReservationConsumerOptions<Tx>,
): AmqpConsumer {
  return new AmqpConsumer({
    connection: options.connection,
    consumer: RESERVATION_CONSUMER_NAME,
    queue: options.queue ?? RESERVATION_EVENTS_QUEUE,
    inboxStore: transactionalInboxStore,
    publisher: options.publisher,
    logger: options.logger,
    handler: createReservationEventHandler(options.uow, options.logger),
    ...(options.maxAttempts !== undefined && {
      maxAttempts: options.maxAttempts,
    }),
    ...(options.backoffMs !== undefined && { backoffMs: options.backoffMs }),
    ...(options.sleep !== undefined && { sleep: options.sleep }),
  });
}
