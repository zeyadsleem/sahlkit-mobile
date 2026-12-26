#!/usr/bin/env node
/**
 * Performance gate (speed-engineer skill, docs/performance.md).
 * Static, dependency-free, CI-enforced. Fails on:
 *  1. FK column (REFERENCES) or owner column (user_id/owner_id — the
 *     isolation filter on every query) with no leading index/unique/PK
 *     in the SQL migrations (API) or local schema DDL (sync-core).
 *     SQLite does not index FKs automatically.
 *  2. List-shaped raw SELECT (ORDER BY …) with no LIMIT — every list is
 *     capped server/device-side; never load a table to filter in JS.
 *     Single-row lookups (WHERE id = ?) and aggregates are exempt.
 *  3. Read N+1 shape: awaited SELECT inside a for/while loop body.
 *     Conditional-claim writes in loops are the concurrency pattern and
 *     are NOT flagged. Justified exceptions: `// perf-allow: <reason>`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const failures = [];

/* ---------- 1. SQL index coverage ---------- */
const sqlSources = [];
for (const f of readdirSync(join(root, "apps/api/migrations")).filter((f) =>
  f.endsWith(".sql"),
)) {
  sqlSources.push(readFileSync(join(root, "apps/api/migrations", f), "utf8"));
}
sqlSources.push(
  readFileSync(join(root, "packages/sync-core/src/schema.ts"), "utf8"),
  // Migration-time indexes (created in init AFTER guarded ALTERs, so a
  // legacy database cannot fail on a not-yet-existing column) are real
  // indexes and count for coverage exactly like DDL ones.
  readFileSync(join(root, "packages/sync-core/src/engine.ts"), "utf8"),
);
const sql = sqlSources.join("\n");

// Leading column of every index / unique constraint, per table.
const leading = new Map();
const addLeading = (table, col) => {
  if (!leading.has(table)) leading.set(table, new Set());
  leading.get(table).add(col);
};
for (const m of sql.matchAll(
  /CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?\w+ ON (\w+)\s*\(\s*(\w+)/gi,
)) {
  addLeading(m[1], m[2]);
}

let tables = 0;
let ownerChecked = 0;
for (const stmt of sql.split(";")) {
  const create = stmt.match(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)\s*\(([\s\S]*)\)/i);
  if (!create) continue;
  const [, table, body] = create;
  tables += 1;
  for (const u of body.matchAll(/UNIQUE\s*\(\s*(\w+)/gi)) addLeading(table, u[1]);
  for (const u of body.matchAll(/PRIMARY KEY\s*\(\s*(\w+)/gi))
    addLeading(table, u[1]);
  // Top-level comma split: DDL here is compact (several columns per line).
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of body) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  for (const line of parts) {
    const col = line.trim().match(/^(\w+)\s+(TEXT|INTEGER|REAL|BLOB)\b/i);
    if (!col) continue;
    const [, name] = col;
    const covered =
      /PRIMARY KEY/i.test(line) ||
      /\bUNIQUE\b/i.test(line) ||
      (leading.get(table)?.has(name) ?? false);
    if (/REFERENCES/i.test(line) && name !== "user_id" && name !== "owner_id") {
      ownerChecked += 1;
      if (!covered)
        failures.push(
          `sql: ${table}.${name} is a foreign key with no leading index`,
        );
    }
    if (name === "user_id" || name === "owner_id") ownerChecked += 1;
    if ((name === "user_id" || name === "owner_id") && !covered) {
      failures.push(
        `sql: ${table}.${name} (owner isolation filter) does not lead any index/unique`,
      );
    }
  }
}

/* ---------- 2+3. raw SELECT shape in TS ---------- */
function tsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules") out.push(...tsFiles(p));
    } else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

let listQueries = 0;
for (const dir of ["apps/api/src", "packages/sync-core/src", "apps/mobile/src"]) {
  for (const file of tsFiles(join(root, dir))) {
    const text = readFileSync(file, "utf8");
    const rel = file.slice(root.length);
    const lineOf = (idx) => text.slice(0, idx).split("\n").length;

    for (const m of text.matchAll(/SELECT\b[^"'`]*?\bFROM\b[^"'`]*/gi)) {
      const q = m[0];
      if (/\b(MAX|SUM|COUNT)\s*\(/i.test(q)) continue;
      if (!/\bORDER BY\b/i.test(q)) continue; // list shape only
      listQueries += 1;
      if (!/\bLIMIT\b/i.test(q) && !q.includes("perf-allow:")) {
        failures.push(
          `${rel}:${lineOf(m.index)} list SELECT with ORDER BY but no LIMIT — cap it (docs/performance.md)`,
        );
      }
    }

    const lines = text.split("\n");
    let loopDepth = -1;
    let depth = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      if (loopDepth === -1 && /\b(for|while)\s*\(/.test(line) && opens > closes) {
        loopDepth = line.includes("perf-allow:") ? -2 : depth;
      } else if (loopDepth >= 0) {
        if (
          /\bawait\b/.test(line) &&
          /\bSELECT\b/.test(line) &&
          !line.includes("perf-allow:")
        ) {
          failures.push(
            `${rel}:${i + 1} awaited SELECT inside a loop (N+1 read) — batch it, or justify with // perf-allow: <reason>`,
          );
        }
        if (depth + opens - closes <= loopDepth) loopDepth = -1;
      } else if (loopDepth === -2 && depth + opens - closes <= depth) {
        loopDepth = -1;
      }
      depth += opens - closes;
    }
  }
}

console.log(
  `check:perf — ${tables} tables, ${ownerChecked} FK/owner columns, ${listQueries} list queries scanned`,
);
if (failures.length) {
  console.error(`\ncheck:perf FAILED (${failures.length}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("check:perf OK — FK/owner indexes lead, lists limited, no read N+1 shape.");
