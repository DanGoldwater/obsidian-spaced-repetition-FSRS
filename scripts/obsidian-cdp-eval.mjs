const [, , expression] = process.argv;

if (!expression) {
  console.error("Usage: bun scripts/obsidian-cdp-eval.mjs <expression>");
  process.exit(1);
}

const targets = await fetch("http://127.0.0.1:9223/json").then((response) => response.json());
const page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
if (!page) throw new Error("No Obsidian page target found on DevTools port 9223");

const result = await evaluate(page.webSocketDebuggerUrl, expression);
console.log(JSON.stringify(result, null, 2));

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
