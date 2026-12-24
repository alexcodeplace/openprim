import { sql, type SQLWrapper } from "drizzle-orm";
import { assertTransactionIdentity, isTransactionCapabilityError, type TransactionIdentity } from "@openprim/db";
import type { FieldsTransaction, FieldStorageValue, FlatFieldValue } from "./schema.js";

export type FieldsAdapterKind = "d1" | "postgres";

/** Dialect-neutral flat-corpus reader, backed by the DB callback `execute()` seam. */
export interface FieldsFlatCorpusReader {
  readonly adapter: FieldsAdapterKind;
  execute(query: SQLWrapper): Promise<unknown>;
}

export type FieldsStoreErrorCode =
  | "invalid-flat-row"
  | "unsupported-adapter"
  | "transaction-capability";

/** Typed structural error for flat reads and composite transaction capability checks. */
export class FieldsStoreContractError extends Error {
  override readonly name = "FieldsStoreContractError";

  constructor(
    readonly code: FieldsStoreErrorCode,
    readonly detail: string,
    readonly field?: string
  ) {
    super(`fields store ${code}: ${detail}`);
  }
}


function trustedFlatRow(row: unknown): Record<string, unknown> {
  if (
    typeof row !== "object" ||
    row === null ||
    Array.isArray(row) ||
    Object.getPrototypeOf(row) !== Object.prototype ||
    Object.getOwnPropertySymbols(row).length !== 0
  ) {
    throw new FieldsStoreContractError(
      "invalid-flat-row",
      "must be a plain data row",
      "row"
    );
  }
  for (const key of Object.getOwnPropertyNames(row)) {
    const descriptor = Object.getOwnPropertyDescriptor(row, key)!;
    if (!descriptor.enumerable || !("value" in descriptor)) {
      throw new FieldsStoreContractError(
        "invalid-flat-row",
        "must not contain non-enumerable properties or accessors",
        "row"
      );
    }
  }
  return row as Record<string, unknown>;
}

function flatString(
  row: Record<string, unknown>,
  field: string,
  nullable = false
): string | null {
  const value = row[field];
  if (nullable && value === null) return null;
  if (typeof value !== "string") {
    throw new FieldsStoreContractError(
      "invalid-flat-row",
      "must be a string",
      field
    );
  }
  return value;
}

function flatBoolean(
  row: Record<string, unknown>,
  field: string
): boolean | null {
  const value = row[field];
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  // SQLite/D1 returns INTEGER for boolean lanes while Postgres returns boolean.
  if (value === 0 || value === 1) return value === 1;
  throw new FieldsStoreContractError(
    "invalid-flat-row",
    "must be a boolean, D1 0/1, or null",
    field
  );
}

function flatOrdinal(row: Record<string, unknown>): number {
  const value = row.ordinal;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new FieldsStoreContractError(
      "invalid-flat-row",
      "must be a non-negative integer",
      "ordinal"
    );
  }
  return value;
}

function flatDate(
  row: Record<string, unknown>,
  field: string,
  nullable = false
): Date | null {
  const value = row[field];
  if (nullable && value === null) return null;
  const date =
    value instanceof Date
      ? new Date(Date.prototype.getTime.call(value))
      : typeof value === "string"
      ? new Date(value)
      : null;
  if (date === null || Number.isNaN(date.getTime())) {
    throw new FieldsStoreContractError(
      "invalid-flat-row",
      "must be an ISO timestamp or Date",
      field
    );
  }
  return date;
}

function freezeStorageValue(
  value: unknown,
  field: string,
  ancestors = new Set<object>()
): FieldStorageValue {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new FieldsStoreContractError(
        "invalid-flat-row",
        "must be finite",
        field
      );
    }
    return value;
  }
  if (typeof value !== "object" || value === null || ancestors.has(value)) {
    throw new FieldsStoreContractError(
      "invalid-flat-row",
      "must be an acyclic plain serializable value",
      field
    );
  }
  if (Object.getOwnPropertySymbols(value).length !== 0) {
    throw new FieldsStoreContractError(
      "invalid-flat-row",
      "must not contain symbols",
      field
    );
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const names = Object.getOwnPropertyNames(value);
      if (names.length !== value.length + 1 || !names.includes("length")) {
        throw new FieldsStoreContractError(
          "invalid-flat-row",
          "must be a dense data array",
          field
        );
      }
      const values: FieldStorageValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor?.enumerable || !("value" in descriptor)) {
          throw new FieldsStoreContractError(
            "invalid-flat-row",
            "must not contain accessors",
            field
          );
        }
        values.push(freezeStorageValue(descriptor.value, field, ancestors));
      }
      return Object.freeze(values);
    }
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      throw new FieldsStoreContractError(
        "invalid-flat-row",
        "must be a plain serializable value",
        field
      );
    }
    const output: Record<string, FieldStorageValue> = {};
    for (const key of Object.getOwnPropertyNames(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!descriptor.enumerable || !("value" in descriptor)) {
        throw new FieldsStoreContractError(
          "invalid-flat-row",
          "must not contain non-enumerable properties or accessors",
          field
        );
      }
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw new FieldsStoreContractError(
          "invalid-flat-row",
          "contains a forbidden object key",
          field
        );
      }
      output[key] = freezeStorageValue(descriptor.value, field, ancestors);
    }
    return Object.freeze(output);
  } finally {
    ancestors.delete(value);
  }
}

