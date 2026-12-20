import {provideRemote} from "@notnotype/nb-plugin-sdk";
import {agentTool, TOOLS_POINT} from "@notnotype/nb-plugin-sdk/agent";
import type {AgentToolImplementation} from "@notnotype/nb-plugin-sdk/agent";
import {workspaceFilesKey} from "@notnotype/nb-plugin-sdk/files";
import {defineRecord, storageKey} from "@notnotype/nb-plugin-sdk/storage";
import type {RecordHandle} from "@notnotype/nb-plugin-sdk/storage";

import {
    compileAiMapPrompt,
    DEFAULT_AI_MAP_CONFIG,
    pickClosestAspectRatio,
} from "../shared/ai-prompt";
import {
    AiMapConfigSchema,
    atlasServerContract,
    plugin,
} from "../shared/contracts";
import type {
    AiImageSize,
    AiMapConfig,
    AiMapStyle,
    AiRenderMode,
    AiRenderRequest,
    FactionRegion,
    MapDocument,
    MapPin,
    MapPoint,
    MapRiver,
    MapRoute,
    PinIcon,
    TerrainBlock,
    TerrainKind,
} from "../shared/contracts";
import {
    bearingDegrees,
    clamp01,
    distanceBetweenPoints,
    estimateTravelDays,
    formatDistance,
    isVisibleAtChapter,
    polylineDistance,
} from "../shared/geometry";
import {createEmptyMap, PIN_ICON_MAP, TERRAIN_PRESET_MAP} from "../shared/presets";
import {bytesToBase64, renderWithNanoBanana} from "./nano-banana";
import type {ReferenceImageInput} from "./nano-banana";
import {rasterizeMapSketchPng} from "./sketch-png";

const PROJECT_SCHEME = "project:" + "//";
const USER_SCHEME = "user:" + "//";
const MAPS_DIR = "maps";
const RENDER_CACHE_DIR = "atlas-studio-cache";
const MAX_CACHED_RENDERS = 8;

const aiConfigRecord = defineRecord({
    key: "ai-config",
    scope: "user",
    locality: "shared",
    version: 1,
    schema: AiMapConfigSchema,
    maxBytes: 64 * 1024,
});

const LIST_MAPS_TOOL_ID = `${plugin.id}.list-maps`;
const GET_MAP_TOOL_ID = `${plugin.id}.get-map`;
const MEASURE_TOOL_ID = `${plugin.id}.measure-distance`;
const UPSERT_PIN_TOOL_ID = `${plugin.id}.upsert-pin`;
const UPSERT_ROUTE_TOOL_ID = `${plugin.id}.upsert-route`;
const UPSERT_TERRAIN_TOOL_ID = `${plugin.id}.upsert-terrain`;
const UPSERT_REGION_TOOL_ID = `${plugin.id}.upsert-region`;
const UPSERT_RIVER_TOOL_ID = `${plugin.id}.upsert-river`;
const RENDER_AI_MAP_TOOL_ID = `${plugin.id}.render-ai-map`;

function sanitizeId(raw: string): string {
    const clean = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    return clean || "world-map";
}

function sanitizeFileName(raw: string): string {
    const clean = raw.trim().replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");
    return clean || "atlas-ai-map";
}

function extFromMime(mime: string): string {
    if (mime.includes("jpeg") || mime.includes("jpg")) return ".jpg";
    if (mime.includes("webp")) return ".webp";
    return ".png";
}

async function readOrInitAiConfig(
    handle: RecordHandle<AiMapConfig>,
): Promise<{ok: true; value: AiMapConfig; revision: string | null; damaged: boolean} | {ok: false; message: string}> {
    const snap = await handle.read();
    if (snap.status === "ok") return {ok: true, value: snap.value, revision: snap.revision, damaged: false};
    if (snap.status === "missing") {
        const saved = await handle.save(DEFAULT_AI_MAP_CONFIG, {expect: snap.revision});
        if (saved.ok) return {ok: true, value: {...DEFAULT_AI_MAP_CONFIG}, revision: saved.revision, damaged: false};
        return {ok: true, value: {...DEFAULT_AI_MAP_CONFIG}, revision: null, damaged: false};
    }
    if (snap.status === "corrupt" || snap.status === "unsupported-version") {
        return {ok: true, value: {...DEFAULT_AI_MAP_CONFIG}, revision: snap.revision, damaged: true};
    }
    return {ok: false, message: (snap.status === "error" ? snap.code : snap.status) + ": " + snap.detail};
}

// =========================================================================
// Agent Tool Declarations (9 tools)
// =========================================================================
const listMapsTool = agentTool(LIST_MAPS_TOOL_ID, {
    providerName: "atlas_list_maps",
    description: "List all World Atlas Studio maps in the current book project (id, name, scale, counts of terrains, rivers, faction regions, routes, and pins).",
    parameters: {type: "object", properties: {}, additionalProperties: false},
    version: "1",
    concurrency: "shared",
    effect: "read",
    group: "atlas.studio",
    defaultForAll: true,
});

const getMapTool = agentTool(GET_MAP_TOOL_ID, {
    providerName: "atlas_get_map",
    description: "Read a World Atlas Studio map's geography: terrain blocks, rivers, faction territories, marching routes, and location pins. Optionally filter by chapter number.",
    parameters: {
        type: "object",
        properties: {
            map: {type: "string", description: "Map id or name. Omit if only one map exists."},
            chapter: {type: "integer", minimum: 0, description: "Optional chapter filter."},
        },
        additionalProperties: false,
    },
    version: "1",
    concurrency: "shared",
    effect: "read",
    group: "atlas.studio",
    defaultForAll: true,
});

const measureTool = agentTool(MEASURE_TOOL_ID, {
    providerName: "atlas_measure_distance",
    description: "Measure straight-line distance, compass bearing, and estimated travel days by each travel mode between two pins on a map.",
    parameters: {
        type: "object",
        properties: {
            map: {type: "string"},
            from: {type: "string", description: "Origin pin name or id."},
            to: {type: "string", description: "Destination pin name or id."},
        },
        required: ["from", "to"],
        additionalProperties: false,
    },
    version: "1",
    concurrency: "shared",
    effect: "read",
    group: "atlas.studio",
    defaultForAll: true,
});

