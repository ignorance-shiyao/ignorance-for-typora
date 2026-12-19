import { dayOffset, localToday } from "./query.js";
import { contentHash } from "../core/scan.js";

const SCORES = new Set([0, 2, 4, 5]);

export function noteCards(note) {
  const lines = note.body.split("\n");
  const cards = [];
  let order = 0;
  for (let index = 0; index < lines.length; index++) {
    const text = lines[index].trim();
    if (!text) continue;
    const single = /^(.+?)\s+::\s+(.+)$/.exec(text);
    if (single) {
      cards.push({ question: single[1].trim(), answer: single[2].trim(), index: order++ });
      continue;
    }
    if (lines[index + 1]?.trim() === "?" && lines[index + 2]?.trim()) {
      let end = index + 2;
      while (lines[end]?.trim()) end++;
      cards.push({ question: text, answer: lines.slice(index + 2, end).join("\n").trim(), index: order++ });
      index = end - 1;
      continue;
    }
    if (note.tags.includes("flashcard")) {
      for (const match of text.matchAll(/==([^=\n]+)==/g)) {
        const question = text.slice(0, match.index) + "［…］" + text.slice(match.index + match[0].length);
        // The omitted phrase is included in the identity so edits reset this card.
        cards.push({ question, answer: match[1].trim(), identity: text, index: order++ });
      }
    }
  }
  return cards;
}

export async function buildCards(notes, hash = contentHash) {
  const cards = [];
  for (const note of notes) {
    const unique = new Map();
    const batch = [];
    for (const { question, answer, identity, index } of noteCards(note)) {
      const key = `${note.path}\0${identity ?? question}${identity ? `\0${index}` : ""}`;
      const existing = unique.get(key);
      if (existing) {
        if (existing.answer !== answer) existing.answerConflict = true;
        continue;
      }
      const card = { path: note.path, name: note.name, question, answer, key };
      unique.set(key, card);
      batch.push(card);
    }
    for (let i = 0; i < batch.length; i += 32) {
      const next = await Promise.all(batch.slice(i, i + 32).map(async ({ key, ...card }) => ({
        ...card,
        id: await hash(key),
        fingerprint: await hash(`${card.question.trim()}\0${card.answer.trim()}`),
      })));
      cards.push(...next);
    }
  }
  return cards;
}

function attachMeta(record, previous, meta) {
  const path = meta?.path ?? previous?.path;
  const fingerprint = meta?.fingerprint ?? previous?.fingerprint;
  const rawPrompt = meta?.prompt ?? previous?.prompt;
  const prompt = typeof rawPrompt === "string" && rawPrompt.trim() ? rawPrompt.trim().slice(0, 60) : undefined;
  if (path) record.path = path;
  if (fingerprint) record.fingerprint = fingerprint;
  if (prompt) record.prompt = prompt;
  return record;
}

export function scheduleCard(previous, quality, today = localToday(), meta) {
  if (!SCORES.has(quality)) throw new Error("评分超出范围");
  const oldEase = previous?.ease ?? 2.5;
  const missing = 5 - quality;
  const ease = Math.max(1.3, Number((oldEase + 0.1 - missing * (0.08 + missing * 0.02)).toFixed(2)));
  const repetitions = quality < 3 ? 0 : (previous?.repetitions ?? 0) + 1;
  const interval = repetitions <= 1 ? 1 : repetitions === 2 ? 6 : Math.max(1, Math.round((previous?.interval ?? 1) * ease));
  return attachMeta({
    ease, repetitions, interval,
    due: dayOffset(today, interval), reviewed: today,
    version: (previous?.version ?? 0) + 1,
  }, previous, meta);
}

export function recordRating(records, id, version, quality, today = localToday(), meta) {
  const previous = Object.hasOwn(records, id) ? records[id] : undefined;
  if ((previous?.version ?? 0) !== version || (previous?.due && previous.due > today)) {
    return { records, updated: false };
  }
  return { records: { ...records, [id]: scheduleCard(previous, quality, today, meta) }, updated: true };
}

