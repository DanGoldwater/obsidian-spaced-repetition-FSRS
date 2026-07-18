import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("mobile build contract", () => {
  it("keeps the plugin mobile-enabled in the manifest", () => {
    const manifest = JSON.parse(readFileSync("manifest.json", "utf8")) as { isDesktopOnly?: boolean };

    expect(manifest.isDesktopOnly).toBe(false);
  });

  it("loads sql.js from inlined wasm bytes instead of a fetched path", () => {
    const loader = readFileSync("src/sqlJsLoader.ts", "utf8");

    expect(loader).toContain('import wasmBinary from "sql.js/dist/sql-wasm.wasm"');
    expect(loader).toContain("wasmBinary");
    expect(loader).not.toContain("locateFile");
  });

  it("configures esbuild to inline wasm and avoid sql.js node detection", () => {
    const config = readFileSync("esbuild.config.mjs", "utf8");

    expect(config).toContain('".wasm": "binary"');
    expect(config).toContain('"process.versions.node": "undefined"');
  });
});
