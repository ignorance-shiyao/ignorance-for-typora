import { parseVaultNote } from "./parse.js";
import { contentHash, excludedPath, relativePath, scanNotes } from "./scan.js";
import { cacheFile, loadIndex, saveIndex, storedFiles } from "./store.js";

const MAX_CACHES = 5;
const USED_KEY = "index-used";
const DEFAULT_FLUSH_MS = 15_000;

export function createIndex(api, { flushDelayMs = DEFAULT_FLUSH_MS } = {}) {
  const inFlight = new Map();
  const memory = new Map();
  const persisted = new Map();
  const listeners = new Set();
  const failed = new Set();
  const recordLists = new WeakMap();
  const flushTimers = new Map();
  let lastEdited;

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

  async function readLive(key) {
    const data = await api.storage.get(key + "-live");
    return data && typeof data === "object" ? data : {};
  }

  // Typora counts every file of the extension against one quota, so caches of old workspaces are dropped.
  async function pruneCaches(key, keep = MAX_CACHES) {
    if (!api.storage.files.delete || !api.storage.files.list) return 0;
    const used = (await api.storage.get(USED_KEY)) ?? {};
    const others = (await storedFiles(api.storage))
      .filter(({ path }) => /^index-.+\.json$/.test(path) && path !== key)
      .map((file) => ({ path: file.path, at: used[file.path] ?? file.mtime ?? 0 }))
      .sort((a, b) => b.at - a.at)
      .map(({ path }) => path);
    const stale = others.slice(Math.max(0, keep - 1));
    for (const file of stale) {
      await api.storage.files.delete(file);
      await api.storage.remove?.(file + "-revision");
      await api.storage.remove?.(file + "-live");
      await api.storage.remove?.(file + "-live-revision");
      delete used[file];
      persisted.delete(file);
    }
    await api.storage.set(USED_KEY, { ...used, [key]: Date.now() });
    return stale.length;
  }

  async function writeSnapshot(key, data) {
    const baseRevision = await api.storage.get(key + "-revision");
    memory.set(key, { data, baseRevision });
    await pruneCaches(key);
    try {
      await saveIndex(api.storage, key, data);
    } catch (error) {
      if (!/quota/i.test(error.message) || !(await pruneCaches(key, 1))) throw error;
      await saveIndex(api.storage, key, data);
    }
    await api.storage.set(key + "-revision", data.revision);
    persisted.set(key, data);
    memory.delete(key);
  }

  function applyLive(existing, liveMap) {
    const entries = existing.entries;
    const liveKeys = Object.keys(liveMap);
    if (!liveKeys.length) return entries.map(({ note, live }) => live ?? note);
    const byPath = new Map();
    const result = entries.map((item) => {
      const overlay = liveMap[item.note.path];
      byPath.set(item.note.path, true);
      if (overlay && overlay.hash !== item.hash) return overlay.note;
      return item.live ?? item.note;
    });
    if (!existing.limit) {
      for (const path of liveKeys) {
        if (!byPath.has(path) && liveMap[path]?.added) result.push(liveMap[path].note);
      }
    }
    return result;
  }

  async function flushLive(key) {
    const timer = flushTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      flushTimers.delete(key);
    }
    await api.runtime.lock(key, async () => {
      const liveMap = await readLive(key);
      const livePaths = Object.keys(liveMap);
      if (!livePaths.length) return;
      const existing = await readSnapshot(key);
      if (!existing) return;
      let changed = false;
      const entries = [...existing.entries];
      const byPath = new Map(entries.map((item, i) => [item.note.path, i]));
      for (const path of livePaths) {
        const overlay = liveMap[path];
        const position = byPath.get(path);
        if (position === undefined) {
          if (existing.limit || !overlay?.added) continue;
          entries.push({ hash: overlay.hash, note: overlay.note });
          byPath.set(path, entries.length - 1);
          changed = true;
        } else {
          const entry = { ...entries[position] };
          if (overlay.hash === entry.hash) {
            if (entry.live) {
              delete entry.live;
              delete entry.liveHash;
              entries[position] = entry;
              changed = true;
            }
          } else if (entry.liveHash !== overlay.hash) {
            entry.live = overlay.note;
            entry.liveHash = overlay.hash;
            entries[position] = entry;
            changed = true;
          }
        }
      }
      if (changed) {
        const updated = { ...existing, entries, revision: globalThis.crypto.randomUUID() };
        try {
          await writeSnapshot(key, updated);
        } catch (error) {
          await api.ui.toast(`索引缓存未写入：${error.message}`);
          return;
        }
      }
      await api.storage.remove?.(key + "-live");
      await api.storage.remove?.(key + "-live-revision");
    });
  }

  function scheduleFlush(key) {
    const prev = flushTimers.get(key);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      flushTimers.delete(key);
      void flushLive(key).catch(() => {});
    }, flushDelayMs);
    timer.unref?.();
    flushTimers.set(key, timer);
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
      const result = await scanNotes(api.workspace, root, old, { exclude: excluded });
      result.excluded = excluded;
      result.revision = globalThis.crypto.randomUUID();
      let cacheError;
      try {
        await writeSnapshot(key, result);
        await api.storage.remove?.(key + "-live");
        await api.storage.remove?.(key + "-live-revision");
      } catch (error) {
        cacheError = error.message;
      }
      const elapsed = Math.round(performance.now() - started);
      const notices = [`已索引 ${result.entries.length} 个文件，${elapsed} 毫秒`];
      if (result.limit) notices.push("笔记超过 5,000 篇，只索引前 5,000 篇");
      else if (result.hostLimit) notices.push("Typora 最多返回 5,000 个文件，部分笔记可能未索引");
      if (result.depthLimit) notices.push("已达到 Typora 的 8 层目录扫描范围");
      else if (announce) notices.push("Typora 最多读取 8 层目录");
      if (result.unreadable.length) notices.push(`${result.unreadable.length} 个文件读取失败`);
      if (cacheReadError) notices.push(`缓存无法读取，已重新扫描：${cacheReadError}`);
      if (cacheError) notices.push(`缓存未写入：${cacheError}`);
      if (announce) notices.push(`复用 ${result.reused} 个文件的解析缓存`);
      if (announce || notices.length > 1) await api.ui.toast(notices.join("。"));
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

  async function state() {
    const root = (await api.workspace.folders())[0];
    if (!root) return { status: "no-workspace", records: [] };
    const key = await cacheFile(root);
    if (inFlight.has(key)) return { status: "indexing", records: [] };
    // An unreadable cache can be reconstructed from the workspace.
    const existing = await readSnapshot(key).catch(() => undefined);
    if (!existing || JSON.stringify(existing.excluded) !== JSON.stringify(exclusions())) {
      if (failed.has(key)) return { status: "error", records: [], message: "工作区索引失败，请执行「重建索引」" };
      void rebuild({ announce: !existing }).catch((error) => api.ui.toast(`无法建立索引：${error.message}`));
      return { status: "indexing", records: [] };
    }
    const liveMap = await readLive(key);
    const liveRev = (await api.storage.get(key + "-live-revision")) ?? "";
    const hasLive = Object.keys(liveMap).length > 0;
    let records;
    if (!hasLive) {
      records = recordLists.get(existing);
      if (!records) {
        records = existing.entries.map(({ note, live }) => live ?? note);
        recordLists.set(existing, records);
      }
    } else {
      records = applyLive(existing, liveMap);
    }
    const revision = liveRev ? `${existing.revision}:${liveRev}` : existing.revision;
    return { status: "ready", root, scope: key, revision, records };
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
    const switched = lastEdited && (lastEdited.key !== key || lastEdited.path !== path);
    if (switched) await flushLive(lastEdited.key).catch(() => {});
    let updatedLive = false;
    await api.runtime.lock(key, async () => {
      const existing = await readSnapshot(key);
      if (!existing) return;
      const liveMap = await readLive(key);
      const position = existing.entries.findIndex((item) => item.note.path === path);
      if (position < 0) {
        // A note saved for the first time is not in the last scan yet.
        if (existing.limit) return;
        // A tab restored for a file that was deleted, or not yet saved, has no file on disk.
        try { await api.workspace.readFile(info.path); } catch { return; }
        if (liveMap[path]?.hash === digest && liveMap[path]?.added) return;
        liveMap[path] = { hash: digest, note: parseVaultNote(path, markdown), added: true };
        await api.storage.set(key + "-live", liveMap);
        await api.storage.set(key + "-live-revision", globalThis.crypto.randomUUID());
        updatedLive = true;
        return;
      }
      const entry = existing.entries[position];
      const currentHash = liveMap[path]?.hash ?? entry.liveHash ?? entry.hash;
      if (digest === currentHash) return;
      if (digest === entry.hash && !entry.live) {
        if (!Object.hasOwn(liveMap, path)) return;
        delete liveMap[path];
      } else {
        liveMap[path] = { hash: digest, note: parseVaultNote(path, markdown) };
      }
      if (Object.keys(liveMap).length === 0) {
        await api.storage.remove?.(key + "-live");
        await api.storage.remove?.(key + "-live-revision");
      } else {
        await api.storage.set(key + "-live", liveMap);
        await api.storage.set(key + "-live-revision", globalThis.crypto.randomUUID());
      }
      updatedLive = true;
    });
    if (updatedLive) {
      lastEdited = { key, path };
      scheduleFlush(key);
      notify();
    }
  }

  function onChange(listener) {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  }

  function dispose() {
    for (const timer of flushTimers.values()) clearTimeout(timer);
    flushTimers.clear();
  }

  return { rebuild, state, updateCurrent, flushLive, onChange, dispose };
}
