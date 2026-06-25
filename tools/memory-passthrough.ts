import { Type } from "@sinclair/typebox";
// @ts-ignore - resolved by openclaw runtime
import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
// @ts-ignore - resolved by openclaw runtime
import type { OpenClawConfig } from "openclaw/plugin-sdk/memory-core-host-runtime-core";
import type { PluginState } from "../state.js";
import { buildSessionKey } from "../helpers.js";

const DEFAULT_SEARCH_RESULTS = 10;

const MemorySearchSchema = Type.Object({
  query: Type.String(),
  maxResults: Type.Optional(Type.Number()),
  minScore: Type.Optional(Type.Number()),
  corpus: Type.Optional(Type.Union([
    Type.Literal("memory"),
    Type.Literal("wiki"),
    Type.Literal("all"),
    Type.Literal("sessions"),
  ])),
}, { additionalProperties: false });

const MemoryGetSchema = Type.Object({
  path: Type.String(),
  from: Type.Optional(Type.Number()),
  lines: Type.Optional(Type.Number()),
  corpus: Type.Optional(Type.Union([
    Type.Literal("memory"),
    Type.Literal("wiki"),
    Type.Literal("all"),
  ])),
}, { additionalProperties: false });

type ToolContext = {
  agentId?: string;
  config?: OpenClawConfig;
  runtimeConfig?: OpenClawConfig;
  getRuntimeConfig?: () => OpenClawConfig | undefined;
  sessionKey?: string;
  sandboxed?: boolean;
};

type MemorySearchManager = {
  search: (query: string, opts?: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  readFile: (params: { relPath: string; from?: number; lines?: number }) => Promise<Record<string, unknown>>;
  status?: () => Record<string, unknown>;
};

type MemoryCoreEngineRuntime = {
  getMemorySearchManager: (params: {
    cfg: OpenClawConfig;
    agentId: string;
    purpose?: "default" | "status" | "cli";
    sessionKey?: string;
  }) => Promise<{ manager: MemorySearchManager | null; error?: string }>;
};

type MemoryCoreRuntimeFiles = {
  readAgentMemoryFile: (params: {
    cfg: OpenClawConfig;
    agentId: string;
    relPath: string;
    from?: number;
    lines?: number;
  }) => Promise<Record<string, unknown>>;
  resolveMemoryBackendConfig: (params: { cfg: OpenClawConfig; agentId: string }) => {
    backend?: string;
    [key: string]: unknown;
  };
};

type MemoryCorpusSearchResult = {
  corpus: string;
  path: string;
  score: number;
  snippet: string;
  [key: string]: unknown;
};

type MemoryCorpusGetResult = {
  corpus: string;
  path: string;
  content: string;
  [key: string]: unknown;
};

type MemoryCorpusSupplementRegistration = {
  pluginId: string;
  supplement: {
    search: (params: {
      query: string;
      maxResults?: number;
      agentSessionKey?: string;
    }) => Promise<MemoryCorpusSearchResult[]>;
    get: (params: {
      lookup: string;
      fromLine?: number;
      lineCount?: number;
      agentSessionKey?: string;
    }) => Promise<MemoryCorpusGetResult | null>;
  };
};

type MemoryCoreRuntimeCore = {
  listMemoryCorpusSupplements: () => MemoryCorpusSupplementRegistration[];
};

type MemoryPassthroughLoaders = {
  engine?: MemoryCoreEngineRuntime;
  files?: MemoryCoreRuntimeFiles;
  core?: MemoryCoreRuntimeCore;
};

let injectedLoaders: MemoryPassthroughLoaders | undefined;

/** Internal test seam; production loads OpenClaw public SDK subpaths dynamically. */
export function __setMemoryPassthroughLoadersForTest(loaders: MemoryPassthroughLoaders | undefined): void {
  injectedLoaders = loaders;
}

/** Build the generic unavailable payload shape expected by memory_search callers. */
function buildMemorySearchUnavailableResult(error: string | undefined) {
  const reason = (error ?? "memory search unavailable").trim() || "memory search unavailable";
  return {
    results: [],
    disabled: true,
    unavailable: true,
    error: reason,
    warning: "Memory search is unavailable due to a memory provider error.",
    action: "Check memory provider configuration and retry memory_search.",
  };
}

/** Mirror OpenClaw's plain-text JSON tool result shape without depending on runtime helpers. */
function jsonResult(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
    details: payload,
  };
}

/** Read a required or optional string parameter from a plain tool input object. */
function readStringParam(
  params: Record<string, unknown>,
  key: string,
  options: { required?: boolean } = {}
) {
  const raw = params[key];
  if (typeof raw === "string") {
    const value = raw.trim();
    if (value) return value;
  }
  if (options.required) {
    throw new Error(`${key} required`);
  }
  return undefined;
}

