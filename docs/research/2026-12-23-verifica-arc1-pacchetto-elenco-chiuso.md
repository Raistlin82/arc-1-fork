# Verifica indipendente: pacchetto MTA con elenco chiuso (23/12/2026)

> Il percorso richiesto era `docs/audit/`, ma quella cartella non esiste nel ramo: il rapporto è in `docs/research/`.

## Oggetto

- Ramo `claude/arc1-pacchetto-elenco-chiuso`, cima `aef68395d2781217acb653692c0c63932ac4bb29`.
- Base `6586d8c43c21a6dd23d3460a92efdbc648575ff8` (main del fork).
- `git rev-parse` conferma le due SHA; `git merge-base --is-ancestor 6586d8c43 aef68395d` riesce: la base è un antenato della cima.
- Ho verificato solo la cima (due commit, `b849d99` e `aef6839`), non il primo commit da solo.
- Niente SAP, BTP o GitHub veri, niente token veri. GitHub è simulato con un `fetch` finto.

## Esito: PRONTA

Nessun BLOCCANTE, nessun IMPORTANTE. Restano tre SEGUITI.

## Prove eseguite

| Prova | Comando | Esito |
|---|---|---|
| Dipendenze | `npm ci` (base e cima) | verde |
| Test unitari | `npx vitest run tests/unit/workflows tests/unit/server/mta-descriptor.test.ts` | 14 file, 137 test, tutti verdi |
| Tipi | `npm run typecheck` | verde |
| Lint | `npm run lint` | verde (9 info, nessun errore) |
| Test Python dell'archivio | `python3 tests/unit/workflows/check_mtar_test.py` | OK |
| Descrittori MTA | `npm run btp:validate` | verde |
| Build base | `bash scripts/ci/build-mtar.sh 1.13.0` su main 6586d8c4 (mbt di `node_modules`) | verde, 1528 file nel server |
| Build cima | lo stesso comando sulla cima | verde, 1528 file nel server |
| Build UI | `mbt build -e mta-ui-approuter.mtaext` su base e cima | verde su entrambe |
| Seconda build con file estranei e residui | vedi punto 5 | verde, pacchetto identico al primo |
| Ispezione del runbook | funzione `inspect_mtar` di `docs_page/btp-cloud-foundry-deployment.md` | PASS |
| Stage Release simulato | `upload()` con `fetch` finto, alberi da `git ls-tree` della cima e della base | vedi punto 3 |

## Giudizio sui 5 punti

### 1. Il pacchetto ha tutto quello che serve all'avvio — OK

Ho costruito davvero il `.mtar` dalla base e dalla cima e ho confrontato i file:

- l'archivio esterno è uguale: `META-INF/MANIFEST.MF`, `META-INF/mtad.yaml`, `xs-security.json`, `arc1-mcp-server/data.zip`;
- il server ha gli stessi 1528 file. Non manca nessun file e non se ne aggiunge nessuno. Il contenuto è identico byte per byte;
- in cima ci sono solo `LICENSE`, `bin/`, `dist/`, `package.json`, `package-lock.json`, `plugin.json` e `prepare.mjs`;
- `bin/start-cf.sh` resta eseguibile (modo `0755`) e legge solo `dist/index.js`;
- la UI arriva: `npm run build` copia `public/ui` in `dist/public/ui`, e `src/server/ui.ts` la cerca anche lì (`../public/ui` partendo da `dist/server`);
- `prepare.mjs` c'è: il buildpack lo lancia con `npm ci`, e non ricostruisce perché `dist/cli.js` esiste già;
- nella variante UI, i due moduli (server con 1528 file e approuter con 3 file) sono identici tra base e cima;
- `mtad.yaml` cambia solo nella riga del comando `node scripts/ci/stage-mta-server.mjs` dentro `build-parameters`.

### 2. Il deploy a mano e GitHub Actions funzionano ancora — OK

- `scripts/ci/build-mtar.sh` funziona sia sulla base sia sulla cima. `scripts/ci/check-mtar.py` dà «Verified … with 1528 server files».
- `.github/workflows/test.yml` e `release.yml` usano proprio quello script, che non è cambiato.
- Il runbook usa `npm run btp:build` (cioè `npx mbt build`), che legge lo stesso `mta.yaml`. Anche la sua funzione di ispezione dà PASS.
- Seconda build nella stessa cartella: avevo messo dei residui in `mta-server/` (`residuo.txt`, la cartella `vecchia/`, `dist/residuo-dist.js`). Lo script di stage li cancella tutti: in `mta-server` resta solo il nuovo elenco più `README.md`.
- `README.md` non entra nell'archivio, perché `mta.yaml` esclude `*.md`.

