async function readMode(path) {
  const platform = typora.env.platform;
  const args = /^(macos|mac|darwin)$/i.test(platform)
    ? ["-L", "-f", "%Lp", "--", path]
    : ["-L", "-c", "%a", "--", path];
  const child = await typora.process.spawn("stat", args, { pty: false });
  return new Promise((resolve, reject) => {
    let output = "";
    const decoder = new TextDecoder();
    child.onData((bytes, stream) => {
      if (stream === "stdout") output += decoder.decode(bytes, { stream: true });
    });
    child.onExit(({ code }) => {
      const mode = (output + decoder.decode()).trim();
      if (code !== 0 || !/^[0-7]{1,4}$/.test(mode)) {
        reject(new Error("File mode unavailable"));
        return;
      }
      resolve(Number.parseInt(mode, 8));
    });
  });
}

export function activate(ctx) {
  ctx.subscriptions.push(typora.views.registerFileViewer("code", {
    resolve(file, panel) {
      panel.entry = "viewers/code/index.html";
      panel.onMessage(async (message) => {
        if (message?.type !== "check-disk" || !Number.isSafeInteger(message.id) ||
            typeof message.expected !== "string") return;
        let status = "unavailable";
        try {
          // Only read the path supplied by Typora for this panel.
          const contents = await typora.workspace.readFile(file.path);
          if (typeof contents === "string") {
            if (contents !== message.expected) status = "changed";
            else status = (await readMode(file.path)) & 0o222 ? "unchanged" : "readonly";
          }
        } catch {
          // A removed, unreadable or out-of-workspace file must not be overwritten.
        }
        panel.postMessage({ type: "disk-check-result", id: message.id, status });
      });
    },
  }));
}
