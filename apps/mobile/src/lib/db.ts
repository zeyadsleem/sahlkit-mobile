import {
  createLocalStore,
  type LocalStore,
  type SqlDb,
} from "@sahlkit/sync-core";
import { openDatabaseSync, type SQLiteDatabase } from "expo-sqlite";
import { settings } from "./storage";

/**
 * Local-first database: expo-sqlite with the sync-core engine issuing
 * guarded SQL through the SqlDb surface. (The Drizzle schema lives in
 * @sahlkit/sync-core as the typed source of truth for the tables.)
 */

const sqlite: SQLiteDatabase = openDatabaseSync("sahlkit.db");

const sqlDb: SqlDb = {
  run(sql, params = []) {
    if (params.length === 0 && sql.includes(";")) {
      sqlite.execSync(sql);
      return { changes: 0 };
    }
    const res = sqlite.runSync(sql, params as never[]);
    return { changes: res.changes };
  },
  get<T>(sql: string, params: readonly unknown[] = []) {
    return sqlite.getFirstSync<T>(sql, params as never[]) ?? undefined;
  },
  all<T>(sql: string, params: readonly unknown[] = []) {
    return sqlite.getAllSync<T>(sql, params as never[]);
  },
  transaction<T>(fn: () => T): T {
    let out!: T;
    sqlite.withTransactionSync(() => {
      out = fn();
    });
    return out;
  },
};

export const store: LocalStore = createLocalStore(sqlDb);

let initialized = false;
export function initDb(): void {
  if (initialized) return;
  initialized = true;
  store.init();
  // Account isolation: restore which account owns the local data before
  // any screen reads it ("local" until first sign-in).
  store.setOwner(settings.get("ownerId") ?? "local");
  // Retention deadline: expired retained outbox namespaces are purged
  // on every app start; the active owner's ops are restored if a wipe
  // stamped them before a crash could adopt the next owner.
  store.purgeExpiredRetainedOutbox();
  store.restoreOwnerOutbox(store.getOwner());
  // Declared demo seed so the example works offline on first run.
  // Mirrors apps/api/migrations/0001_init.sql; server list overwrites it.
  if (store.listSlots().length === 0) {
    store.seedSlots([
      {
        id: "slot_demo_morning",
        title: "حصة صباحية — Demo morning session",
        startsAt: 1893456000000,
        capacity: 2,
        taken: 0,
      },
      {
        id: "slot_demo_evening",
        title: "حصة مسائية — Demo evening session",
        startsAt: 1893484800000,
        capacity: 10,
        taken: 0,
      },
    ]);
  }
}
