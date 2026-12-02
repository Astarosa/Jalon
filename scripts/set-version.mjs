// Fixe la version de Jalon partout où elle apparaît et prépare son entrée dans CHANGELOG.md.
// Usage : npm run version:set -- 1.4.0
import { readFileSync, writeFileSync } from "node:fs";

const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v ?? "")) {
  console.error("Usage : npm run version:set -- X.Y.Z");
  process.exit(1);
}
const json = (p, f) => {
  const o = JSON.parse(readFileSync(p, "utf8"));
  f(o);
  writeFileSync(p, JSON.stringify(o, null, 2) + "\n");
};
const edit = (p, f) => writeFileSync(p, f(readFileSync(p, "utf8")));
json("apps/local/src-tauri/tauri.conf.json", (o) => (o.version = v));
json("apps/local/package.json", (o) => (o.version = v));
json("package.json", (o) => (o.version = v));
json("package-lock.json", (o) => {
  o.version = v;
  if (o.packages?.[""]) o.packages[""].version = v;
  if (o.packages?.["apps/local"]) o.packages["apps/local"].version = v;
});
edit("apps/local/src-tauri/Cargo.toml", (s) => s.replace(/^version = "[^"]+"/m, `version = "${v}"`));
edit("apps/local/src-tauri/Cargo.lock", (s) => s.replace(/(name = "jalon"\r?\nversion = ")[^"]+"/, `$1${v}"`));

// Entrée du journal des versions (à compléter), insérée avant la plus récente
let stub = false;
edit("CHANGELOG.md", (s) => {
  if (new RegExp(`^##\\s+\\[${v.replace(/\./g, "\\.")}\\]`, "m").test(s)) return s;
  stub = true;
  const today = new Date().toISOString().slice(0, 10);
  const entry = `## [${v}] - ${today}\n\n- …\n\n`;
  const i = s.search(/^##\s/m);
  return i < 0 ? `${s.trimEnd()}\n\n${entry}` : s.slice(0, i) + entry + s.slice(i);
});

console.log(`Version ${v} appliquée.${stub ? `\nComplétez l'entrée « ## [${v}] » de CHANGELOG.md (remplacez « - … »).` : ""}
Ensuite, sur develop :
  node scripts/release-check.mjs
  git commit -am "chore(release): version ${v}"
  git tag -a v${v} -m "Version ${v}"
  git push origin develop v${v}
Puis ouvrir la PR develop -> main : sa fusion publie la release.`);
