// Office viewer page (L1, sandboxed, read-only): .docx as a document with TOC, .xlsx as
// searchable sheet tabs with merged cells & wrap, .pptx as rich slide cards.
import { createOfficeController } from "./core.js";

const view = window.typora.view;
const $ = (id) => document.getElementById(id);
const controller = createOfficeController({ document, JSZip, mammoth });

view.onOpen((file) => controller.open(file));
$("office-search")?.addEventListener("input", (ev) => controller.searchSheet(ev.target.value));
$("m-wrap")?.addEventListener("click", () => {
  controller.setWrap($("m-wrap").getAttribute("aria-pressed") !== "true");
});
