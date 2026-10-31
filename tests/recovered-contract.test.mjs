import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "babel-helper-contract-"));
const bundledModulePath = path.join(tempDir, "babel-editor-contract.bundle.mjs");

await build({
  entryPoints: [path.resolve("src/core/babel-editor-contract.ts")],
  outfile: bundledModulePath,
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "node20",
  logLevel: "silent",
});

const contract = await import(pathToFileURL(bundledModulePath).href);

test("recovered contract recognizes active row class token set", () => {
  assert.equal(
    contract.isBabelActiveRowClassList(["flex", "border-orange-300", "bg-white"]),
    true,
  );
  assert.equal(contract.isBabelActiveRowClassList(["bg-green-50", "ring-1", "ring-green-300"]), false);
});
