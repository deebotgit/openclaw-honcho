# Upstream 1.5.5 Compatibility Spec

Status: implemented selectively; live enablement pending separate approval
Date: 2026-09-12

## Objective

Port the safe upstream Honcho plugin improvements released after our fork's
1.5.1 base, while preserving the fork's deliberate OpenClaw memory-core
delegation and current builtin-memory architecture.

## Baseline and sources

- Fork branch: `fix/memory-delegation-v1.5.1`
- Fork base: commit `28c19a6`
- Installed OpenClaw: `2026.9.2`
- Published comparison target: `@honcho-ai/openclaw-honcho@1.5.5`
- Local runtime Honcho: self-hosted at `127.0.0.1:8765`

## In scope

1. Port upstream capture correctness fixes:
   - do not overwrite persisted session metadata when opening an existing
     Honcho session;
   - preserve raw message indexes when noise filtering removes entries;
   - write messages in batches of at most 100;
   - advance `lastSavedIndex` after each successful batch.
2. Port compatible upstream session/runtime behavior:
   - retain the 100-character-safe structured Honcho session ID digest;
   - preserve participant/session scoping and cross-session behavior;
   - adopt only runtime API changes required by OpenClaw 2026.9.2.
3. Preserve the fork's memory boundary:
   - `honcho_*` tools use Honcho;
   - `memory_search` and `memory_get` delegate to OpenClaw memory-core;
   - local builtin memory remains the active backend;
   - Memory Wiki and other registered local supplements remain available.
4. Preserve and update contract metadata for all seven registered tools.

## Explicitly out of scope

- Replacing OpenClaw builtin memory with Honcho memory runtime ownership.
- Enabling the plugin in the live gateway.
- Changing Honcho service configuration, workspace identity, or credentials.
- Migrating existing memory files or re-attributing historical peers.
- Updating unrelated upstream documentation or package metadata unless
  required for the fork's compatibility declaration.

## Acceptance criteria

### Build and unit behavior

- TypeScript build passes.
- Existing test suite passes.
- Tests cover:
  - session IDs remain <=100 characters and collision-resistant;
  - metadata watermark is not reset on an existing session open;
  - filtered noise does not advance the watermark incorrectly;
  - >100 messages are chunked and watermark advances per successful chunk;
  - a failed later chunk can be retried without duplicating earlier chunks;
  - generic memory tools still invoke OpenClaw memory-core, not Honcho search;
  - all seven manifest contracts remain present.

### Runtime compatibility

- Built artifact loads under OpenClaw 2026.9.2.
- Honcho-specific tools can be registered without contract warnings.
- Local memory delegation remains builtin and reports the configured local
  memory source.
- The plugin remains disabled during build/test validation unless a separate
  operator-approved runtime test enables it.

### Rollback

- Current installed 1.5.1 fork remains recoverable until the replacement has
  passed tests and a supervised gateway validation.
- Live enablement is a separate step with an explicit rollback command:
  `openclaw config set plugins.entries.openclaw-honcho.enabled false`.

## Deliverables

- This spec and adversarial review notes.
- Ported source and tests.
- Build/test output.
- A comparison report against published 1.5.5.
- No live enablement unless separately approved after validation.

## Implementation result

- Ported capture metadata protection, raw-index watermarks, 100-message
  batching, and per-batch retry-safe progress.
- Added the OpenClaw 2026.9.x capability-registration adapter while retaining
  the legacy registration fallback.
- Preserved the fork's memory-core passthrough and local Memory Wiki
  supplements; the capability adapter does not claim deterministic recall or
  replace the builtin memory slot.
- Added regression coverage for metadata preservation, noise-filtered raw
  indexes, batching/retry behavior, capability registration, and all seven
  manifest contracts.
- Validation: `pnpm test --run` = 61 tests passed; `pnpm build` passed.
- The plugin remains disabled in the live gateway; no Honcho runtime probe was
  performed by this source-only implementation pass.
