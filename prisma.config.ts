// Prisma 7 takes the datasource URL from here rather than from schema.prisma,
// which is why the datasource block in the schema carries only a provider.
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env["DATABASE_URL"],
  },
});
