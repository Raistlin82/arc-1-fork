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

- **Commit da verificare:** `bfada6f`. Il commit successivo aggiunge solo questo documento.
- Prima verifica: nessun rapporto precedente su questo ramo.

### Prove (rosse prima, verdi dopo)

| Prova | Prima (file di `main` 4556c90) | Dopo (`bfada6f`) |
|---|---|---|
| `tests/unit/plugin/plugin-manifest.test.ts` «pins the fork to one commit…» | rossa | verde |
| `tests/unit/server/mbt-pin.test.ts` «declares mbt…», «has the same version in the lockfile» | rosse | verdi |

Comando: `npx vitest run tests/unit/plugin/plugin-manifest.test.ts tests/unit/server/mbt-pin.test.ts`.
`npx mbt --version` dopo `npm ci` → `Cloud MTA Build Tool version 1.2.56`.

### Punti aperti, e perché

- **Il commit fissato va aggiornato a mano** a ogni giro su `main` (procedura nella guida). Un
  aggiornamento automatico non c'è: ogni aggiornamento resta una modifica rivista.
- **Il test non controlla che il commit sia su `main`**: in CI la storia è parziale. La guida chiede
  il controllo `git merge-base --is-ancestor` prima dell'aggiornamento.
- **Avvio del client da git:** `npx` da git installa anche le devDependencies per eseguire `prepare`,
  quindi ora anche `mbt` (pacchetto fissato, binario dal registro npm). Non provato con un avvio vero
  del plugin da marketplace in questo ambiente.
- Integrazione ed E2E non lanciati: servono credenziali SAP e non riguardano questa modifica.

## Gate su `bfada6f`

Tutti con uscita 0: `npm ci`, `npm run typecheck`, `npm run lint`, `npm run validate:policy`,
`npm run build`, `npm run check:sizes`, `npm run check:skill-refs`, `npm run check:clean-core-skills`,
`npm test` (485 file, 13.011 test verdi).

## Roadmap

Controllata (`docs_page/roadmap.md`): nessuna voce riguarda queste configurazioni. Nessun impatto.