/** Read a numeric tool parameter while tolerating either number or string input. */
function readNumberParam(
  params: Record<string, unknown>,
  key: string,
  options: { integer?: boolean } = {}
) {
  const raw = params[key];
  let value: number | undefined;

  if (typeof raw === "number" && Number.isFinite(raw)) {
    value = raw;
  } else if (typeof raw === "string") {
    const parsed = Number.parseFloat(raw.trim());
    if (Number.isFinite(parsed)) {
      value = parsed;
    }
  }

  if (value === undefined) {
    return undefined;
  }
  return options.integer ? Math.trunc(value) : value;
}

function resolveToolConfig(ctx: ToolContext): OpenClawConfig | undefined {
  return ctx.getRuntimeConfig?.() ?? ctx.runtimeConfig ?? ctx.config;
}

function resolveAgentId(ctx: ToolContext): string {
  return typeof ctx.agentId === "string" && ctx.agentId.trim() ? ctx.agentId : "main";
}

async function loadMemoryCoreEngineRuntime(): Promise<MemoryCoreEngineRuntime> {
  if (injectedLoaders?.engine) return injectedLoaders.engine;
  const specifier = "openclaw/" + "plugin-sdk/memory-core-engine-runtime";
  // @ts-ignore - OpenClaw provides this public plugin SDK subpath at runtime.
  return await import(specifier);
}

async function loadMemoryCoreRuntimeFiles(): Promise<MemoryCoreRuntimeFiles> {
  if (injectedLoaders?.files) return injectedLoaders.files;
  const specifier = "openclaw/" + "plugin-sdk/memory-core-host-runtime-files";
  // @ts-ignore - OpenClaw provides this public plugin SDK subpath at runtime.
  return await import(specifier);
}

async function loadMemoryCoreRuntimeCore(): Promise<MemoryCoreRuntimeCore> {
  if (injectedLoaders?.core) return injectedLoaders.core;
  const specifier = "openclaw/" + "plugin-sdk/memory-core-host-runtime-core";
  // @ts-ignore - OpenClaw provides this public plugin SDK subpath at runtime.
  return await import(specifier);
}

async function getCoreMemoryManager(ctx: ToolContext, purpose?: "default" | "status") {
  const cfg = resolveToolConfig(ctx);
  if (!cfg) {
    return { manager: null, error: "OpenClaw runtime config unavailable" };
  }
  const agentId = resolveAgentId(ctx);
  const sessionKey = buildSessionKey({
    sessionKey: ctx.sessionKey,
    agentId,
  });
  const { getMemorySearchManager } = await loadMemoryCoreEngineRuntime();
  return await getMemorySearchManager({
    cfg,
    agentId,
    purpose,
    sessionKey,
  });
}

function requestedMemorySources(corpus: string | undefined): string[] | undefined {
  if (corpus === "sessions") return ["sessions"];
  if (corpus === "all") return undefined;
  return ["memory"];
}

function shouldQueryMemory(corpus: string | undefined): boolean {
  return corpus !== "wiki";
}

function shouldQuerySupplements(corpus: string | undefined): boolean {
  return corpus === "wiki" || corpus === "all";
}

async function searchMemoryCorpusSupplements(params: {
  query: string;
  maxResults?: number;
  agentSessionKey?: string;
}): Promise<MemoryCorpusSearchResult[]> {
  const { listMemoryCorpusSupplements } = await loadMemoryCoreRuntimeCore();
  const supplements = listMemoryCorpusSupplements();
  if (supplements.length === 0) return [];
  return (await Promise.all(supplements.map(async (registration) => {
    return await registration.supplement.search(params);
  }))).flat();
}

async function getSupplementMemoryReadResult(params: {
  relPath: string;
  from?: number;
  lines?: number;
  agentSessionKey?: string;
}): Promise<Record<string, unknown> | null> {
  const { listMemoryCorpusSupplements } = await loadMemoryCoreRuntimeCore();
  for (const registration of listMemoryCorpusSupplements()) {
    const result = await registration.supplement.get({
      lookup: params.relPath,
      fromLine: params.from,
      lineCount: params.lines,
      agentSessionKey: params.agentSessionKey,
    });
    if (result) {
      const { content, ...rest } = result;
      return { ...rest, text: content };
    }
  }
  return null;
}

/**
 * Register OpenClaw-compatible memory_search and memory_get tools.
 *
 * Honcho owns the memory plugin slot, but these generic tools intentionally
 * delegate to OpenClaw's memory-core host runtime rather than Honcho. That keeps
 * the documented split intact: honcho_* tools query Honcho; memory_search and
 * memory_get query the configured local memory backend (QMD or builtin files)
 * plus registered memory corpus supplements such as Memory Wiki.
 */
