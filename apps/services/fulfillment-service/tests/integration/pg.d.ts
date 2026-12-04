// Same minimal pg surface used by the other services' database integration tests.
declare module "pg" {
  export interface QueryResult {
    rowCount: number | null;
    rows: Array<Record<string, unknown>>;
  }
  export class Client {
    constructor(config: { connectionString: string });
    connect(): Promise<void>;
    query(text: string, values?: unknown[]): Promise<QueryResult>;
    end(): Promise<void>;
  }
  const pg: { Client: typeof Client };
  export default pg;
}
