// Per-service OpenAPI locations (relative to the repository root).
// Files are created by task 8 (skeletons). The AI service spec is exported by FastAPI
// (task 12) to services/ai-intelligence-service/openapi.yaml.
export const OPENAPI_LOCATIONS = {
  "api-gateway": "apps/api-gateway/openapi.yaml",
  "organization-service": "apps/services/organization-service/openapi.yaml",
  "donation-service": "apps/services/donation-service/openapi.yaml",
  "matching-service": "apps/services/matching-service/openapi.yaml",
  "reservation-service": "apps/services/reservation-service/openapi.yaml",
  "fulfillment-service": "apps/services/fulfillment-service/openapi.yaml",
  "notification-service": "apps/services/notification-service/openapi.yaml",
  "impact-service": "apps/services/impact-service/openapi.yaml",
  "ai-intelligence-service": "services/ai-intelligence-service/openapi.yaml",
} as const;

export type ServiceName = keyof typeof OPENAPI_LOCATIONS;
