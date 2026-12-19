const sdk = window.typora.view;
const output = document.querySelector("#output");
const migration = document.querySelector("#migration");

function element(tag, text) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
}

function pathValue(text, path) {
  const display = element("span");
  const button = element("button", text);
  const value = element("code", path);
  value.className = "file-path";
  value.hidden = true;
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => {
    value.hidden = !value.hidden;
    button.setAttribute("aria-expanded", String(!value.hidden));
  });
  display.append(button, value);
  return display;
}

let reviewContext;
let reviewModel;
let flipped = false;
let inFlight;
let feedback = "";
let readVersion = 0;
let announcedContext;
let validUntil = 0;
let reading;

let migrationMode = "";
let migrationBusy;
let migrationMessage = "";
let exportedText = "";
let importText = "";
let importPreview;
let orphanBusy;
let orphanMessage = "";
let confirmDeleteId = "";

function makeKey(prefix) {
  const nonce = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  return `${prefix}${Date.now()}-${nonce}`;
}

function downloadJson(filename, content) {
  if (typeof Blob === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) return;
  try {
    const blob = new Blob([content], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    // 部分宿主环境可能限制下载，保留文本框供复制。
  }
}

function renderMigration() {
  if (!migration) return;
  if (!reviewModel?.scope) {
    migration.hidden = true;
    migration.replaceChildren();
    return;
  }
  migration.hidden = false;
  migration.replaceChildren();

  const bar = element("div");
  bar.className = "review-actions";
  const exportBtn = element("button", "导出排期");
  exportBtn.type = "button";
  exportBtn.disabled = Boolean(migrationBusy);
  exportBtn.addEventListener("click", () => void requestExport());

  const importBtn = element("button", migrationMode === "import" ? "收起导入" : "导入排期");
  importBtn.type = "button";
  importBtn.disabled = Boolean(migrationBusy);
  importBtn.addEventListener("click", () => {
    migrationMode = migrationMode === "import" ? "" : "import";
    importPreview = undefined;
    migrationMessage = "";
    renderMigration();
  });
  bar.append(exportBtn, importBtn);
  migration.append(bar);

  if (migrationBusy) {
    migration.append(element("p", "正在处理"));
  } else if (migrationMessage) {
    migration.append(element("p", migrationMessage));
  }

  if (migrationMode === "export" && exportedText) {
    const panel = element("div");
    panel.className = "migration-panel";
    const box = element("textarea");
    box.readOnly = true;
    box.value = exportedText;
    const actions = element("div");
    actions.className = "review-actions";
    const closeBtn = element("button", "收起");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      migrationMode = "";
      exportedText = "";
      migrationMessage = "";
      renderMigration();
    });
    actions.append(closeBtn);
    panel.append(box, actions);
    migration.append(panel);
  }

  if (migrationMode === "import") {
    const panel = element("div");
    panel.className = "migration-panel";
    const fileInput = element("input");
    fileInput.type = "file";
    fileInput.accept = ".json,application/json";
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      void file.text().then((text) => {
        importText = text;
        importPreview = undefined;
        migrationMessage = "";
        renderMigration();
      }).catch(() => {
        migrationMessage = "无法读取所选文件";
        renderMigration();
      });
    });

    const box = element("textarea");
    box.placeholder = "选择备份或旧扩展 storage.json，或粘贴 JSON";
    box.value = importText;
    box.addEventListener("input", () => {
      importText = box.value;
      importPreview = undefined;
    });

    const checkBtn = element("button", "校验预览");
    checkBtn.type = "button";
    checkBtn.disabled = Boolean(migrationBusy) || !importText.trim();
    checkBtn.addEventListener("click", () => void requestImport("preview"));

    panel.append(fileInput, box, checkBtn);

    if (importPreview) {
      const summary = `新增 ${importPreview.added} · 相同 ${importPreview.unchanged} · 冲突 ${importPreview.conflictCount}`;
      panel.append(element("p", summary));
      const confirmBar = element("div");
      confirmBar.className = "review-actions";
      if (importPreview.conflictCount > 0) {
        const keepBtn = element("button", "保留当前并导入");
        keepBtn.type = "button";
        keepBtn.disabled = Boolean(migrationBusy);
        keepBtn.addEventListener("click", () => void requestImport("apply", "keep-existing"));
        const overwriteBtn = element("button", "覆盖冲突项");
        overwriteBtn.type = "button";
        overwriteBtn.disabled = Boolean(migrationBusy);
        overwriteBtn.addEventListener("click", () => void requestImport("apply", "prefer-imported"));
        confirmBar.append(keepBtn, overwriteBtn);
      } else {
        const applyBtn = element("button", "确认导入");
        applyBtn.type = "button";
        applyBtn.disabled = Boolean(migrationBusy);
        applyBtn.addEventListener("click", () => void requestImport("apply", "keep-existing"));
        confirmBar.append(applyBtn);
      }
      panel.append(confirmBar);
    }
    migration.append(panel);
  }
}

