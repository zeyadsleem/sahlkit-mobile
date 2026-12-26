import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { ServerDb } from "../src/domain/ports";

/**
 * node:sqlite behind the async ServerDb surface. Statements execute
 * synchronously but every await yields, so Promise.all calls interleave
 * exactly at the race windows D1 would expose. batch() is a real SQL
 * transaction, mirroring D1 db.batch() atomicity.
 * All migrations in apps/api/migrations run in filename order.
 */
export function testDb(): ServerDb {
  const raw = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(dir).sort()) {
    if (file.endsWith(".sql")) {
      raw.exec(readFileSync(new URL(file, dir), "utf8"));
    }
  }
  const runSync = (sql: string, params: readonly unknown[] = []) => {
    const res = raw.prepare(sql).run(...(params as never[]));
    return { changes: Number(res.changes) };
  };
  return {
    async run(sql, params = []) {
      return runSync(sql, params);
    },
    async get<T>(sql: string, params: readonly unknown[] = []) {
      return raw.prepare(sql).get(...(params as never[])) as T | undefined;
    },
    async all<T>(sql: string, params: readonly unknown[] = []) {
      return raw.prepare(sql).all(...(params as never[])) as T[];
    },
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const out = statements.map((st) => runSync(st.sql, st.params ?? []));
        raw.exec("COMMIT");
        return out;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
  };
}
