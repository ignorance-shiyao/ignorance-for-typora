// Data viewer page (L1, sandboxed): JSON, YAML, TOML and XML as a collapsible tree, or as source.
import { parse as parseToml } from "./smol-toml/index.js";
import { createDataController } from "./core.js";

const view = window.typora.view;
const $ = (id) => document.getElementById(id);
const controller = createDataController({
  document,
  parseYaml: (source) => jsyaml.load(source),
  parseToml,
  DOMParser,
});

view.onOpen((file) => controller.open(file));
$("m-tree").addEventListener("click", () => controller.mode("tree"));
$("m-src").addEventListener("click", () => controller.mode("src"));
$("expand").addEventListener("click", () => controller.setAll(true));
$("collapse").addEventListener("click", () => controller.collapseTop());
$("m-wrap")?.addEventListener("click", () => {
  controller.setWrap($("m-wrap").getAttribute("aria-pressed") !== "true");
});
const search = $("search");
search.addEventListener("input", () => controller.search(search.value));
