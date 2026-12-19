# Verifica avversaria 2 — Nova SPAU idee (Custom_NovaSpauModifications)

- **Commit verificato:** `983942e5563550b9c2e38786fc6d359a3047d065` (ramo `feat/nova-spau-idee`; codice finale `c57499c`).
- **Diff guardato:** `e67f7c3a43686e381a417fd64a206aa20971f341..983942e5` (3 commit). Nel codice cambia solo `src/extensions/nova-spau/modifications.ts`.
- **Verifica precedente:** ramo `verifica/nova-spau-idee-2026-12-19`, rapporto `1bf9352c`.
- **Prove di questa verifica:** `tests/unit/extensions/verifica-nova-spau-idee-2.test.ts` (17 prove, tutte verdi su `983942e5`).
- **Solo prove simulate.** Nessun sistema SAP o BTP è stato toccato. Le prove dal vivo restano in FEAT-104.

## Giudizio

**Pronto per main: sì.** Non ci sono difetti BLOCCANTI né IMPORTANTI. Restano due SEGUITI, che riguardano la documentazione.

## 1. I1 — chiuso

Le due prove I1 di `1bf9352c` sono verdi. Ho provato queste varianti, tutte verdi su `983942e5`; le prime quattro erano rosse su `e67f7c3`:

- più versioni del cliente senza numero tra due versioni SAP → R1;
- una versione del cliente senza numero come ultima → R6;
- numeri misti → R1;
- una versione del cliente senza numero prima dell'unica versione SAP → R1;
- una data non leggibile, in qualunque ordine → mai reset;
- nello strumento, più versioni senza numero → R1.

**Perché regge:** per una modifica, con una base SAP e l'attivo uguale a SAP, ogni versione del cliente cade in uno dei due casi:

- è prima della base SAP più nuova, e allora la segue una versione SAP: R1;
- è dopo la base, e allora vale R6.

Le versioni senza numero contano anche loro. Non c'è quindi una strada verso R2, qualunque sia l'ordinamento. Solo `00000` e `99999` sono esclusi: `99999` del cliente va comunque in R6. Un `00000` del cliente resta R2, ed è giusto: è lo stato attivo, per esempio dopo un ripristino in SPAU, non una versione.

## 2. I3 — chiuso, anche nelle parti di classe

Queste varianti sono verdi su `983942e5` e rosse su `e67f7c3`:

- modifica con una versione numerata del cliente dopo l'ultima SAP → R6;
- bozza del cliente `99999`, per modifica e per nota → R6;
- classe con CCIMP in R6 e METH uguale a SAP → l'oggetto va in `review`/R6, non in reset;
- classe con METH (`main`) e una versione del cliente senza numero dopo SAP, più CCIMP uguale a SAP → `review`;
- classe con sola nota e CCIMP con una versione del cliente dopo SAP → R6.

L'ordine di prudenza (`conflict` > `review` > … > `reset_candidate`) fa vincere R6 su R2 a livello di oggetto.

## 3. I2 — decisione del PO, non è un difetto

Una nota sola, con una versione del cliente tra due versioni SAP e l'attivo uguale a SAP, dà `reset_candidate`/R2. È documentato in tre posti:

- l'handoff, nella tabella del secondo giro;
- `docs_page/nova-spau.md`, nella riga R2;
- l'emendamento ADR-0013.

La prova I2 del primo giro e la mia dicono «decisione PO».

## 4. Confine tra R2 e R6 (scelte prudenti)

Il confine è la posizione rispetto alla versione SAP più nuova:

- una versione del cliente **dopo** quella versione SAP → R6, per note e modifiche;
- una bozza del cliente `99999` → R6;
- una versione del cliente **prima** di quella versione SAP, in una nota sola → R2 (decisione PO).

Il confine è coerente con I2 e lo verificano le prove.

## 5. Regressioni

- **R1 resta il primo:** una modifica e una nota sullo stesso oggetto danno conflitto anche con una versione del cliente dopo SAP.
- **Sicurezza invariata:** il diff non tocca `src/server`, `src/adt` o `modifications-tool.ts`. Nessuno usa `ctx.run`, `ctx.http` o scritture. Il core non importa `src/extensions`. Le prove di sicurezza del primo giro sono verdi: interruttori dei dati, `SAP_DENY_ACTIONS`, `dataTables`.
- **S1 e S2** sono registrati in FEAT-104 e nella tabella dei controlli dal vivo.

## Difetti

**BLOCCANTI:** nessuno. **IMPORTANTI:** nessuno.

**SEGUITI:**

- **S3 — documentazione troppo stretta per I2.** L'ADR e la guida dicono che la decisione vale «only to a customer version **between** two SAP versions». Anche una versione del cliente **prima** dell'unica versione SAP dà però R2: è la nota obsoleta classica, coerente con SPAU. Conviene scrivere «prima della versione SAP più nuova». Prova: `nota sola, cliente PRIMA della sola SAP (nota obsoleta classica) → R2`.
- **S4 — frase di S1 in FEAT-104 imprecisa.** La roadmap dice che i casi provati con date illeggibili «err toward conflict, not reset». Per le modifiche è vero, per le note no. Una versione del cliente dopo SAP con una data non leggibile può essere ordinata prima e dare R2 invece di R6. Non è un difetto del funzionamento normale, perché ADT dà date ISO. Va solo corretta la frase. Prova: `[SEGUITO S1] nota sola, cliente DOPO SAP ma con data non leggibile → R2 invece di R6`.

## Controlli su `983942e5` più il file di prova

| Controllo | Esito |
|---|---|
| `npm ci` | 0 |
| `npm test` | 501 file, 13282 prove, verdi |
| `typecheck` | 0 |
| `lint` | 0 |
| `check:sizes` | 0 |
| `validate:policy` | 0 |
| `check:skill-refs` | 0 |
| `check:clean-core-skills` | 0 |

## Cosa non è verificato

- Nulla dal vivo su SAP (FEAT-104): l'autore `SAP` nelle liste ADT, i numeri `00000`/`99999`, i campi `SMODILOG` e i metodi nella lista `main`.
- Il comportamento reale di SPAU sul caso I2: è una decisione del PO, non verificata su un sistema.
