# Adversarial Review — Upstream 1.5.5 Compatibility Spec

Date: 2026-09-12
Reviewer: Deebot

## Review verdict

Proceed only with a selective port. A direct replacement with the published
`1.5.5` package is rejected because its runtime path changes memory ownership
and would conflict with the current builtin-memory architecture.

## Attack 1 — Memory ownership regression

**Threat:** Published 1.5.5 registers `createHonchoMemoryRuntime` and its
generic memory passthrough resolves through Honcho's runtime. Installing that
package directly could make `memory_search` query Honcho/session memory rather
than OpenClaw's configured builtin memory.

**Required defense:** Preserve the fork's `memory-core` host-runtime loaders,
`corpus` handling, and `delegatedTo: "memory-core"` behavior. Add a test that
stubs the host runtime and proves `memory_search`/`memory_get` never call
Honcho search APIs.

## Attack 2 — Partial-batch duplication or loss

**Threat:** A 100-message limit is necessary, but a failure after one or more
successful chunks can either resend earlier chunks or advance the watermark
past messages that were never accepted.

**Required defense:** Preserve the raw-index watermark per successful chunk;
test failure on chunk N, retry, and assert chunks 1..N-1 are not duplicated and
the failed chunk is retried.

## Attack 3 — Metadata destruction

**Threat:** Opening an existing Honcho session with metadata can replace
persisted metadata, including `lastSavedIndex`, causing replay or loss.

**Required defense:** Open existing sessions without replacement metadata;
read metadata first, merge only intentional updates, and test that an existing
watermark survives session acquisition.

## Attack 4 — OpenClaw 2026.9.2 plugin API drift

**Threat:** The upstream package moves from the older runtime registration
shape to `api.registerMemoryCapability`. Keeping the old registration may pass
unit tests but fail at gateway load; copying the new registration blindly may
restore the unwanted Honcho memory slot.

**Required defense:** Build against OpenClaw 2026.9.2's public SDK, test plugin
load/contract registration, and separate capability registration from generic
memory-tool delegation. Capture the exact startup log and tool inventory.

## Attack 5 — Session identity collisions

**Threat:** Shortening OpenClaw routing keys to satisfy Honcho's 100-character
limit can merge unrelated sessions.

**Required defense:** Keep the structured prefix plus a cryptographic digest;
test long cron, subagent, channel, and same-prefix/different-key cases.

## Attack 6 — Self-hosted service compatibility

**Threat:** Published 1.5.5 changes provider/runtime assumptions and may work
against Honcho cloud but fail against the local service at `127.0.0.1:8765`.

**Required defense:** Keep the self-hosted base URL/config shape, run local
health and capture/search probes only after the plugin is explicitly enabled,
and retain the disable-and-restart rollback path.

## Attack 7 — Unwanted live mutation during validation

**Threat:** Build or plugin-update tooling could overwrite the managed
extension or enable the plugin while tests are running.

**Required defense:** Work in the fork repository first; do not run
`openclaw plugins update`, install, or `openclaw config set ...enabled true`
until source/tests pass and John approves supervised runtime validation.

## Required implementation gate

Implementation is acceptable only if all seven attacks have a corresponding
test or explicit runtime validation result, the builtin-memory delegation test
passes, and the live plugin remains disabled until the separate enablement
gate.

## Post-implementation disposition

- Attacks 1–4: covered by the preserved memory-core passthrough, capability
  adapter, capture tests, and successful 61-test build/test run.
- Attack 5: existing helper tests continue to cover long, collision-resistant
  session IDs.
- Attack 6: not exercised in this pass; local Honcho health/capture/search
  validation remains part of the separate supervised enablement gate.
- Attack 7: satisfied; no install, enablement, credential, or gateway change
  was made.

The selective port is therefore source/test-ready, but not yet runtime-proven
against the self-hosted service and not approved for live enablement.