export function reconcileReviewRecords(cards, records, { incomplete = false } = {}) {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const next = { ...records };
  let changed = false;

  // 1. 给已命中卡片的排期回填原路径、内容指纹与问题预览。
  for (const card of cards) {
    if (!Object.hasOwn(next, card.id)) continue;
    const prev = next[card.id];
    const prompt = card.question.trim().slice(0, 60);
    if (prev.path !== card.path || prev.fingerprint !== card.fingerprint || prev.prompt !== prompt) {
      next[card.id] = { ...prev, path: card.path, fingerprint: card.fingerprint, prompt };
      changed = true;
    }
  }

  // 2. 收集失联排期与尚未排期的候选卡片。
  const orphanIds = Object.keys(next).filter((id) => !byId.has(id));
  const unscheduled = cards.filter((card) => !Object.hasOwn(next, card.id));
  const candidatesByFp = new Map();
  for (const card of unscheduled) {
    if (!card.fingerprint) continue;
    if (!candidatesByFp.has(card.fingerprint)) candidatesByFp.set(card.fingerprint, []);
    candidatesByFp.get(card.fingerprint).push(card);
  }
  const orphansByFp = new Map();
  for (const id of orphanIds) {
    const fp = next[id]?.fingerprint;
    if (!fp) continue;
    orphansByFp.set(fp, (orphansByFp.get(fp) ?? 0) + 1);
  }

  const recovered = [];
  const remainingOrphanIds = [];
  for (const id of orphanIds) {
    const entry = next[id];
    const fp = entry?.fingerprint;
    const candidates = fp ? (candidatesByFp.get(fp) ?? []) : [];
    if (!incomplete && fp && orphansByFp.get(fp) === 1 && candidates.length === 1) {
      const target = candidates[0];
      next[target.id] = {
        ...entry,
        path: target.path,
        fingerprint: target.fingerprint,
        prompt: target.question.trim().slice(0, 60),
      };
      delete next[id];
      recovered.push({ from: id, to: target.id, path: target.path });
      changed = true;
    } else {
      remainingOrphanIds.push(id);
    }
  }

  const finalUnscheduled = cards
    .filter((card) => !Object.hasOwn(next, card.id))
    .map((card) => ({ id: card.id, path: card.path, name: card.name, question: card.question.trim().slice(0, 60) }));

  const orphans = remainingOrphanIds.map((id) => {
    const entry = next[id];
    const fp = entry?.fingerprint;
    const matched = fp
      ? (candidatesByFp.get(fp) ?? [])
        .filter((card) => !Object.hasOwn(next, card.id))
        .map((card) => ({ id: card.id, path: card.path, name: card.name, question: card.question.trim().slice(0, 60) }))
      : [];
    return {
      id,
      due: entry.due,
      interval: entry.interval,
      repetitions: entry.repetitions,
      path: entry.path ?? "",
      prompt: entry.prompt ?? "",
      candidates: matched,
    };
  });

  return { records: next, changed, recovered, orphans, unscheduledCards: finalUnscheduled };
}

export function linkOrphanRecord(records, orphanId, targetCard) {
  if (!Object.hasOwn(records, orphanId)) throw new Error("未找到该失联排期");
  if (!targetCard?.id) throw new Error("请选择要关联的目标卡片");
  if (Object.hasOwn(records, targetCard.id)) throw new Error("目标卡片已有复习排期");
  const entry = records[orphanId];
  const next = { ...records };
  delete next[orphanId];
  next[targetCard.id] = {
    ...entry,
    version: (entry.version ?? 0) + 1,
    path: targetCard.path,
    fingerprint: targetCard.fingerprint,
    prompt: targetCard.question.trim().slice(0, 60),
  };
  return next;
}

export function deleteOrphanRecord(records, orphanId) {
  if (!Object.hasOwn(records, orphanId)) throw new Error("未找到该失联排期");
  const next = { ...records };
  delete next[orphanId];
  return next;
}

export function reviewQueue(cards, records, today = localToday(), daysReviewed = []) {
  const previous = cards.map((card) => records[card.id]).filter(Boolean);
  const queue = cards.filter(({ id }) => !records[id] || records[id].due <= today)
    .sort((a, b) => (records[a.id]?.due ?? today).localeCompare(records[b.id]?.due ?? today));
  const counts = new Map();
  for (const record of previous) counts.set(record.due, (counts.get(record.due) ?? 0) + 1);
  const upcoming = Array.from({ length: 7 }, (_, i) => {
    const date = dayOffset(today, i + 1);
    return { date, count: counts.get(date) ?? 0 };
  });
  const dates = new Set([...daysReviewed, ...previous.map(({ reviewed }) => reviewed)]);
  let streak = 0;
  for (let date = dates.has(today) ? today : dayOffset(today, -1); dates.has(date); date = dayOffset(date, -1)) streak++;
  return {
    due: queue.length, reviewedToday: previous.filter(({ reviewed }) => reviewed === today).length, upcoming, streak,
    next: queue[0] ? { ...queue[0], version: records[queue[0].id]?.version ?? 0 } : null,
  };
}
