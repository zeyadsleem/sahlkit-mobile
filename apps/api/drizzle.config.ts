import { defineConfig } from "drizzle-kit";

/** Schema source of truth: src/infra/schema.ts. Migrations land in ./migrations. */
export default defineConfig({
  dialect: "sqlite",
  driver: "d1-http",
  schema: "./src/infra/schema.ts",
  out: "./migrations",
});
