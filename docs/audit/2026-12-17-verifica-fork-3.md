# Verifica 3 del fork — 2026-12-17

Due rami di `Raistlin82/arc-1-fork`, base `main` `4556c9090f3e5593bf0dee1664ce79f49b8df321`, verificati
uno alla volta in due worktree separati.

- **Ramo del rapporto:** `verifica/fork-3-2026-12-17` (parte da `3f3acda`).
- **Modalità:** sola lettura, test unitari con risposte SAP simulate e prove locali. Nessun sistema SAP
  toccato, nessun segreto letto, nessun push su rami altrui, nessun tag spinto, nessuna PR, nessun
  commento, nessuna modifica alle impostazioni del repository. Le prove sui tag e rami con il nome del pin
  sono fatte su un repository nudo **locale** creato in una cartella temporanea.

## Esito in breve

- **A (`feat/nova-transport-imports`):** nessun BLOCCANTE, nessun IMPORTANTE. N1, N2, N3 corretti. Un
  SEGUITO nuovo (risposta completa di esattamente 10 righe trattata come tagliata: direzione prudente).
- **B (`chore/pin-client-configs`):** nessun BLOCCANTE. **Un IMPORTANTE**: la documentazione del rischio
  residuo non dice in modo chiaro che il pin si può cambiare su `main` con un push diretto senza
  revisione (e che la ruleset `protect-main` preparata non lo cambierebbe), né che il controllo CI gira
  solo sulle PR e sull'avvio manuale. Un SEGUITO: la guardia S3 riconosce una sola grafia della specifica.
- **Fusione:** `git merge-tree` pulito per A+B, A+main, B+main; gate verdi anche sull'albero fuso A+B.

---

## A — `feat/nova-transport-imports`

**Commit verificato:** `3f3acda4605ae16da2e441ef99996f4e0801780c` (codice `b6a58db`; `3f3acda` aggiunge solo
il passaggio). Intervallo nuovo: `2d4f681..3f3acda` (`36dcd2b`, `f7b52d8`, `b6a58db`, `3f3acda`).

### Punti delle verifiche precedenti

| Punto | Stato | Prova |
|---|---|---|
| W1 / N1 — guida Nova senza `incomplete`, esempio `target="QAS"` | **Corretto** (`36dcd2b`). `docs_page/nova-retrofit.md` elenca i cinque stati, dice di passare `SID.CLIENT`, spiega il `SID` nudo e chiede di trattare ogni stato sconosciuto come «non ancora». Skill allineata. | W1 verde. |
| W2 / N2 — controllo incrociato tagliato a 10 righe decideva | **Corretto** (`b6a58db`, `src/adt/transport-imports.ts:310-312`, `:499`). Taglio senza contraddizione → stato `cut`, attribuzione tolta, nota «could not be completed». ADR-0017 §4 aggiornato. | W2 verde. Mutazioni: controllo tolto, `>=`→`>`, `startsWith('cut')` tolto: ciascuna fa diventare rosso W2. Le mie prove K6 e S1 diventano rosse anche loro con il controllo tolto. |
| N3 — `AdtApiError`→`err` sopravviveva su TPALOGHDR e controllo incrociato | **Corretto** (`f7b52d8`). | Mutazione su `readCacheEnd` (`:273`): **2 test rossi**. Mutazione su `readContradictingSids` (`:315`): **2 test rossi** (`transport-imports.test.ts`, «an ARC-1 error on the … read fails the call»). |
| Prove W1, W2, K1, K2 della seconda verifica | Copiate nel ramo **identiche** (`diff` vuoto con il file del ramo di verifica 2): 4/4 verdi. | `npx vitest run tests/unit/handlers/transport-imports.verifica2.test.ts` |
| SEGUITO 3 della prima verifica (TPSTAT `TARSYSTEM` non letto) | **Aperto con motivo** in ADR-0017 §4 e FEAT-110 (come dichiarato). | Lettura del testo. |
| Variante «full» dei test | Confermata dal PO; nessun cambiamento nell'intervallo. `full-profile.test.ts` verde. | — |

### N2: niente attribuzione falsa, niente attribuzione giusta tolta su risposta completa

Prova nuova `tests/unit/handlers/transport-imports.verifica3.test.ts` (5 test, tutti verdi su `3f3acda`):

