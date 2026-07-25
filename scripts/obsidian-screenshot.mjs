import { writeFile } from "node:fs/promises";

const [, , outputPath] = process.argv;

if (!outputPath) {
  console.error("Usage: bun scripts/obsidian-screenshot.mjs <output.png>");
  process.exit(1);
}

const targets = await fetch("http://127.0.0.1:9223/json").then((response) => response.json());
const page = targets.find((candidate) => candidate.type === "page" && candidate.webSocketDebuggerUrl);
if (!page) throw new Error("No Obsidian page target found on DevTools port 9223");

const screenshot = await command(page.webSocketDebuggerUrl, "Page.captureScreenshot", {
  format: "png",
  fromSurface: true
});
await writeFile(outputPath, Buffer.from(screenshot.data, "base64"));
console.log(outputPath);

function command(url, method, params) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const id = 1;

    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      socket.close();
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    socket.addEventListener("error", () => reject(new Error("DevTools websocket connection failed")));
  });
}
