# Verifica del job SAP CI/CD di ARC-1 (build sola)

Oggetto: `claude/arc1-cicd`, commit `bdc61c53`, diff `a49694c0..bdc61c53`. La parte 2 (pubblicazione) non è verificata.
Nessun SAP o BTP vero, nessun job lanciato.

## Esito: NON PRONTO (un IMPORTANTE)

### IMPORTANTE 1: `check:sizes` va rosso se nel job manca `.git`

`.sap_cid/config.yaml` mette `npm run check:sizes` in `runFirst`. Lo script chiama `git ls-files`
(`scripts/ci/check-file-sizes.mjs`) e senza `.git` esce con errore.

Prova:

```bash
git archive bdc61c53 | tar -x -C <cartella vuota>
cd <cartella> && npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck        # exit 0
npm run lint             # exit 0
npm run validate:policy  # exit 0
npm run check:sizes      # exit 1: fatal: not a git repository
```

Quanto è certo:

- Il fallimento senza `.git` è provato.
- Che nel contenitore SAP `.git` manchi **non è provato**. La pagina pubblica di Piper
  [pipelineStashFilesAfterBuild](https://www.project-piper.io/steps/pipelineStashFilesAfterBuild/) dice che per difetto
  lo stash esclude `.git`. La guida di SAP CI/CD non dice se il `runFirst` riceve `.git`, e non ho trovato che la
  pipeline 3.0 usi quello stesso stash.
- La guida SAP dice solo che i comandi aggiunti girano in un'immagine Node.js 22. Se quell'immagine non ha `git`,
  il passo va rosso comunque (non verificato).

Rimedi possibili:

- Togliere da `runFirst` la parte che usa `git` (il controllo gira già in `.github/workflows/test.yml`) e, se serve,
  lasciare `tsx scripts/ci/check-tool-schema-budget.ts`.
- Oppure creare l'indice quando manca: `[ -e .git ] || (git init -q && git add -A)`. Nella copia senza `.git`,
  `git init -q && git add -A && npm run check:sizes` esce con 0. Richiede `git` nell'immagine.

In entrambi i casi va aggiornato `tests/unit/workflows/sap-cid.test.ts`.

## Verificato e a posto

- Chiavi di `config.yaml` (`stages.build.buildTool`, `buildToolVersion: MBTJ21N22`, `buildDescriptor`,
  `runFirst.command`, `stages.malwareScan.scan`) e percorso `.sap_cid/config.yaml`: coincidono con la
  [guida di SAP CI/CD](https://help.sap.com/doc/586b50b818ac4d639fcf6e6938208bce/Cloud/en-US/sap_continuous_delivery_internal.pdf)
  (edizione 2026-09-30).
- Archivio MTA: `mbt build` 1.2.57 su `a49694c0` e `bdc61c53`. Spariscono solo `audit-ci.json`,
  `overrides/main.html` e `requirements-docs.txt`. `dist/` è completo (schemi AFF compresi).
- Avvio dal contenuto dell'archivio (`npm ci --omit=dev`, `sh ./bin/start-cf.sh`, senza `SAP_URL`, con una chiave API
  finta): il server ascolta e `/health` risponde `ok`.
- Segreti: nessuno nei file nuovi (le sole corrispondenze sono parole del documento e finti segreti nel test).
- Workflow GitHub: nessuno parte con un push su questo ramo (i `push` sono solo su `main` e sui tag).
- `vitest` sui due file: 20 test passati. `typecheck`, `lint`, `check:sizes` (con `.git`): exit 0.

## Seguiti

- Alla prima esecuzione vera controllare: presenza di `.git` e di `git`, e Node dell'immagine `>=22.19` (`engines`).
- `sap-cid.test.ts` non prova i comandi di `runFirst` in una copia senza `.git`.
