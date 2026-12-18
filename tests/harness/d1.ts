import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export interface TestD1Meta {
  duration: number;
  size_after: number;
  rows_read: number;
  rows_written: number;
  last_row_id: number;
  changed_db: boolean;
  changes: number;
}

export interface TestD1Result<T = unknown> {
  results: T[];
  success: true;
  meta: TestD1Meta;
}

export interface TestD1ExecResult {
  count: number;
  duration: number;
}

export interface TestD1PreparedStatement {
  bind(...values: unknown[]): TestD1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<TestD1Result<T>>;
  first<T = unknown>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<TestD1Result<T>>;
}

const INIT_SQL_PATH = fileURLToPath(new URL("../../d1-init.sql", import.meta.url));

function makeMeta(changes: number, lastRowId: number, rowsRead: number, rowsWritten: number): TestD1Meta {
  return {
    duration: 0,
    size_after: 0,
    rows_read: rowsRead,
    rows_written: rowsWritten,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  };
}

function toPlainRow(row: Record<string, unknown>): Record<string, unknown> {
  return { ...row };
}

function countStatements(query: string): number {
  return query
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0).length;
}

class BoundStatement implements TestD1PreparedStatement {
  private readonly statement: StatementSync;
  private readonly values: SQLInputValue[];

  constructor(statement: StatementSync, values: SQLInputValue[]) {
    this.statement = statement;
    this.values = values;
  }

  bind(...values: unknown[]): TestD1PreparedStatement {
    return new BoundStatement(this.statement, values as SQLInputValue[]);
  }

  async all<T = Record<string, unknown>>(): Promise<TestD1Result<T>> {
    const rows = this.statement.all(...this.values).map((row) => toPlainRow(row)) as T[];
    return { results: rows, success: true, meta: makeMeta(0, 0, rows.length, 0) };
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const row = this.statement.get(...this.values) as Record<string, unknown> | undefined;
    if (row === undefined) return null;
    if (colName !== undefined) {
      const value = row[colName];
      return (value === undefined ? null : value) as T | null;
    }
    return toPlainRow(row) as T;
  }

  async run<T = Record<string, unknown>>(): Promise<TestD1Result<T>> {
    const info = this.statement.run(...this.values);
    const changes = Number(info.changes);
    return { results: [], success: true, meta: makeMeta(changes, Number(info.lastInsertRowid), 0, changes) };
  }

  executeInBatch<T = unknown>(): TestD1Result<T> {
    if (this.statement.columns().length > 0) {
      const rows = this.statement.all(...this.values).map((row) => toPlainRow(row)) as T[];
      return { results: rows, success: true, meta: makeMeta(0, 0, rows.length, 0) };
    }
    const info = this.statement.run(...this.values);
    const changes = Number(info.changes);
    return { results: [], success: true, meta: makeMeta(changes, Number(info.lastInsertRowid), 0, changes) };
  }
}

export class TestD1 {
  private readonly db: DatabaseSync;

  constructor(sqlText?: string) {
    this.db = new DatabaseSync(":memory:");
    this.db.exec("PRAGMA foreign_keys = ON");
    if (sqlText !== undefined && sqlText.trim() !== "") this.db.exec(sqlText);
  }

  prepare(query: string): TestD1PreparedStatement {
    return new BoundStatement(this.db.prepare(query), []);
  }

  async batch<T = unknown>(statements: TestD1PreparedStatement[]): Promise<TestD1Result<T>[]> {
    this.db.exec("BEGIN");
    try {
      const results = statements.map((statement) => {
        if (!(statement instanceof BoundStatement)) {
          throw new Error("TestD1.batch: statements must come from this TestD1 instance");
        }
        return statement.executeInBatch<T>();
      });
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(query: string): Promise<TestD1ExecResult> {
    const start = performance.now();
    this.db.exec(query);
    return { count: countStatements(query), duration: performance.now() - start };
  }

  close(): void {
    this.db.close();
  }
}

export function createTestD1(sqlText?: string): TestD1 {
  return new TestD1(sqlText);
}

export async function applyInitSql(db: TestD1): Promise<void> {
  const sql = readFileSync(INIT_SQL_PATH, "utf8");
  await db.exec(sql);
}
