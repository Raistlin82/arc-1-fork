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
| 307, 308 senza `noReplay` | più di 1 | 1, `SECOND_SEND_BLOCKED` | 1 |
| 307, 308 con `noReplay` | 1 | 1 | 1 |
| Connessione chiusa prima o durante la risposta | 1 | 1 | 1 |
| Connessione chiusa dopo la risposta, poi un'altra scrittura | 1 e 1 | 1 e 1 | 1 e 1 |
| 401, 403, 407, 408, 429, 500, 503 con `noReplay` | 1 | 1 | 1 |
| 408, 500 senza opzioni | 1 | 1 | 1 |
| 401, 403 (CSRF), 406, 415 senza `noReplay` | 2, voluti | 2, voluti | 2, voluti |
| 429, 503 senza `noReplay` né `retryTransientErrors: false` | 2, voluti | 2, voluti | 2, voluti |
| 403 e poi 421 | 3 | 2 | non provato |
| POST con 302 | 1, poi GET | 1, poi GET | 1, dal codice |
| Lettura GET con 421 | 2 | 2 | 1, dal codice |

- L'errore è un `AdtNetworkError`. Una creazione risulta con esito non confermato; per le altre scritture il testo dice
  che l'esito non è noto e di rileggere prima di ripetere, non più che SAP non si raggiunge.
- Vale anche per i POST che leggono soltanto: con 421 falliscono invece di ripartire da soli.
- **Aperto:** un rinvio (302, 307) di una scrittura via Connectivity, o diretto con `noReplay`, torna a chi chiama come
  risposta 302 o 307 e non come errore: la scrittura può sembrare riuscita. Era già così; non è stato cambiato.
- HTTP/2: undici può riaprire uno stream che il server ha rifiutato o non ha mai ricevuto (RFC 9113, 8.7). Non è una
  seconda esecuzione; non è stato provato qui.

## Controprova

Tolta una correzione alla volta, le prove dei tre file toccati diventano rosse: invio singolo diretto 10, 421 via
Connectivity 8, testo sull'esito 4, GET dopo il 302 una, attributo `abapLanguageVersion` 6. Rimesse, 111 su 111 verdi.

## Da provare dal vivo

Un oggetto ABAP Cloud e uno standard per ogni tipo; un 421 vero di Web Dispatcher o Cloud Connector.
