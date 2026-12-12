// build.mjs — render template.html + data/dataset.json into self-contained index.html
import { readFileSync, writeFileSync } from "node:fs";

const ROOT = new URL("..", import.meta.url).pathname;
const template = readFileSync(ROOT + "template.html", "utf8");
const dataset = JSON.parse(readFileSync(ROOT + "data/dataset.json", "utf8"));

const html = template.replace("__DATASET_JSON__", () => JSON.stringify(dataset));
writeFileSync(ROOT + "index.html", html);
console.log(`built index.html (${(html.length / 1024).toFixed(1)} KB) from ${dataset.memos.length} memos`);