async function requestExport() {
  if (migrationBusy || !reviewModel?.scope) return;
  const key = makeKey("review-export-request-");
  const request = { key, kind: "export", scope: reviewModel.scope, at: Date.now() };
  migrationBusy = request;
  migrationMessage = "";
  renderMigration();
  try {
    await sdk.storage.set(key, { scope: request.scope, at: request.at });
  } catch (error) {
    if (migrationBusy !== request) return;
    migrationBusy = undefined;
    migrationMessage = "无法发起导出";
    sdk.log?.(error.message);
    renderMigration();
  }
}

async function requestImport(mode, strategy = "keep-existing") {
  if (migrationBusy || !reviewModel?.scope) return;
  const key = makeKey("review-import-request-");
  const request = { key, kind: "import", mode, strategy, scope: reviewModel.scope, at: Date.now() };
  migrationBusy = request;
  migrationMessage = "";
  renderMigration();
  try {
    await sdk.storage.set(key, { mode, strategy, rawText: importText, scope: request.scope, at: request.at });
  } catch (error) {
    if (migrationBusy !== request) return;
    migrationBusy = undefined;
    migrationMessage = "无法发起导入";
    sdk.log?.(error.message);
    renderMigration();
  }
}

async function requestOrphanLink(orphanId, targetCardId) {
  if (orphanBusy || !reviewModel?.scope || !targetCardId) return;
  const key = makeKey("review-link-request-");
  const request = { key, kind: "link", scope: reviewModel.scope, at: Date.now() };
  orphanBusy = request;
  orphanMessage = "";
  confirmDeleteId = "";
  showReview(reviewModel);
  try {
    await sdk.storage.set(key, { orphanId, targetCardId, scope: request.scope, at: request.at });
  } catch (error) {
    if (orphanBusy !== request) return;
    orphanBusy = undefined;
    orphanMessage = "无法发起关联";
    sdk.log?.(error.message);
    showReview(reviewModel);
  }
}

async function requestOrphanDelete(orphanId) {
  if (orphanBusy || !reviewModel?.scope) return;
  const key = makeKey("review-delete-request-");
  const request = { key, kind: "delete", scope: reviewModel.scope, at: Date.now() };
  orphanBusy = request;
  orphanMessage = "";
  confirmDeleteId = "";
  showReview(reviewModel);
  try {
    await sdk.storage.set(key, { orphanId, confirmed: true, scope: request.scope, at: request.at });
  } catch (error) {
    if (orphanBusy !== request) return;
    orphanBusy = undefined;
    orphanMessage = "无法发起删除";
    sdk.log?.(error.message);
    showReview(reviewModel);
  }
}

function renderOrphans(model) {
  if (!model.orphans?.length) return null;
  const section = element("details");
  section.className = "orphan-section";
  const summary = element("summary", `失联排期 · ${model.orphans.length} 条`);
  section.append(summary);
  if (orphanMessage) section.append(element("p", orphanMessage));
  for (const orphan of model.orphans) {
    const item = element("div");
    item.className = "orphan-item";
    item.append(element("p", orphan.prompt || "旧记录（无内容记录）"));
    const meta = element("p", `${orphan.path ? `${orphan.path} · ` : ""}间隔 ${orphan.interval} 天 · 到期 ${orphan.due}`);
    meta.className = "orphan-meta";
    item.append(meta);

    const choices = orphan.candidates?.length ? orphan.candidates : (model.unscheduledCards ?? []);
    if (choices.length) {
      const row = element("div");
      row.className = "orphan-link";
      const select = element("select");
      select.setAttribute("aria-label", "选择关联卡片");
      for (const candidate of choices) {
        const option = element("option", `${candidate.path} · ${candidate.question}`);
        option.value = candidate.id;
        select.append(option);
      }
      const linkBtn = element("button", "关联");
      linkBtn.type = "button";
      linkBtn.disabled = Boolean(orphanBusy);
      linkBtn.addEventListener("click", () => void requestOrphanLink(orphan.id, select.value));
      row.append(select, linkBtn);
      item.append(row);
    }

    const actions = element("div");
    actions.className = "review-actions";
    const exportBtn = element("button", "导出");
    exportBtn.type = "button";
    exportBtn.disabled = Boolean(migrationBusy);
    exportBtn.addEventListener("click", () => void requestExport());
    actions.append(exportBtn);

    if (confirmDeleteId === orphan.id) {
      const confirmBtn = element("button", "确认删除");
      confirmBtn.type = "button";
      confirmBtn.disabled = Boolean(orphanBusy);
      confirmBtn.addEventListener("click", () => void requestOrphanDelete(orphan.id));
      const cancelBtn = element("button", "取消");
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", () => {
        confirmDeleteId = "";
        showReview(model);
      });
      actions.append(confirmBtn, cancelBtn);
    } else {
      const delBtn = element("button", "删除");
      delBtn.type = "button";
      delBtn.disabled = Boolean(orphanBusy);
      delBtn.addEventListener("click", () => {
        confirmDeleteId = orphan.id;
        showReview(model);
      });
      actions.append(delBtn);
    }
    item.append(actions);
    section.append(item);
  }
  return section;
}

