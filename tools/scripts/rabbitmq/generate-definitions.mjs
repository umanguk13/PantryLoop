// Generates infrastructure/rabbitmq/definitions.json from the consumer map below.
// Usage: node tools/scripts/rabbitmq/generate-definitions.mjs [--check]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const EVENTS = {
  OrganizationVerified: ["matching", "notification"],
  OrganizationSuspended: [
    "matching",
    "donation",
    "reservation",
    "fulfillment",
    "notification",
  ],
  NgoCapabilitiesChanged: ["matching"],
  OrganizationServiceAreaChanged: ["matching"],
  MembershipChanged: ["reservation", "fulfillment", "notification"],
  DonationPublished: ["matching", "impact", "notification"],
  DonationUpdated: ["matching", "reservation"],
  DonationPaused: ["matching", "reservation", "fulfillment", "notification"],
  DonationCancelled: ["matching", "reservation", "fulfillment", "notification"],
  DonationExpired: ["matching", "reservation"],
  DonationReserved: ["donation", "matching", "impact", "notification"],
  ReservationAccepted: ["fulfillment", "notification"],
  ReservationRejectedByDonation: ["reservation", "notification"],
  ReservationExpired: ["donation", "matching", "fulfillment", "notification"],
  ReservationCancelled: ["donation", "matching", "fulfillment", "notification"],
  PickupDetailsAuthorized: ["fulfillment", "notification"],
  PickupDetailsRevoked: ["notification"],
  DeliveryTaskAssigned: ["notification"],
  DeliveryTaskReassigned: ["notification"],
  FulfillmentPickedUp: ["impact", "notification"],
  FulfillmentDelivered: ["impact", "notification"],
  RecipientReceiptConfirmed: ["reservation", "impact", "notification"],
  DonationCompleted: ["donation", "matching", "impact", "notification"],
  QuantityDiscrepancyReported: ["impact", "notification"],
  IncidentOpened: ["donation", "reservation", "notification"],
  IncidentResolved: ["donation", "reservation", "notification"],
  AuditEventRecorded: ["audit-read-model"],
};
const EXCHANGE = "pantryloop.events";
const DLX = "pantryloop.events.dlx";
const vhost = "/";

const consumers = [...new Set(Object.values(EVENTS).flat())].sort();
const queueOf = (c) => `${c}.events`;
const queues = [];
const bindings = [];
for (const c of consumers) {
  const q = queueOf(c);
  queues.push({
    name: q,
    vhost,
    durable: true,
    auto_delete: false,
    arguments: {
      "x-queue-type": "quorum",
      "x-dead-letter-exchange": DLX,
      "x-dead-letter-routing-key": q,
    },
  });
  queues.push({
    name: `${q}.dlq`,
    vhost,
    durable: true,
    auto_delete: false,
    arguments: { "x-queue-type": "quorum" },
  });
  bindings.push({
    source: DLX,
    vhost,
    destination: `${q}.dlq`,
    destination_type: "queue",
    routing_key: q,
    arguments: {},
  });
  for (const [type, list] of Object.entries(EVENTS)) {
    if (list.includes(c)) {
      bindings.push({
        source: EXCHANGE,
        vhost,
        destination: q,
        destination_type: "queue",
        routing_key: type,
        arguments: {},
      });
    }
  }
}
const definitions = {
  rabbit_version: "4.0",
  vhosts: [{ name: vhost }],
  exchanges: [
    {
      name: EXCHANGE,
      vhost,
      type: "topic",
      durable: true,
      auto_delete: false,
      internal: false,
      arguments: {},
    },
    {
      name: DLX,
      vhost,
      type: "direct",
      durable: true,
      auto_delete: false,
      internal: false,
      arguments: {},
    },
  ],
  queues,
  bindings,
};
const out = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../infrastructure/rabbitmq/definitions.json",
);
const text = `${JSON.stringify(definitions, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (readFileSync(out, "utf8") !== text) {
    console.error("definitions.json is out of date");
    process.exit(1);
  }
  console.log("definitions.json is up to date");
} else {
  writeFileSync(out, text);
  console.log(
    `wrote ${out}: ${queues.length} queues, ${bindings.length} bindings`,
  );
}
