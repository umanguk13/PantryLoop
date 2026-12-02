import type { Router } from "express";
import type { AcceptUseCase } from "../application/accept.ts";
import type { CancelUseCase } from "../application/cancel.ts";
import type { DonorApprovalUseCase } from "../application/donor-approval.ts";
import type {
  ResolveAppealUseCase,
  SubmitAppealUseCase,
} from "../application/no-show-appeal.ts";
import type { NoShowUseCase } from "../application/no-show.ts";
import type { ReadActiveReservationUseCase } from "../application/read-active-reservation.ts";
import type { ListNoShowPatternsUseCase } from "../application/list-no-show-patterns.ts";
import type { ListReservationsUseCase } from "../application/list-reservations.ts";
import type { ReadReservationUseCase } from "../application/read-reservation.ts";
import type { ReadStatusHistoryUseCase } from "../application/read-status-history.ts";
import type { ReserveUseCase } from "../application/reserve.ts";
import type { AuthProvider } from "@pantryloop/backend-common";
import type { AccountContextProvider } from "./middleware/account-status.middleware.ts";
import type { ReservationScopeDeps } from "./middleware/reservation-scope.middleware.ts";
import { createAcceptRouter } from "./accept.router.ts";
import { createCancelRouter } from "./cancel.router.ts";
import { createDonorApprovalRouter } from "./donor-approval.router.ts";
import { createHistoryRouter } from "./history.router.ts";
import { createInternalRouter } from "./internal.router.ts";
import { createNoShowAppealRouter } from "./no-show-appeal.router.ts";
import { createNoShowRouter } from "./no-show.router.ts";
import { createReadRouter } from "./read.router.ts";
import { createReservationsRouter } from "./reservations.router.ts";
import { createInternalAuth } from "./middleware/internal-auth.middleware.ts";

export interface ReservationRouterDependencies {
  readonly auth: {
    readonly authProvider: AuthProvider;
    readonly accounts: AccountContextProvider;
  };
  readonly scope: ReservationScopeDeps;
  readonly reserve: ReserveUseCase;
  readonly listReservations: ListReservationsUseCase;
  readonly readReservation: ReadReservationUseCase;
  readonly listNoShowPatterns: ListNoShowPatternsUseCase;
  readonly readStatusHistory: ReadStatusHistoryUseCase;
  readonly accept: AcceptUseCase;
  readonly donorApproval: DonorApprovalUseCase;
  readonly cancel: CancelUseCase;
  readonly noShow: NoShowUseCase;
  readonly submitAppeal: SubmitAppealUseCase;
  readonly resolveAppeal: ResolveAppealUseCase;
  readonly internalAuth: ReturnType<typeof createInternalAuth>;
  readonly readActiveReservation: ReadActiveReservationUseCase;
}

/** Builds every public and internal route used by the running service. */
export function createReservationRouters(
  deps: ReservationRouterDependencies,
): Router[] {
  return [
    createReservationsRouter({ auth: deps.auth, reserve: deps.reserve }),
    createReadRouter({
      auth: deps.auth,
      scope: deps.scope,
      listReservations: deps.listReservations,
      readReservation: deps.readReservation,
      listNoShowPatterns: deps.listNoShowPatterns,
    }),
    createHistoryRouter({
      auth: deps.auth,
      scope: deps.scope,
      readStatusHistory: deps.readStatusHistory,
    }),
    createAcceptRouter({
      auth: deps.auth,
      scope: deps.scope,
      accept: deps.accept,
    }),
    createDonorApprovalRouter({
      auth: deps.auth,
      scope: deps.scope,
      donorApproval: deps.donorApproval,
    }),
    createCancelRouter({
      auth: deps.auth,
      scope: deps.scope,
      cancel: deps.cancel,
    }),
    createNoShowRouter({
      auth: deps.auth,
      scope: deps.scope,
      noShow: deps.noShow,
    }),
    createNoShowAppealRouter({
      auth: deps.auth,
      scope: deps.scope,
      submitAppeal: deps.submitAppeal,
      resolveAppeal: deps.resolveAppeal,
    }),
    createInternalRouter({
      internalAuth: deps.internalAuth,
      readActiveReservation: deps.readActiveReservation,
    }),
  ];
}
