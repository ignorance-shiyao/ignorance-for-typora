import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

for (const [mode, code, expected] of [["444", 0, "readonly"], ["644", 0, "unchanged"], ["", 1, "unavailable"]]) {
  test(`save check for stat output ${mode || "failure"} returns ${expected}`, async () => {
    const file = { path: "/tmp/samples/a.js" };
    let provider;
    let request;
    let result;
    const typora = {
      env: { platform: "macos" },
      views: { registerFileViewer(_id, value) { provider = value; } },
      workspace: { async readFile() { return "original"; } },
      process: { async spawn() {
        return {
          onData(fn) { fn(new TextEncoder().encode(mode + "\n"), "stdout"); },
          onExit(fn) { fn({ code }); },
        };
      } },
    };
    const source = await readFile(new URL("../advanced/ignorance.file-viewers/main.js", import.meta.url), "utf8");
    const activate = runInNewContext(source.replace("export function activate", "function activate") + "\nactivate", { typora, TextDecoder, setTimeout, clearTimeout });
    activate({ subscriptions: [] });
    provider.resolve(file, {
      onMessage(handler) { request = handler; },
      postMessage(message) { result = message; },
    });
    await request({ type: "check-disk", id: 7, expected: "original" });
    assert.equal(result.status, expected);
  });
}
