/**
 * Domain ports: interfaces the domain/services depend on.
 * Infrastructure implements them (D1 in production, node:sqlite in tests).
 * The domain layer imports nothing from services/infra/adapters — enforced
 * by dependency-cruiser in CI (see .dependency-cruiser.cjs).
 */
export interface SqlStatement {
  sql: string;
  params?: readonly unknown[];
}

export interface ServerDb {
  run(sql: string, params?: readonly unknown[]): Promise<{ changes: number }>;
  get<T>(sql: string, params?: readonly unknown[]): Promise<T | undefined>;
  all<T>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  /**
   * Atomic multi-statement write: ALL statements commit or NONE do.
   * D1 implements this with db.batch() (a real transaction); the test
   * adapter wraps node:sqlite in BEGIN/COMMIT. Statements cannot see each
   * other's results, so cross-statement values are derived inside SQL
   * (subqueries / json_object) — never read-then-write in JS.
   */
  batch(statements: readonly SqlStatement[]): Promise<{ changes: number }[]>;
}
