import type { ReservationTx } from "./client.ts";
import {
  PrismaDonationProjectionCheckpointStore,
  type DonationProjectionCheckpointPort,
} from "./donation-projection-checkpoint.store.ts";
import { ConsentRepository } from "./consent.repository.ts";
import { IdempotencyRepository } from "./idempotency.repository.ts";
import { PrismaInboxStore, type InboxPort } from "./inbox.store.ts";
import { NoShowRepository } from "./no-show.repository.ts";
import { ReservationRepository } from "./reservation.repository.ts";
import { StatusHistoryRepository } from "./status-history.repository.ts";

/**
 * Repository set handed to use cases inside one unit-of-work transaction. Every member runs on the same
 * transaction client, so writes (state, history, inbox, checkpoint, audit, outbox) share one commit.
 * Superset of the repository shapes the consumed-event handlers need (`inbox`, `checkpoints`,
 * `reservations`, `statusHistory`).
 */
export interface ReservationRepositories {
  readonly reservations: ReservationRepository;
  readonly statusHistory: StatusHistoryRepository;
  readonly noShows: NoShowRepository;
  readonly consents: ConsentRepository;
  readonly idempotency: IdempotencyRepository;
  readonly inbox: InboxPort;
  readonly checkpoints: DonationProjectionCheckpointPort;
}

/** Shaped for `UnitOfWorkFactories.repositories`. */
export function createReservationRepositories(
  tx: ReservationTx,
): ReservationRepositories {
  return {
    reservations: new ReservationRepository(tx),
    statusHistory: new StatusHistoryRepository(tx),
    noShows: new NoShowRepository(tx),
    consents: new ConsentRepository(tx),
    idempotency: new IdempotencyRepository(tx),
    inbox: new PrismaInboxStore(tx),
    checkpoints: new PrismaDonationProjectionCheckpointStore(tx),
  };
}
