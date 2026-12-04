// Imports infrastructure/rabbitmq/definitions.json into the running Compose broker.
// Usage: pnpm rabbitmq:bootstrap (after `docker compose up -d --wait`).
// Import after start, not with load_definitions at boot: boot-time loading stops RabbitMQ from
// creating the RABBITMQ_DEFAULT_USER account. The import is idempotent.
import { spawnSync } from "node:child_process";

const result = spawnSync(
  "docker",
  [
    "compose",
    "exec",
    "-T",
    "rabbitmq",
    "rabbitmqctl",
    "import_definitions",
    "/etc/rabbitmq/definitions.json",
  ],
  { stdio: "inherit" },
);
if (result.error) {
  console.error(`Cannot run docker: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