const upsertPinTool = agentTool(UPSERT_PIN_TOOL_ID, {
    providerName: "atlas_upsert_pin",
    description: "Create or update a location pin on a World Atlas Studio map (normalized x,y in 0..1).",
    parameters: {
        type: "object",
        properties: {
            map: {type: "string"},
            id: {type: "string"},
            name: {type: "string"},
            x: {type: "number", minimum: 0, maximum: 1},
            y: {type: "number", minimum: 0, maximum: 1},
            icon: {type: "string", enum: ["capital", "city", "village", "camp", "fortress", "port", "ruins", "sanctuary", "mine", "danger", "character", "marker"]},
            color: {type: "string"},
            faction: {type: "string"},
            summary: {type: "string"},
            linkedFile: {type: "string"},
            fromChapter: {type: ["integer", "null"], minimum: 0},
            toChapter: {type: ["integer", "null"], minimum: 0},
        },
        required: ["name", "x", "y"],
        additionalProperties: false,
    },
    version: "1",
    concurrency: "exclusive",
    effect: "write",
    group: "atlas.studio",
    defaultForAll: true,
});

const upsertRouteTool = agentTool(UPSERT_ROUTE_TOOL_ID, {
    providerName: "atlas_upsert_route",
    description: "Create or update a marching/travel route on a map using pinNames or explicit normalized points.",
    parameters: {
        type: "object",
        properties: {
            map: {type: "string"},
            id: {type: "string"},
            name: {type: "string"},
            pinNames: {type: "array", items: {type: "string"}},
            points: {
                type: "array",
                items: {
                    type: "object",
                    properties: {x: {type: "number", minimum: 0, maximum: 1}, y: {type: "number", minimum: 0, maximum: 1}},
                    required: ["x", "y"],
                    additionalProperties: false,
                },
            },
            color: {type: "string"},
            style: {type: "string", enum: ["solid", "dashed", "dotted"]},
            arrow: {type: "boolean"},
            smooth: {type: "boolean"},
            fromChapter: {type: ["integer", "null"], minimum: 0},
            toChapter: {type: ["integer", "null"], minimum: 0},
            notes: {type: "string"},
        },
        required: ["name"],
        additionalProperties: false,
    },
    version: "1",
    concurrency: "exclusive",
    effect: "write",
    group: "atlas.studio",
    defaultForAll: true,
});

const upsertTerrainTool = agentTool(UPSERT_TERRAIN_TOOL_ID, {
    providerName: "atlas_upsert_terrain",
    description: "Create or update a biome/terrain polygon block on a map (land, forest, mountain, snow, desert, swamp, water, volcano, ruins).",
    parameters: {
        type: "object",
        properties: {
            map: {type: "string"},
            id: {type: "string"},
            name: {type: "string"},
            kind: {type: "string", enum: ["land", "forest", "mountain", "snow", "desert", "swamp", "water", "volcano", "ruins"]},
            polygon: {
                type: "array",
                minItems: 3,
                items: {
                    type: "object",
                    properties: {x: {type: "number", minimum: 0, maximum: 1}, y: {type: "number", minimum: 0, maximum: 1}},
                    required: ["x", "y"],
                    additionalProperties: false,
                },
            },
            color: {type: "string"},
            opacity: {type: "number", minimum: 0.05, maximum: 1},
            smooth: {type: "boolean"},
            showLabel: {type: "boolean"},
        },
        required: ["name", "kind", "polygon"],
        additionalProperties: false,
    },
    version: "1",
    concurrency: "exclusive",
    effect: "write",
    group: "atlas.studio",
    defaultForAll: true,
});

const upsertRegionTool = agentTool(UPSERT_REGION_TOOL_ID, {
    providerName: "atlas_upsert_region",
    description: "Create or update a faction territory polygon on a map with optional chapter timeline bounds.",
    parameters: {
        type: "object",
        properties: {
            map: {type: "string"},
            id: {type: "string"},
            name: {type: "string"},
            polygon: {
                type: "array",
                minItems: 3,
                items: {
                    type: "object",
                    properties: {x: {type: "number", minimum: 0, maximum: 1}, y: {type: "number", minimum: 0, maximum: 1}},
                    required: ["x", "y"],
                    additionalProperties: false,
                },
            },
            fillColor: {type: "string"},
            strokeColor: {type: "string"},
            opacity: {type: "number", minimum: 0.05, maximum: 0.9},
            dashed: {type: "boolean"},
            fromChapter: {type: ["integer", "null"], minimum: 0},
            toChapter: {type: ["integer", "null"], minimum: 0},
            notes: {type: "string"},
        },
        required: ["name", "polygon"],
        additionalProperties: false,
    },
    version: "1",
    concurrency: "exclusive",
    effect: "write",
    group: "atlas.studio",
    defaultForAll: true,
});

const upsertRiverTool = agentTool(UPSERT_RIVER_TOOL_ID, {
    providerName: "atlas_upsert_river",
    description: "Create or update a dedicated river/waterway spline on a map (separate from marching routes).",
    parameters: {
        type: "object",
        properties: {
            map: {type: "string"},
            id: {type: "string"},
            name: {type: "string"},
            points: {
                type: "array",
                minItems: 2,
                items: {
                    type: "object",
                    properties: {x: {type: "number", minimum: 0, maximum: 1}, y: {type: "number", minimum: 0, maximum: 1}},
                    required: ["x", "y"],
                    additionalProperties: false,
                },
            },
            color: {type: "string"},
            width: {type: "number", minimum: 1, maximum: 16},
            smooth: {type: "boolean"},
            showLabel: {type: "boolean"},
            notes: {type: "string"},
        },
        required: ["name", "points"],
        additionalProperties: false,
    },
    version: "1",
    concurrency: "exclusive",
    effect: "write",
    group: "atlas.studio",
    defaultForAll: true,
});

