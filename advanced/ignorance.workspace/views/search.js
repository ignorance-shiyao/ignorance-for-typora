const sdk = window.typora.view;
const input = document.querySelector("#query");
const matches = document.querySelector("#matches");
let context;
let sequence = 0;
let pending;
let changeTimer;
let showing;
let updates = Promise.resolve();
let items = [];
let activeIndex = -1;

function persistQuery(value) {
  void Promise.resolve(sdk.setState?.({ query: value })).catch(() => {});
  void sdk.storage.set("search-last-query", value).catch(() => {});
}

function setActive(nextIndex) {
  if (!items.length) {
    activeIndex = -1;
    return;
  }
  activeIndex = ((nextIndex % items.length) + items.length) % items.length;
  items.forEach(({ entry }, idx) => {
    const selected = idx === activeIndex;
    entry.className = selected ? "search-item is-active" : "search-item";
    entry.setAttribute("aria-selected", String(selected));
    if (selected) entry.scrollIntoView?.({ block: "nearest" });
  });
}

function togglePath(item) {
  item.path.hidden = !item.path.hidden;
  item.toggle.setAttribute("aria-expanded", String(!item.path.hidden));
}

function show(response) {
  matches.replaceChildren();
  items = [];
  activeIndex = -1;
  if (response.indexWarning) matches.append(indexWarningNode(response.indexWarning));
  if (response.message || !response.results?.length) {
    const empty = document.createElement("p");
    empty.textContent = response.message ?? "没有匹配的文件";
    matches.append(empty);
    return;
  }
  for (const result of response.results) {
    const entry = document.createElement("section");
    entry.className = "search-item";
    entry.setAttribute("aria-selected", "false");

    const head = document.createElement("div");
    head.className = "result-head";

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.textContent = result.name;
    toggle.setAttribute("aria-expanded", "false");

    const path = document.createElement("code");
    path.className = "file-path";
    path.textContent = result.path;
    path.hidden = true;

    const item = { entry, toggle, path };
    const index = items.length;
    items.push(item);

    toggle.addEventListener("click", () => {
      setActive(index);
      togglePath(item);
    });

    head.append(toggle);
    if (result.folder) {
      const folder = document.createElement("span");
      folder.className = "result-folder";
      folder.textContent = result.folder;
      head.append(folder);
    }

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "copy-path";
    copy.textContent = "复制路径";
    copy.addEventListener("click", () => {
      setActive(index);
      const write = globalThis.navigator?.clipboard?.writeText;
      if (typeof write === "function") {
        void Promise.resolve(write.call(globalThis.navigator.clipboard, result.path)).then(() => {
          copy.textContent = "已复制";
          setTimeout(() => { copy.textContent = "复制路径"; }, 1500);
        }).catch(() => {
          path.hidden = false;
          toggle.setAttribute("aria-expanded", "true");
        });
      } else {
        path.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
      }
    });
    head.append(copy);

    entry.append(head, path);
    if (result.heading) {
      const heading = document.createElement("p");
      heading.textContent = result.heading;
      entry.append(heading);
    }
    const snippet = document.createElement("p");
    for (const fragment of result.snippet) {
      if (fragment.match) {
        const mark = document.createElement("mark");
        mark.textContent = fragment.text;
        snippet.append(mark);
      } else snippet.append(fragment.text);
    }
    entry.append(snippet);
    matches.append(entry);
  }
}

function clearSearch() {
  clearTimeout(changeTimer);
  pending = undefined;
  showing = undefined;
  items = [];
  activeIndex = -1;
  input.value = "";
  persistQuery("");
  matches.replaceChildren();
  matches.textContent = "请输入关键词";
}

function enqueue() {
  clearTimeout(changeTimer);
  pending = undefined;
  const trimmed = input.value.trim();
  persistQuery(input.value);
  if (!trimmed) {
    items = [];
    activeIndex = -1;
    showing = undefined;
    matches.replaceChildren();
    matches.textContent = "请输入关键词";
    return;
  }
  if (!context) { matches.textContent = "请打开工作区文档"; return; }
  const key = context;
  const request = { query: trimmed.slice(0, 300), at: Date.now(), id: `${Date.now()}-${++sequence}` };
  pending = request.id;
  changeTimer = setTimeout(() => {
    updates = updates.catch(() => {}).then(async () => {
      await sdk.storage.set("search-request-" + key, request);
    }).catch((error) => { matches.textContent = "无法提交搜索"; sdk.log(error.message); });
  }, 45);
}

async function poll() {
  if (!context || !pending) return;
  const result = await sdk.storage.get("search-response-" + context);
  if (result?.id !== pending) return;
  const signature = JSON.stringify(result);
  if (signature !== showing) {
    showing = signature;
    show(result);
  }
}

function handleKeydown(event) {
  if (event.key === "ArrowDown") {
    if (!items.length) return;
    event.preventDefault();
    setActive(activeIndex < 0 ? 0 : activeIndex + 1);
  } else if (event.key === "ArrowUp") {
    if (!items.length) return;
    event.preventDefault();
    setActive(activeIndex < 0 ? items.length - 1 : activeIndex - 1);
  } else if (event.key === "Enter") {
    if (!items.length) return;
    event.preventDefault();
    if (activeIndex < 0) setActive(0);
    togglePath(items[activeIndex]);
  } else if (event.key === "Escape") {
    event.preventDefault();
    clearSearch();
    input.focus?.();
  }
}

async function restoreQuery() {
  try {
    const saved = await sdk.getState?.();
    const restored = typeof saved?.query === "string"
      ? saved.query
      : await sdk.storage.get("search-last-query");
    if (typeof restored === "string" && restored && !input.value) {
      input.value = restored;
      if (context) enqueue();
    }
  } catch {}
}

void restoreQuery();

sdk.onDocument(({ blocks }) => {
  const next = blocks[0]?.id;
  if (next !== context) {
    context = next;
    enqueue();
  }
});
input.addEventListener("input", enqueue);
input.addEventListener("keydown", handleKeydown);
document.addEventListener("keydown", (event) => {
  if (event.target === input) return;
  handleKeydown(event);
});
setInterval(() => { void poll().catch(() => {}); }, 65);
