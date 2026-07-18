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
    const initialDeckCounts = await waitFor(
      () => document.querySelector('[data-sr-fsrs-deck-path="Languages"] .sr-fsrs-deck-counts')?.textContent === "6/6" ? "6/6" : null,
      "Languages deck counts"
    );
    const languagesToggle = await waitFor(() => {
      const toggle = document.querySelector('input[data-sr-fsrs-action="toggle-deck"][data-sr-fsrs-deck-path="Languages"]');
      return toggle instanceof HTMLInputElement && toggle.checked ? toggle : null;
    }, "Languages deck toggle");
    languagesToggle.click();

    const disabledDeckCounts = await waitFor(
      () => document.querySelector('[data-sr-fsrs-deck-path="Languages"] .sr-fsrs-deck-counts')?.textContent === "6/6" ? "6/6" : null,
      "disabled Languages deck counts"
    );
    const noDueText = await waitFor(
      () => document.querySelector(".sr-fsrs-card h3")?.textContent === "No due cards" ? "No due cards" : null,
      "empty review queue"
    );
    const persistedSetting = await waitFor(() => {
      const setting = app.plugins.plugins["spaced-repetition-fsrs"].settings.folderSettings.find(
        (candidate) => candidate.deckPath === "Languages"
      );
      return setting && setting.enabled === false ? setting : null;
    }, "persisted disabled deck setting");

    for (const leaf of app.workspace.getLeavesOfType("sr-fsrs-review")) {
      await leaf.detach();
    }
    await app.commands.executeCommandById("spaced-repetition-fsrs:open-review");
    await waitFor(() => document.querySelector(".sr-fsrs-card"), "reopened review card");
    const reopenedNoDueText = await waitFor(
      () => document.querySelector(".sr-fsrs-card h3")?.textContent === "No due cards" ? "No due cards" : null,
      "persisted empty review queue"
    );

    return {
      loadedPluginIds: Object.keys(app.plugins.plugins),
      initialDeckCounts,
      disabledDeckCounts,
      noDueText,
      reopenedNoDueText,
      persistedSetting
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
