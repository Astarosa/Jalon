// Contrôle de cohérence de la version (CI et préparation d'une release).
// - la version est identique dans tauri.conf.json, package.json, apps/local/package.json, Cargo.toml et Cargo.lock ;
// - CHANGELOG.md contient une entrée « ## [X.Y.Z] » non vide pour cette version.
// Usage : node scripts/release-check.mjs [--notes fichier]   (--notes : écrit les notes de version dans le fichier)
// Affiche la version sur la dernière ligne de la sortie standard.
import { readFileSync, writeFileSync } from "node:fs";

const ci = !!process.env.GITHUB_ACTIONS;
const fail = (msg) => {
  console.error(ci ? `::error::${msg}` : `Erreur : ${msg}`);
  process.exit(1);
};
const read = (p) => readFileSync(p, "utf8");

const versions = {
  "apps/local/src-tauri/tauri.conf.json": JSON.parse(read("apps/local/src-tauri/tauri.conf.json")).version,
  "package.json": JSON.parse(read("package.json")).version,
  "apps/local/package.json": JSON.parse(read("apps/local/package.json")).version,
  "apps/local/src-tauri/Cargo.toml": /^version = "([^"]+)"/m.exec(read("apps/local/src-tauri/Cargo.toml"))?.[1],
  "apps/local/src-tauri/Cargo.lock": /name = "jalon"\r?\nversion = "([^"]+)"/.exec(read("apps/local/src-tauri/Cargo.lock"))?.[1],
};
const v = versions["apps/local/src-tauri/tauri.conf.json"];
if (!/^\d+\.\d+\.\d+$/.test(v ?? "")) fail(`Version invalide dans tauri.conf.json : ${v}`);
const wrong = Object.entries(versions).filter(([, x]) => x !== v);
if (wrong.length)
  fail(`Version incohérente (attendue ${v}) : ${wrong.map(([f, x]) => `${f} = ${x ?? "absente"}`).join(", ")}. Utilisez npm run version:set -- ${v}`);

// Entrée du journal des versions : de « ## [X.Y.Z] … » jusqu'au titre de niveau 2 suivant
const lines = read("CHANGELOG.md").split(/\r?\n/);
const esc = v.replace(/\./g, "\\.");
const start = lines.findIndex((l) => new RegExp(`^##\\s+\\[?v?${esc}\\]?(\\s|$)`).test(l));
if (start < 0) fail(`CHANGELOG.md : aucune entrée « ## [${v}] » pour la version ${v}`);
let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
if (end < 0) end = lines.length;
const notes = lines.slice(start + 1, end).join("\n").trim();
if (!notes || /^-\s*…\s*$/m.test(notes)) fail(`CHANGELOG.md : l'entrée de la version ${v} est vide ou incomplète`);

const i = process.argv.indexOf("--notes");
if (i > 0) writeFileSync(process.argv[i + 1], notes + "\n");
console.log(v);