### 3. Confronto dei sorgenti nello stage Release — OK

Ho simulato `upload()` partendo da una copia `git archive` della cima, senza `.gitignore`, con il `.mtar` costruito in `cloudcitransfer/`.

- **Copia pulita:** bozza creata sul commit giusto, `aef68395d278`.
- **Con `url-log.json`, un nome inventato e una cartella estranea:** bozza creata sullo stesso commit. Il log dice «Ignorati, scritti dal job e mai stati in main: …».
- **Con `.npmrc`:** nessuna bozza, perché «1 file diversi: .npmrc». Anche `tsconfig.extra.json` ferma la bozza.

Un file estraneo ignorato non può cambiare il pacchetto, per due motivi:

- lo stage copia un elenco chiuso di file, e `checkContent` lo ricontrolla con l'elenco `ALLOWED`;
- quello che npm, tsc e mbt leggono da soli è in `BUILD_INPUT`, e un file di quel tipo ferma la bozza.

Non può nemmeno far dichiarare un commit sbagliato:

- un nome che è già in un commit, oppure che main ha avuto anche una sola volta, conta come differenza;
- solo un nome che main non ha mai avuto viene ignorato.

**Caso dichiarato dall'autrice** (un `.npmrc` scritto solo nello stage Build, prima di mbt): lo stage Release non lo vede, se riceve una copia nuova. Il danno però è limitato, per tre motivi:

- `npm ci` controlla l'impronta di ogni dipendenza scritta in `package-lock.json`, quindi un altro registro non può cambiarne il contenuto;
- `.npmrc` non entra nel pacchetto, perché resta fuori dall'elenco chiuso ed è anche in `ignore`;
- se invece lo stage Release vede la cartella della Build, il `.npmrc` ferma la bozza.

Per questo lo considero un SEGUITO.

### 4. Token — OK

- Nella simulazione il token passa solo nell'intestazione `authorization` e non compare mai nei log né negli errori.
- Gli errori di `call` riportano solo il metodo, il percorso e lo stato HTTP, oppure il codice della causa. C'è anche il test `never repeats the token or the answer of GitHub in an error`.
- L'impronta scritta in `.sap_cid/config.yaml` è `8e7260d4ffa3b96901bbc2629de4fe0ed0cded29bdd5b8433e9e2d94d93d653a`. È uguale all'impronta della cima calcolata con `sha256sum scripts/ci/nova-draft-release.mjs`.

### 5. I file estranei nella radice restano fuori dal pacchetto — OK

Prima della seconda build ho messo nella radice:

- `url-log.json`;
- `nome-inventato-xyz.txt`;
- `cartella-estranea/sub/f.txt`;
- un `.npmrc` con un `_authToken` finto per `registry.example`.

Il server ha ancora gli stessi 1528 file della prima build. Nessuno di questi nomi compare nel pacchetto.

## SEGUITI (non bloccano)

1. **`.npmrc` scritto solo nello stage Build:** lo stage Release non lo vede (vedi punto 3). Il danno è limitato da `package-lock.json` e dall'elenco chiuso. Si può citare nel piano `docs/plans/2026-12-22-nova-arc1-package-publication.md`.
2. **Ramo non ancora in main:** un ramo che aggiunge soltanto un file nuovo nella radice, che nessuna parte della build legge e che non è in `BUILD_INPUT` (per esempio `.nvmrc`), verrebbe dichiarato con il commit di main. L'archivio però sarebbe uguale a quello di main, quindi il rischio è solo di tracciabilità.
3. **Una sola fonte per l'elenco dei file:** l'elenco chiuso compare due volte, in `stage-mta-server.mjs` (`FILES` e `LAUNCHER`) e in `ALLOWED` di `nova-draft-release.mjs`. Se si aggiunge un file a uno solo dei due, la build si ferma senza danni. Conviene comunque tenere i due elenchi allineati, come chiede già la dev-guide.
