// PL-006 task 12.3 (FR-008, NFR-004): the projection-staleness indicator. It is exposed through the PL-000
// metrics registry as one unlabelled gauge, sampled in the background, and never read by a request path.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { readMaxRefreshLagMilliseconds } from "../../src/modules/matching/infrastructure/read-models/refresh-lag.ts";
import { createObservability } from "../../src/observability/observability.ts";
import {
  PROJECTION_STALENESS_METRIC,
  ProjectionStalenessGauge,
  ProjectionStalenessSampler,
} from "../../src/observability/projection-staleness.ts";
import {
  createApiHarness,
  newUserId,
  type ApiHarness,
} from "../helpers/api-harness.ts";
import { FAR_LAT, FAR_LNG, PAST_DEADLINE } from "../messaging/support.ts";

const GAUGE_LINE = new RegExp(`^${PROJECTION_STALENESS_METRIC} (\\S+)$`, "m");

function config(env: Record<string, string> = {}) {
  return loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "matching-service",
    PORT: "3003",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...env,
  });
}

describe("the gauge (FR-008)", () => {
  test("before the first sample only HELP and TYPE are rendered", () => {
    const gauge = new ProjectionStalenessGauge();
    assert.deepEqual(
      gauge.render().map((line) => line.split(" ")[0]),
      ["#", "#"],
    );
    assert.ok(!GAUGE_LINE.test(gauge.render().join("\n")));
  });

  test("the value is in seconds, has no labels, and an empty projection reads as 0", () => {
    const gauge = new ProjectionStalenessGauge();
    gauge.setMilliseconds(1500);
    assert.ok(gauge.render().includes(`${PROJECTION_STALENESS_METRIC} 1.5`));
    gauge.setMilliseconds(null);
    assert.ok(gauge.render().includes(`${PROJECTION_STALENESS_METRIC} 0`));
    gauge.setMilliseconds(-20);
    assert.ok(gauge.render().includes(`${PROJECTION_STALENESS_METRIC} 0`));
    gauge.setMilliseconds(Number.NaN);
    assert.ok(gauge.render().includes(`${PROJECTION_STALENESS_METRIC} 0`));
    assert.ok(gauge.render().every((line) => !line.includes("{")));
  });

  test("createObservability appends the gauge to the PL-000 registry output", () => {
    const { metrics, staleness } = createObservability(config());
    staleness.setMilliseconds(2000);
    const text = metrics.render();
    assert.match(text, /^# TYPE service_info gauge$/m);
    assert.match(text, /^# TYPE http_requests_total counter$/m);
    assert.equal(GAUGE_LINE.exec(text)?.[1], "2");
    assert.ok(text.endsWith("\n"));
  });

  test("the config default of the sampling interval is an engineering value, overridable", () => {
    assert.equal(config().MATCHING_STALENESS_SAMPLE_INTERVAL_SECONDS, 60);
    assert.equal(
      config({ MATCHING_STALENESS_SAMPLE_INTERVAL_SECONDS: "5" })
        .MATCHING_STALENESS_SAMPLE_INTERVAL_SECONDS,
      5,
    );
  });
});

describe("the sampler never fails or blocks anything", () => {
  test("a failing read is reported by name and keeps the previous value", async () => {
    const gauge = new ProjectionStalenessGauge();
    const errors: string[] = [];
    let fail = false;
    const sampler = new ProjectionStalenessSampler({
      gauge,
      intervalMs: 60_000,
      read: () =>
        fail
          ? Promise.reject(new TypeError("connection string is secret"))
          : Promise.resolve(4000),
      onError: (name) => errors.push(name),
    });
    await sampler.sampleOnce();
    assert.ok(gauge.render().includes(`${PROJECTION_STALENESS_METRIC} 4`));
    fail = true;
    await sampler.sampleOnce();
    assert.deepEqual(errors, ["TypeError"]);
    assert.ok(gauge.render().includes(`${PROJECTION_STALENESS_METRIC} 4`));
  });

  test("start samples at once and stop waits for a sample in progress", async () => {
    const gauge = new ProjectionStalenessGauge();
    let reads = 0;
    let release: () => void = () => undefined;
    const sampler = new ProjectionStalenessSampler({
      gauge,
      intervalMs: 3_600_000,
      read: () => {
        reads += 1;
        return new Promise<number>((resolve) => {
          release = () => resolve(1000);
        });
      },
    });
    sampler.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(reads, 1);
    let stopped = false;
    const stopping = sampler.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(stopped, false, "stop returned while a sample was running");
    release();
    await stopping;
    assert.ok(gauge.render().includes(`${PROJECTION_STALENESS_METRIC} 1`));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(reads, 1, "sampling continued after stop");
  });
});

describe("no request path reads the staleness indicator (FR-008)", () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (name === "generated") return [];
      return statSync(path).isDirectory()
        ? sourceFiles(path)
        : path.endsWith(".ts")
          ? [path]
          : [];
    });
  }

  test("no module of the domain imports the gauge or the sampler", () => {
    const root = join(import.meta.dirname, "..", "..", "src", "modules");
    const offenders = sourceFiles(root).filter((file) =>
      /projection-staleness|ProjectionStalenessGauge|PROJECTION_STALENESS_METRIC/.test(
        readFileSync(file, "utf8"),
      ),
    );
    assert.deepEqual(offenders, []);
  });
});

