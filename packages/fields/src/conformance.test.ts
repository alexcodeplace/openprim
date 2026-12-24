import { sql } from "drizzle-orm";
import { Miniflare } from "miniflare";
import { describe, expect, it } from "vitest";
import { getTransactionIdentity } from "@openprim/db";
import { createD1Client, isD1BatchError } from "@openprim/db/sqlite/d1";
import { makePgHarness } from "./pg-harness.js";
import { fieldsSchema, type FieldsSchema } from "./schema.js";
import {
  assertFieldsTransactionIdentity,
  FieldsStoreContractError,
  readFlatFieldValues,
} from "./store.js";

type FlatRow = Record<string, unknown>;

const corpus = [
  {
    id: "value-2",
    entityType: "content",
    entityId: "entry-1",
    groupId: "legacy_group",
    fieldKey: "related",
    ordinal: 0,
    valueText: null,
    valueNum: null,
    valueBool: null,
    valueDate: null,
    refType: "content",
    refId: "entry-2",
    refMeta: { label: "Preserved reference" },
    createdAt: "2026-08-01T12:00:00.000Z",
    updatedAt: "2026-08-07T12:00:00.000Z",
  },
  {
    id: "value-3",
    entityType: "content",
    entityId: "entry-1",
    groupId: "legacy_group",
    fieldKey: "count",
    ordinal: 0,
    valueText: null,
    valueNum: "42.50",
    valueBool: null,
    valueDate: null,
    refType: null,
    refId: null,
    refMeta: null,
    createdAt: "2026-08-01T12:00:00.000Z",
    updatedAt: "2026-08-07T12:00:00.000Z",
  },
  {
    id: "value-4",
    entityType: "content",
    entityId: "entry-1",
    groupId: "legacy_group",
    fieldKey: "enabled",
    ordinal: 0,
    valueText: null,
    valueNum: null,
    valueBool: 1,
    valueDate: null,
    refType: null,
    refId: null,
    refMeta: null,
    createdAt: "2026-08-01T12:00:00.000Z",
    updatedAt: "2026-08-07T12:00:00.000Z",
  },
  {
    id: "value-5",
    entityType: "content",
    entityId: "entry-1",
    groupId: "legacy_group",
    fieldKey: "published",
    ordinal: 0,
    valueText: null,
    valueNum: null,
    valueBool: null,
    valueDate: "2026-08-02T12:00:00.000Z",
    refType: null,
    refId: null,
    refMeta: null,
    createdAt: "2026-08-01T12:00:00.000Z",
    updatedAt: "2026-08-07T12:00:00.000Z",
  },
  {
    id: "value-1",
    entityType: "content",
    entityId: "entry-1",
    groupId: "legacy_group",
    fieldKey: "title",
    ordinal: 0,
    valueText: "Preserved flat value",
    valueNum: null,
    valueBool: null,
    valueDate: null,
    refType: null,
    refId: null,
    refMeta: null,
    createdAt: "2026-08-01T12:00:00.000Z",
    updatedAt: "2026-08-07T12:00:00.000Z",
  },
] satisfies readonly FlatRow[];

