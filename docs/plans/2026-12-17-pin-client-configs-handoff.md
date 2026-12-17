# Passaggio — ramo `chore/pin-client-configs` (configurazioni client fissate a un commit, `mbt` fissato)

Stato al 2026-12-17. Base: `main` `4556c90`. Nessun sistema SAP toccato.

## Perché

`mcp.json`, `.cursor-plugin/mcp.json` e `.claude-plugin/plugin.json` avviavano
`npx -y github:Raistlin82/arc-1-fork` senza commit: ogni avvio di un client scaricava ed eseguiva
l'ultima versione del ramo principale. Nova installa il plugin `arc-1-fork` dal marketplace, quindi
anche il suo `plugin.json` avviava la versione mobile. Gli script `btp:*` lanciavano `npx mbt`, che
scaricava l'ultima versione di mbt a ogni build.

## Cosa fa il ramo

- Le tre configurazioni avviano `github:Raistlin82/arc-1-fork#4556c9090f3e` (stesso commit di `main`
  in tutte e tre, 12 caratteri: la forma che accetta `npx` di npm 10).
- `mbt` è una devDependency esatta (`1.2.56`) nel lockfile; i binari arrivano come dipendenze
  opzionali dal registro npm (nessun download in `postinstall`).
- `docs/publishing-guide.md` («Fork: the pinned commit») spiega come aggiornare il commit fissato a
  ogni giro su `main`: un file non può contenere il proprio commit, quindi si fissa sempre un commit
  precedente già su `main`. `README.md` rimanda lì.
- Portato da `b93b460` (ramo `claude/nifty-bardeen-grmxm8`, mai entrato in `main`): cherry-pick senza
  conflitti; il commit fissato è passato da `2c31a4ea911c` a `4556c9090f3e`; messaggio del commit senza
  identificativo di modello.

## Pronto per la verifica avversariale

- **Commit da verificare:** `ebb3732`. Il commit successivo aggiunge solo l'aggiornamento di questo
  documento.
- **Prima verifica:** `docs/audit/2026-12-17-verifica-pin-client-configs.md` sul ramo
  `verifica/pin-client-configs-2026-12-17`, verificato a `287b683`: 2 IMPORTANTI, 7 SEGUITI.

### Punti della verifica corretti

| Punto | Commit | Test (rosso prima, verde dopo) |
|---|---|---|
| I1 — job CI `mta-validate`: `ln -s` su `node_modules/.bin/mbt` già creato, e mbt 1.2.51 contro 1.2.56 | `0206a41` | `tests/unit/audit/pin-ci-coherence.test.ts` (prova della verifica, copiata) e `tests/unit/server/mbt-pin.test.ts` «the mta-validate CI job uses the pinned mbt»: 4 rossi sul job vecchio. Il job ora controlla solo che `npx --no-install mbt --version` sia la versione di `package.json`; rifatto in locale in una copia pulita: `npm ci --ignore-scripts`, il passo e `npm run btp:validate` escono 0. |
| S1 — «CI verde» del commit fissato non verificabile | `ebb3732` | solo documentazione: la procedura lancia `Test` (workflow_dispatch) sul commit da fissare |
| S3 — una nuova configurazione senza pin non verrebbe fermata | `c18b9ab` | `tests/unit/plugin/fork-pin-scan.test.ts`: rosso con un file di prova tracciato che contiene la specifica senza pin, verde senza |
| S7 — `docs/security-model.md` MCP04 non cita pin e mbt | `ebb3732` | solo documentazione |

### Punti aperti, e perché

- **I2 — un tag o ramo chiamato come il pin lo scavalca.** Il rischio è scritto in
  `docs/publishing-guide.md` e in `docs/security-model.md` (MCP04), con il controllo manuale
  `git ls-remote` nella procedura. Come impedirlo (ruleset, controllo CI) è una decisione del PO, ancora
  in attesa. Un controllo CI che fallisce se `git ls-remote` mostra un ref con il nome del pin è
  pronto ma **non spinto**, finché la coordinatrice non conferma.
- **S2 (proteggere `main`) e S6 (età di mbt 1.2.56):** li porta la coordinatrice al PO; non toccati.
- **S4 — il pin resta un giro indietro** per costruzione; l'aggiornamento è manuale (procedura nella guida).
- **S5 — aggiornamento delle installazioni esistenti** e avvio dal marketplace dentro un client vero: non
  provati in questo ambiente.
- **Il test non controlla che il commit sia su `main`** (storia parziale in CI): controllo manuale nella
  procedura.
- Integrazione ed E2E non lanciati: servono credenziali SAP e non riguardano questa modifica.

## Gate su `ebb3732`

Tutti con uscita 0: `npm run typecheck`, `npm run lint`, `npm run validate:policy`, `npm run build`,
`npm run check:sizes`, `npm run check:skill-refs`, `npm run check:clean-core-skills`, `npm test`
(487 file, 13.017 test verdi).

## Roadmap

Controllata (`docs_page/roadmap.md`): nessuna voce riguarda queste configurazioni. Nessun impatto.
