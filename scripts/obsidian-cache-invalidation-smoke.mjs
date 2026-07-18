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

    const plugin = app.plugins.plugins["spaced-repetition-fsrs"];
    await app.commands.executeCommandById("spaced-repetition-fsrs:open-review");
    await waitFor(
      () => document.querySelector(".sr-fsrs-deck-counts")?.textContent === "6/6" ? true : null,
      "initial deck counts"
    );

    const loadedBeforeCreate = !!plugin.cachePromise;
    if (app.vault.getAbstractFileByPath("Languages/Italian.md")) {
      await app.vault.delete(app.vault.getAbstractFileByPath("Languages/Italian.md"));
    }
    await app.vault.create("Languages/Italian.md", "ciao :: hello");
    await waitFor(() => plugin.cachePromise === null ? true : null, "cache invalidation");
    const invalidatedAfterCreate = plugin.cachePromise === null;

    const index = await waitFor(
      () => document.querySelector('[data-sr-fsrs-action="index"]'),
      "index button"
    );
    index.click();
    const updatedDeckCounts = await waitFor(
      () => document.querySelector(".sr-fsrs-deck-counts")?.textContent === "7/7"
        ? "7/7"
        : null,
      "updated deck counts"
    );

    return {
      loadedBeforeCreate,
      invalidatedAfterCreate,
      updatedDeckCounts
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
