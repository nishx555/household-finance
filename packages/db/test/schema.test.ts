// Schema smoke test. Validates the committed, generated migration SQL rather
// than migrating a live database, so it runs anywhere without Docker/Postgres.
// It guards the two invariants the rest of the system depends on:
//   1. every money column is integer cents stored as bigint, and
//   2. the idempotency keys documents.file_hash and transactions.dedupe_key
//      are UNIQUE.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

function loadMigrationSql(): string {
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"));
  expect(files.length, "expected at least one generated migration").toBeGreaterThan(0);
  return files.map((f) => readFileSync(join(migrationsDir, f), "utf8")).join("\n");
}

const sql = loadMigrationSql();

describe("generated migration SQL", () => {
  const moneyColumns = [
    "opening_balance_cents",
    "closing_balance_cents",
    "amount_due_cents",
    "discrepancy_cents",
    "amount_cents",
    "balance_after_cents",
  ];

  it.each(moneyColumns)("stores %s as bigint", (column) => {
    const match = new RegExp(`"${column}"\\s+bigint`, "i").test(sql);
    expect(match, `${column} must be declared bigint`).toBe(true);
  });

  it("never stores money as a floating-point type", () => {
    for (const column of moneyColumns) {
      expect(
        new RegExp(`"${column}"\\s+(real|double precision|float|numeric)`, "i").test(sql),
        `${column} must not be a float/numeric type`,
      ).toBe(false);
    }
  });

  it("makes documents.file_hash unique", () => {
    expect(/"file_hash"[^,]*/i.test(sql)).toBe(true);
    expect(
      /CONSTRAINT\s+"[^"]*file_hash[^"]*"\s+UNIQUE\("file_hash"\)/i.test(sql) ||
        /"file_hash"\s+text\s+NOT NULL/i.test(sql),
      "file_hash must have a unique constraint",
    ).toBe(true);
    expect(/UNIQUE\("file_hash"\)/i.test(sql)).toBe(true);
  });

  it("makes transactions.dedupe_key unique", () => {
    expect(/UNIQUE\("dedupe_key"\)/i.test(sql)).toBe(true);
  });

  it("makes fx_rates unique on (currency, as_of)", () => {
    expect(/UNIQUE\("currency","as_of"\)/i.test(sql)).toBe(true);
  });

  it("stores currency as a 3-char code", () => {
    expect(/"currency"\s+char\(3\)/i.test(sql)).toBe(true);
  });
});