const renderAiMapTool = agentTool(RENDER_AI_MAP_TOOL_ID, {
    providerName: "atlas_render_ai_map",
    description: "Render a realistic hand-drawn/fantasy cartography image of an existing World Atlas Studio map using the configured Nano Banana / Gemini or OpenAI-compatible AI image API. Rasterizes the map's vector terrains, rivers, and pins into a layout reference sketch so geographic fidelity is preserved. In 'clean-base' mode, saves the no-text base map to project://maps/ and binds it as the map's backgroundImage; in 'illustrated' mode, saves a publication-grade parchment map with Chinese labels to project://插图/.",
    parameters: {
        type: "object",
        properties: {
            map: {type: "string", description: "Map id or name."},
            mode: {type: "string", enum: ["clean-base", "illustrated"], description: "clean-base = no-text interactive base map; illustrated = parchment scroll with Chinese calligraphy labels."},
            style: {type: "string", enum: ["parchment-ink", "nautical-copper", "relief-satellite", "dark-tactical"]},
            customInstructions: {type: "string", description: "Extra artistic or revision instructions."},
            refineExisting: {type: "boolean", description: "If true and the map already has a backgroundImage, feed that existing image to Nano Banana for consistent refinement."},
            fileName: {type: "string", description: "Optional output file name."},
            imageSize: {type: "string", enum: ["1K", "2K", "4K"]},
        },
        additionalProperties: false,
    },
    version: "1",
    concurrency: "exclusive",
    effect: "write",
    group: "atlas.studio",
    defaultForAll: true,
});

async function loadAllProjectMaps(
    scoped: {
        list(addr: string): Promise<{ok: true; value: unknown} | {ok: false; code: string; detail: string}>;
        read(addr: string): Promise<{ok: true; value: {bytes: Uint8Array}} | {ok: false; code: string; detail: string}>;
    },
): Promise<MapDocument[]> {
    const listed = await scoped.list(PROJECT_SCHEME + MAPS_DIR);
    if (!listed.ok) return [];
    const val = listed.value as {kind?: string; entries?: Array<{name: string; kind?: string}>};
    if (val.kind === "virtual" || !Array.isArray(val.entries)) return [];
    const docs: MapDocument[] = [];
    const decoder = new TextDecoder();
    for (const entry of val.entries) {
        if (entry.kind !== "file" || !entry.name.endsWith(".map.json")) continue;
        const raw = await scoped.read(PROJECT_SCHEME + MAPS_DIR + "/" + entry.name);
        if (!raw.ok) continue;
        try {
            const doc = JSON.parse(decoder.decode(raw.value.bytes)) as MapDocument;
            if (doc && doc.id && doc.name) {
                docs.push({...doc, rivers: Array.isArray(doc.rivers) ? doc.rivers : []});
            }
        } catch {
            // ignore
        }
    }
    docs.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    return docs;
}