function assertExactlyOneFlatLane(row: Record<string, unknown>): void {
  const lanes = ["valueText", "valueNum", "valueBool", "valueDate", "refId"];
  const reference = row.refId !== null;
  if (lanes.filter((lane) => row[lane] !== null).length !== 1) {
    throw new FieldsStoreContractError(
      "invalid-flat-row",
      "must contain exactly one populated value lane"
    );
  }
  if (reference && typeof row.refType !== "string") {
    throw new FieldsStoreContractError(
      "invalid-flat-row",
      "must be a string when refId is populated",
      "refType"
    );
  }
  if (!reference && (row.refType !== null || row.refMeta !== null)) {
    throw new FieldsStoreContractError(
      "invalid-flat-row",
      "must be null without a reference lane",
      row.refType !== null ? "refType" : "refMeta"
    );
  }
}

/**
 * Reads the current flat EAV corpus without interpreting definitions or
 * converting it to recursive nodes. The output preserves each typed lane for
 * the migration's later count/hash/value comparison.
 */
export async function readFlatFieldValues(
  reader: FieldsFlatCorpusReader
): Promise<readonly FlatFieldValue[]> {
  if (reader.adapter !== "d1" && reader.adapter !== "postgres") {
    throw new FieldsStoreContractError(
      "unsupported-adapter",
      `unknown adapter ${String(reader.adapter)}`
    );
  }

  const result: unknown = await reader.execute(sql`
    SELECT id, entity_type AS "entityType", entity_id AS "entityId",
      group_id AS "groupId", field_key AS "fieldKey", ordinal,
      value_text AS "valueText", value_num AS "valueNum",
      value_bool AS "valueBool", value_date AS "valueDate",
      ref_type AS "refType", ref_id AS "refId", ref_meta AS "refMeta",
      created_at AS "createdAt", updated_at AS "updatedAt"
    FROM field_values
    ORDER BY entity_type ASC, entity_id ASC, group_id ASC, field_key ASC, ordinal ASC
  `);
  // In a transaction `execute` gives the rows themselves. A PostgreSQL client gives an object that has them.
  const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as readonly Record<string, unknown>[];

  return Object.freeze(
    rows.map((candidate) => {
      const row = trustedFlatRow(candidate);
      assertExactlyOneFlatLane(row);
      // A D1 table of your own may have a REAL column here.
      const valueNum = typeof row.valueNum === "number" && Number.isFinite(row.valueNum) ? String(row.valueNum) : row.valueNum;
      if (valueNum !== null && (typeof valueNum !== "string" || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(valueNum))) {
        throw new FieldsStoreContractError(
          "invalid-flat-row",
          "must be an exact finite decimal string",
          "valueNum"
        );
      }
      const refMeta =
        typeof row.refMeta === "string"
          ? (() => {
              try {
                return JSON.parse(row.refMeta) as unknown;
              } catch {
                throw new FieldsStoreContractError(
                  "invalid-flat-row",
                  "must be valid JSON when returned as D1 text",
                  "refMeta"
                );
              }
            })()
          : row.refMeta;
      return Object.freeze({
        id: flatString(row, "id")!,
        entityType: flatString(row, "entityType")!,
        entityId: flatString(row, "entityId")!,
        groupId: flatString(row, "groupId")!,
        fieldKey: flatString(row, "fieldKey")!,
        ordinal: flatOrdinal(row),
        valueText: flatString(row, "valueText", true),
        valueNum,
        valueBool: flatBoolean(row, "valueBool"),
        valueDate: flatDate(row, "valueDate", true),
        refType: flatString(row, "refType", true),
        refId: flatString(row, "refId", true),
        refMeta:
          refMeta === null ? null : freezeStorageValue(refMeta, "refMeta"),
        createdAt: flatDate(row, "createdAt")!,
        updatedAt: flatDate(row, "updatedAt")!,
      });
    })
  );
}

/** Require the same callback-minted identity supplied by a parent composite. */
export function assertFieldsTransactionIdentity(
  tx: FieldsTransaction,
  expectedIdentity: TransactionIdentity
): void {
  try {
    assertTransactionIdentity(tx, expectedIdentity);
  } catch (error) {
    if (isTransactionCapabilityError(error)) {
      throw new FieldsStoreContractError(
        "transaction-capability",
        error.reason
      );
    }
    throw error;
  }
}
