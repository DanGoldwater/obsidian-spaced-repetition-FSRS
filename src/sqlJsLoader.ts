import initSqlJs, { type SqlJsStatic } from "sql.js";
import wasmBinary from "sql.js/dist/sql-wasm.wasm";

let sqlPromise: Promise<SqlJsStatic> | null = null;

export function loadSqlJs(): Promise<SqlJsStatic> {
  sqlPromise ??= initSqlJs({ wasmBinary });
  return sqlPromise;
}