function resolveTargetMap(maps: MapDocument[], query?: unknown): MapDocument | undefined {
    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (!q) return maps[0];
    return maps.find((m) => m.id.toLowerCase() === q || m.name.trim().toLowerCase() === q)
        ?? maps.find((m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
}

function findPin(map: MapDocument, query: string): MapPin | undefined {
    const q = query.trim().toLowerCase();
    return map.pins.find((p) => p.id.toLowerCase() === q || p.name.trim().toLowerCase() === q)
        ?? map.pins.find((p) => p.name.toLowerCase().includes(q));
}

export const serverPlugin = plugin.definition([
    plugin.entry({
        location: "server",
        activationEvents: [
            "onStartup",
            listMapsTool.activationEvent,
            getMapTool.activationEvent,
            measureTool.activationEvent,
            upsertPinTool.activationEvent,
            upsertRouteTool.activationEvent,
            upsertTerrainTool.activationEvent,
            upsertRegionTool.activationEvent,
            upsertRiverTool.activationEvent,
            renderAiMapTool.activationEvent,
        ],
        dependencies: [{key: storageKey}, {key: workspaceFilesKey}],
        remoteProvides: [atlasServerContract],
        rawContributions: [
            listMapsTool.contribution,
            getMapTool.contribution,
            measureTool.contribution,
            upsertPinTool.contribution,
            upsertRouteTool.contribution,
            upsertTerrainTool.contribution,
            upsertRegionTool.contribution,
            upsertRiverTool.contribution,
            renderAiMapTool.contribution,
        ],
        activate: async (context) => {
            const storage = context.services.require(storageKey);
            const files = context.services.require(workspaceFilesKey);

            const openedAi = await storage.open(aiConfigRecord);
            if (!openedAi.ok) throw new Error("Cannot open atlas.studio ai-config record: " + openedAi.code);
            const aiConfigHandle = openedAi.handle;

            const renderCache = new Map<string, {bytes: Uint8Array; mimeType: string}>();
            const putRenderCache = async (id: string, bytes: Uint8Array, mimeType: string, signal: AbortSignal) => {
                renderCache.delete(id);
                renderCache.set(id, {bytes, mimeType});
                const evicted: string[] = [];
                while (renderCache.size > MAX_CACHED_RENDERS) {
                    const oldest = renderCache.keys().next().value;
                    if (oldest === undefined) break;
                    renderCache.delete(oldest);
                    evicted.push(oldest);
                }
                await files.stage(USER_SCHEME + RENDER_CACHE_DIR + "/" + id + ".bin", async (sink) => {
                    await sink.write(bytes);
                }, {expect: "any", createParents: true, signal});
                if (evicted.length > 0) {
                    void files.delete(evicted.map((eid) => ({address: USER_SCHEME + RENDER_CACHE_DIR + "/" + eid + ".bin"})));
                }
            };

            const saveAiConfigSafe = async (next: AiMapConfig): Promise<{ok: true} | {ok: false; message: string}> => {
                for (let attempt = 0; attempt < 3; attempt += 1) {
                    const cur = await readOrInitAiConfig(aiConfigHandle);
                    if (!cur.ok) return cur;
                    const res = cur.damaged
                        ? await aiConfigHandle.reset(next, {expect: cur.revision})
                        : await aiConfigHandle.save(next, {expect: cur.revision});
                    if (res.ok) return {ok: true};
                    if (res.code !== "conflict") return {ok: false, message: res.code + ": " + res.detail};
                }
                return {ok: false, message: "保存配置并发冲突"};
            };

            const executeAiRender = async (
                req: AiRenderRequest,
                signal: AbortSignal,
            ): Promise<
                | {ok: true; renderId: string; bytes: Uint8Array; mimeType: string; promptUsed: string; suggestedFileName: string}
                | {ok: false; code: "missing-config" | "api-error" | "invalid-image" | "storage-failed"; message: string}
            > => {
                const cfgRes = await readOrInitAiConfig(aiConfigHandle);
                if (!cfgRes.ok) return {ok: false, code: "storage-failed", message: cfgRes.message};
                const config = cfgRes.value;
                if (!config.apiKey.trim()) {
                    return {ok: false, code: "missing-config", message: "请先在世界地图面板的「AI 渲染」设置中填写 Nano Banana / Gemini 或中转站 API Key"};
                }

                const refs: ReferenceImageInput[] = [];
                if (req.refineExisting && req.existingBgBase64) {
                    refs.push({
                        mimeType: req.existingBgMime || "image/png",
                        base64: req.existingBgBase64,
                    });
                }
                if (req.sketchBase64) {
                    refs.push({
                        mimeType: "image/png",
                        base64: req.sketchBase64,
                    });
                } else if (!req.refineExisting && (req.map.terrains.length > 0 || (req.map.rivers?.length ?? 0) > 0 || req.map.pins.length > 0)) {
                    // Server-side zero-dep PNG layout sketch rasterization
                    const sketchPng = await rasterizeMapSketchPng(req.map, 640);
                    refs.push({
                        mimeType: "image/png",
                        base64: bytesToBase64(sketchPng),
                    });
                }

                const promptUsed = req.promptOverride?.trim() || compileAiMapPrompt({
                    map: req.map,
                    mode: req.mode,
                    style: req.style,
                    hasSketch: refs.length > 0 && !req.refineExisting,
                    refineExisting: Boolean(req.refineExisting && req.existingBgBase64),
                    customInstructions: req.customInstructions,
                });

                const aspectRatio = req.aspectRatio || pickClosestAspectRatio(req.map.width, req.map.height);
                const imageSize: AiImageSize = req.imageSize ?? config.imageSize ?? "2K";

                try {
                    const rendered = await renderWithNanoBanana({
                        config,
                        prompt: promptUsed,
                        references: refs,
                        aspectRatio,
                        imageSize,
                        signal,
                    });
                    if (rendered.bytes.byteLength < 512) {
                        return {ok: false, code: "invalid-image", message: "模型返回的图片字节异常过小"};
                    }
                    const renderId = crypto.randomUUID();
                    await putRenderCache(renderId, rendered.bytes, rendered.mimeType, signal);
                    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
                    const suffix = req.mode === "clean-base" ? "-base" : "-illustrated";
                    const suggestedFileName = sanitizeFileName(req.map.id + suffix + "-" + stamp) + extFromMime(rendered.mimeType);
                    return {
                        ok: true,
                        renderId,
                        bytes: rendered.bytes,
                        mimeType: rendered.mimeType,
                        promptUsed,
                        suggestedFileName,
                    };
                } catch (err) {
                    return {
                        ok: false,
                        code: "api-error",
                        message: err instanceof Error ? err.message : String(err),
                    };
                }
            };

            // =========================================================================
            // Agent Tool Implementations
            // =========================================================================
            const listMapsImpl: AgentToolImplementation = {
                create: (_s, services) => ({
                    execute: async (_args, ctx) => {
                        const scoped = services.resources.call({callId: ctx.callId, signal: ctx.signal, within: ctx.within});
                        const docs = await loadAllProjectMaps(scoped);
                        const maps = docs.map((m) => ({
                            id: m.id,
                            name: m.name,
                            worldWidth: m.worldWidth,
                            distanceUnit: m.distanceUnit,
                            terrainCount: m.terrains.length,
                            riverCount: m.rivers?.length ?? 0,
                            regionCount: m.regions.length,
                            routeCount: m.routes.length,
                            pinCount: m.pins.length,
                            backgroundImage: m.backgroundImage ?? "",
                        }));
                        const lines = maps.length === 0
                            ? ["当前作品暂无世界地图（可在侧栏「世界地图」面板新建，或调用 atlas_upsert_pin 自动创建）。"]
                            : [
                                `当前作品共有 ${String(maps.length)} 张地图：`,
                                ...maps.map((m) => `- ${m.name} (id: ${m.id}) · 横跨 ${String(m.worldWidth)}${m.distanceUnit} · ${m.terrainCount} 地形 / ${m.riverCount} 河流 / ${m.regionCount} 势力 / ${m.routeCount} 路线 / ${m.pinCount} 地点${m.backgroundImage ? " · 底图:" + m.backgroundImage : ""}`),
                            ];
                        return {text: lines.join("\n"), details: {maps}};
                    },
                }),
            };

            const getMapImpl: AgentToolImplementation = {
                create: (_s, services) => ({
                    execute: async (args, ctx) => {
                        const scoped = services.resources.call({callId: ctx.callId, signal: ctx.signal, within: ctx.within});
                        const docs = await loadAllProjectMaps(scoped);
                        const map = resolveTargetMap(docs, args.map);
                        if (!map) return {status: "error", code: "not-found", text: "未找到对应地图。"};
                        const chapter = typeof args.chapter === "number" ? args.chapter : null;
                        const pins = map.pins.filter((p) => isVisibleAtChapter(p, chapter));
                        const regions = map.regions.filter((r) => isVisibleAtChapter(r, chapter));
                        const routes = map.routes.filter((r) => isVisibleAtChapter(r, chapter)).map((r) => {
                            const dist = polylineDistance(r.points, map);
                            return {...r, distance: Math.round(dist * 10) / 10, formattedDistance: formatDistance(dist, map.distanceUnit)};
                        });
                        const rivers = map.rivers ?? [];

                        const lines = [
                            `地图「${map.name}」(id: ${map.id})｜横宽 ${String(map.worldWidth)} ${map.distanceUnit}${chapter !== null ? `｜第 ${String(chapter)} 章快照` : ""}`,
                            `地形块 (${map.terrains.length})：${map.terrains.map((t) => `${t.name}[${t.kind}]`).join("、") || "无"}`,
                            `河流 (${rivers.length})：${rivers.map((r) => r.name).join("、") || "无"}`,
                            `势力疆域 (${regions.length})：${regions.map((r) => r.name).join("、") || "无"}`,
                            `路线 (${routes.length})：`,
                            ...routes.map((r) => `  - ${r.name}：${r.formattedDistance}${r.notes ? "（" + r.notes + "）" : ""}`),
                            `地点图钉 (${pins.length})：`,
                            ...pins.map((p) => `  - ${p.name} (${p.x.toFixed(2)}, ${p.y.toFixed(2)})${p.faction ? " [" + p.faction + "]" : ""}${p.summary ? "：" + p.summary : ""}`),
                        ];

                        return {
                            text: lines.join("\n"),
                            details: {
                                id: map.id,
                                name: map.name,
                                worldWidth: map.worldWidth,
                                distanceUnit: map.distanceUnit,
                                terrains: map.terrains.map((t) => ({id: t.id, name: t.name, kind: t.kind})),
                                rivers: rivers.map((r) => ({id: r.id, name: r.name})),
                                regions: regions.map((r) => ({id: r.id, name: r.name, fromChapter: r.fromChapter ?? null, toChapter: r.toChapter ?? null, notes: r.notes ?? ""})),
                                routes: routes.map((r) => ({id: r.id, name: r.name, distance: r.distance, formattedDistance: r.formattedDistance, notes: r.notes ?? ""})),
                                pins: pins.map((pin) => ({
                                    id: pin.id, name: pin.name, x: pin.x, y: pin.y, icon: pin.icon, color: pin.color,
                                    faction: pin.faction ?? "", summary: pin.summary ?? "", linkedFile: pin.linkedFile ?? "",
                                    fromChapter: pin.fromChapter ?? null, toChapter: pin.toChapter ?? null,
                                })),
                            },
                        };
                    },
                }),
            };

            const measureImpl: AgentToolImplementation = {
                create: (_s, services) => ({
                    execute: async (args, ctx) => {
                        const scoped = services.resources.call({callId: ctx.callId, signal: ctx.signal, within: ctx.within});
                        const docs = await loadAllProjectMaps(scoped);
                        const map = resolveTargetMap(docs, args.map);
                        if (!map) return {status: "error", code: "not-found", text: "未找到地图。"};
                        const p1 = findPin(map, String(args.from));
                        const p2 = findPin(map, String(args.to));
                        if (!p1) return {status: "error", code: "not-found", text: `未找到起点「${String(args.from)}」。`};
                        if (!p2) return {status: "error", code: "not-found", text: `未找到终点「${String(args.to)}」。`};

                        const dist = distanceBetweenPoints(p1, p2, map);
                        const formattedDistance = formatDistance(dist, map.distanceUnit);
                        const {degrees, cardinal} = bearingDegrees(p1, p2, map);
                        const estimates = estimateTravelDays(dist, map.travelModes);
                        const lines = [
                            `从「${p1.name}」到「${p2.name}」（${map.name}）：`,
                            `- 直线距离：${formattedDistance}`,
                            `- 方位：${cardinal}（${String(degrees)}°）`,
                            `- 预计耗时：${estimates.map((e) => `${e.name}约 ${e.formatted}`).join(" / ")}`,
                        ];
                        return {
                            text: lines.join("\n"),
                            details: {
                                mapId: map.id, from: p1.name, to: p2.name,
                                distance: Math.round(dist * 10) / 10, formattedDistance,
                                bearingDegrees: degrees, direction: cardinal,
                                estimates: estimates.map((e) => ({name: e.name, days: Math.round(e.days * 100) / 100, formatted: e.formatted})),
                            },
                        };
                    },
                }),
            };

            const upsertPinImpl: AgentToolImplementation = {
                create: (_s, services) => ({
                    execute: async (args, ctx) => {
                        const scoped = services.resources.call({callId: ctx.callId, signal: ctx.signal, within: ctx.within}, {title: "更新世界地图地点"});
                        const docs = await loadAllProjectMaps(scoped);
                        let map = resolveTargetMap(docs, args.map);
                        if (!map) {
                            const newName = typeof args.map === "string" && args.map.trim() ? args.map.trim() : "主大陆地图";
                            map = createEmptyMap(sanitizeId(newName), newName);
                        }
                        const pinName = String(args.name).trim();
                        const reqId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : "";
                        const existingIdx = map.pins.findIndex((p) => (reqId && p.id === reqId) || p.name === pinName);
                        const existing = existingIdx >= 0 ? map.pins[existingIdx] : undefined;
                        const icon = (typeof args.icon === "string" && PIN_ICON_MAP.has(args.icon as PinIcon) ? args.icon : (existing?.icon ?? "city")) as PinIcon;
                        const defaultColor = PIN_ICON_MAP.get(icon)?.defaultColor ?? "#2563eb";
                        const nextPin: MapPin = {
                            id: existing?.id ?? (reqId || "pin-" + String(Date.now()).slice(-6)),
                            name: pinName,
                            x: clamp01(Number(args.x)),
                            y: clamp01(Number(args.y)),
                            icon,
                            color: typeof args.color === "string" && args.color.trim() ? args.color.trim() : (existing?.color ?? defaultColor),
                            faction: typeof args.faction === "string" ? args.faction.trim() : existing?.faction,
                            summary: typeof args.summary === "string" ? args.summary.trim() : existing?.summary,
                            linkedFile: typeof args.linkedFile === "string" ? args.linkedFile.trim() : existing?.linkedFile,
                            fromChapter: args.fromChapter === null ? null : (typeof args.fromChapter === "number" ? args.fromChapter : existing?.fromChapter),
                            toChapter: args.toChapter === null ? null : (typeof args.toChapter === "number" ? args.toChapter : existing?.toChapter),
                        };
                        const nextPins = [...map.pins];
                        if (existingIdx >= 0) nextPins[existingIdx] = nextPin;
                        else nextPins.push(nextPin);
                        const updated: MapDocument = {...map, pins: nextPins, updatedAt: new Date().toISOString()};
                        const res = await scoped.write(PROJECT_SCHEME + MAPS_DIR + "/" + sanitizeId(updated.id) + ".map.json", JSON.stringify(updated, null, 2) + "\n", {expect: "any", createParents: true});
                        if (!res.ok) return {status: "error", code: res.code, text: res.detail};
                        const action = existingIdx >= 0 ? "updated" : "created";
                        return {text: `已在地图「${updated.name}」${action === "created" ? "新增" : "更新"}地点「${nextPin.name}」。`, details: {action, mapId: updated.id, pinId: nextPin.id, name: nextPin.name}};
                    },
                }),
            };

            const upsertRouteImpl: AgentToolImplementation = {
                create: (_s, services) => ({
                    execute: async (args, ctx) => {
                        const scoped = services.resources.call({callId: ctx.callId, signal: ctx.signal, within: ctx.within}, {title: "更新世界地图路线"});
                        const docs = await loadAllProjectMaps(scoped);
                        const map = resolveTargetMap(docs, args.map);
                        if (!map) return {status: "error", code: "not-found", text: "未找到目标地图。"};
                        let points: MapPoint[] = [];
                        if (Array.isArray(args.pinNames) && args.pinNames.length >= 2) {
                            for (const rawName of args.pinNames) {
                                const pin = findPin(map, String(rawName));
                                if (!pin) return {status: "error", code: "not-found", text: `未找到途径地点「${String(rawName)}」。`};
                                points.push({x: pin.x, y: pin.y});
                            }
                        } else if (Array.isArray(args.points) && args.points.length >= 2) {
                            points = (args.points as Array<{x: number; y: number}>).map((pt) => ({x: clamp01(pt.x), y: clamp01(pt.y)}));
                        } else {
                            return {status: "error", code: "invalid-input", text: "请提供至少 2 个 pinNames 或 points。"};
                        }
                        const routeName = String(args.name).trim();
                        const reqId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : "";
                        const existingIdx = map.routes.findIndex((r) => (reqId && r.id === reqId) || r.name === routeName);
                        const existing = existingIdx >= 0 ? map.routes[existingIdx] : undefined;
                        const nextRoute: MapRoute = {
                            id: existing?.id ?? (reqId || "route-" + String(Date.now()).slice(-6)),
                            name: routeName,
                            points,
                            color: typeof args.color === "string" && args.color.trim() ? args.color.trim() : (existing?.color ?? "#b91c1c"),
                            width: existing?.width ?? 3.5,
                            style: (args.style === "solid" || args.style === "dashed" || args.style === "dotted") ? args.style : (existing?.style ?? "dashed"),
                            arrow: typeof args.arrow === "boolean" ? args.arrow : (existing?.arrow ?? true),
                            smooth: typeof args.smooth === "boolean" ? args.smooth : (existing?.smooth ?? true),
                            travelModeId: existing?.travelModeId,
                            fromChapter: args.fromChapter === null ? null : (typeof args.fromChapter === "number" ? args.fromChapter : existing?.fromChapter),
                            toChapter: args.toChapter === null ? null : (typeof args.toChapter === "number" ? args.toChapter : existing?.toChapter),
                            notes: typeof args.notes === "string" ? args.notes.trim() : existing?.notes,
                        };
                        const nextRoutes = [...map.routes];
                        if (existingIdx >= 0) nextRoutes[existingIdx] = nextRoute;
                        else nextRoutes.push(nextRoute);
                        const updated: MapDocument = {...map, routes: nextRoutes, updatedAt: new Date().toISOString()};
                        const res = await scoped.write(PROJECT_SCHEME + MAPS_DIR + "/" + sanitizeId(updated.id) + ".map.json", JSON.stringify(updated, null, 2) + "\n", {expect: "any", createParents: true});
                        if (!res.ok) return {status: "error", code: res.code, text: res.detail};
                        const formattedDistance = formatDistance(polylineDistance(nextRoute.points, updated), updated.distanceUnit);
                        const action = existingIdx >= 0 ? "updated" : "created";
                        return {text: `已在地图「${updated.name}」${action === "created" ? "新增" : "更新"}路线「${nextRoute.name}」（全长 ${formattedDistance}）。`, details: {action, mapId: updated.id, routeId: nextRoute.id, name: nextRoute.name, formattedDistance}};
                    },
                }),
            };

            const upsertTerrainImpl: AgentToolImplementation = {
                create: (_s, services) => ({
                    execute: async (args, ctx) => {
                        const scoped = services.resources.call({callId: ctx.callId, signal: ctx.signal, within: ctx.within}, {title: "更新世界地图地形块"});
                        const docs = await loadAllProjectMaps(scoped);
                        let map = resolveTargetMap(docs, args.map);
                        if (!map) {
                            const newName = typeof args.map === "string" && args.map.trim() ? args.map.trim() : "主大陆地图";
                            map = createEmptyMap(sanitizeId(newName), newName);
                        }
                        const name = String(args.name).trim();
                        const kind = String(args.kind) as TerrainKind;
                        const preset = TERRAIN_PRESET_MAP.get(kind);
                        const polygon = (args.polygon as Array<{x: number; y: number}>).map((p) => ({x: clamp01(p.x), y: clamp01(p.y)}));
                        const reqId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : "";
                        const idx = map.terrains.findIndex((t) => (reqId && t.id === reqId) || t.name === name);
                        const existing = idx >= 0 ? map.terrains[idx] : undefined;
                        const nextTer: TerrainBlock = {
                            id: existing?.id ?? (reqId || "ter-" + String(Date.now()).slice(-6)),
                            name,
                            kind,
                            polygon,
                            color: typeof args.color === "string" && args.color.trim() ? args.color.trim() : (existing?.color ?? preset?.defaultColor ?? "#d8c9a3"),
                            opacity: typeof args.opacity === "number" ? args.opacity : (existing?.opacity ?? preset?.defaultOpacity ?? 0.9),
                            smooth: typeof args.smooth === "boolean" ? args.smooth : (existing?.smooth ?? true),
                            showLabel: typeof args.showLabel === "boolean" ? args.showLabel : (existing?.showLabel ?? kind !== "land"),
                        };
                        const nextTerrains = [...map.terrains];
                        if (idx >= 0) nextTerrains[idx] = nextTer;
                        else nextTerrains.push(nextTer);
                        const updated: MapDocument = {...map, terrains: nextTerrains, updatedAt: new Date().toISOString()};
                        const res = await scoped.write(PROJECT_SCHEME + MAPS_DIR + "/" + sanitizeId(updated.id) + ".map.json", JSON.stringify(updated, null, 2) + "\n", {expect: "any", createParents: true});
                        if (!res.ok) return {status: "error", code: res.code, text: res.detail};
                        return {text: `已在地图「${updated.name}」${idx >= 0 ? "更新" : "新增"}地形块「${name}」[${kind}]。`, details: {mapId: updated.id, terrainId: nextTer.id}};
                    },
                }),
            };

            const upsertRegionImpl: AgentToolImplementation = {
                create: (_s, services) => ({
                    execute: async (args, ctx) => {
                        const scoped = services.resources.call({callId: ctx.callId, signal: ctx.signal, within: ctx.within}, {title: "更新世界地图势力疆域"});
                        const docs = await loadAllProjectMaps(scoped);
                        const map = resolveTargetMap(docs, args.map);
                        if (!map) return {status: "error", code: "not-found", text: "未找到目标地图。"};
                        const name = String(args.name).trim();
                        const polygon = (args.polygon as Array<{x: number; y: number}>).map((p) => ({x: clamp01(p.x), y: clamp01(p.y)}));
                        const reqId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : "";
                        const idx = map.regions.findIndex((r) => (reqId && r.id === reqId) || r.name === name);
                        const existing = idx >= 0 ? map.regions[idx] : undefined;
                        const fill = typeof args.fillColor === "string" && args.fillColor.trim() ? args.fillColor.trim() : (existing?.fillColor ?? "#2563eb");
                        const nextReg: FactionRegion = {
                            id: existing?.id ?? (reqId || "reg-" + String(Date.now()).slice(-6)),
                            name,
                            polygon,
                            fillColor: fill,
                            strokeColor: typeof args.strokeColor === "string" && args.strokeColor.trim() ? args.strokeColor.trim() : (existing?.strokeColor ?? fill),
                            opacity: typeof args.opacity === "number" ? args.opacity : (existing?.opacity ?? 0.24),
                            dashed: typeof args.dashed === "boolean" ? args.dashed : (existing?.dashed ?? false),
                            smooth: existing?.smooth ?? true,
                            fromChapter: args.fromChapter === null ? null : (typeof args.fromChapter === "number" ? args.fromChapter : existing?.fromChapter),
                            toChapter: args.toChapter === null ? null : (typeof args.toChapter === "number" ? args.toChapter : existing?.toChapter),
                            notes: typeof args.notes === "string" ? args.notes.trim() : existing?.notes,
                        };
                        const nextRegions = [...map.regions];
                        if (idx >= 0) nextRegions[idx] = nextReg;
                        else nextRegions.push(nextReg);
                        const updated: MapDocument = {...map, regions: nextRegions, updatedAt: new Date().toISOString()};
                        const res = await scoped.write(PROJECT_SCHEME + MAPS_DIR + "/" + sanitizeId(updated.id) + ".map.json", JSON.stringify(updated, null, 2) + "\n", {expect: "any", createParents: true});
                        if (!res.ok) return {status: "error", code: res.code, text: res.detail};
                        return {text: `已在地图「${updated.name}」${idx >= 0 ? "更新" : "新增"}势力疆域「${name}」。`, details: {mapId: updated.id, regionId: nextReg.id}};
                    },
                }),
            };

            const upsertRiverImpl: AgentToolImplementation = {
                create: (_s, services) => ({
                    execute: async (args, ctx) => {
                        const scoped = services.resources.call({callId: ctx.callId, signal: ctx.signal, within: ctx.within}, {title: "更新世界地图河流"});
                        const docs = await loadAllProjectMaps(scoped);
                        const map = resolveTargetMap(docs, args.map);
                        if (!map) return {status: "error", code: "not-found", text: "未找到目标地图。"};
                        const name = String(args.name).trim();
                        const points = (args.points as Array<{x: number; y: number}>).map((p) => ({x: clamp01(p.x), y: clamp01(p.y)}));
                        const reqId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : "";
                        const rivers = [...(map.rivers ?? [])];
                        const idx = rivers.findIndex((r) => (reqId && r.id === reqId) || r.name === name);
                        const existing = idx >= 0 ? rivers[idx] : undefined;
                        const nextRv: MapRiver = {
                            id: existing?.id ?? (reqId || "riv-" + String(Date.now()).slice(-6)),
                            name,
                            points,
                            color: typeof args.color === "string" && args.color.trim() ? args.color.trim() : (existing?.color ?? "#3b82b6"),
                            width: typeof args.width === "number" ? args.width : (existing?.width ?? 5),
                            smooth: typeof args.smooth === "boolean" ? args.smooth : (existing?.smooth ?? true),
                            showLabel: typeof args.showLabel === "boolean" ? args.showLabel : (existing?.showLabel ?? true),
                            notes: typeof args.notes === "string" ? args.notes.trim() : existing?.notes,
                        };
                        if (idx >= 0) rivers[idx] = nextRv;
                        else rivers.push(nextRv);
                        const updated: MapDocument = {...map, rivers, updatedAt: new Date().toISOString()};
                        const res = await scoped.write(PROJECT_SCHEME + MAPS_DIR + "/" + sanitizeId(updated.id) + ".map.json", JSON.stringify(updated, null, 2) + "\n", {expect: "any", createParents: true});
                        if (!res.ok) return {status: "error", code: res.code, text: res.detail};
                        return {text: `已在地图「${updated.name}」${idx >= 0 ? "更新" : "新增"}河流「${name}」。`, details: {mapId: updated.id, riverId: nextRv.id}};
                    },
                }),
            };

            const renderAiMapImpl: AgentToolImplementation = {
                create: (_s, services) => ({
                    execute: async (args, ctx) => {
                        const scoped = services.resources.call({callId: ctx.callId, signal: ctx.signal, within: ctx.within}, {title: "Nano Banana 渲染写实地图"});
                        const docs = await loadAllProjectMaps(scoped);
                        const map = resolveTargetMap(docs, args.map);
                        if (!map) return {status: "error", code: "not-found", text: "未找到目标地图，请先创建地图或使用 atlas_list_maps 查看。"};

                        const cfgRes = await readOrInitAiConfig(aiConfigHandle);
                        const cfg = cfgRes.ok ? cfgRes.value : DEFAULT_AI_MAP_CONFIG;
                        const mode: AiRenderMode = (args.mode === "illustrated" || args.mode === "clean-base") ? args.mode : cfg.defaultMode;
                        const style: AiMapStyle = (args.style === "parchment-ink" || args.style === "nautical-copper" || args.style === "relief-satellite" || args.style === "dark-tactical")
                            ? args.style
                            : cfg.defaultStyle;
                        const refineExisting = Boolean(args.refineExisting);

                        let existingBgBase64: string | undefined;
                        let existingBgMime: string | undefined;
                        if (refineExisting && map.backgroundImage) {
                            const bgRead = await scoped.read(PROJECT_SCHEME + map.backgroundImage.replace(/^\/+/, ""));
                            if (bgRead.ok) {
                                existingBgBase64 = bytesToBase64(bgRead.value.bytes);
                                existingBgMime = map.backgroundImage.toLowerCase().endsWith(".jpg") ? "image/jpeg" : "image/png";
                            }
                        }

                        const rendered = await executeAiRender({
                            map,
                            mode,
                            style,
                            customInstructions: typeof args.customInstructions === "string" ? args.customInstructions : undefined,
                            refineExisting,
                            existingBgBase64,
                            existingBgMime,
                            imageSize: (args.imageSize === "1K" || args.imageSize === "2K" || args.imageSize === "4K") ? args.imageSize : undefined,
                        }, ctx.signal);

                        if (!rendered.ok) {
                            return {status: "error", code: rendered.code, text: rendered.message};
                        }

                        const outDir = mode === "clean-base" ? MAPS_DIR : "插图";
                        const reqFileName = typeof args.fileName === "string" && args.fileName.trim()
                            ? sanitizeFileName(args.fileName.replace(/\.(png|jpg|jpeg|webp)$/i, "")) + extFromMime(rendered.mimeType)
                            : rendered.suggestedFileName;
                        const relPath = outDir + "/" + reqFileName;

                        const written = await scoped.stage(PROJECT_SCHEME + relPath, async (sink) => {
                            await sink.write(rendered.bytes);
                        }, {expect: "any", createParents: true});

                        if (!written.ok) {
                            return {status: "error", code: written.code, text: "写入图片失败：" + written.detail};
                        }

                        // Auto-bind as map background in clean-base mode
                        if (mode === "clean-base") {
                            const updated: MapDocument = {...map, backgroundImage: relPath, updatedAt: new Date().toISOString()};
                            await scoped.write(PROJECT_SCHEME + MAPS_DIR + "/" + sanitizeId(updated.id) + ".map.json", JSON.stringify(updated, null, 2) + "\n", {expect: "any", createParents: true});
                        }

                        return {
                            text: mode === "clean-base"
                                ? `已用 Nano Banana 渲染无字写实底图并保存至 project://${relPath}，已自动绑定为地图「${map.name}」的底图（在面板关闭「地形块」显隐即可看纯写实底图 + 交互图钉/势力/行军线）。`
                                : `已用 Nano Banana 渲染出版级中文手绘插图地图并保存至 project://${relPath}。`,
                            images: [{
                                data: bytesToBase64(rendered.bytes),
                                mime: rendered.mimeType,
                            }],
                            details: {
                                mapId: map.id,
                                mode,
                                style,
                                relativePath: relPath,
                            },
                        };
                    },
                }),
            };

            return {
                remote: [
                    provideRemote(atlasServerContract, () => ({
                        methods: {
                            getAiConfig: async (_input, {ok, fail}) => {
                                const res = await readOrInitAiConfig(aiConfigHandle);
                                if (!res.ok) return fail("storage-failed", {message: res.message});
                                return ok(res.value);
                            },
                            saveAiConfig: async (input, {ok, fail}) => {
                                const saved = await saveAiConfigSafe(input);
                                if (!saved.ok) return fail("storage-failed", {message: saved.message});
                                return ok({savedAt: new Date().toISOString()});
                            },
                            renderAiMap: async (input, {ok, fail, signal}) => {
                                const res = await executeAiRender(input, signal);
                                if (!res.ok) {
                                    switch (res.code) {
                                        case "missing-config": return fail("missing-config", {message: res.message});
                                        case "api-error": return fail("api-error", {message: res.message});
                                        case "invalid-image": return fail("invalid-image", {message: res.message});
                                        case "storage-failed": return fail("storage-failed", {message: res.message});
                                    }
                                }
                                return ok({
                                    renderId: res.renderId,
                                    mimeType: res.mimeType,
                                    byteLength: res.bytes.byteLength,
                                    promptUsed: res.promptUsed,
                                    suggestedFileName: res.suggestedFileName,
                                });
                            },
                            readRenderChunk: async ({renderId, offset, length}, {ok, fail, signal}) => {
                                const safeId = sanitizeId(renderId);
                                let entry = renderCache.get(safeId);
                                if (!entry) {
                                    const disk = await files.read(USER_SCHEME + RENDER_CACHE_DIR + "/" + safeId + ".bin", {signal});
                                    if (!disk.ok) return fail("not-found", {message: "渲染缓存不存在或已过期"});
                                    entry = {bytes: disk.value.bytes, mimeType: "image/png"};
                                    renderCache.set(safeId, entry);
                                }
                                const totalBytes = entry.bytes.byteLength;
                                const end = Math.min(totalBytes, offset + length);
                                const slice = offset >= totalBytes ? new Uint8Array(0) : entry.bytes.subarray(offset, end);
                                return ok({
                                    chunkBase64: bytesToBase64(slice),
                                    totalBytes,
                                    eof: end >= totalBytes,
                                });
                            },
                        },
                    })),
                ],
                rawContributions: {
                    [TOOLS_POINT]: {
                        [LIST_MAPS_TOOL_ID]: listMapsImpl,
                        [GET_MAP_TOOL_ID]: getMapImpl,
                        [MEASURE_TOOL_ID]: measureImpl,
                        [UPSERT_PIN_TOOL_ID]: upsertPinImpl,
                        [UPSERT_ROUTE_TOOL_ID]: upsertRouteImpl,
                        [UPSERT_TERRAIN_TOOL_ID]: upsertTerrainImpl,
                        [UPSERT_REGION_TOOL_ID]: upsertRegionImpl,
                        [UPSERT_RIVER_TOOL_ID]: upsertRiverImpl,
                        [RENDER_AI_MAP_TOOL_ID]: renderAiMapImpl,
                    },
                },
            };
        },
    }),
]);
