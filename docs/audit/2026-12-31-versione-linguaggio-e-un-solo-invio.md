# Versione del linguaggio ABAP e un solo invio delle scritture

31 dicembre 2026. Provato con documenti registrati e con un server HTTP locale; nessun sistema SAP usato.

## 1. `SAPRead type=CHANGED_AT` restituisce `abapLanguageVersion`

| Caso | Risultato |
|---|---|
| SAP manda l'attributo sulla radice | il valore così com'è |
| SAP non lo manda | campo assente, mai «standard» |
| Valore vuoto | stringa vuota: non dice né standard né Cloud |
| Valore sconosciuto | passa invariato |
| Altro prefisso per lo stesso namespace | letto lo stesso |
| Attributo solo su una parte della classe | non vale per la classe: campo assente |
| Confronto con la lettura dei metadati della classe | stesso valore, anche vuoto o assente |

Valori: `standard`, `keyUser`, `cloudDevelopment` (schemi AFF in `src/aff/schemas/`: CLAS, INTF, PROG, DDLS, BDEF, SRVD).

Tipi, secondo i documenti ADT registrati in `tests/fixtures`:

| Tipo | 7.50 | 7.58 | 8.16 |
|---|---|---|---|
| CLAS, FUGR, DTEL | assente | `standard` | `standard` |
| DOMA | nessun documento | `standard` | `standard` |
| PROG | assente | nessun documento | nessun documento |

- TABL: una tabella registrata lo porta (`standard`), le strutture registrate no (`extensions/ddic.json`).
- INCL: l'unico documento registrato (un include SAP del 2011) non lo porta.
- INTF, DDLS, DCLS, DDLX, BDEF, SRVD: nessun documento registrato.
- `cloudDevelopment` è registrato solo su un oggetto DESD, non su questi tipi.

## 2. Una scrittura parte una volta sola

Il `fetch` di undici rispedisce da solo la richiesta con 421 e segue i rinvii 307/308 con lo stesso metodo, sotto
`noReplay`. Ora ogni POST, PUT e DELETE ha un solo invio per ogni tentativo voluto da ARC-1. «Prima» e «ora» contano
le scritture ricevute dal server.

| Caso | Diretto, prima | Diretto, ora | Connectivity |
|---|---|---|---|
| 421 | 2 | 1, `SECOND_SEND_BLOCKED` | 1, stesso errore (prima: stato 421) |
| 307, 308 senza `noReplay` | più di 1 | 1, `WRITE_REDIRECTED` | 1, stesso errore |
| 307, 308 con `noReplay` | 1 | 1, `WRITE_REDIRECTED` | 1, stesso errore |
| Connessione chiusa prima o durante la risposta | 1 | 1 | 1 |
| Connessione chiusa dopo la risposta, poi un'altra scrittura | 1 e 1 | 1 e 1 | 1 e 1 |
| 401, 403, 407, 408, 429, 500, 503 con `noReplay` | 1 | 1 | 1 |
| 408, 500 senza opzioni | 1 | 1 | 1 |
| 401, 403 (CSRF), 406, 415 senza `noReplay` | 2, voluti | 2, voluti | 2, voluti |
| 429, 503 senza `noReplay` né `retryTransientErrors: false` | 2, voluti | 2, voluti | 2, voluti |
| 403 e poi 421 | 3 | 2 | non provato |
| POST con 301, 302, 303 | 1, poi GET | 1, `WRITE_REDIRECTED` | 1, stesso errore |
| Lettura GET con 421 | 2 | 2 | 1 |

- L'errore è un `AdtNetworkError`. Una creazione risulta con esito non confermato; per le altre scritture il testo dice
  che l'esito non è noto e di rileggere prima di ripetere, non più che SAP non si raggiunge.
- Vale anche per i POST che leggono soltanto: con 421 falliscono invece di ripartire da soli.
- HTTP/2: undici può riaprire uno stream che il server ha rifiutato o non ha mai ricevuto (RFC 9113, 8.7). Non è una
  seconda esecuzione; non è stato provato qui.

## 3. Un rinvio non è mai una riuscita

Prima, via Connectivity e diretto con `noReplay`, un rinvio tornava a chi chiama come risposta 302 o 307; diretto senza
`noReplay` tornava la pagina di arrivo, anche con 200. Ora è un errore con esito non noto. Il testo dice lo stato e
«possibly to its logon page», mai l'indirizzo.

| Caso | Risultato, sulle due vie |
|---|---|
| 301, 302, 303, 307, 308 su POST, PUT, DELETE | `WRITE_REDIRECTED`, un invio, nessun GET verso l'indirizzo |
| 304 su una scrittura | `WRITE_NOT_CONFIRMED`; i salvataggi server-driven lo dicono da soli, con lo stato del lock |
| 421 e 302 attraverso un proxy `HTTP_PROXY` | stessi errori, un invio |
| 201 con `Location` (esecuzioni ATC e ABAP Unit) | resta valido |
| Lettura limitata via POST (`attemptBudget`) | resta l'errore con stato 3xx |
| `SAP_COOKIE_FILE` cambiato dopo il rinvio | la chiamata successiva usa i cookie nuovi; la scrittura non si ripete |
| Utente e password, sessione finita | la scrittura successiva apre una sessione nuova con un token CSRF nuovo |
| PUT rinviato con un lock preso | il rilascio parte nella stessa sessione; poi l'accesso si rinnova |
| Sessione finita con un lock preso | fallisce anche il rilascio; la chiamata successiva rifà l'accesso |
| 200 con la pagina di accesso, fuori da ADT | errore 401 (prima `flp_delete_catalog` diceva «Deleted») |

