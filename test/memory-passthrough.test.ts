import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const { getMemorySearchManagerMock, readAgentMemoryFileMock, resolveMemoryBackendConfigMock, listMemoryCorpusSupplementsMock } = vi.hoisted(() => ({
  getMemorySearchManagerMock: vi.fn(),
  readAgentMemoryFileMock: vi.fn(),
  resolveMemoryBackendConfigMock: vi.fn(),
  listMemoryCorpusSupplementsMock: vi.fn(),
}));

import { __setMemoryPassthroughLoadersForTest, registerMemoryPassthrough } from "../tools/memory-passthrough.js";

describe("memory passthrough tools", () => {
  beforeEach(() => {
    __setMemoryPassthroughLoadersForTest({
      engine: {
        getMemorySearchManager: getMemorySearchManagerMock,
      },
      files: {
        readAgentMemoryFile: readAgentMemoryFileMock,
        resolveMemoryBackendConfig: resolveMemoryBackendConfigMock,
      },
      core: {
        listMemoryCorpusSupplements: listMemoryCorpusSupplementsMock,
      },
    });
    getMemorySearchManagerMock.mockReset();
    readAgentMemoryFileMock.mockReset();
    resolveMemoryBackendConfigMock.mockReset();
    listMemoryCorpusSupplementsMock.mockReset();
    listMemoryCorpusSupplementsMock.mockReturnValue([]);
    resolveMemoryBackendConfigMock.mockReturnValue({ backend: "qmd", qmd: {} });
    getMemorySearchManagerMock.mockResolvedValue({
      manager: {
        search: vi.fn(async () => [
          {
            path: "memory/2026-05-07.md",
            startLine: 3,
            endLine: 3,
            score: 1,
            snippet: "remembered local fact",
            source: "memory",
          },
        ]),
        readFile: vi.fn(async () => ({
          path: "memory/2026-05-07.md",
          text: "remembered local fact",
        })),
        status: vi.fn(() => ({
          backend: "qmd",
          provider: "qmd",
          model: "n/a",
          custom: { searchMode: "search" },
        })),
      },
    });
  });

  afterEach(() => {
    __setMemoryPassthroughLoadersForTest(undefined);
  });

  it("registers memory_search and memory_get tools that delegate to memory-core", async () => {
    const registrations: Array<{ factory: (ctx: Record<string, unknown>) => Record<string, unknown>; opts?: Record<string, unknown> }> = [];
    const api = {
      registerTool: (factory: (ctx: Record<string, unknown>) => Record<string, unknown>, opts?: Record<string, unknown>) => {
        registrations.push({ factory, opts });
      },
    };

    registerMemoryPassthrough(api as never, {} as never);

    expect(registrations).toHaveLength(2);
    expect(registrations[0]?.opts).toEqual({ name: "memory_search" });
    expect(registrations[1]?.opts).toEqual({ name: "memory_get" });

    const ctx = {
      agentId: "main",
      config: { memory: { backend: "qmd" } },
      sessionKey: "agent:main:dashboard:test",
    };

    const searchTool = registrations[0]!.factory(ctx) as {
      name: string;
      execute: (toolCallId: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
    };
    const getTool = registrations[1]!.factory(ctx) as {
      name: string;
      execute: (toolCallId: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
    };

    expect(searchTool.name).toBe("memory_search");
    expect(getTool.name).toBe("memory_get");

    const searchResult = await searchTool.execute("call-search", {
      query: "Chief",
      maxResults: 3,
      minScore: 0.1,
      corpus: "memory",
    });
    const getResult = await getTool.execute("call-get", {
      path: "memory/2026-05-07.md",
      from: 1,
      lines: 2,
    });

    expect(searchResult.content[0]?.text).toContain('"provider": "qmd"');
    expect(searchResult.content[0]?.text).toContain('"delegatedTo": "memory-core"');
    expect(searchResult.content[0]?.text).toContain('"path": "memory/2026-05-07.md"');
    expect(getResult.content[0]?.text).toContain('"text": "remembered local fact"');
    expect(getMemorySearchManagerMock).toHaveBeenNthCalledWith(1, {
      cfg: { memory: { backend: "qmd" } },
      agentId: "main",
      purpose: undefined,
      sessionKey: expect.stringMatching(/^chat-dashboard-main-[0-9a-f]{24}$/),
    });
    expect(resolveMemoryBackendConfigMock).toHaveBeenCalledWith({
      cfg: { memory: { backend: "qmd" } },
      agentId: "main",
    });
    expect(getMemorySearchManagerMock).toHaveBeenNthCalledWith(2, {
      cfg: { memory: { backend: "qmd" } },
      agentId: "main",
      purpose: "status",
      sessionKey: expect.stringMatching(/^chat-dashboard-main-[0-9a-f]{24}$/),
    });
  });

  it("uses readAgentMemoryFile for builtin memory_get", async () => {
    const registrations: Array<{ factory: (ctx: Record<string, unknown>) => Record<string, unknown> }> = [];
    const api = {
      registerTool: (factory: (ctx: Record<string, unknown>) => Record<string, unknown>) => {
        registrations.push({ factory });
      },
    };
    resolveMemoryBackendConfigMock.mockReturnValueOnce({ backend: "builtin" });
    readAgentMemoryFileMock.mockResolvedValueOnce({ path: "MEMORY.md", text: "builtin fact" });

    registerMemoryPassthrough(api as never, {} as never);

    const getTool = registrations[1]!.factory({ agentId: "main", config: {} }) as {
      execute: (toolCallId: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
    };
    const result = await getTool.execute("call-get", { path: "MEMORY.md" });

    expect(result.content[0]?.text).toContain('"text": "builtin fact"');
    expect(readAgentMemoryFileMock).toHaveBeenCalledWith({
      cfg: {},
      agentId: "main",
      relPath: "MEMORY.md",
      from: undefined,
      lines: undefined,
    });
    expect(getMemorySearchManagerMock).not.toHaveBeenCalled();
  });

  it("searches Memory Wiki supplements for corpus=wiki and merges them for corpus=all", async () => {
    const registrations: Array<{ factory: (ctx: Record<string, unknown>) => Record<string, unknown> }> = [];
    const wikiSupplement = {
      search: vi.fn(async () => [
        {
          corpus: "wiki",
          path: "People/John.md",
          score: 2,
          snippet: "wiki fact",
        },
      ]),
      get: vi.fn(),
    };
    listMemoryCorpusSupplementsMock.mockReturnValue([{ pluginId: "memory-wiki", supplement: wikiSupplement }]);
    const api = {
      registerTool: (factory: (ctx: Record<string, unknown>) => Record<string, unknown>) => {
        registrations.push({ factory });
      },
    };

    registerMemoryPassthrough(api as never, {} as never);

    const searchTool = registrations[0]!.factory({ agentId: "main", config: {}, sessionKey: "s1" }) as {
      execute: (toolCallId: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
    };
    const wikiResult = await searchTool.execute("call-search", { query: "John", corpus: "wiki" });
    const allResult = await searchTool.execute("call-search", { query: "John", corpus: "all" });

    expect(wikiResult.content[0]?.text).toContain('"corpus": "wiki"');
    expect(wikiResult.content[0]?.text).toContain('"path": "People/John.md"');
    expect(allResult.content[0]?.text).toContain('"path": "People/John.md"');
    expect(allResult.content[0]?.text).toContain('"path": "memory/2026-05-07.md"');
    expect(wikiSupplement.search).toHaveBeenCalledWith({
      query: "John",
      maxResults: undefined,
      agentSessionKey: expect.stringMatching(/^unknown-main-[0-9a-f]{24}$/),
    });
  });

  it("reads Memory Wiki supplements for corpus=wiki and falls back to them for corpus=all", async () => {
    const registrations: Array<{ factory: (ctx: Record<string, unknown>) => Record<string, unknown> }> = [];
    const wikiSupplement = {
      search: vi.fn(),
      get: vi.fn(async () => ({
        corpus: "wiki",
        path: "People/John.md",
        content: "wiki page content",
        fromLine: 1,
        lineCount: 1,
      })),
    };
    listMemoryCorpusSupplementsMock.mockReturnValue([{ pluginId: "memory-wiki", supplement: wikiSupplement }]);
    getMemorySearchManagerMock.mockResolvedValueOnce({
      manager: {
        readFile: vi.fn(async () => {
          throw new Error("not in qmd");
        }),
        search: vi.fn(),
        status: vi.fn(() => ({ backend: "qmd" })),
      },
    });
    const api = {
      registerTool: (factory: (ctx: Record<string, unknown>) => Record<string, unknown>) => {
        registrations.push({ factory });
      },
    };

    registerMemoryPassthrough(api as never, {} as never);

    const getTool = registrations[1]!.factory({ agentId: "main", config: {}, sessionKey: "s1" }) as {
      execute: (toolCallId: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
    };
    const wikiResult = await getTool.execute("call-get", { path: "People/John.md", corpus: "wiki" });
    const allResult = await getTool.execute("call-get", { path: "People/John.md", corpus: "all" });

    expect(wikiResult.content[0]?.text).toContain('"text": "wiki page content"');
    expect(allResult.content[0]?.text).toContain('"text": "wiki page content"');
    expect(wikiSupplement.get).toHaveBeenCalledWith({
      lookup: "People/John.md",
      fromLine: undefined,
      lineCount: undefined,
      agentSessionKey: expect.stringMatching(/^unknown-main-[0-9a-f]{24}$/),
    });
  });

  it("returns structured unavailable payloads when manager acquisition fails", async () => {
    const registrations: Array<{ factory: (ctx: Record<string, unknown>) => Record<string, unknown> }> = [];
    const api = {
      registerTool: (factory: (ctx: Record<string, unknown>) => Record<string, unknown>) => {
        registrations.push({ factory });
      },
    };
    getMemorySearchManagerMock.mockResolvedValueOnce({ manager: null, error: "qmd unavailable" });

    registerMemoryPassthrough(api as never, {} as never);

    const searchTool = registrations[0]!.factory({ agentId: "main", config: {} }) as {
      execute: (toolCallId: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
    };
    const result = await searchTool.execute("call-search", { query: "Chief" });

    expect(result.content[0]?.text).toContain('"disabled": true');
    expect(result.content[0]?.text).toContain('"error": "qmd unavailable"');
    expect(getMemorySearchManagerMock).toHaveBeenCalledWith({
      cfg: {},
      agentId: "main",
      purpose: undefined,
      sessionKey: expect.stringMatching(/^unknown-main-[0-9a-f]{24}$/),
    });
  });
});