- **K3** — controllo incrociato vuoto e completo: attribuzione resta, TPSTAT decide `imported`.
- **K4** — 9 righe con `TARSYSTEM` non a forma di SID (sotto il tetto, completo): attribuzione resta.
- **K5** — risposta al tetto che contiene `PRD`: attribuzione tolta con la nota di contraddizione, mai `imported`.
- **K6** — 11 chiavi TPSTAT, due blocchi: primo pulito, secondo tagliato → attribuzione tolta, nessun `imported`.
- **S1** — esattamente 10 righe vere non a forma di SID → attribuzione tolta (vedi SEGUITO A-S1).

### Difetti nuovi

Nessun BLOCCANTE. Nessun IMPORTANTE.

#### SEGUITO A-S1 — Una risposta completa di esattamente 10 righe viene trattata come tagliata

- **Dove:** `src/adt/transport-imports.ts:301` (`maxRows: CROSS_CHECK_ROW_CAP`) e `:310`.
- **Scenario:** il codice chiede 10 righe e considera «tagliata» ogni risposta di 10 righe. Se le righe
  vere sono esattamente 10 e nessuna nomina un altro SID, l'attribuzione giusta viene tolta.
- **Perché è solo SEGUITO:** la direzione è prudente (TPSTAT non decide, mai un `imported` falso) e lo
  scenario richiede ≥10 righe TPALOG con `TARSYSTEM` non a forma di SID sulla stessa chiave tp, che
  probabilmente non esistono su un sistema vero.
- **Prova:** S1 in `transport-imports.verifica3.test.ts` documenta il comportamento (verde = comportamento
  attuale).
- **Correzione possibile:** chiedere `CROSS_CHECK_ROW_CAP + 1` righe e considerare tagliata solo una
  risposta di `CAP + 1`.

### Cosa regge (A)

- Gate su `3f3acda`, tutti con uscita 0: `npm ci`, `npm test` (488 file, **13.086** test verdi),
  `typecheck`, `lint`, `validate:policy`, `build`, `check:sizes`, `check:skill-refs`,
  `check:clean-core-skills`.
- Il taglio è valutato per blocco con `sids` cumulato: una contraddizione trovata in un blocco precedente
  toglie comunque l'attribuzione; la mutazione «taglio senza guardare `sids`» cambia solo il testo della
  nota (stesso esito), quindi non è un difetto.
- Il passaggio (`docs/plans/2026-12-17-transport-import-status-handoff.md`) dice il vero su commit, prove
  e numeri dei test.

### Non verificato (A)

- Comportamento SAP vero (vietato): formati TPALOG/TPSTAT, `LIKE`/`NOT LIKE` su 7.50/7.51, esistenza di
  righe TPALOG non a forma di SID (FEAT-110). Integrazione ed E2E: servono credenziali.

---

## B — `chore/pin-client-configs`

**Commit verificato:** `0b3da4fb297baa11a65342c0b2863b3f9bfee1cd` (codice `d93c806`; sopra solo documenti).
Intervallo nuovo: `287b683..0b3da4f`.

### Punti della prima verifica