export function registerMemoryPassthrough(api: OpenClawPluginApi, _state: PluginState): void {
  api.registerTool(
    (ctx: ToolContext) => ({
      name: "memory_search",
      label: "Memory Search",
      description:
        "Search OpenClaw's configured local memory backend (QMD or builtin files) and registered memory corpus supplements such as Memory Wiki.",
      parameters: MemorySearchSchema,
      async execute(_toolCallId, params) {
        const input = params as Record<string, unknown>;
        const query = readStringParam(input, "query", { required: true });
        const maxResults = readNumberParam(input, "maxResults");
        const minScore = readNumberParam(input, "minScore");
        const corpus = readStringParam(input, "corpus");
        const limit = Math.max(1, Math.trunc(maxResults ?? DEFAULT_SEARCH_RESULTS));
        const honchoSessionKey = buildSessionKey({
          sessionKey: ctx.sessionKey,
          agentId: ctx.agentId,
        });

        try {
          let memoryResults: Array<Record<string, unknown>> = [];
          let provider: unknown;
          let model: unknown;
          let fallback: unknown;
          let mode: unknown;
          let backend: unknown;

          if (shouldQueryMemory(corpus)) {
            const { manager, error } = await getCoreMemoryManager(ctx);
            if (!manager && !shouldQuerySupplements(corpus)) {
              return jsonResult(buildMemorySearchUnavailableResult(error));
            }
            if (manager) {
              const sources = requestedMemorySources(corpus);
              memoryResults = await manager.search(query, {
                maxResults: maxResults ?? undefined,
                minScore: minScore ?? undefined,
                sessionKey: honchoSessionKey,
                ...(sources ? { sources } : {}),
              });
              const status = manager.status?.() ?? {};
              provider = status.provider;
              model = status.model;
              fallback = status.fallback;
              mode = (status.custom as { searchMode?: string } | undefined)?.searchMode;
              backend = status.backend;
            }
          }

          const supplementResults = shouldQuerySupplements(corpus)
            ? await searchMemoryCorpusSupplements({
              query,
              maxResults,
              agentSessionKey: honchoSessionKey,
            })
            : [];

          return jsonResult({
            results: [...memoryResults, ...supplementResults]
              .sort((left, right) => {
                const leftScore = typeof left.score === "number" ? left.score : 0;
                const rightScore = typeof right.score === "number" ? right.score : 0;
                if (leftScore !== rightScore) return rightScore - leftScore;
                return String(left.path ?? "").localeCompare(String(right.path ?? ""));
              })
              .slice(0, limit),
            provider,
            model,
            fallback,
            mode,
            debug: {
              backend,
              delegatedTo: "memory-core",
              supplementResults: supplementResults.length,
            },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return jsonResult(buildMemorySearchUnavailableResult(message));
        }
      },
    }),
    { name: "memory_search" }
  );

  api.registerTool(
    (ctx: ToolContext) => ({
      name: "memory_get",
      label: "Memory Get",
      description:
        "Read a specific snippet from OpenClaw's configured local memory backend or registered memory corpus supplements such as Memory Wiki.",
      parameters: MemoryGetSchema,
      async execute(_toolCallId, params) {
        const input = params as Record<string, unknown>;
        const relPath = readStringParam(input, "path", { required: true });
        const from = readNumberParam(input, "from", { integer: true });
        const lines = readNumberParam(input, "lines", { integer: true });
        const corpus = readStringParam(input, "corpus");
        const honchoSessionKey = buildSessionKey({
          sessionKey: ctx.sessionKey,
          agentId: ctx.agentId,
        });

        try {
          if (corpus === "wiki") {
            const supplement = await getSupplementMemoryReadResult({
              relPath,
              from: from ?? undefined,
              lines: lines ?? undefined,
              agentSessionKey: honchoSessionKey,
            });
            return jsonResult(supplement ?? {
              path: relPath,
              text: "",
              disabled: true,
              error: "wiki corpus result not found",
            });
          }

          const cfg = resolveToolConfig(ctx);
          if (!cfg) {
            return jsonResult({
              path: relPath,
              text: "",
              disabled: true,
              error: "OpenClaw runtime config unavailable",
            });
          }

          const agentId = resolveAgentId(ctx);
          const { resolveMemoryBackendConfig, readAgentMemoryFile } = await loadMemoryCoreRuntimeFiles();
          const backend = resolveMemoryBackendConfig({ cfg, agentId });

          const readMemory = async () => {
            if (backend.backend === "builtin") {
              return await readAgentMemoryFile({
                cfg,
                agentId,
                relPath,
                from: from ?? undefined,
                lines: lines ?? undefined,
              });
            }

            const { manager, error } = await getCoreMemoryManager(ctx, "status");
            if (!manager) {
              return { path: relPath, text: "", disabled: true, error };
            }
            return await manager.readFile({
              relPath,
              from: from ?? undefined,
              lines: lines ?? undefined,
            });
          };

          try {
            return jsonResult(await readMemory());
          } catch (memoryError) {
            if (corpus === "all") {
              const supplement = await getSupplementMemoryReadResult({
                relPath,
                from: from ?? undefined,
                lines: lines ?? undefined,
                agentSessionKey: honchoSessionKey,
              });
              if (supplement) return jsonResult(supplement);
            }
            throw memoryError;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return jsonResult({ path: relPath, text: "", disabled: true, error: message });
        }
      },
    }),
    { name: "memory_get" }
  );
}
