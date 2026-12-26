import type { ServerDb } from "../domain/ports";

/** D1 adapter for the domain's ServerDb surface. */
export function d1Db(d1: D1Database): ServerDb {
  const prepare = (sql: string, params: readonly unknown[] = []) =>
    d1.prepare(sql).bind(...(params as unknown[]));
  return {
    async run(sql, params = []) {
      const res = await prepare(sql, params).run();
      return { changes: res.meta.changes };
    },
    async get<T>(sql: string, params: readonly unknown[] = []) {
      const row = await prepare(sql, params).first<T>();
      return row ?? undefined;
    },
    async all<T>(sql: string, params: readonly unknown[] = []) {
      const res = await prepare(sql, params).all<T>();
      return res.results;
    },
    /** D1 batch: one transaction — every statement commits or none do. */
    async batch(statements) {
      const results = await d1.batch(
        statements.map((st) => prepare(st.sql, st.params ?? [])),
      );
      return results.map((r) => ({ changes: r.meta.changes }));
    },
  };
}