async function d1Fixture(rows: readonly FlatRow[]) {
  const miniflare = new Miniflare({
    modules: true,
    script: `export default { fetch() { return new Response("ok") } }`,
    d1Databases: { DB: "00000000-0000-4000-8000-000000000018" },
  });
  const binding = await miniflare.getD1Database("DB");
  await binding.exec(
    `CREATE TABLE field_values (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, group_id TEXT NOT NULL, field_key TEXT NOT NULL, ordinal INTEGER NOT NULL, value_text TEXT, value_num TEXT, value_bool INTEGER, value_date TEXT, ref_type TEXT, ref_id TEXT, ref_meta TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`
  );
  for (const row of rows) {
    await binding.prepare(`INSERT INTO field_values (id, entity_type, entity_id, group_id, field_key, ordinal,
      value_text, value_num, value_bool, value_date, ref_type, ref_id, ref_meta, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(row.id, row.entityType, row.entityId, row.groupId, row.fieldKey, row.ordinal, row.valueText,
        row.valueNum, row.valueBool, row.valueDate, row.refType, row.refId,
        row.refMeta === null ? null : JSON.stringify(row.refMeta), row.createdAt, row.updatedAt).run();
  }
  const client = createD1Client<FieldsSchema>(binding, { schema: fieldsSchema });
  return {
    name: "D1 fixture" as const,
    db: client,
    async dispose() { await miniflare.dispose(); },
  };
}

function requireFixture<T>(fixture: T | undefined, name: string): T {
  if (fixture === undefined)
    throw new Error(`${name} is required for adapter conformance`);
  return fixture;
}

async function readPostgres(db: { transaction<T>(callback: (tx: any) => Promise<T>): Promise<T> }) {
  return db.transaction(async (tx) => {
    const identity = getTransactionIdentity(tx);
    assertFieldsTransactionIdentity(tx, identity);
    return readFlatFieldValues({ adapter: "postgres", execute: tx.execute });
  });
}

describe("fields final-store adapter conformance", () => {
  it("executes the identified D1 fixture and embedded real-Postgres fixture with equivalent flat values", async () => {
    let d1: Awaited<ReturnType<typeof d1Fixture>> | undefined;
    let pg: Awaited<ReturnType<typeof makePgHarness>> | undefined;
    try {
      d1 = requireFixture(await d1Fixture(corpus), "D1 fixture");
      expect(d1.name).toBe("D1 fixture");
      pg = requireFixture(await makePgHarness(), "embedded real-Postgres fixture");
      await pg.db.execute(sql`
        CREATE TABLE field_values (
          id text PRIMARY KEY,
          entity_type text NOT NULL,
          entity_id text NOT NULL,
          group_id text NOT NULL,
          field_key text NOT NULL,
          ordinal integer NOT NULL,
          value_text text,
          value_num numeric,
          value_bool boolean,
          value_date timestamptz,
          ref_type text,
          ref_id text,
          ref_meta jsonb,
          created_at timestamptz NOT NULL,
          updated_at timestamptz NOT NULL
        )
      `);
      await pg.db.execute(sql`
        INSERT INTO field_values (
          id, entity_type, entity_id, group_id, field_key, ordinal,
          value_text, value_num, value_bool, value_date, ref_type, ref_id, ref_meta, created_at, updated_at
        ) VALUES
          ('value-2', 'content', 'entry-1', 'legacy_group', 'related', 0,
           NULL, NULL, NULL, NULL, 'content', 'entry-2', '{"label":"Preserved reference"}',
           '2026-08-01T12:00:00.000Z', '2026-08-07T12:00:00.000Z'),
          ('value-1', 'content', 'entry-1', 'legacy_group', 'title', 0,
           'Preserved flat value', NULL, NULL, NULL, NULL, NULL, NULL,
           '2026-08-01T12:00:00.000Z', '2026-08-07T12:00:00.000Z'),
          ('value-3', 'content', 'entry-1', 'legacy_group', 'count', 0,
           NULL, 42.50, NULL, NULL, NULL, NULL, NULL,
           '2026-08-01T12:00:00.000Z', '2026-08-07T12:00:00.000Z'),
          ('value-4', 'content', 'entry-1', 'legacy_group', 'enabled', 0,
           NULL, NULL, true, NULL, NULL, NULL, NULL,
           '2026-08-01T12:00:00.000Z', '2026-08-07T12:00:00.000Z'),
          ('value-5', 'content', 'entry-1', 'legacy_group', 'published', 0,
           NULL, NULL, NULL, '2026-08-02T12:00:00.000Z', NULL, NULL, NULL,
           '2026-08-01T12:00:00.000Z', '2026-08-07T12:00:00.000Z')
      `);

      await d1.db.execute(sql`UPDATE field_values SET value_text = 'Mutated through D1 SQL' WHERE id = 'value-1'`);
      const d1Values = await readFlatFieldValues({ adapter: "d1", execute: d1.db.execute });
      const pgDb = pg.db;
      const pgValues = await readPostgres(pgDb);

      expect(d1Values.find((value) => value.id === "value-1")?.valueText).toBe("Mutated through D1 SQL");
      await pg.db.execute(sql`UPDATE field_values SET value_text = 'Mutated through D1 SQL' WHERE id = 'value-1'`);
      expect(d1Values).toEqual(await readPostgres(pgDb));
      expect(d1Values.find((value) => value.id === "value-2")?.refMeta).toEqual({ label: "Preserved reference" });
      expect(d1Values.find((value) => value.id === "value-3")?.valueNum).toBe("42.50");
      expect(d1Values.find((value) => value.id === "value-4")?.valueBool).toBe(true);
      expect(d1Values.find((value) => value.id === "value-5")?.valueDate?.toISOString()).toBe("2026-08-02T12:00:00.000Z");
      expect(Object.isFrozen(d1Values)).toBe(true);
      expect(Object.isFrozen(d1Values[0]!)).toBe(true);
      expect(Object.isFrozen(d1Values[0]?.refMeta!)).toBe(true);

      await expect(d1.db.batch([
        d1.db.prepare(sql`UPDATE field_values SET value_text = 'rolled back' WHERE id = 'value-1'`),
        d1.db.prepare(sql`INSERT INTO missing_d1_table VALUES ('fails')`),
      ])).rejects.toSatisfy(isD1BatchError);
      const afterD1Rollback = await readFlatFieldValues({ adapter: "d1", execute: d1.db.execute });
      expect(afterD1Rollback.find((value) => value.id === 'value-1')?.valueText).not.toBe("rolled back");

      let firstPgIdentity:
        | ReturnType<typeof getTransactionIdentity>
        | undefined;
      await pgDb.transaction(async (tx) => {
        firstPgIdentity = getTransactionIdentity(tx);
      });
      await pgDb.transaction(async (tx) => {
        expect(() =>
          assertFieldsTransactionIdentity(tx, firstPgIdentity!)
        ).toThrowError(
          expect.objectContaining({
            code: "transaction-capability",
            detail: "identity-mismatch",
          })
        );
      });
      await expect(pgDb.transaction(async (tx) => {
        await tx.execute(sql`UPDATE field_values SET value_text = 'postgres rolled back' WHERE id = 'value-1'`);
        throw new Error("force PostgreSQL rollback");
      })).rejects.toThrow("force PostgreSQL rollback");
      const afterPgRollback = await readPostgres(pgDb);
      expect(afterPgRollback.find((value) => value.id === "value-1")?.valueText).toBe("Mutated through D1 SQL");
    } finally {
      await pg?.teardown();
      await d1?.dispose();
    }
  }, 90_000);

  it("rejects structurally invalid flat lanes before a recursive migration can interpret them", async () => {
    try {
      await readFlatFieldValues({
        adapter: "d1",
        execute: async <Row extends Record<string, unknown>>() =>
          [
            { ...corpus[0], valueText: "two lanes" },
          ] as unknown as readonly Row[],
      });
      throw new Error("expected malformed row to reject");
    } catch (error) {
      expect(error).toBeInstanceOf(FieldsStoreContractError);
      expect(error).toMatchObject({ code: "invalid-flat-row" });
    }
  });

  it("rejects incomplete references and accessor-backed reference metadata", async () => {
    const incompleteReference = { ...corpus[0], refType: null };
    await expect(readFlatFieldValues({
      adapter: "d1",
      execute: async <Row extends Record<string, unknown>>() =>
        [incompleteReference] as unknown as readonly Row[],
    })).rejects.toMatchObject({
      code: "invalid-flat-row",
      field: "refType",
    });

    const metadata = {};
    Object.defineProperty(metadata, "label", {
      enumerable: true,
      get: () => {
        throw new Error("metadata accessor executed");
      },
    });
    const accessorMetadata = { ...corpus[0], refMeta: metadata };
    await expect(readFlatFieldValues({
      adapter: "d1",
      execute: async <Row extends Record<string, unknown>>() =>
        [accessorMetadata] as unknown as readonly Row[],
    })).rejects.toMatchObject({
      code: "invalid-flat-row",
      field: "refMeta",
    });
  });
});
