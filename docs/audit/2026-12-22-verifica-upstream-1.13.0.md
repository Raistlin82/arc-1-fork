# Verifica fusione upstream v1.13.0 — ramo merge/upstream-1.13.0 (2026-12-22)

**Esito: PRONTO** (con le 8 righe di Nova da aggiornare insieme al commit fissato, vedi sotto)

- Ramo verificato: `merge/upstream-1.13.0` @ `1f1e6f81b759093572fb2700a999ce0e69b6661a` (da `main` 7ce657a2).
  Fusioni: `cdee0b8` (tag v1.13.0 = 310b8bf) e `c8bf535` (fix/pin-scan-mirror, con 9dce85e).
- Solo mock, nessun sistema SAP.

## Difetti

**BLOCCANTE:** nessuno. **IMPORTANTE:** nessuno.

**SEGUITO**

1. `tests/unit/server/config.test.ts` «rejects an unparsable proxy value only where a direct SAP_URL would use it»
   (test nuovo dell'originale) è rosso in questo container quando gira l'intero file: dipende dalle variabili proxy
   dell'ambiente (`no_proxy`/`GLOBAL_AGENT_*`…). Verde da solo e verde con `env -u HTTPS_PROXY -u https_proxy -u
   HTTP_PROXY -u http_proxy npx vitest run tests/unit/server/config.test.ts`. Non è un difetto del prodotto; il test
   potrebbe isolare meglio l'ambiente.
2. `SAPDiagnose apply_quickfix` resta nell'elenco delle azioni anche con `SAP_ALLOW_WRITES=false` (rifiutata al
   momento della chiamata). Uguale su main 7ce657a2: preesistente.

## Cosa ho provato

1. **Conflitti** (transport.ts, tool-registry.ts, tools.ts, schemas.ts, diagnose*.ts, server.ts, deny-actions.ts,
   effective-policy-log.ts): confronto `310b8bf..cdee0b8` e `7ce657a2..1f1e6f81`. Presenti: `released_list`,
   `import_status`, `CHANGED_AT`, `atc_results`/`atc_remote`, varianti di negazione di ADR-0014/0017,
   `allowTransportHistoryRead` nel log della policy, `pp-destination.ts`, estensioni nova-* (4), ADR-0012..0017,
   GHSA-r7hv (`encodeAdtIdSegment` e guardie di percorso: stesso numero di usi di main). Nessun file di main cancellato.
   Interruttori di base spenti: `allowWrites`, `allowDataPreview`, `allowFreeSQL`, `allowTransportWrites`,
   `allowTransportHistoryRead`, `allowGitWrites`, `allowPlugin*` = false; nuovo `ARC1_USER_PACKAGE_AUTHORIZATION` =
   `standard` (nessun restringimento in più, nessun allargamento).
2. **Permessi**: scansione di ACTION_POLICY: nessuna riga con opType di scrittura (C/U/D/A/W/X) sotto scope
   read/data/sql. Nuove righe: `SAPWrite.generate` write/Create; `SAPTransport.add_attribute`/`modify_attribute`
   transports/Transport + featureGate transport; `SAPDiagnose.atc_exemption_proposal` read/Read (solo GET, nessun
   invio di esenzione); `SAPRead.SOBJ` read, ma il gestore chiede anteprima dati o SQL libero e lo scope
   data/sql per utente (`tests/unit/handlers/bor-data-gate.test.ts`). Esposizione: con le impostazioni di base niente
   `SAPWrite`/`generate`/attributi CTS; `generate` solo con `allowWrites`; attributi CTS solo con
   `allowTransportWrites`; con scope read o read+data spariscono tutti. ECC: l'istanza sorgente resta senza
   `SAP_ALLOW_WRITES` (default false invariato).
3. **SAP_BLOCKED_DATA_SOURCES**: nuovo caso «UP-3» in `tests/unit/adt/data-source-policy-client.test.ts`: viste CDS
   `ZV_SCMON_USAGE`/`ZV_SUSG_USAGE` sopra SCMON/SUSG, via SAPQuery, TABLE_QUERY e TABLE_CONTENTS → `DATA_SOURCE_BLOCKED`
   senza alcun POST di dati; controllo: stessa vista permessa se la tabella non è bloccata. Verde (8/8). Anche
   `ctx.data.tableQuery` dei plugin e `released_list`/`import_status` passano da `runTableQuery` (stessa guardia).
4. **Seguiti S1-S3 della verifica GHSA-r7hv**: tutti **chiusi** da 9dce85e (con test).
   S1 `objectUri` tagliato prima del controllo; S2 `ctx.http` scritture rifiutano segmenti `.`/`..` nascosti
   dietro `%2F`/`%5C` anche a doppia codifica (decodifica ripetuta; non decodificabile = rifiutato);
   S3 `ctx.client.getObjectMetadata`/`getSourceAtObjectUrl` accettano solo percorsi ADT canonici.
5. **Nova** (`nova-app-builder-skill` main e84a7d24, sola lettura, prove in copia locale): con la fixture rigenerata
   da `test/fixtures/extract-arc1-fork-policy.mjs` su questo ramo, le prove arc1-* danno 37 verdi, 2 rosse
   (`arc1-actions.test.js`: commit della fixture e righe mancanti); 39/39 verdi con la fixture attuale (e00c9e23).
   Righe che Nova deve aggiungere a `runtime/src/arc1-actions.json` (e la fixture al nuovo commit):
   `SAPRead.SOBJ` read · `SAPWrite.generate` write · `SAPDiagnose.atc_exemption_proposal` read ·
   `SAPTransport.released_list` read · `SAPTransport.released_list_tables` data · `SAPTransport.import_status` data ·
   `SAPTransport.add_attribute` transports · `SAPTransport.modify_attribute` transports.
   (Le tre `released_list*`/`import_status` mancavano già rispetto a main 7ce657a2.)
6. **Pubblicazione**: `release.yml` (release-please solo su `arc-mcp/arc-1`; tutti i job di pubblicazione ne
   dipendono, senza `always()`), `docker.yml` e `pages.yml` (job di build solo su `arc-mcp/arc-1`, merge/deploy ne
   dipendono). `executables.yml` allega solo con `tag` (assente su dispatch). `main.yml` uguale a main salvo un
   commento e il nome di un passo.
7. **Controlli progetto** (dopo `npm ci`): `typecheck`, `lint`, `build`, `validate:policy`, `check:sizes` verdi sul
   ramo e su main. `npm test`: ramo 15454 verdi, 1 rosso (seguito 1, nuovo, ambiente); main 13361 verdi, 2 rossi:
   `fork-pin-scan` (noto, ora verde sul ramo) e `cli/runtime.test.ts` (tempo, verde da solo).
8. **Senza 1f1e6f81** (`git revert --no-commit` locale): `typecheck`, `lint`, `build`, `validate:policy`,
   `check:sizes` verdi; `npm test` 15453 verdi, solo lo stesso rosso d'ambiente del seguito 1.
