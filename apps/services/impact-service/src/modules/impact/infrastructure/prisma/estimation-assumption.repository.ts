// Read-only Estimation_Assumption lookup (task 4.3). Returns undefined when nothing
// matches — never a defaulted factor (FR-040, FR-041, A-05).
import type { EstimationAssumption } from "../../domain/estimate.ts";
import type { ImpactTx } from "./client.ts";

export class EstimationAssumptionRepository {
  private readonly tx: ImpactTx;

  constructor(tx: ImpactTx) {
    this.tx = tx;
  }

  /** The highest-version assumption effective at the given instant, if any. */
  async findEffective(
    estimateType: string,
    asOfUtc: string,
  ): Promise<EstimationAssumption | undefined> {
    const asOf = new Date(asOfUtc);
    const row = await this.tx.estimationAssumption.findFirst({
      where: {
        estimateType,
        effectiveFrom: { lte: asOf },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOf } }],
      },
      orderBy: { version: "desc" },
    });
    if (row === null) return undefined;
    return toAssumption(row);
  }

  /** Every estimate type's best effective assumption at the given instant. */
  async listEffective(asOfUtc: string): Promise<EstimationAssumption[]> {
    const asOf = new Date(asOfUtc);
    const rows = await this.tx.estimationAssumption.findMany({
      where: {
        effectiveFrom: { lte: asOf },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOf } }],
      },
      orderBy: [{ estimateType: "asc" }, { version: "desc" }],
    });
    const best = new Map<string, EstimationAssumption>();
    for (const row of rows) {
      if (!best.has(row.estimateType)) {
        best.set(row.estimateType, toAssumption(row));
      }
    }
    return [...best.values()];
  }
}

type AssumptionRow = {
  id: string;
  version: number;
  estimateType: string;
  factor: { toString(): string };
  sourceCitation: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
};

function toAssumption(row: AssumptionRow): EstimationAssumption {
  return {
    id: row.id,
    version: row.version,
    estimateType: row.estimateType,
    factor: row.factor.toString(),
    sourceCitation: row.sourceCitation,
    effectiveFrom: row.effectiveFrom.toISOString(),
    ...(row.effectiveTo !== null && {
      effectiveTo: row.effectiveTo.toISOString(),
    }),
  };
}
