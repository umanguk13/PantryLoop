/**
 * Private contact repository (FR-015, FR-016, PRV-001). Contacts are never selected into a public
 * or list shape; every method is tenant-scoped.
 */
import type { TenantScope } from "../../domain/tenant-scope.ts";
import type { Db } from "./repository-support.ts";

export interface ContactRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly createdAt: Date;
}

export interface ContactInput {
  readonly name: string;
  readonly phone?: string | null;
  readonly email?: string | null;
}

const CONTACT_SELECT = {
  id: true,
  organizationId: true,
  name: true,
  phone: true,
  email: true,
  createdAt: true,
} as const;

export class ContactRepository {
  private readonly db: Db;

  public constructor(db: Db) {
    this.db = db;
  }

  public async list(scope: TenantScope): Promise<readonly ContactRecord[]> {
    return this.db.privateContact.findMany({
      where: { organizationId: scope.organizationId },
      select: CONTACT_SELECT,
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * Reviewer read (FR-097). Not tenant-scoped: the caller has already proved the case is IN_REVIEW
   * for this organization and that the caller is its recorded Reviewer.
   */
  public async listForInternal(
    organizationId: string,
  ): Promise<readonly ContactRecord[]> {
    return this.db.privateContact.findMany({
      where: { organizationId },
      select: CONTACT_SELECT,
      orderBy: { createdAt: "asc" },
    });
  }

  public async create(
    scope: TenantScope,
    input: ContactInput,
  ): Promise<ContactRecord> {
    return this.db.privateContact.create({
      data: {
        organizationId: scope.organizationId,
        name: input.name,
        phone: input.phone ?? null,
        email: input.email ?? null,
      },
      select: CONTACT_SELECT,
    });
  }

  /** Returns false when the contact does not exist in this tenant. */
  public async update(
    scope: TenantScope,
    contactId: string,
    input: ContactInput,
  ): Promise<boolean> {
    const result = await this.db.privateContact.updateMany({
      where: { id: contactId, organizationId: scope.organizationId },
      data: {
        name: input.name,
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
      },
    });
    return result.count === 1;
  }

  public async remove(scope: TenantScope, contactId: string): Promise<boolean> {
    const result = await this.db.privateContact.deleteMany({
      where: { id: contactId, organizationId: scope.organizationId },
    });
    return result.count === 1;
  }
}
