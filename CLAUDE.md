# Jalon — consignes pour Claude

## Branches
- Travailler sur `develop` (ou une branche de feature fusionnée dans `develop`). Ne jamais pousser sur `main` : `main` ne reçoit que des PR `develop` → `main`, ouvertes par Baptiste.

## Préparer une release (« commit chore de version »)
Quand Baptiste demande de préparer une release X.Y.Z sur `develop` :
1. Choisir le numéro s'il n'est pas donné (semver : correctifs seuls → Z+1 ; nouvelles fonctions → Y+1).
2. `npm run version:set -- X.Y.Z` (met à jour tauri.conf.json, les deux package.json, Cargo.toml, Cargo.lock et ajoute l'entrée `## [X.Y.Z] - date` dans CHANGELOG.md).
3. Rédiger l'entrée CHANGELOG à partir des commits depuis le dernier tag (`git log vPRECEDENTE..develop`) : liste courte en français, orientée utilisateur (c'est la note affichée dans l'application).
4. `node scripts/release-check.mjs` doit afficher X.Y.Z ; `npm run typecheck` et `npm test` doivent passer.
5. `git commit -am "chore(release): version X.Y.Z"`, `git push origin develop`, puis le tag : `git tag -a vX.Y.Z -m "Version X.Y.Z"` et `git push origin vX.Y.Z`. Si l'envoi du tag est refusé (sessions Claude sans droit sur les tags), le signaler à Baptiste : il pose le tag avec le workflow **Tag de version** (Actions → Run workflow sur `develop`), aussi depuis son téléphone.
6. Ne pas ouvrir la PR vers `main` : Baptiste la fait ; sa fusion publie la release (voir README, « Branches et publication d'une version »).
7. Après chaque release publiée, `develop` est resynchronisée sur `main` (commit de fusion de la PR) : le job de publication le fait automatiquement en avance rapide. S'il a affiché l'avertissement « develop contient des commits absents de main », faire `git merge origin/main` sur `develop` puis `git push origin develop`.

## Vérifications avant de livrer
`npm run typecheck`, `npm test` (core + `cargo test -p chantier-store`), `cd apps/local && npx vite build`.