| Punto | Stato | Prova |
|---|---|---|
| I1 — `mta-validate`: `ln -s` su `node_modules/.bin/mbt`, mbt 1.2.51 contro 1.2.56 | **Corretto** (`0206a41`). Il job non scarica più `mbt` e non fa `ln -s`; controlla che `npx --no-install mbt --version` sia la versione di `package.json`. | `pin-ci-coherence.test.ts` (identico alla prova della prima verifica) **verde**. Job simulato in locale con gli stessi comandi (`docs/audit/proofs/fork-3/mta-validate-sim.sh`): `Cloud MTA Build Tool version 1.2.56`, `npm run btp:validate` passa, **uscita 0**. Senza `@mbt-binaries/linux-x64` il wrapper esce 1 («could not find binary»): il controllo non è un no-op. |
| I1 — prova `mta-validate-ln.sh` | **Resta rossa ma è superata.** Lo script esegue `ln -s` alla lettera, passo che il workflow non ha più; non può diventare verde. La prova valida ora è la simulazione sopra. | `bash docs/audit/proofs/mta-validate-ln.sh` → «File exists», uscita 1 (atteso). |
| I2 — tag o ramo con il nome del pin | **Aperto, rischio accettato dal PO.** Il controllo CI `d93c806` lo trova e fa **fallire** il job (non solo avviso). Ruleset preparate, non attive (`gh api .../rulesets` → `[]`, `main` non protetto). | `docs/audit/proofs/fork-3/pin-ref-check-lab.sh`: nessun ref → 0; tag leggero, ramo, tag annotato con il nome del pin → **1**. `pin-ref-shadow.mjs` della prima verifica resta rosso (npm risolve ancora il nome del ref per primo: è il rischio accettato). |
| S1 — «CI verde» del commit fissato | **Corretto** (`ebb3732`): la guida dice di lanciare `Test` con `workflow_dispatch`. | Lettura. |
| S3 — guardia per nuove configurazioni client | **Corretto in parte** (`c18b9ab`). Una `.vscode/mcp.json` finta con `github:Raistlin82/arc-1-fork` non fissato (messa in stage, mai fatto commit) fa diventare rosso `fork-pin-scan.test.ts`. Altre grafie passano: SEGUITO B-S1. | Prova locale; `docs/audit/proofs/fork-3/fork-pin-scan-variants.test.ts`. |
| S6 — mbt 1.2.56 | Scelta del PO registrata. | — |
| S7 — MCP04 | **Corretto in parte**: il pin e `mbt` ora ci sono; il rischio residuo è scritto in modo incompleto (IMPORTANTE B-I1). | — |

### Su quali eventi gira il controllo I2 e cosa fa

- Passo «No branch or tag shadows the fork pin» nel job `test` (`.github/workflows/test.yml:133`).
- Il workflow `Test` gira **solo** su `pull_request` verso `main` e `workflow_dispatch`. **Non** su push a
  `main`, **non** su schedule, **non** alla creazione di un tag. Il job `test` non dipende da `gate`,
  quindi gira anche sulle PR `chore:`/`docs:`.
- Effetto: se trova un ref, **fallisce** (uscita 1, la PR diventa rossa). Non impedisce nulla: un tag
  creato tra due PR resta attivo per tutti i nuovi avvii finché non arriva la PR successiva o un avvio
  manuale. Un pin cambiato su `main` con un push diretto non è controllato da nessun job.
- Il repository è pubblico: `git ls-remote origin` nel runner funziona senza credenziali.

### Difetti nuovi

Nessun BLOCCANTE.

#### IMPORTANTE B-I1 — Il rischio residuo accettato non è scritto in modo chiaro e completo

- **Dove:** `docs/security-model.md:484` (riga MCP04) e `docs/publishing-guide.md:389-400`.
- **Cosa manca:** (a) nessuno dei due documenti dice che **chi può scrivere sul fork può cambiare il pin su
  `main` con un push diretto, senza revisione**; dicono solo «the pin is only as strong as the protection
  of `main`». (b) La guida scrive «Repository rulesets that would (hexadecimal branch and tag names
  refused, `main` protected from deletion and force push)», cioè lascia credere che le ruleset preparate
  chiuderebbero il rischio; ma `protect-main` (scelta del PO: niente PR obbligatoria) blocca solo
  cancellazione e force push, non un push normale che cambia il pin. (c) Nessuno dei due dice che il
  controllo CI gira **solo** sulle PR e sull'avvio manuale, quindi «after the fact» può voler dire «mai,
  fino alla prossima PR»; e che il controllo non vede affatto un pin cambiato su `main`.
- **Perché IMPORTANTE:** la decisione del PO chiede esplicitamente che il residuo (tag con il nome del pin
  **o** pin cambiato su `main`, senza revisione; il controllo se ne accorge solo dopo) sia scritto in modo
  chiaro e onesto. Il testo attuale non è falso, ma è incompleto proprio sulla metà «pin su `main`» e
  sulla finestra di rilevamento.
- **Prova rossa:** copiare `docs/audit/proofs/fork-3/pin-residual-risk-docs.test.ts` in
  `tests/unit/audit/` di un checkout di `0b3da4f` e lanciare
  `npx vitest run tests/unit/audit/pin-residual-risk-docs.test.ts` → 1 verde (il fatto: solo
  `pull_request` e `workflow_dispatch`), **4 rossi** (MCP04 e guida, per (a) e per (c)).
