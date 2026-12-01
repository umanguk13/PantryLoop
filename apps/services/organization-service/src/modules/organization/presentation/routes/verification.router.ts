/**
 * Verification routes, part 1: cases and documents (FR-070 to FR-073, FR-090). Tenant-scoped route
 * class: verified user, enabled account, own ACTIVE membership, Admin_Role, organization not
 * suspended. Submission, review, access and reviewer routes are added by tasks 10.2 to 10.4.
 * Task 10.3 adds, when `documentAccess` is supplied:
 *   GET /api/v1/organizations/:organizationId/verification-cases/:caseId/documents/:documentId/access
 *   GET /api/v1/verification-cases/:caseId/documents/:documentId/access   (Platform_Admin)
 * Not mounted into `app.ts` here (task 14.1).
 *
 *   POST   /api/v1/organizations/:organizationId/verification-cases
 *   POST   /api/v1/organizations/:organizationId/verification-cases/:caseId/documents
 *            multipart/form-data: text field `documentType`, one file part `file`
 *   DELETE /api/v1/organizations/:organizationId/verification-cases/:caseId/documents/:documentId
 *
 * The upload body is read with busboy and capped at the configured maximum size, so an oversized
 * file is never held in memory in full. The file name sent by the client is ignored.
 */
import {
  AppError,
  badRequest,
  correlationIdOf,
  identityOf,
  notFound,
  unauthorized,
} from "@pantryloop/backend-common";
import busboy from "busboy";
import express from "express";
import type {
  ErrorRequestHandler,
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from "express";
import type { VerificationDocumentAccess } from "../../application/verification-document-access.ts";
import type { VerificationReviewContacts } from "../../application/verification-review-contacts.ts";
import {
  payloadTooLarge,
  type VerificationWorkflow,
} from "../../application/verification-workflow.ts";
import { UnitOfWorkUnavailableError } from "../../infrastructure/prisma/unit-of-work.ts";
import type { DenialAuditRecorder } from "../middleware/denial-audit.ts";
import {
  requireAdminRole,
  requireWritableOrganization,
} from "../middleware/require-admin-role.middleware.ts";
import {
  requirePlatformAdmin,
  type PlatformRoleSource,
} from "../middleware/require-platform-admin.middleware.ts";
import {
  ROUTE_CLASS_LOCALS_KEY,
  authenticateCaller,
  type CallerAuthDeps,
} from "../middleware/self-service-route.ts";
import {
  resolveTenantScope,
  tenantContextOf,
  type TenantMembershipLookup,
} from "../middleware/tenant-scope.middleware.ts";
import { setNoStore } from "../no-store.ts";

export interface VerificationRouterDeps {
  readonly auth: CallerAuthDeps;
  readonly memberships: TenantMembershipLookup;
  readonly denialAudit: DenialAuditRecorder;
  readonly verification: VerificationWorkflow;
  /**
   * Platform role lookup. The reviewer routes are registered only when this is supplied, so the
   * 10.1 wiring (tenant routes only) keeps working unchanged.
   */
  readonly platformRoles?: PlatformRoleSource | undefined;
  /** Max JSON body size of the reject route. Default 4kb (transport bound, not a reason rule). */
  readonly bodyLimit?: string | undefined;
  /**
   * Signed-URL access to verification documents (task 10.3). The routes are registered only when
   * this is supplied; the Platform_Admin variant also needs `platformRoles`.
   */
  readonly documentAccess?: VerificationDocumentAccess | undefined;
  /**
   * Reviewer read of Private_Contacts (task 10.4). Registered only when supplied and only together
   * with `platformRoles`:
   *   GET /api/v1/verification-cases/:caseId/private-contacts?purpose=VERIFICATION_REVIEW
   */
  readonly reviewContacts?: VerificationReviewContacts | undefined;
}

function queryString(req: Request, name: string): string | undefined {
  const value = req.query[name];
  return typeof value === "string" ? value : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOCUMENT_TYPE_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Multipart framing and the text field on top of the file bytes. */
const MULTIPART_OVERHEAD_BYTES = 16 * 1024;
const FILE_FIELD = "file";
const TYPE_FIELD = "documentType";

interface ParsedUpload {
  readonly documentType: string;
  readonly declaredContentType: string;
  readonly bytes: Buffer;
}

/**
 * Reads exactly one `file` part and one `documentType` field. Rejects with 413 when the file
 * exceeds `maxBytes` and with 400 for any other malformed body.
 */
function readUpload(req: Request, maxBytes: number): Promise<ParsedUpload> {
  return new Promise<ParsedUpload>((resolve, reject) => {
    const invalid = (): AppError =>
      badRequest("The request body is not valid.");
    const contentLength = Number(req.headers["content-length"]);
    if (
      Number.isFinite(contentLength) &&
      contentLength > maxBytes + MULTIPART_OVERHEAD_BYTES
    ) {
      reject(payloadTooLarge());
      return;
    }
    let parser: busboy.Busboy;
    try {
      parser = busboy({
        headers: req.headers,
        limits: {
          files: 1,
          fields: 1,
          fieldSize: 128,
          fieldNameSize: 32,
          // busboy reports `limit` when the count reaches fileSize, so a file of exactly
          // `maxBytes` needs one byte of headroom. Anything longer is cut off and rejected.
          fileSize: maxBytes + 1,
        },
      });
    } catch {
      reject(invalid());
      return;
    }
    let documentType: string | undefined;
    let file: { bytes: Buffer; contentType: string } | undefined;
    let failure: AppError | undefined;
    const fail = (error: AppError): void => {
      failure ??= error;
    };
    parser.on("field", (name, value, info) => {
      if (name !== TYPE_FIELD || documentType !== undefined) {
        fail(invalid());
        return;
      }
      if (info.valueTruncated) fail(invalid());
      documentType = value;
    });
    parser.on("file", (name, stream, info) => {
      const chunks: Buffer[] = [];
      if (name !== FILE_FIELD || file !== undefined) {
        fail(invalid());
        stream.resume();
        return;
      }
      stream.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      stream.on("limit", () => {
        fail(payloadTooLarge());
      });
      stream.on("end", () => {
        file = {
          bytes: Buffer.concat(chunks),
          contentType: info.mimeType,
        };
      });
    });
    parser.on("filesLimit", () => {
      fail(invalid());
    });
    parser.on("fieldsLimit", () => {
      fail(invalid());
    });
    parser.on("error", () => {
      reject(failure ?? invalid());
    });
    parser.on("close", () => {
      if (failure !== undefined) {
        reject(failure);
      } else if (documentType === undefined || file === undefined) {
        reject(invalid());
      } else {
        resolve({
          documentType,
          declaredContentType: file.contentType,
          bytes: file.bytes,
        });
      }
    });
    req.pipe(parser);
  });
}

const markTenantScopedRoute: RequestHandler = (
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  res.locals[ROUTE_CLASS_LOCALS_KEY] = "tenant-scoped";
  next();
};

const markPlatformAdminRoute: RequestHandler = (
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  res.locals[ROUTE_CLASS_LOCALS_KEY] = "platform-admin";
  next();
};

export function createVerificationRouter(deps: VerificationRouterDeps): Router {
  const router = express.Router();
  const writeGate = [
    ...authenticateCaller(deps.auth),
    markTenantScopedRoute,
    resolveTenantScope({
      paramName: "organizationId",
      memberships: deps.memberships,
      audit: deps.denialAudit,
    }),
    requireAdminRole(deps.denialAudit),
    requireWritableOrganization(),
  ];

  const scopeOf = (res: Response) => {
    const context = tenantContextOf(res);
    if (context === undefined) throw unauthorized();
    return context.scope;
  };
  const uuidParam = (req: Request, name: string): string => {
    const value = String(req.params[name] ?? "");
    // Same answer as an unknown id: no hint about existence.
    if (!UUID.test(value)) throw notFound();
    return value.toLowerCase();
  };
  const mapUnavailable = (error: unknown): never => {
    if (error instanceof UnitOfWorkUnavailableError) {
      throw new AppError(
        503,
        "UPSTREAM_UNAVAILABLE",
        "The service is temporarily unavailable. Retry the request.",
      );
    }
    throw error;
  };

  const base = "/api/v1/organizations/:organizationId/verification-cases";

  router.post(base, ...writeGate, async (_req: Request, res: Response) => {
    const opened = await deps.verification
      .openCase({ scope: scopeOf(res), correlationId: correlationIdOf(res) })
      .catch(mapUnavailable);
    setNoStore(res);
    res.status(201).json({
      id: opened.id,
      attemptNumber: opened.attemptNumber,
      status: opened.status,
      createdAt: opened.createdAt.toISOString(),
    });
  });

  router.post(
    `${base}/:caseId/documents`,
    ...writeGate,
    async (req: Request, res: Response) => {
      const caseId = uuidParam(req, "caseId");
      // FR-073: without the configured limits nothing is read from the body.
      const maxBytes = deps.verification.maxUploadBytes();
      const upload = await readUpload(req, maxBytes);
      if (!DOCUMENT_TYPE_CODE.test(upload.documentType)) {
        throw badRequest("The request body is not valid.", {
          issues: [{ field: TYPE_FIELD, code: "invalid_format" }],
        });
      }
      const document = await deps.verification
        .uploadDocument({
          scope: scopeOf(res),
          caseId,
          documentType: upload.documentType,
          declaredContentType: upload.declaredContentType,
          bytes: upload.bytes,
          correlationId: correlationIdOf(res),
        })
        .catch(mapUnavailable);
      setNoStore(res);
      res.status(201).json({
        id: document.id,
        verificationCaseId: document.verificationCaseId,
        documentType: document.documentType,
        contentType: document.contentType,
        sizeBytes: document.sizeBytes,
        createdAt: document.createdAt.toISOString(),
      });
    },
  );

  router.delete(
    `${base}/:caseId/documents/:documentId`,
    ...writeGate,
    async (req: Request, res: Response) => {
      await deps.verification
        .deleteDocument({
          scope: scopeOf(res),
          caseId: uuidParam(req, "caseId"),
          documentId: uuidParam(req, "documentId"),
          correlationId: correlationIdOf(res),
        })
        .catch(mapUnavailable);
      setNoStore(res);
      res.status(204).end();
    },
  );

  // Submission (FR-074, FR-075) and the case list with the decision reason (FR-087).
  router.post(
    `${base}/:caseId/submit`,
    ...writeGate,
    async (req: Request, res: Response) => {
      const result = await deps.verification
        .submitCase({
          scope: scopeOf(res),
          caseId: uuidParam(req, "caseId"),
          correlationId: correlationIdOf(res),
        })
        .catch(mapUnavailable);
      setNoStore(res);
      res.status(200).json(result);
    },
  );

  router.get(
    base,
    ...authenticateCaller(deps.auth),
    markTenantScopedRoute,
    resolveTenantScope({
      paramName: "organizationId",
      memberships: deps.memberships,
      audit: deps.denialAudit,
    }),
    requireAdminRole(deps.denialAudit),
    async (_req: Request, res: Response) => {
      const page = await deps.verification
        .listOrganizationCases(scopeOf(res))
        .catch(mapUnavailable);
      setNoStore(res);
      res.status(200).json(page);
    },
  );

  // Document access (FR-088, FR-089). The response carries a signed URL: `no-store` (SEC-012), and
  // the URL is only written to the response body, never logged or audited (NFR-004).
  const documentAccess = deps.documentAccess;
  const accessBody = (grant: {
    readonly url: string;
    readonly expiresInSeconds: number;
  }) => ({ url: grant.url, expiresInSeconds: grant.expiresInSeconds });

  if (documentAccess !== undefined) {
    router.get(
      `${base}/:caseId/documents/:documentId/access`,
      ...authenticateCaller(deps.auth),
      markTenantScopedRoute,
      resolveTenantScope({
        paramName: "organizationId",
        memberships: deps.memberships,
        audit: deps.denialAudit,
      }),
      requireAdminRole(deps.denialAudit),
      async (req: Request, res: Response) => {
        const grant = await documentAccess
          .accessAsMember({
            scope: scopeOf(res),
            caseId: uuidParam(req, "caseId"),
            documentId: uuidParam(req, "documentId"),
            correlationId: correlationIdOf(res),
          })
          .catch(mapUnavailable);
        setNoStore(res);
        res.status(200).json(accessBody(grant));
      },
    );
  }

  // Reviewer routes (Platform_Admin, FR-076 to FR-079). They name no organization: the case row
  // decides it, and the conflict-of-interest check runs inside every action (FR-082).
  if (deps.platformRoles !== undefined) {
    const reviewerGate = [
      ...authenticateCaller(deps.auth),
      markPlatformAdminRoute,
      requirePlatformAdmin(deps.platformRoles, deps.denialAudit),
    ];
    const reviewBase = "/api/v1/verification-cases";
    const actorOf = (res: Response): string => {
      const identity = identityOf(res);
      if (identity === undefined) throw unauthorized();
      return identity.userId;
    };

    router.get(
      reviewBase,
      ...reviewerGate,
      async (req: Request, res: Response) => {
        const rawLimit = queryString(req, "limit");
        const cursor = queryString(req, "cursor");
        const page = await deps.verification
          .listReviewQueue({
            limit: rawLimit === undefined ? undefined : Number(rawLimit),
            cursor,
          })
          .catch(mapUnavailable);
        setNoStore(res);
        res.status(200).json(page);
      },
    );

    const act =
      (action: "startReview" | "approveCase") =>
      async (req: Request, res: Response): Promise<void> => {
        const result = await deps.verification[action]({
          actorUserId: actorOf(res),
          caseId: uuidParam(req, "caseId"),
          correlationId: correlationIdOf(res),
        }).catch(mapUnavailable);
        setNoStore(res);
        res.status(200).json(result);
      };
    router.post(
      `${reviewBase}/:caseId/start-review`,
      ...reviewerGate,
      act("startReview"),
    );
    router.post(
      `${reviewBase}/:caseId/approve`,
      ...reviewerGate,
      act("approveCase"),
    );
    router.post(
      `${reviewBase}/:caseId/reject`,
      ...reviewerGate,
      express.json({ limit: deps.bodyLimit ?? "4kb" }),
      async (req: Request, res: Response) => {
        const body: unknown = req.body;
        const reason =
          typeof body === "object" && body !== null
            ? (body as Record<string, unknown>)["reason"]
            : undefined;
        const result = await deps.verification
          .rejectCase({
            actorUserId: actorOf(res),
            caseId: uuidParam(req, "caseId"),
            reason,
            correlationId: correlationIdOf(res),
          })
          .catch(mapUnavailable);
        setNoStore(res);
        res.status(200).json(result);
      },
    );
    // Private_Contacts for the recorded Reviewer of an IN_REVIEW case (FR-097, AC-033).
    const reviewContacts = deps.reviewContacts;
    if (reviewContacts !== undefined) {
      router.get(
        `${reviewBase}/:caseId/private-contacts`,
        ...reviewerGate,
        async (req: Request, res: Response) => {
          // Set first so every outcome, including a refusal, is `no-store`.
          setNoStore(res);
          const contacts = await reviewContacts
            .readContacts({
              actorUserId: actorOf(res),
              caseId: uuidParam(req, "caseId"),
              purpose: queryString(req, "purpose"),
              correlationId: correlationIdOf(res),
            })
            .catch(mapUnavailable);
          res.status(200).json({
            items: contacts.map((c) => ({
              id: c.id,
              name: c.name,
              phone: c.phone,
              email: c.email,
              createdAt: c.createdAt.toISOString(),
            })),
          });
        },
      );
    }
    if (documentAccess !== undefined) {
      router.get(
        `${reviewBase}/:caseId/documents/:documentId/access`,
        ...reviewerGate,
        async (req: Request, res: Response) => {
          const grant = await documentAccess
            .accessAsPlatformAdmin({
              actorUserId: actorOf(res),
              caseId: uuidParam(req, "caseId"),
              documentId: uuidParam(req, "documentId"),
              correlationId: correlationIdOf(res),
            })
            .catch(mapUnavailable);
          setNoStore(res);
          res.status(200).json(accessBody(grant));
        },
      );
    }
    router.use(((error, _req, _res, next) => {
      const type = (error as { type?: unknown } | null)?.type;
      if (type === "entity.parse.failed" || type === "entity.too.large") {
        next(badRequest("The request body is not valid."));
        return;
      }
      next(error);
    }) satisfies ErrorRequestHandler);
  }

  return router;
}
