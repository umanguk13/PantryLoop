import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";

/** An empty value counts as not set, so Compose files can leave variables blank. */
const optionalUrl = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.url().optional(),
);

/**
 * Environment of notification-service. Names follow the inventory in design.md.
 * Connection URLs are optional in the skeleton and only feed readiness checks.
 */
export const serviceConfigSchema = baseConfigSchema.extend({
  NOTIFICATION_DATABASE_URL: optionalUrl,
  REDIS_URL: optionalUrl,
  RABBITMQ_URL: optionalUrl,
});

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);
