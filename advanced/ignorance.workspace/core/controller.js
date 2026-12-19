import { parseVaultNote } from "./parse.js";
import { contentHash, excludedPath, MAX_DEPTH, MAX_FILES, NOTE_EXTENSION, relativePath, scanNotes } from "./scan.js";
import { cacheFile, loadIndex, saveIndex } from "./store.js";

export function createIndex(api, fields, { reconcileInterval = 5000 } = {}) {
  const fieldKey = fields ? [...new Set(fields)].sort().join(",") : undefined;
  const owner = globalThis.crypto.randomUUID();
  const inFlight = new Map();
  const memory = new Map();
  const persisted = new Map();
  const listeners = new Set();
  const failed = new Set();
  const recordLists = new WeakMap();
  const reconciled = new Map();
  const dirtyScopes = new Set();

  function exclusions() {
    return String(api.settings.get("excludeFolders") ?? "").split(/[,，\n]/);
  }

  function notify() {
    for (const listener of listeners) listener();
  }

  async function readSnapshot(key) {
    const revision = await api.storage.get(key + "-revision");
    const local = memory.get(key);
    if (local && local.baseRevision === revision) return local.data;
    memory.delete(key);
    const cached = persisted.get(key);
    if (revision && cached?.revision === revision) return cached;
    const data = await loadIndex(api.storage, key);
    if (data) persisted.set(key, data);
    return data;
  }

  async function writeSnapshot(key, data) {
    const baseRevision = await api.storage.get(key + "-revision");
    memory.set(key, { data, baseRevision });
    await saveIndex(api.storage, key, data);
    await api.storage.set(key + "-revision", data.revision);
    persisted.set(key, data);
    memory.delete(key);
  }

  async function rebuild({ announce = false, expectedScope } = {}) {
    const root = (await api.workspace.folders())[0];
    if (!root) {
      if (expectedScope) throw new Error("工作区已切换，请再次刷新");
      if (announce) await api.ui.toast("请先打开工作区文件夹");
      return;
    }
    const key = await cacheFile(root);
    if (expectedScope && key !== expectedScope) throw new Error("工作区已切换，请再次刷新");
    if (inFlight.has(key)) return inFlight.get(key);
    failed.delete(key);
    const pending = api.runtime.lock(key, async () => {
      const started = performance.now();
      const excluded = exclusions();
      let old;
      let cacheReadError;
      try {
        old = await readSnapshot(key);
      } catch (error) {
        cacheReadError = error.message;
      }
      const result = await scanNotes(api.workspace, root, old, { exclude: excluded, fields });
      result.excluded = excluded;
      result.revision = globalThis.crypto.randomUUID();
      let cacheError;
      try {
        await writeSnapshot(key, result);
      } catch (error) {
        cacheError = error.message;
      }
      const elapsed = Math.round(performance.now() - started);
      const notices = [`已索引 ${result.entries.length} 个文件，${elapsed} 毫秒`];
      if (result.limit) notices.push("最多只读取前 5,000 个文件");
      if (result.depthLimit) notices.push("已达到 Typora 的 8 层目录扫描范围");
      else if (announce) notices.push("Typora 最多读取 8 层目录");
      if (result.unreadable.length) notices.push(`${result.unreadable.length} 个文件读取失败`);
      if (cacheReadError) notices.push(`缓存无法读取，已重新扫描：${cacheReadError}`);
      if (cacheError) notices.push(`缓存未写入：${cacheError}`);
      if (announce) notices.push(`复用 ${result.reused} 个文件的解析缓存`);
      if (announce || notices.length > 1) await api.ui.toast(notices.join("。"));
      return result;
    }).then(async (result) => {
      // 重建丢弃了草稿覆盖层，当前打开且未保存的文档需要重新叠加。
      await updateCurrent().catch(() => {});
      return result;
    }).catch((error) => {
      failed.add(key);
      throw error;
    }).finally(() => {
      inFlight.delete(key);
      notify();
    });
    inFlight.set(key, pending);
    return pending;
  }

  async function isSingleWindow() {
    if (typeof api.runtime?.windows !== "function") return false;
    try {
      const list = await api.runtime.windows();
      return Array.isArray(list) && list.length <= 1;
    } catch {
      return false;
    }
  }

  async function readAddedFiles(candidates) {
    const added = new Map();
    const unreadable = [];
    for (let offset = 0; offset < candidates.length; offset += 16) {
      const batch = await Promise.all(candidates.slice(offset, offset + 16).map(async ({ file, path }) => {
        try {
          const contents = await api.workspace.readFile(file);
          const digest = await contentHash(contents);
          return { path, entry: { hash: digest, note: parseVaultNote(path, contents, fields) } };
        } catch {
          unreadable.push(path);
          return null;
        }
      }));
      for (const item of batch) {
        if (item) added.set(item.path, item.entry);
      }
    }
    return { added, unreadable };
  }

  // Typora 不提供工作区文件事件：读取时按间隔核对文件列表，同步外部新增/删除的文件、
  // 已放弃的未保存新笔记，以及本窗口（或已关闭窗口）不再打开的草稿覆盖层。
  async function reconcile(root, key, existing) {
    const now = Date.now();
    if (now - (reconciled.get(key) ?? -Infinity) < reconcileInterval) return existing;
    reconciled.set(key, now);
    let rawFiles;
    let current;
    try {
      rawFiles = await api.workspace.listFiles(root);
      const info = await api.document.info();
      current = info?.path ? relativePath(root, info.path) : null;
    } catch {
      return existing;
    }
    const excluded = exclusions();
    const listed = new Set();
    const matched = [];
    let depthLimit = false;
    for (const file of rawFiles) {
      const path = relativePath(root, file);
      if (!path) continue;
      listed.add(path);
      if (path.split("/").length >= MAX_DEPTH) depthLimit = true;
      if (NOTE_EXTENSION.test(path) && !excludedPath(path, excluded)) {
        matched.push({ file, path });
      }
    }
    const limit = rawFiles.length >= MAX_FILES;
    const singleWindow = await isSingleWindow();

    // 在锁外找出外部新增的笔记或已落盘的旧草稿，只读取这些文件，不重读已索引文件。
    const knownEntries = new Map(existing.entries.map((entry) => [entry.note.path, entry]));
    const keptExistingCount = existing.entries.filter((entry) => listed.has(entry.note.path) || entry.note.path === current).length;
    const remainingSlots = Math.max(0, MAX_FILES - keptExistingCount);
    const toRead = [];
    let newSlotsUsed = 0;
    for (const item of matched) {
      const prev = knownEntries.get(item.path);
      if (!prev) {
        if (newSlotsUsed >= remainingSlots) continue;
        newSlotsUsed++;
        toRead.push(item);
      } else if (prev.hash === "" && item.path !== current && (!prev.liveOwner || prev.liveOwner === owner || singleWindow)) {
        toRead.push(item);
      }
    }
    const { added, unreadable: addedUnreadable } = toRead.length
      ? await readAddedFiles(toRead)
      : { added: new Map(), unreadable: [] };

    let result = existing;
    await api.runtime.lock(key, async () => {
      const latest = await readSnapshot(key);
      if (!latest || latest.fieldKey !== fieldKey) return;
      let changed = false;
      const entries = [];
      const seen = new Set();
      for (const entry of latest.entries) {
        const path = entry.note.path;
        if (path === current) {
          entries.push(entry);
          seen.add(path);
          continue;
        }
        const foreignDraft = Boolean(entry.live && entry.liveOwner && entry.liveOwner !== owner && !singleWindow);
        if (foreignDraft) {
          entries.push(entry);
          seen.add(path);
          continue;
        }
        if (!listed.has(path)) {
          changed = true;
          continue;
        }
        if (entry.live) {
          if (entry.hash === "" && added.has(path)) {
            entries.push(added.get(path));
          } else {
            const { live, liveHash, liveOwner, ...rest } = entry;
            entries.push(rest);
          }
          seen.add(path);
          changed = true;
        } else {
          entries.push(entry);
          seen.add(path);
        }
      }
      for (const [path, entry] of added) {
        if (seen.has(path) || entries.length >= MAX_FILES) continue;
        entries.push(entry);
        seen.add(path);
        changed = true;
      }
      const prevUnreadable = latest.unreadable ?? [];
      const nextUnreadableSet = new Set(prevUnreadable.filter((path) => listed.has(path) && !seen.has(path)));
      for (const path of addedUnreadable) nextUnreadableSet.add(path);
      const nextUnreadable = [...nextUnreadableSet];
      if (
        Boolean(latest.limit) !== limit
        || Boolean(latest.depthLimit) !== depthLimit
        || JSON.stringify(prevUnreadable) !== JSON.stringify(nextUnreadable)
      ) {
        changed = true;
      }
      result = latest;
      if (!changed) return;
      result = {
        ...latest,
        entries,
        limit,
        depthLimit,
        unreadable: nextUnreadable,
        revision: globalThis.crypto.randomUUID(),
      };
      try {
        await writeSnapshot(key, result);
      } catch (error) {
        await api.ui.toast(`索引缓存未写入：${error.message}`);
      }
    });
    if (result !== existing && result.revision !== existing.revision) notify();
    return result;
  }

  async function state({ start = true } = {}) {
    const root = (await api.workspace.folders())[0];
    if (!root) return { status: "no-workspace", records: [] };
    const key = await cacheFile(root);
    if (inFlight.has(key)) return { status: "indexing", records: [] };
    // An unreadable cache can be reconstructed from the workspace.
    let existing = await readSnapshot(key).catch(() => undefined);
    if (!existing || existing.fieldKey !== fieldKey || JSON.stringify(existing.excluded) !== JSON.stringify(exclusions())) {
      if (!start) return { status: "idle", records: [] };
      if (failed.has(key)) return { status: "error", records: [], message: "工作区索引失败，请执行「重建索引」" };
      void rebuild({ announce: !existing }).catch((error) => api.ui.toast(`无法建立索引：${error.message}`));
      return { status: "indexing", records: [] };
    }
    existing = await reconcile(root, key, existing);
    let records = recordLists.get(existing);
    if (!records) {
      records = existing.entries.map(({ note, live }) => live ?? note);
      recordLists.set(existing, records);
    }
    const scanIssues = {
      limit: Boolean(existing.limit),
      depthLimit: Boolean(existing.depthLimit),
      unreadable: existing.unreadable ?? [],
    };
    const incomplete = Boolean(scanIssues.limit || scanIssues.depthLimit || scanIssues.unreadable.length);
    return { status: "ready", root, scope: key, revision: existing.revision, records, incomplete, scanIssues };
  }

  async function updateCurrent() {
    const root = (await api.workspace.folders())[0];
    const info = await api.document.info();
    if (!root || !info?.path) return;
    const path = relativePath(root, info.path);
    if (!path || !/\.(?:md|markdown)$/i.test(path) || excludedPath(path, exclusions())) return;
    const markdown = await api.editor.getMarkdown();
    const digest = await contentHash(markdown);
    if ((await api.document.info())?.path !== info.path) return;
    const key = await cacheFile(root);
    let changed = false;
    await api.runtime.lock(key, async () => {
      const existing = await readSnapshot(key);
      if (!existing || existing.fieldKey !== fieldKey) return;
      const position = existing.entries.findIndex((item) => item.note.path === path);
      const entries = [...existing.entries];
      if (position < 0) {
        const parsed = parseVaultNote(path, markdown, fields);
        entries.push({ hash: "", note: parsed, live: parsed, liveHash: digest, liveOwner: owner });
        dirtyScopes.add(key);
      } else {
        const entry = { ...existing.entries[position] };
        if (digest === entry.hash) {
          if (!entry.live) return;
          delete entry.live;
          delete entry.liveHash;
          delete entry.liveOwner;
        } else {
          if (entry.liveHash === digest && entry.liveOwner === owner) return;
          entry.live = parseVaultNote(path, markdown, fields);
          entry.liveHash = digest;
          entry.liveOwner = owner;
          dirtyScopes.add(key);
        }
        entries[position] = entry;
      }
      changed = true;
      const updated = { ...existing, entries, revision: globalThis.crypto.randomUUID() };
      try {
        await writeSnapshot(key, updated);
      } catch (error) {
        await api.ui.toast(`索引缓存未写入：${error.message}`);
      }
    });
    if (changed) notify();
  }

  async function dispose() {
    if (!dirtyScopes.size) return;
    const scopes = [...dirtyScopes];
    dirtyScopes.clear();
    for (const key of scopes) {
      await api.runtime.lock(key, async () => {
        const latest = await readSnapshot(key).catch(() => undefined);
        if (!latest || latest.fieldKey !== fieldKey) return;
        let changed = false;
        const entries = [];
        for (const entry of latest.entries) {
          if (entry.live && entry.liveOwner === owner) {
            changed = true;
            if (entry.hash === "") continue;
            const { live, liveHash, liveOwner, ...rest } = entry;
            entries.push(rest);
          } else {
            entries.push(entry);
          }
        }
        if (!changed) return;
        const updated = { ...latest, entries, revision: globalThis.crypto.randomUUID() };
        try {
          await writeSnapshot(key, updated);
        } catch {}
      }).catch(() => {});
    }
  }

  function onChange(listener) {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  }

  return { rebuild, state, updateCurrent, onChange, dispose };
}