function showReview(model) {
  output.replaceChildren();
  if (!model) {
    output.textContent = "正在建立索引";
    renderMigration();
    return;
  }
  if (model.indexWarning) output.append(indexWarningNode(model.indexWarning));
  output.append(element("p", `到期 ${model.due} · 已复习 ${model.reviewedToday} · 连续 ${model.streak} 天`));
  if (model.conflictCount) output.append(element("p", `同题不同答案 · ${model.conflictCount} 组，仅保留首张`));
  if (!model.next) {
    output.append(element("p", "没有到期卡片"));
  } else {
    const { next } = model;
    if (next.answerConflict) output.append(element("p", "这道题有多个答案，当前显示首张卡片"));
    const question = element("p", next.question);
    question.className = "review-text";
    output.append(question, pathValue(next.name, next.path));
    if (flipped) {
      const answer = element("p", next.answer);
      answer.className = "review-text";
      output.append(answer);
      const options = element("div");
      options.className = "review-actions";
      for (const [label, quality] of [["忘了", 0], ["模糊", 2], ["记得", 4], ["简单", 5]]) {
        const button = element("button", label);
        button.type = "button";
        button.disabled = Boolean(inFlight);
        button.addEventListener("click", () => void submitRating(quality));
        options.append(button);
      }
      output.append(options);
    } else {
      const flip = element("button", "翻面");
      flip.type = "button";
      flip.addEventListener("click", () => { flipped = true; showReview(model); });
      output.append(flip);
    }
  }
  if (feedback || inFlight) output.append(element("p", feedback || "正在保存评分"));
  const heading = element("h3", "未来 7 天");
  const list = element("ul");
  for (const day of model.upcoming) list.append(element("li", `${day.date} · ${day.count} 张`));
  output.append(heading, list);
  const orphanSection = renderOrphans(model);
  if (orphanSection) output.append(orphanSection);
  renderMigration();
}

async function submitRating(quality) {
  if (inFlight || !reviewModel?.next) return;
  const card = reviewModel.next;
  const key = makeKey("review-request-");
  const scope = reviewModel.scope;
  const request = { key, at: Date.now(), card: card.id, version: card.version, scope };
  inFlight = request;
  feedback = "";
  showReview(reviewModel);
  try {
    await sdk.storage.set(key, { card: card.id, version: card.version, quality, scope, at: request.at });
  } catch (error) {
    if (inFlight !== request) return;
    inFlight = undefined;
    feedback = "无法保存评分";
    sdk.log?.(error.message);
    showReview(reviewModel);
  }
}

