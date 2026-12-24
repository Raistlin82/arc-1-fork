# ADR-0018: Unattended keys that share one instance with people

Status: proposed (fork)

## Context

A product that reads in batches and writes approved changes used an instance of its own, because `SAP_DENY_ACTIONS` applies to a
whole instance. One instance per SAP system, shared with the people and their agents, needs less memory, but each caller must be
held to its own purpose.

Mixed mode is already supported: with `SAP_PP_STRICT=false` a JWT acts as its person and never falls back to the shared user,
an API key acts as the technical user. Scopes already stop a read-only token from writing while `SAP_ALLOW_WRITES` is on.
What was missing is a denial for one key alone: a profile could carry `denyActions`, and `deriveUserSafetyFromProfile` joined
them to the server's, but dispatch read only the server's list.

## Decision

1. Dispatch denies an action when the server list **or** the list of the calling client denies it. A profile can only add denials.
2. Two fixed profiles: `unattended-reader` (read, data; no free SQL, no OData performance probe, no authorization trace) and
   `unattended-writer` (read, write, transports; no git, no data; never releases or reassigns a change request, never writes
   launchpad content, deletes a package, or changes formatter settings and traces, which belong to the whole system). Both stay inside the server ceiling, `SAP_ALLOWED_PACKAGES` included.
3. No free syntax for per-key limits.

## Consequences

- An operator can give people and agents a read-only role on an instance where only the writer key writes.
- The writer writes only in `SAP_ALLOWED_PACKAGES`. Empty keeps the `$TMP` default, so customer packages are refused until the operator lists them; only `*` opens every package.
- Plugin tools (`Custom_*`) that write stay available to the writer: enable only the plugins the product needs.
- Whoever can read the environment of the app reads the keys: access to its space is access to the writer.
- `developer-packages` is unchanged, and so is every existing key.