describe("against the real database", () => {
  let api: ApiHarness;
  let server: Server;
  let baseUrl: string;
  let staleness: ProjectionStalenessGauge;

  before(async () => {
    api = await createApiHarness();
    await api.policies.seedActive();
    const cfg = config();
    const observability = createObservability(cfg);
    staleness = observability.staleness;
    const app = createApp({
      config: cfg,
      logger: observability.logger,
      metrics: observability.metrics,
      checks: [],
      isShuttingDown: () => false,
      matchingApi: api.routers,
    });
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await api.close();
  });

  test("the sampled maximum covers a row whose write lagged its event by two minutes", async () => {
    const lagSeconds = 120;
    await api.seedDonation({
      approxLat: FAR_LAT,
      approxLng: FAR_LNG,
      collectionDeadline: PAST_DEADLINE,
      pickupWindow: { from: PAST_DEADLINE, to: PAST_DEADLINE },
      sourceEventAt: new Date(Date.now() - lagSeconds * 1000).toISOString(),
    });
    const sampler = new ProjectionStalenessSampler({
      gauge: staleness,
      intervalMs: 60_000,
      read: () => api.h.uow.run((ctx) => readMaxRefreshLagMilliseconds(ctx.tx)),
    });
    await sampler.sampleOnce();
    const metrics = await (await fetch(`${baseUrl}/metrics`)).text();
    const value = Number(GAUGE_LINE.exec(metrics)?.[1]);
    assert.ok(
      value >= lagSeconds - 5,
      `gauge ${String(value)} s is below the seeded lag`,
    );
    // No labels and no identifying value in the whole gauge block.
    const block = metrics
      .split("\n")
      .filter((line) => line.includes(PROJECTION_STALENESS_METRIC));
    assert.equal(block.length, 3);
    assert.ok(block.every((line) => !line.includes("{")));
  });

  test("an enormous staleness value gates nothing: health, ready and the marketplace still answer", async () => {
    staleness.setMilliseconds(Number.MAX_SAFE_INTEGER);
    assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/ready`)).status, 200);
    const headers = await api.asNgoMember(
      newUserId(),
      (await api.seedNgo()).organizationId,
    );
    const search = await fetch(`${baseUrl}/api/v1/marketplace?limit=1`, {
      headers,
    });
    assert.equal(search.status, 200);
    const recommendations = await fetch(
      `${baseUrl}/api/v1/matches/for-ngo?limit=1`,
      { headers },
    );
    assert.equal(recommendations.status, 200);
  });

  test("the metrics output carries no identifying label after traffic", async () => {
    const text = await (await fetch(`${baseUrl}/metrics`)).text();
    assert.doesNotMatch(
      text,
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
      "an identifier reached the metrics output",
    );
  });
});
