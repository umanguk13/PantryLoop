// Template management (task 9.8, FR-020, FR-021, FR-022, FR-024, FR-060, FR-061).
// Administrative seeding only: PL-009 defines no public template-authoring route or
// actor, so this use case is reachable through scripts and tests, not through HTTP.
import type { Template } from "../infrastructure/prisma/generated/client.ts";
import { findNotificationTypeDefinition } from "../domain/notification-type-catalog.ts";
import { validateTemplate } from "../domain/validate-template.ts";
import type { UnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import { templateValidationFailed } from "../presentation/errors.ts";

export interface UpsertTemplateInput {
  readonly notificationType: string;
  readonly locale: string;
  readonly titlePattern: string;
  readonly bodyPattern: string;
}

/**
 * Validates and activates a new Template version in one transaction. The new version
 * becomes the single active version for its (notificationType, locale) pair, and the
 * write is audited with an AuditEventRecorded outbox row (FR-060, FR-061).
 */
export async function upsertTemplate(
  deps: { readonly uow: UnitOfWork },
  actor: string,
  input: UpsertTemplateInput,
): Promise<Template> {
  const definition = findNotificationTypeDefinition(input.notificationType);
  if (definition === undefined) throw templateValidationFailed();
  const result = validateTemplate(definition, input);
  if (!result.valid) throw templateValidationFailed();
  return deps.uow.run(async (ctx) => {
    const version =
      (await ctx.templates.latestVersion(
        input.notificationType,
        input.locale,
      )) + 1;
    await ctx.templates.deactivateAll(input.notificationType, input.locale);
    const row = await ctx.templates.create({
      notificationType: input.notificationType,
      locale: input.locale,
      version,
      titlePattern: input.titlePattern,
      bodyPattern: input.bodyPattern,
      isActive: true,
    });
    await ctx.audit.record({
      actor,
      outcome: "SUCCESS",
      entry: {
        action: "TEMPLATE_CHANGED",
        resource: "template",
        metadata: {
          notificationType: row.notificationType,
          locale: row.locale,
          version: row.version,
          isActive: row.isActive,
        },
      },
    });
    return row;
  });
}
