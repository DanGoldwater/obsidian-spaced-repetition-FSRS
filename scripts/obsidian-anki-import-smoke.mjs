const target = await pageTarget();
const result = await evaluate(
  target.webSocketDebuggerUrl,
  `(async () => {
    const waitFor = async (predicate, label, timeoutMs = 10000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const value = await predicate();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error("Timed out waiting for " + label);
    };

    const plugin = await waitFor(
      () => app.plugins.plugins["spaced-repetition-fsrs"],
      "loaded spaced repetition plugin"
    );
    const packageBytes = new Uint8Array(await app.vault.adapter.readBinary("Import Fixtures/basic.apkg"));
    const importResult = await plugin.importAnkiPackageBytes(
      packageBytes,
      new Date("2026-07-18T12:00:00.000Z")
    );

    const importedNote = await waitFor(async () => {
      const path = "Imported from Anki/Imported/Smoke.md";
      return await app.vault.adapter.exists(path) ? await app.vault.adapter.read(path) : null;
    }, "imported Anki note");
    const report = await waitFor(async () => {
      const path = "Imported from Anki/Anki import report.md";
      return await app.vault.adapter.exists(path) ? await app.vault.adapter.read(path) : null;
    }, "Anki import report");
    const mediaImageExists = await app.vault.adapter.exists("Imported from Anki/Media/smoke.png");
    const mediaSoundExists = await app.vault.adapter.exists("Imported from Anki/Media/smoke.mp3");
    const reviewLogPath = await waitFor(async () => {
      const listed = await app.vault.adapter.list("Spaced Repetition");
      return listed.files.find((file) => /revlog\\.[A-Za-z0-9_-]+\\.jsonl$/.test(file));
    }, "review log file");
    const log = await app.vault.adapter.read(reviewLogPath);

    return {
      loadedPluginIds: Object.keys(app.plugins.plugins),
      importedCards: importResult.importedCards,
      importedReviewEvents: importResult.importedReviewEvents,
      skippedCards: importResult.skippedCards,
      reportPath: importResult.reportPath,
      importedNotePathExists: await app.vault.adapter.exists("Imported from Anki/Imported/Smoke.md"),
      importedNoteHasCardId: /\\^srs-anki-smoke-guid-0/.test(importedNote),
      importedNoteHasMediaLinks:
        /Imported from Anki\\/Media\\/smoke\\.png/.test(importedNote) &&
        /Imported from Anki\\/Media\\/smoke\\.mp3/.test(importedNote),
      reportHasSummary: /Imported cards: 1/.test(report) && /Imported review events: 1/.test(report),
      mediaImageExists,
      mediaSoundExists,
      reviewLogPath,
      logHasImportedReview:
        /"type":"review"/.test(log) &&
        /"rating":"easy"/.test(log) &&
        /srs-anki-smoke-guid-0/.test(log),
      logLineCount: log.trim().split(/\\n/).filter(Boolean).length
    };
  })()`
);

console.log(JSON.stringify(result, null, 2));

async function pageTarget() {
  const targets = await fetch("http://127.0.0.1:9223/json").then((response) => response.json());
  const page = targets.find((candidate) => candidate.type === "page" && candidate.webSocketDebuggerUrl);
  if (!page) throw new Error("No Obsidian page target found on DevTools port 9223");
  return page;
}

function evaluate(url, expression) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let nextId = 1;

    socket.addEventListener("open", () => {
      socket.send(
        JSON.stringify({
          id: nextId,
          method: "Runtime.evaluate",
          params: {
            expression,
            awaitPromise: true,
            returnByValue: true
          }
        })
      );
    });

    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== nextId) return;
      socket.close();
      if (message.error) {
        reject(new Error(message.error.message));
        return;
      }
      if (message.result.exceptionDetails) {
        reject(
          new Error(
            message.result.exceptionDetails.exception?.description ??
              message.result.exceptionDetails.text
          )
        );
        return;
      }
      resolve(message.result.result.value ?? message.result.result);
    });

    socket.addEventListener("error", () => {
      reject(new Error("DevTools websocket connection failed"));
    });
  });
}