- **Correzione suggerita:** una frase in entrambi: «Anyone with write access can change the pin on `main`
  with a direct push, without review; the prepared `protect-main` ruleset would not change that (no
  required pull request, owner decision). The ref check runs only on pull requests to `main` and on
  manual dispatch: it does not check a pin changed on `main`, and a ref created between two runs stays
  unnoticed until the next one.»

#### SEGUITO B-S1 — La guardia S3 riconosce una sola grafia del fork

- **Dove:** `tests/unit/plugin/fork-pin-scan.test.ts:13-14`.
- **Scenario:** la regex cerca solo `github:Raistlin82/arc-1-fork` (maiuscole esatte). npm avvia il fork
  anche con `github:raistlin82/arc-1-fork` (GitHub non distingue maiuscole), `git+https://github.com/Raistlin82/arc-1-fork.git`,
  `Raistlin82/arc-1-fork` (abbreviazione) e un URL `…/tarball/main` (verificato con `npm-package-arg` di
  npm 10: i primi tre diventano `github:…`, il quarto è un tarball remoto). Una nuova configurazione con
  una di queste forme, non fissata, passa la guardia.
- **Perché SEGUITO:** oggi nessun file le usa; la guardia era essa stessa un SEGUITO.
- **Prova:** `docs/audit/proofs/fork-3/fork-pin-scan-variants.test.ts` (regex copiata dalla guardia) →
  4 rossi. Prova a mano: file finti `fake/c1..c6.json` in stage → la guardia segnala solo `#main`.
- **Correzione suggerita:** regex senza distinzione di maiuscole su `raistlin82/arc-1-fork` con qualunque
  prefisso (`github:`, `github.com/`, inizio stringa), accettando solo `#<12 hex>`.

### Cosa regge (B)

- Gate su `0b3da4f`, tutti con uscita 0: `npm ci`, `npm test` (**13.020** test verdi), `typecheck`, `lint`,
  `validate:policy`, `build`, `check:sizes`, `check:skill-refs`, `check:clean-core-skills`.
- `check-fork-pin-ref.mjs`: trova tag leggeri, tag annotati (anche `^{}`), rami; confronto senza maiuscole
  (più severo di npm: va bene); ignora `feature/<pin>` e `refs/pull/...` (npm non li risolve con quel nome).
  Legge il pin da `mcp.json`; gli altri due file sono tenuti uguali da `plugin-manifest.test.ts`.
- Il testo non fa credere che il rischio sui ref sia **impedito**: dice «flags … does not prevent» e
  «not active». Le ruleset non sono attive (verificato in sola lettura).
- `mbt` 1.2.56 senza `postinstall`; binario dall'opzionale `@mbt-binaries/linux-x64` con integrità nel
  lockfile.

### Non verificato (B)

- Il job su GitHub Actions vero (nessuna PR, vietata): simulato in locale.
- La creazione reale di un tag sul fork (vietata): provata solo su un repository nudo locale.
- L'effettiva disponibilità delle regole sui nomi per un repository personale (le ruleset non sono attive).

---

## Fusione

`git merge-tree --write-tree`: A+B pulito, A+`main` pulito, B+`main` pulito. Sull'albero fuso A+B (commit
locale `39ef57c`, mai spinto) i gate sono stati rilanciati.

Sull'albero fuso A+B tutti con uscita 0: `npm ci`, `npm test` (13099 test verdi), `typecheck`, `lint`,
`validate:policy`, `build`, `check:sizes`, `check:skill-refs`, `check:clean-core-skills`. Nessun rosso da
riprovare su `main`: non ce ne sono stati su nessuno dei tre alberi.

## Prove su questo ramo

- `tests/unit/handlers/transport-imports.verifica3.test.ts` — A, 5 verdi (K3–K6, S1).
- `docs/audit/proofs/fork-3/pin-residual-risk-docs.test.ts` — B-I1, da copiare in un checkout di `0b3da4f`: 4 rossi.
- `docs/audit/proofs/fork-3/fork-pin-scan-variants.test.ts` — B-S1: 4 rossi.
- `docs/audit/proofs/fork-3/mta-validate-sim.sh` — I1 chiuso: uscita 0 su `0b3da4f`.
- `docs/audit/proofs/fork-3/pin-ref-check-lab.sh <checkout>` — controllo I2 su repository nudo locale.

Le prove di B stanno sotto `docs/` perché questo ramo parte da A e non contiene i file di B; `npm test`
non le raccoglie.