async function pollMigrationResponse(version, context) {
  const pending = migrationBusy;
  if (!pending) return;
  const response = (await sdk.storage.get("review-responses"))?.[pending.key];
  if (version !== readVersion || context !== reviewContext || migrationBusy !== pending) return;
  if (!response && Date.now() - pending.at <= 12_000) return;
  migrationBusy = undefined;
  if (!response) {
    migrationMessage = "操作超时，请重试";
    renderMigration();
    return;
  }
  if (response.error) {
    migrationMessage = response.error;
    importPreview = undefined;
    renderMigration();
    return;
  }
  if (pending.kind === "export" && response.backup) {
    exportedText = JSON.stringify(response.backup, null, 2);
    migrationMode = "export";
    migrationMessage = `已导出 ${response.backup.recordCount} 条排期`;
    downloadJson(`ignorance-review-backup-${response.backup.exportedAt.slice(0, 10)}.json`, exportedText);
  } else if (pending.kind === "import" && pending.mode === "preview" && response.preview) {
    importPreview = response.preview;
    migrationMessage = "";
  } else if (pending.kind === "import" && pending.mode === "apply" && response.applied) {
    const { added, unchanged, overwritten } = response.applied;
    importPreview = undefined;
    importText = "";
    migrationMode = "";
    migrationMessage = `已导入：新增 ${added} · 相同 ${unchanged} · 覆盖 ${overwritten}`;
  }
  renderMigration();
}

async function pollOrphanResponse(version, context) {
  const pending = orphanBusy;
  if (!pending) return;
  const response = (await sdk.storage.get("review-responses"))?.[pending.key];
  if (version !== readVersion || context !== reviewContext || orphanBusy !== pending) return;
  if (!response && Date.now() - pending.at <= 12_000) return;
  orphanBusy = undefined;
  if (!response) {
    orphanMessage = "操作超时，请重试";
  } else if (response.error) {
    orphanMessage = response.error;
  } else if (pending.kind === "link") {
    orphanMessage = "已关联到目标卡片";
  } else if (pending.kind === "delete") {
    orphanMessage = "已删除失联排期";
  }
  if (reviewModel) showReview(reviewModel);
}

async function readReview() {
  const context = reviewContext;
  if (!context || document.hidden) return;
  const now = Date.now();
  if (announcedContext !== context || validUntil - now < 4000) {
    const entry = await sdk.storage.get("review-demand") ?? {};
    const active = Object.entries(entry).filter(([, expires]) => expires > now);
    const expiration = now + 8000;
    await sdk.storage.set("review-demand", { ...Object.fromEntries(active), [context]: expiration });
    announcedContext = context;
    validUntil = expiration;
  }
  const version = ++readVersion;
  const stored = (await sdk.storage.get("detail-contexts"))?.[context];
  if (version !== readVersion || context !== reviewContext) return;
  if (stored?.message || stored?.status === "no-workspace") {
    reviewModel = undefined;
    output.textContent = stored.message ?? "请先打开工作区文件夹";
    renderMigration();
    return;
  }
  const data = stored?.review && { ...stored.review, indexWarning: stored.indexWarning };
  let changed = JSON.stringify(data) !== JSON.stringify(reviewModel);
  const pending = inFlight;
  if (pending && data && pending.scope === data.scope) {
    const response = (await sdk.storage.get("review-responses"))?.[pending.key];
    if (version !== readVersion || context !== reviewContext || inFlight !== pending) return;
    const advanced = data.next?.id !== pending.card || data.next?.version !== pending.version;
    if ((response && (response.error || advanced)) || Date.now() - pending.at > 12_000) {
      feedback = response?.error || (response ? "" : "评分暂未确认");
      if (advanced) flipped = false;
      inFlight = undefined;
      changed = true;
    }
  }
  if (data && pending && pending.scope !== data.scope) {
    inFlight = undefined;
    feedback = "";
  }
  if (data && migrationBusy && migrationBusy.scope !== data.scope) {
    migrationBusy = undefined;
    importPreview = undefined;
    migrationMessage = "";
  }
  if (data && orphanBusy && orphanBusy.scope !== data.scope) {
    orphanBusy = undefined;
    orphanMessage = "";
    confirmDeleteId = "";
  }
  if (data?.next?.id !== reviewModel?.next?.id) flipped = false;
  reviewModel = data;
  if (changed) showReview(data);
  await pollMigrationResponse(version, context);
  await pollOrphanResponse(version, context);
}

function refresh() {
  if (!reading) {
    reading = readReview().catch(() => {
      output.textContent = "无法读取复习记录";
    }).finally(() => { reading = undefined; });
  }
}

sdk.onDocument(({ blocks }) => {
  reviewContext = blocks[0]?.id;
  if (!reviewContext) {
    reviewModel = undefined;
    output.textContent = "请先打开文档";
    renderMigration();
  }
  refresh();
});
const retry = setInterval(refresh, 550);
document.addEventListener("visibilitychange", refresh);
window.addEventListener("pagehide", ({ persisted }) => {
  if (!persisted) clearInterval(retry);
});
