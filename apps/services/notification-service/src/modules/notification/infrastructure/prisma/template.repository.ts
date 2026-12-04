import type { NotificationTx } from "./client.ts";

export class TemplateRepository {
  private readonly tx: NotificationTx;

  constructor(tx: NotificationTx) {
    this.tx = tx;
  }

  findActive(notificationType: string, locale: string) {
    return this.tx.template.findFirst({
      where: { notificationType, locale, isActive: true },
      orderBy: { version: "desc" },
    });
  }

  /** Highest stored version for the pair, or 0 when none exists. */
  async latestVersion(
    notificationType: string,
    locale: string,
  ): Promise<number> {
    const row = await this.tx.template.findFirst({
      where: { notificationType, locale },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    return row?.version ?? 0;
  }

  /** Deactivates every active version of the pair (one active version at a time). */
  async deactivateAll(notificationType: string, locale: string): Promise<void> {
    await this.tx.template.updateMany({
      where: { notificationType, locale, isActive: true },
      data: { isActive: false },
    });
  }

  create(data: {
    readonly notificationType: string;
    readonly locale: string;
    readonly version: number;
    readonly titlePattern: string;
    readonly bodyPattern: string;
    readonly isActive: boolean;
  }) {
    return this.tx.template.create({ data });
  }
}
