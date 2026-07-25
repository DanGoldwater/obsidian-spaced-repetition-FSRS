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

    await app.commands.executeCommandById("spaced-repetition-fsrs:open-review");
    await waitFor(() => document.querySelector(".sr-fsrs-card"), "review card");
    const defaultRequestRetention = app.plugins.plugins["spaced-repetition-fsrs"].settings.requestRetention;
    app.setting.open();
    app.setting.openTabById("spaced-repetition-fsrs");
    const desiredRetentionSettingVisible = await waitFor(() => {
      const settings = [...document.querySelectorAll(".setting-item")];
      return settings.some((setting) => setting.textContent?.includes("Desired retention"));
    }, "desired retention setting");
    app.setting.close();

    const shortcutLabels = await waitFor(() => {
      const labels = [...document.querySelectorAll(".sr-fsrs-shortcut")].map((node) => node.textContent);
      return labels.includes("Space") && labels.includes("H") && labels.includes("J") && labels.includes("K") && labels.includes("L")
        ? labels
        : null;
    }, "keyboard shortcut badges");
    const deckSummary = await waitFor(
      () => document.querySelector(".sr-fsrs-deck-summary")?.textContent?.includes("All folders included")
        ? document.querySelector(".sr-fsrs-deck-summary").textContent
        : null,
      "collapsed deck summary"
    );
    const deckCounts = await waitFor(
      () => document.querySelector(".sr-fsrs-deck-counts")?.textContent === "10 due, 10 cards"
        ? "10 due, 10 cards"
        : null,
      "readable deck counts"
    );
    const questionRenderedStrong = await waitFor(
      () => document.querySelector(".sr-fsrs-card-question strong")?.textContent === "mot",
      "rendered markdown question"
    );

    const reveal = await waitFor(
      () => document.querySelector('[data-sr-fsrs-action="reveal"]'),
      "reveal button"
    );
    reveal.click();
    const answerRenderedStrong = await waitFor(
      () => document.querySelector(".sr-fsrs-card-answer strong")?.textContent === "word",
      "rendered markdown answer"
    );

    const good = await waitFor(() => {
      const button = document.querySelector('[data-sr-fsrs-action="rate-good"]');
      return button && !button.disabled ? button : null;
    }, "enabled Good button");
    good.click();

    const reviewLogPath = await waitFor(async () => {
      const listed = await app.vault.adapter.list("Spaced Repetition");
      return listed.files.find((file) => /revlog\\.[A-Za-z0-9_-]+\\.jsonl$/.test(file));
    }, "review log file");

    const note = await waitFor(async () => {
      const text = await app.vault.adapter.read("Languages/French.md");
      return /\\^srs-[a-z0-9]+/.test(text) ? text : null;
    }, "block id in reviewed note");
    const reviewedLog = await waitFor(async () => {
      const text = await app.vault.adapter.read(reviewLogPath);
      const lines = text.trim().split(/\\n/).filter(Boolean);
      return lines.length === 1 && /"type":"review"/.test(text) && /"rating":"good"/.test(text)
        ? text
        : null;
    }, "persisted Good review");

    for (const leaf of app.workspace.getLeavesOfType("sr-fsrs-review")) {
      await leaf.detach();
    }
    await app.commands.executeCommandById("spaced-repetition-fsrs:open-review");
    await waitFor(() => document.querySelector(".sr-fsrs-card"), "reopened review card");
    const persistentUndo = await waitFor(() => {
      const button = document.querySelector('[data-sr-fsrs-action="undo"]');
      return button && !button.disabled ? button : null;
    }, "persistent undo button");
    persistentUndo.click();

    const undoneLog = await waitFor(async () => {
      const text = await app.vault.adapter.read(reviewLogPath);
      const lines = text.trim().split(/\\n/).filter(Boolean);
      return lines.length === 2 && /"type":"undo-review"/.test(text) ? text : null;
    }, "persisted undo review");

    const questionAfterUndoRenderedStrong = await waitFor(
      () => document.querySelector(".sr-fsrs-card-question strong")?.textContent === "mot",
      "rendered markdown question after undo"
    );

    return {
      loadedPluginIds: Object.keys(app.plugins.plugins),
      defaultRequestRetention,
      desiredRetentionSettingVisible,
      leaves: app.workspace.getLeavesOfType("sr-fsrs-review").length,
      shortcutLabels,
      deckSummary,
      deckCounts,
      questionRenderedStrong,
      answerRenderedStrong,
      questionAfterUndoRenderedStrong,
      reviewLogPath,
      noteHasBlockId: /\\^srs-[a-z0-9]+/.test(note),
      logHasGoodReview: /"type":"review"/.test(reviewedLog) && /"rating":"good"/.test(reviewedLog),
      logHasUndoReview: /"type":"undo-review"/.test(undoneLog),
      logLineCount: undoneLog.trim().split(/\\n/).filter(Boolean).length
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
