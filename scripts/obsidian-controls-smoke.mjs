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

    const openFreshReview = async () => {
      for (const leaf of app.workspace.getLeavesOfType("sr-fsrs-review")) {
        await leaf.detach();
      }
      await app.commands.executeCommandById("spaced-repetition-fsrs:open-review");
      await waitFor(() => document.querySelector(".sr-fsrs-card"), "review card");
    };

    await openFreshReview();
    const firstQuestion = await waitFor(
      () => document.querySelector(".sr-fsrs-card-question")?.textContent?.trim(),
      "first question"
    );
    const bury = await waitFor(
      () => document.querySelector('[data-sr-fsrs-action="bury"]'),
      "bury button"
    );
    bury.click();

    const reviewLogPath = await waitFor(async () => {
      const listed = await app.vault.adapter.list("Spaced Repetition");
      return listed.files.find((file) => /revlog\\.[A-Za-z0-9_-]+\\.jsonl$/.test(file));
    }, "review log file");
    const buriedLog = await waitFor(async () => {
      const text = await app.vault.adapter.read(reviewLogPath);
      return /"type":"bury-card"/.test(text) ? text : null;
    }, "buried event");

    await openFreshReview();
    const secondQuestion = await waitFor(
      () => document.querySelector(".sr-fsrs-card-question")?.textContent?.trim(),
      "second question"
    );
    const suspend = await waitFor(
      () => document.querySelector('[data-sr-fsrs-action="suspend"]'),
      "suspend button"
    );
    suspend.click();
    const controlledLog = await waitFor(async () => {
      const text = await app.vault.adapter.read(reviewLogPath);
      return /"type":"suspend-card"/.test(text) ? text : null;
    }, "suspend event");

    await openFreshReview();
    const thirdQuestion = await waitFor(
      () => document.querySelector(".sr-fsrs-card-question")?.textContent?.trim(),
      "third question"
    );
    const note = await app.vault.adapter.read("Languages/French.md");

    return {
      loadedPluginIds: Object.keys(app.plugins.plugins),
      firstQuestion,
      secondQuestion,
      thirdQuestion,
      reviewLogPath,
      noteBlockIdCount: (note.match(/\\^srs-[a-z0-9]+/g) ?? []).length,
      logHasBuryCard: /"type":"bury-card"/.test(buriedLog),
      logHasSuspendCard: /"type":"suspend-card"/.test(controlledLog),
      logLineCount: controlledLog.trim().split(/\\n/).filter(Boolean).length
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