Per ogni tipo di scrittura, `write-redirect-table.test.ts` ferma una alla volta ogni scrittura con 302, 307 e 200 con la
pagina di accesso, sulle due vie: 36 righe. Nessuna dice «fatto». Unica eccezione voluta: il rilascio del lock
dopo una DELETE già confermata da SAP (`SAPWrite delete`, `delete_package`).

## 4. Regressioni trovate dalla rilettura indipendente

- Il 421 e il rinvio sono di nuovo nell'audit `http_request`, con stato e percorso.
- In multi-target una lettura via POST non dice più che SAP non si raggiunge, e non invita a ripetere.
- `batch_create` dice il codice nella voce fallita, anche con gli errori ridotti.
- La risposta si rifiuta dopo aver salvato i cookie: la sessione SAP aperta da quella risposta si chiude.
- Un invio bloccato non conta più nel limite di `attemptBudget`.

## 5. Una lettura che riceve un rinvio o una pagina non è una risposta

Con la sessione finita a metà, una lettura poteva dire «zero righe», «nessun uso», «non esiste», «nessun errore» o dare
HTML come sorgente. Ora è un errore, sulle due vie, e la chiamata successiva rifà l'accesso.

| Risposta | Risultato |
|---|---|
| Ogni 3xx tranne 304 | errore (via diretta: il GET segue il rinvio, e la pagina di arrivo è un errore) |
| Pagina di accesso, con qualunque tipo o senza | errore 401 |
| Altra pagina HTML, anche se comincia con un commento | errore |
| Corpo vuoto su data preview e where-used | errore |
| File UI5 `.htm`/`.html`, dettaglio Gateway, sorgente XSLT | leggibili; la pagina di errore del dispatcher no |
| Pagina senza modulo noto al posto di un altro file UI5, di una cartella o di un dump | errore |
| Sorgente ABAP o XSLT che cita un modulo di accesso, con tipo non HTML o senza cominciare con HTML | leggibile |
| `SAP_COOKIE_STRING` e una pagina UI5 con un modulo | i cookie restano: non si possono rileggere |
| JSON dove si è chiesto altro, frammento HTML senza tipo, XML al posto di un sorgente ABAP o CDS | errore |
| Tabelle, where-used, oggetti inattivi con un altro documento | errore |
| HEAD rinviato via Connectivity | errore |
| Testo semplice di un proxy al posto di un sorgente | **non riconoscibile**: resta letto come sorgente |
| 304 | il sorgente in cache, come prima |

Prove: 31 letture per 5 forme sulle due vie in `http-non-adt-answer.test.ts`. Sei attese esistenti sono
cambiate, tutte con una pagina al posto della risposta: ENHO su 7.58 e su 7.50, gruppo di tipi, metadati e sorgente PCFN
(resta un errore, con un altro testo) e le estensioni BDEF (resta «incomplete», ma la ricerca si ferma alla prima pagina).

Dove SAP manda sempre un documento XML, un corpo vuoto o un'altra radice è un errore: syntax, unittest, tadir_lookup e
ricerca, atc_results, atc_variants, transport check, livelli e destinazioni di trasporto, API_STATE, DOMA, DTEL, FUGR,
MSAG, SRVB, TRAN, metadati di classe, CHANGED_AT, COMPONENTS, SYSTEM, elenco UI5, dump, errori Gateway, tracce. Il documento
vuoto di SAP (`<objectReferences/>`, `<resultList/>`…) resta una risposta valida.

- **Sorgente vuoto con 200:** SAP può averlo davvero (parti di classe vuote, versione attiva non ancora scritta). Non è un
  errore: la risposta lo segnala.
- **`expand_includes`:** un include con una pagina, un rinvio o vuoto è nominato in fondo.
- **`probe`:** una risposta vuota non vale «disponibile», né per una funzione né per un'autorizzazione.
- **Cache:** una pagina non sostituisce il sorgente buono, neanche nei 120 secondi dopo un'attivazione o alla loro fine.
- **Non cambiati**, perché SAP risponde davvero con un corpo vuoto o non c'è prova: oggetti inattivi, trasporti di un
  oggetto, albero dei pacchetti, completamento, testi.

Controprova di questa parte: senza il controllo dei 3xx 43 rosse, delle pagine 50, della pagina di accesso 8, del corpo
vuoto 4, dei veri file HTML 2, della pagina del dispatcher 2, del rinnovo dell'accesso 11, dell'arresto delle estensioni una. Senza il documento obbligatorio 44, senza il segnale
del sorgente vuoto 8, dell'include vuoto 2, della risposta vuota nella probe 2. Senza il controllo del 304 6.
Dopo la seconda rilettura: HTML ammesso in ogni file UI5 e nei dump 8, modulo cercato ovunque 4, cookie di
`SAP_COOKIE_STRING` 2, JSON 12, frammento 14, XML al posto di un sorgente 2, HEAD una, radice delle tabelle 10, tipo
mancante via Connectivity 6.

## Controprova

Tolta una correzione alla volta, le prove diventano rosse: rifiuto della risposta 77, rinvii seguiti da `fetch` 28,
secondo invio di undici 11, accesso non rinnovato 6, rinnovo dentro il lock 2, rinnovo dopo il lock 4, 200 con la pagina
di accesso una, audit una, testo in multi-target una, codice in `batch_create` 2. Rimesse, tutte verdi.

## Da provare dal vivo

Un oggetto ABAP Cloud e uno standard per ogni tipo; un 421 e un rinvio veri di Web Dispatcher o Cloud Connector; una
sessione scaduta durante una scrittura.
