import {computed, ref} from "vue";

import {compileAiMapPrompt, DEFAULT_AI_MAP_CONFIG, pickClosestAspectRatio} from "../shared/ai-prompt";
import type {
    AiMapConfig,
    AiMapStyle,
    AiRenderMode,
    AiRenderOutput,
    AiRenderRequest,
    FactionRegion,
    MapDocument,
    MapIndexEntry,
    MapPin,
    MapPoint,
    MapRiver,
    MapRoute,
    PinIcon,
    TerrainBlock,
    TerrainKind,
} from "../shared/contracts";
import {
    clamp01,
    generateSampleTerrains,
    isVisibleAtChapter,
    polylineDistance,
} from "../shared/geometry";
import {
    createEmptyMap,
    FACTION_SWATCHES,
    PIN_ICON_MAP,
    TERRAIN_PRESET_MAP,
} from "../shared/presets";

export type AtlasTool = "pan" | "select" | "pin" | "terrain" | "river" | "region" | "route" | "measure";

export type AtlasSelection =
    | {kind: "terrain"; id: string}
    | {kind: "river"; id: string}
    | {kind: "region"; id: string}
    | {kind: "route"; id: string}
    | {kind: "pin"; id: string}
    | null;

export interface LayerVisibility {
    background: boolean;
    grid: boolean;
    terrains: boolean;
    rivers: boolean;
    regions: boolean;
    routes: boolean;
    pins: boolean;
    labels: boolean;
    routeLabels: boolean;
}

export interface AiRenderPreview extends AiRenderOutput {
    previewUrl: string;
    mode: AiRenderMode;
    style: AiMapStyle;
    savedPath: string | null;
}

export interface AtlasBridge {
    listMaps(): Promise<{ok: true; maps: MapIndexEntry[]} | {ok: false; message: string}>;
    loadMap(id: string): Promise<{ok: true; doc: MapDocument} | {ok: false; message: string}>;
    saveMap(doc: MapDocument): Promise<{ok: true; updatedAt: string} | {ok: false; message: string}>;
    deleteMap(id: string): Promise<{ok: true} | {ok: false; message: string}>;
    listProjectImages(): Promise<string[]>;
    readImageDataUrl(relPath: string): Promise<{ok: true; dataUrl: string} | {ok: false; message: string}>;
    saveCachedRender(renderId: string, targetDir: "maps" | "illustrations", fileName: string): Promise<{ok: true; relativePath: string} | {ok: false; message: string}>;
    saveExportPng(fileName: string, pngBase64: string): Promise<{ok: true; relativePath: string} | {ok: false; message: string}>;
    listMarkdownFiles(): Promise<string[]>;
    getAiConfig(): Promise<{ok: true; config: AiMapConfig} | {ok: false; message: string}>;
    saveAiConfig(config: AiMapConfig): Promise<{ok: true} | {ok: false; message: string}>;
    renderAiMap(req: AiRenderRequest, signal?: AbortSignal): Promise<{ok: true; output: AiRenderOutput} | {ok: false; message: string}>;
    readRenderChunk(renderId: string, offset: number, length: number): Promise<
        {ok: true; value: {chunkBase64: string; totalBytes: number; eof: boolean}} | {ok: false; message: string}
    >;
}

const CHUNK_SIZE = 256 * 1024;

function clone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T;
}

function makeUid(prefix: string): string {
    return prefix + "-" + String(Date.now()).slice(-6) + "-" + Math.random().toString(36).slice(2, 6);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
}

const MAX_UNDO = 30;

export function createAtlasStore(bridge: AtlasBridge) {
    const ready = ref(false);
    const loading = ref(false);
    const saving = ref(false);
    const errorMessage = ref<string | null>(null);
    const statusMessage = ref<string | null>(null);

    const maps = ref<MapIndexEntry[]>([]);
    const currentMap = ref<MapDocument | null>(null);
    const savedSnapshot = ref("");

    const projectImages = ref<string[]>([]);
    const projectMdFiles = ref<string[]>([]);
    const backgroundDataUrl = ref<string | null>(null);

    // AI Renderer state (Nano Banana / Gemini + OpenAI Compatible)
    const aiConfig = ref<AiMapConfig>({...DEFAULT_AI_MAP_CONFIG});
    const aiConfigSaving = ref(false);
    const aiRendering = ref(false);
    const aiRenderMode = ref<AiRenderMode>("clean-base");
    const aiStyle = ref<AiMapStyle>("parchment-ink");
    const aiCustomInstructions = ref("");
    const aiRefineExisting = ref(false);
    const aiAutoHideTerrains = ref(true);
    const lastAiRender = ref<AiRenderPreview | null>(null);
    let aiAbortController: AbortController | null = null;

    // Interactive editor state
    const activeTool = ref<AtlasTool>("pan");
    const locked = ref(false);
    const activeTerrainKind = ref<TerrainKind>("land");
    const activePinIcon = ref<PinIcon>("city");
    const activeFactionColor = ref<string>(FACTION_SWATCHES[0]!);
    const activeRouteColor = ref<string>("#b91c1c");
    const activeRiverColor = ref<string>("#3b82b6");

    const selection = ref<AtlasSelection>(null);
    const draftPoints = ref<MapPoint[]>([]);
    const measurePoints = ref<MapPoint[]>([]);

    // Chapter timeline filter
    const timelineEnabled = ref(false);
    const activeChapter = ref(1);

    // Layer visibility toggles
    const layers = ref<LayerVisibility>({
        background: true,
        grid: true,
        terrains: true,
        rivers: true,
        regions: true,
        routes: true,
        pins: true,
        labels: true,
        routeLabels: false,
    });

    const undoStack = ref<string[]>([]);
    const redoStack = ref<string[]>([]);
    let ignoreSelfEventsUntil = 0;

    const dirty = computed(() => {
        if (!currentMap.value) return false;
        return JSON.stringify(currentMap.value) !== savedSnapshot.value;
    });

    const canUndo = computed(() => undoStack.value.length > 0);
    const canRedo = computed(() => redoStack.value.length > 0);
    const chapterFilter = computed<number | null>(() => (timelineEnabled.value ? activeChapter.value : null));

    const maxChapter = computed(() => {
        const m = currentMap.value;
        if (!m) return 50;
        let hi = 20;
        for (const p of m.pins) {
            if (typeof p.fromChapter === "number") hi = Math.max(hi, p.fromChapter);
            if (typeof p.toChapter === "number") hi = Math.max(hi, p.toChapter);
        }
        for (const r of m.regions) {
            if (typeof r.fromChapter === "number") hi = Math.max(hi, r.fromChapter);
            if (typeof r.toChapter === "number") hi = Math.max(hi, r.toChapter);
        }
        for (const r of m.routes) {
            if (typeof r.fromChapter === "number") hi = Math.max(hi, r.fromChapter);
            if (typeof r.toChapter === "number") hi = Math.max(hi, r.toChapter);
        }
        return hi;
    });

    const visibleRegions = computed(() => {
        const m = currentMap.value;
        if (!m) return [];
        return m.regions.filter((r) => isVisibleAtChapter(r, chapterFilter.value));
    });

    const visibleRoutes = computed(() => {
        const m = currentMap.value;
        if (!m) return [];
        return m.routes.filter((r) => isVisibleAtChapter(r, chapterFilter.value));
    });

    const visiblePins = computed(() => {
        const m = currentMap.value;
        if (!m) return [];
        return m.pins.filter((p) => isVisibleAtChapter(p, chapterFilter.value));
    });

    const selectedTerrain = computed<TerrainBlock | null>(() => {
        if (selection.value?.kind !== "terrain" || !currentMap.value) return null;
        return currentMap.value.terrains.find((t) => t.id === selection.value!.id) ?? null;
    });

    const selectedRiver = computed<MapRiver | null>(() => {
        if (selection.value?.kind !== "river" || !currentMap.value) return null;
        return (currentMap.value.rivers ?? []).find((r) => r.id === selection.value!.id) ?? null;
    });

    const selectedRegion = computed<FactionRegion | null>(() => {
        if (selection.value?.kind !== "region" || !currentMap.value) return null;
        return currentMap.value.regions.find((r) => r.id === selection.value!.id) ?? null;
    });

    const selectedRoute = computed<MapRoute | null>(() => {
        if (selection.value?.kind !== "route" || !currentMap.value) return null;
        return currentMap.value.routes.find((r) => r.id === selection.value!.id) ?? null;
    });

    const selectedPin = computed<MapPin | null>(() => {
        if (selection.value?.kind !== "pin" || !currentMap.value) return null;
        return currentMap.value.pins.find((p) => p.id === selection.value!.id) ?? null;
    });

    const compiledAiPromptPreview = computed(() => {
        if (!currentMap.value) return "";
        return compileAiMapPrompt({
            map: currentMap.value,
            mode: aiRenderMode.value,
            style: aiStyle.value,
            hasSketch: !aiRefineExisting.value,
            refineExisting: aiRefineExisting.value && Boolean(backgroundDataUrl.value),
            customInstructions: aiCustomInstructions.value,
        });
    });

    function pushUndoSnapshot(): void {
        if (!currentMap.value) return;
        const snap = JSON.stringify(currentMap.value);
        if (undoStack.value[undoStack.value.length - 1] === snap) return;
        undoStack.value = [...undoStack.value.slice(-(MAX_UNDO - 1)), snap];
        redoStack.value = [];
    }

    function undo(): void {
        if (!currentMap.value || undoStack.value.length === 0) return;
        const prev = undoStack.value[undoStack.value.length - 1]!;
        redoStack.value = [...redoStack.value, JSON.stringify(currentMap.value)];
        undoStack.value = undoStack.value.slice(0, -1);
        currentMap.value = JSON.parse(prev) as MapDocument;
        draftPoints.value = [];
    }

    function redo(): void {
        if (!currentMap.value || redoStack.value.length === 0) return;
        const next = redoStack.value[redoStack.value.length - 1]!;
        undoStack.value = [...undoStack.value, JSON.stringify(currentMap.value)];
        redoStack.value = redoStack.value.slice(0, -1);
        currentMap.value = JSON.parse(next) as MapDocument;
        draftPoints.value = [];
    }

    async function loadBackgroundPreview(relPath: string | null | undefined): Promise<void> {
        if (!relPath) {
            backgroundDataUrl.value = null;
            return;
        }
        const res = await bridge.readImageDataUrl(relPath);
        if (res.ok) {
            backgroundDataUrl.value = res.dataUrl;
        } else {
            backgroundDataUrl.value = null;
            errorMessage.value = "底图加载失败：" + res.message;
        }
    }

    async function loadAiConfig(): Promise<void> {
        const res = await bridge.getAiConfig();
        if (res.ok) {
            aiConfig.value = {...res.config};
            aiStyle.value = res.config.defaultStyle;
            aiRenderMode.value = res.config.defaultMode;
        }
    }

    async function saveAiConfig(): Promise<boolean> {
        aiConfigSaving.value = true;
        errorMessage.value = null;
        const payload: AiMapConfig = {
            ...aiConfig.value,
            defaultStyle: aiStyle.value,
            defaultMode: aiRenderMode.value,
        };
        const res = await bridge.saveAiConfig(payload);
        aiConfigSaving.value = false;
        if (!res.ok) {
            errorMessage.value = "保存 AI 配置失败：" + res.message;
            return false;
        }
        aiConfig.value = payload;
        statusMessage.value = "Nano Banana / AI 地图渲染配置已保存";
        return true;
    }

    async function fetchRenderBlob(renderId: string, mimeType: string): Promise<{ok: true; previewUrl: string} | {ok: false; message: string}> {
        const parts: Uint8Array<ArrayBuffer>[] = [];
        let offset = 0;
        while (true) {
            const res = await bridge.readRenderChunk(renderId, offset, CHUNK_SIZE);
            if (!res.ok) return {ok: false, message: res.message};
            if (res.value.chunkBase64) {
                const bytes = base64ToBytes(res.value.chunkBase64);
                parts.push(bytes);
                offset += bytes.byteLength;
            }
            if (res.value.eof || res.value.chunkBase64 === "") break;
        }
        const blob = new Blob(parts, {type: mimeType || "image/png"});
        return {ok: true, previewUrl: URL.createObjectURL(blob)};
    }

    function cancelAiRender(): void {
        if (aiAbortController) {
            aiAbortController.abort();
            aiAbortController = null;
        }
    }

    async function runAiRender(sketchBase64?: string): Promise<void> {
        const map = currentMap.value;
        if (!map || aiRendering.value) return;
        errorMessage.value = null;
        statusMessage.value = null;

        // Auto-save AI config if edited
        await saveAiConfig();

        aiRendering.value = true;
        const controller = new AbortController();
        aiAbortController = controller;

        let existingBgBase64: string | undefined;
        let existingBgMime: string | undefined;
        if (aiRefineExisting.value && backgroundDataUrl.value) {
            const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(backgroundDataUrl.value);
            if (m) {
                existingBgMime = m[1];
                existingBgBase64 = m[2];
            }
        }

        try {
            const res = await bridge.renderAiMap({
                map: clone(map),
                mode: aiRenderMode.value,
                style: aiStyle.value,
                customInstructions: aiCustomInstructions.value.trim() || undefined,
                sketchBase64: aiRefineExisting.value && existingBgBase64 ? undefined : sketchBase64,
                existingBgBase64,
                existingBgMime,
                refineExisting: aiRefineExisting.value && Boolean(existingBgBase64),
                aspectRatio: pickClosestAspectRatio(map.width, map.height),
                imageSize: aiConfig.value.imageSize,
            }, controller.signal);

            if (controller.signal.aborted) {
                statusMessage.value = "已取消 AI 地图渲染";
                return;
            }
            if (!res.ok) {
                errorMessage.value = res.message;
                return;
            }

            const loaded = await fetchRenderBlob(res.output.renderId, res.output.mimeType);
            if (!loaded.ok) {
                errorMessage.value = "读取渲染结果失败：" + loaded.message;
                return;
            }

            if (lastAiRender.value?.previewUrl) {
                URL.revokeObjectURL(lastAiRender.value.previewUrl);
            }

            lastAiRender.value = {
                ...res.output,
                previewUrl: loaded.previewUrl,
                mode: aiRenderMode.value,
                style: aiStyle.value,
                savedPath: null,
            };

            if (aiRenderMode.value === "clean-base") {
                // Auto-save into project://maps/ and apply as map background
                await applyLastRenderAsBase();
            } else {
                // Auto-save publication map into project://插图/
                await saveLastRenderToIllustrations();
            }
        } finally {
            aiAbortController = null;
            aiRendering.value = false;
        }
    }

    async function applyLastRenderAsBase(): Promise<void> {
        const cur = lastAiRender.value;
        const map = currentMap.value;
        if (!cur || !map) return;
        const saved = await bridge.saveCachedRender(cur.renderId, "maps", cur.suggestedFileName);
        if (!saved.ok) {
            errorMessage.value = "写入底图失败：" + saved.message;
            return;
        }
        lastAiRender.value = {...cur, savedPath: saved.relativePath};
        await setBackgroundImage(saved.relativePath);
        if (aiAutoHideTerrains.value) {
            layers.value = {...layers.value, terrains: false, rivers: false};
        }
        await saveCurrentMap();
        await refreshProjectAssets();
        statusMessage.value = "已设为写实底图（" + saved.relativePath + "），交互图钉/势力/行军线已精准叠加";
    }

    async function saveLastRenderToIllustrations(): Promise<void> {
        const cur = lastAiRender.value;
        if (!cur) return;
        const saved = await bridge.saveCachedRender(cur.renderId, "illustrations", cur.suggestedFileName);
        if (!saved.ok) {
            errorMessage.value = "保存至插图目录失败：" + saved.message;
            return;
        }
        lastAiRender.value = {...cur, savedPath: saved.relativePath};
        await refreshProjectAssets();
        statusMessage.value = "出版级手绘地图已保存至 project://" + saved.relativePath;
    }

    async function refreshProjectAssets(): Promise<void> {
        const [imgs, mds] = await Promise.all([
            bridge.listProjectImages(),
            bridge.listMarkdownFiles(),
        ]);
        projectImages.value = imgs;
        projectMdFiles.value = mds;
    }

    async function refreshMapList(selectId?: string): Promise<void> {
        loading.value = true;
        errorMessage.value = null;
        const res = await bridge.listMaps();
        loading.value = false;
        if (!res.ok) {
            errorMessage.value = res.message;
            ready.value = true;
            return;
        }
        maps.value = res.maps;
        ready.value = true;

        const targetId = selectId ?? currentMap.value?.id ?? res.maps[0]?.id;
        if (targetId && res.maps.some((m) => m.id === targetId)) {
            await openMap(targetId);
        } else if (res.maps.length === 0) {
            currentMap.value = null;
            savedSnapshot.value = "";
            backgroundDataUrl.value = null;
        }
    }

    async function openMap(id: string): Promise<void> {
        loading.value = true;
        errorMessage.value = null;
        const res = await bridge.loadMap(id);
        loading.value = false;
        if (!res.ok) {
            errorMessage.value = res.message;
            return;
        }
        const normalized: MapDocument = {...res.doc, rivers: Array.isArray(res.doc.rivers) ? res.doc.rivers : []};
        currentMap.value = normalized;
        savedSnapshot.value = JSON.stringify(normalized);
        undoStack.value = [];
        redoStack.value = [];
        selection.value = null;
        draftPoints.value = [];
        measurePoints.value = [];
        const hasBg = Boolean(normalized.backgroundImage);
        layers.value = {
            ...layers.value,
            background: true,
            terrains: !hasBg,
            rivers: !hasBg,
        };
        await loadBackgroundPreview(normalized.backgroundImage);
    }

    async function createMap(name: string, withStarterContinent: boolean): Promise<boolean> {
        const trimmed = name.trim() || "新世界大陆";
        const id = "map-" + String(Date.now()).slice(-7);
        const doc = createEmptyMap(id, trimmed);
        if (withStarterContinent) {
            doc.terrains = generateSampleTerrains(Date.now());
        }
        currentMap.value = doc;
        undoStack.value = [];
        redoStack.value = [];
        selection.value = null;
        draftPoints.value = [];
        backgroundDataUrl.value = null;
        layers.value = {...layers.value, terrains: true, rivers: true};
        const ok = await saveCurrentMap();
        if (ok) {
            statusMessage.value = withStarterContinent
                ? `已新建地图「${trimmed}」并生成初始大陆地形块`
                : `已新建空白海洋地图「${trimmed}」`;
        }
        return ok;
    }

    async function saveCurrentMap(): Promise<boolean> {
        if (!currentMap.value) return false;
        saving.value = true;
        errorMessage.value = null;
        ignoreSelfEventsUntil = Date.now() + 1500;
        const payload = clone(currentMap.value);
        const res = await bridge.saveMap(payload);
        saving.value = false;
        if (!res.ok) {
            errorMessage.value = "保存地图失败：" + res.message;
            return false;
        }
        currentMap.value = {...payload, updatedAt: res.updatedAt};
        savedSnapshot.value = JSON.stringify(currentMap.value);
        statusMessage.value = "地图已保存至 project://maps/" + currentMap.value.id + ".map.json";
        const listRes = await bridge.listMaps();
        if (listRes.ok) maps.value = listRes.maps;
        return true;
    }

    async function deleteCurrentMap(): Promise<void> {
        if (!currentMap.value) return;
        const target = currentMap.value;
        ignoreSelfEventsUntil = Date.now() + 1500;
        const res = await bridge.deleteMap(target.id);
        if (!res.ok) {
            errorMessage.value = "删除地图失败：" + res.message;
            return;
        }
        currentMap.value = null;
        savedSnapshot.value = "";
        selection.value = null;
        backgroundDataUrl.value = null;
        statusMessage.value = `已删除地图「${target.name}」`;
        await refreshMapList();
    }

    async function setBackgroundImage(relPath: string | null): Promise<void> {
        if (!currentMap.value) return;
        pushUndoSnapshot();
        currentMap.value = {...currentMap.value, backgroundImage: relPath || null};
        if (!relPath) {
            layers.value = {...layers.value, terrains: true, rivers: true};
        }
        await loadBackgroundPreview(relPath);
    }

    function generateStarterContinent(): void {
        if (!currentMap.value) return;
        pushUndoSnapshot();
        const generated = generateSampleTerrains(Date.now());
        currentMap.value = {
            ...currentMap.value,
            terrains: [...currentMap.value.terrains, ...generated],
        };
        layers.value = {...layers.value, terrains: true};
        statusMessage.value = "已生成一组自然海岸线大陆地形块（可继续拖拽顶点修改或用 Nano Banana 渲染）";
    }

    function setTool(tool: AtlasTool): void {
        activeTool.value = tool;
        draftPoints.value = [];
        if (tool !== "measure") measurePoints.value = [];
        if (tool === "terrain") layers.value = {...layers.value, terrains: true};
        if (tool === "river") layers.value = {...layers.value, rivers: true};
    }

    function addDraftPoint(pt: MapPoint): void {
        const clean = {x: clamp01(pt.x), y: clamp01(pt.y)};
        if (activeTool.value === "measure") {
            measurePoints.value = [...measurePoints.value, clean];
            return;
        }
        draftPoints.value = [...draftPoints.value, clean];
    }

    function popDraftPoint(): void {
        if (activeTool.value === "measure") {
            measurePoints.value = measurePoints.value.slice(0, -1);
            return;
        }
        draftPoints.value = draftPoints.value.slice(0, -1);
    }

    function cancelDraft(): void {
        draftPoints.value = [];
        measurePoints.value = [];
    }

    function commitDraft(): void {
        const map = currentMap.value;
        if (!map) return;
        const pts = draftPoints.value;

        if (activeTool.value === "terrain") {
            if (pts.length < 3) {
                errorMessage.value = "绘制地形块至少需要 3 个顶点";
                return;
            }
            pushUndoSnapshot();
            const preset = TERRAIN_PRESET_MAP.get(activeTerrainKind.value)!;
            const block: TerrainBlock = {
                id: makeUid("ter"),
                name: preset.label.split(" / ")[0]! + " #" + String(map.terrains.length + 1),
                kind: preset.kind,
                polygon: clone(pts),
                color: preset.defaultColor,
                opacity: preset.defaultOpacity,
                smooth: true,
                showLabel: preset.kind !== "land",
            };
            currentMap.value = {...map, terrains: [...map.terrains, block]};
            selection.value = {kind: "terrain", id: block.id};
            draftPoints.value = [];
            errorMessage.value = null;
            return;
        }

        if (activeTool.value === "river") {
            if (pts.length < 2) {
                errorMessage.value = "绘制河流至少需要 2 个点";
                return;
            }
            pushUndoSnapshot();
            const curRivers = map.rivers ?? [];
            const river: MapRiver = {
                id: makeUid("riv"),
                name: "河流 #" + String(curRivers.length + 1),
                points: clone(pts),
                color: activeRiverColor.value,
                width: 5,
                smooth: true,
                showLabel: true,
                notes: "",
            };
            currentMap.value = {...map, rivers: [...curRivers, river]};
            selection.value = {kind: "river", id: river.id};
            draftPoints.value = [];
            errorMessage.value = null;
            return;
        }

        if (activeTool.value === "region") {
            if (pts.length < 3) {
                errorMessage.value = "绘制势力疆域至少需要 3 个顶点";
                return;
            }
            pushUndoSnapshot();
            const color = activeFactionColor.value;
            const reg: FactionRegion = {
                id: makeUid("reg"),
                name: "势力疆域 #" + String(map.regions.length + 1),
                polygon: clone(pts),
                fillColor: color,
                strokeColor: color,
                opacity: 0.28,
                dashed: false,
                smooth: true,
                fromChapter: timelineEnabled.value ? activeChapter.value : null,
                toChapter: null,
                notes: "",
            };
            currentMap.value = {...map, regions: [...map.regions, reg]};
            selection.value = {kind: "region", id: reg.id};
            draftPoints.value = [];
            errorMessage.value = null;
            return;
        }

        if (activeTool.value === "route") {
            if (pts.length < 2) {
                errorMessage.value = "绘制行军路线至少需要 2 个点";
                return;
            }
            pushUndoSnapshot();
            const route: MapRoute = {
                id: makeUid("rte"),
                name: "行军路线 #" + String(map.routes.length + 1),
                points: clone(pts),
                color: activeRouteColor.value,
                width: 3.5,
                style: "dashed",
                arrow: true,
                smooth: true,
                travelModeId: map.travelModes[0]?.id,
                fromChapter: timelineEnabled.value ? activeChapter.value : null,
                toChapter: null,
                notes: "",
            };
            currentMap.value = {...map, routes: [...map.routes, route]};
            selection.value = {kind: "route", id: route.id};
            draftPoints.value = [];
            errorMessage.value = null;
        }
    }

    function placePinAt(pt: MapPoint): void {
        const map = currentMap.value;
        if (!map) return;
        pushUndoSnapshot();
        const meta = PIN_ICON_MAP.get(activePinIcon.value)!;
        const pin: MapPin = {
            id: makeUid("pin"),
            name: meta.label.split(" / ")[0]! + " #" + String(map.pins.length + 1),
            x: clamp01(pt.x),
            y: clamp01(pt.y),
            icon: meta.id,
            color: meta.defaultColor,
            faction: "",
            summary: "",
            linkedFile: "",
            fromChapter: timelineEnabled.value ? activeChapter.value : null,
            toChapter: null,
        };
        currentMap.value = {...map, pins: [...map.pins, pin]};
        selection.value = {kind: "pin", id: pin.id};
    }

    function movePin(pinId: string, pt: MapPoint, recordUndo = false): void {
        const map = currentMap.value;
        if (!map) return;
        if (recordUndo) pushUndoSnapshot();
        currentMap.value = {
            ...map,
            pins: map.pins.map((p) => p.id === pinId ? {...p, x: clamp01(pt.x), y: clamp01(pt.y)} : p),
        };
    }

    function moveVertex(
        kind: "terrain" | "river" | "region" | "route",
        itemId: string,
        vertexIndex: number,
        pt: MapPoint,
    ): void {
        const map = currentMap.value;
        if (!map) return;
        const clean = {x: clamp01(pt.x), y: clamp01(pt.y)};
        if (kind === "terrain") {
            currentMap.value = {
                ...map,
                terrains: map.terrains.map((t) => {
                    if (t.id !== itemId) return t;
                    const poly = [...t.polygon];
                    if (poly[vertexIndex]) poly[vertexIndex] = clean;
                    return {...t, polygon: poly};
                }),
            };
        } else if (kind === "river") {
            currentMap.value = {
                ...map,
                rivers: (map.rivers ?? []).map((r) => {
                    if (r.id !== itemId) return r;
                    const pts = [...r.points];
                    if (pts[vertexIndex]) pts[vertexIndex] = clean;
                    return {...r, points: pts};
                }),
            };
        } else if (kind === "region") {
            currentMap.value = {
                ...map,
                regions: map.regions.map((r) => {
                    if (r.id !== itemId) return r;
                    const poly = [...r.polygon];
                    if (poly[vertexIndex]) poly[vertexIndex] = clean;
                    return {...r, polygon: poly};
                }),
            };
        } else {
            currentMap.value = {
                ...map,
                routes: map.routes.map((r) => {
                    if (r.id !== itemId) return r;
                    const pts = [...r.points];
                    if (pts[vertexIndex]) pts[vertexIndex] = clean;
                    return {...r, points: pts};
                }),
            };
        }
    }

    function insertVertex(
        kind: "terrain" | "river" | "region" | "route",
        itemId: string,
        insertAfterIndex: number,
        pt: MapPoint,
    ): void {
        const map = currentMap.value;
        if (!map) return;
        pushUndoSnapshot();
        const clean = {x: clamp01(pt.x), y: clamp01(pt.y)};
        const spliceInsert = (arr: MapPoint[]) => {
            const copy = [...arr];
            copy.splice(insertAfterIndex + 1, 0, clean);
            return copy;
        };
        if (kind === "terrain") {
            currentMap.value = {...map, terrains: map.terrains.map((t) => t.id === itemId ? {...t, polygon: spliceInsert(t.polygon)} : t)};
        } else if (kind === "river") {
            currentMap.value = {...map, rivers: (map.rivers ?? []).map((r) => r.id === itemId ? {...r, points: spliceInsert(r.points)} : r)};
        } else if (kind === "region") {
            currentMap.value = {...map, regions: map.regions.map((r) => r.id === itemId ? {...r, polygon: spliceInsert(r.polygon)} : r)};
        } else {
            currentMap.value = {...map, routes: map.routes.map((r) => r.id === itemId ? {...r, points: spliceInsert(r.points)} : r)};
        }
    }

    function removeVertex(
        kind: "terrain" | "river" | "region" | "route",
        itemId: string,
        vertexIndex: number,
    ): void {
        const map = currentMap.value;
        if (!map) return;
        const minLen = kind === "route" || kind === "river" ? 2 : 3;
        if (kind === "terrain") {
            const target = map.terrains.find((t) => t.id === itemId);
            if (!target || target.polygon.length <= minLen) return;
            pushUndoSnapshot();
            currentMap.value = {...map, terrains: map.terrains.map((t) => t.id === itemId ? {...t, polygon: t.polygon.filter((_, i) => i !== vertexIndex)} : t)};
        } else if (kind === "river") {
            const target = (map.rivers ?? []).find((r) => r.id === itemId);
            if (!target || target.points.length <= minLen) return;
            pushUndoSnapshot();
            currentMap.value = {...map, rivers: (map.rivers ?? []).map((r) => r.id === itemId ? {...r, points: r.points.filter((_, i) => i !== vertexIndex)} : r)};
        } else if (kind === "region") {
            const target = map.regions.find((r) => r.id === itemId);
            if (!target || target.polygon.length <= minLen) return;
            pushUndoSnapshot();
            currentMap.value = {...map, regions: map.regions.map((r) => r.id === itemId ? {...r, polygon: r.polygon.filter((_, i) => i !== vertexIndex)} : r)};
        } else {
            const target = map.routes.find((r) => r.id === itemId);
            if (!target || target.points.length <= minLen) return;
            pushUndoSnapshot();
            currentMap.value = {...map, routes: map.routes.map((r) => r.id === itemId ? {...r, points: r.points.filter((_, i) => i !== vertexIndex)} : r)};
        }
    }

    function reorderTerrain(id: string, delta: -1 | 1): void {
        const map = currentMap.value;
        if (!map) return;
        const idx = map.terrains.findIndex((t) => t.id === id);
        const nextIdx = idx + delta;
        if (idx < 0 || nextIdx < 0 || nextIdx >= map.terrains.length) return;
        pushUndoSnapshot();
        const arr = [...map.terrains];
        const [item] = arr.splice(idx, 1);
        arr.splice(nextIdx, 0, item!);
        currentMap.value = {...map, terrains: arr};
    }

    function deleteSelected(): void {
        const map = currentMap.value;
        const sel = selection.value;
        if (!map || !sel) return;
        pushUndoSnapshot();
        if (sel.kind === "terrain") {
            currentMap.value = {...map, terrains: map.terrains.filter((t) => t.id !== sel.id)};
        } else if (sel.kind === "river") {
            currentMap.value = {...map, rivers: (map.rivers ?? []).filter((r) => r.id !== sel.id)};
        } else if (sel.kind === "region") {
            currentMap.value = {...map, regions: map.regions.filter((r) => r.id !== sel.id)};
        } else if (sel.kind === "route") {
            currentMap.value = {...map, routes: map.routes.filter((r) => r.id !== sel.id)};
        } else if (sel.kind === "pin") {
            currentMap.value = {...map, pins: map.pins.filter((p) => p.id !== sel.id)};
        }
        selection.value = null;
    }

    function deleteItemByKind(kind: "terrain" | "river" | "region" | "route" | "pin", id: string): void {
        const map = currentMap.value;
        if (!map) return;
        pushUndoSnapshot();
        if (kind === "terrain") {
            currentMap.value = {...map, terrains: map.terrains.filter((t) => t.id !== id)};
        } else if (kind === "river") {
            currentMap.value = {...map, rivers: (map.rivers ?? []).filter((r) => r.id !== id)};
        } else if (kind === "region") {
            currentMap.value = {...map, regions: map.regions.filter((r) => r.id !== id)};
        } else if (kind === "route") {
            currentMap.value = {...map, routes: map.routes.filter((r) => r.id !== id)};
        } else if (kind === "pin") {
            currentMap.value = {...map, pins: map.pins.filter((p) => p.id !== id)};
        }
        if (selection.value?.kind === kind && selection.value.id === id) {
            selection.value = null;
        }
    }

    function clearAllTerrains(): void {
        const map = currentMap.value;
        if (!map || (map.terrains.length === 0 && (map.rivers?.length ?? 0) === 0)) return;
        pushUndoSnapshot();
        currentMap.value = {...map, terrains: [], rivers: []};
        if (selection.value?.kind === "terrain" || selection.value?.kind === "river") {
            selection.value = null;
        }
        statusMessage.value = "已清空全部矢量地形草图与河流（可按 Ctrl+Z 撤销）";
    }

    async function exportSvgToProjectPng(svgElement: SVGSVGElement): Promise<void> {
        const map = currentMap.value;
        if (!map) return;
        errorMessage.value = null;
        try {
            const cloned = svgElement.cloneNode(true) as SVGSVGElement;
            cloned.setAttribute("xmlns", "http://www.w3.org/2000/svg");
            cloned.setAttribute("width", String(map.width));
            cloned.setAttribute("height", String(map.height));
            cloned.querySelectorAll("[data-export-ignore='true']").forEach((el) => el.remove());

            const xml = new XMLSerializer().serializeToString(cloned);
            const svgBlob = new Blob([xml], {type: "image/svg+xml;charset=utf-8"});
            const svgUrl = URL.createObjectURL(svgBlob);

            const canvas = document.createElement("canvas");
            canvas.width = map.width;
            canvas.height = map.height;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
                URL.revokeObjectURL(svgUrl);
                errorMessage.value = "无法创建 Canvas 上下文";
                return;
            }
            const loadImg = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = (e) => reject(e);
                img.src = url;
            });
            try {
                const svgImg = await loadImg(svgUrl);
                ctx.drawImage(svgImg, 0, 0, map.width, map.height);
            } finally {
                URL.revokeObjectURL(svgUrl);
            }
            const b64 = canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
            const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
            const fileName = map.name + "-" + stamp + ".png";
            const saved = await bridge.saveExportPng(fileName, b64);
            if (!saved.ok) {
                errorMessage.value = "导出 PNG 失败：" + saved.message;
                return;
            }
            statusMessage.value = "地图已导出至 " + saved.relativePath;
        } catch (err) {
            errorMessage.value = "导出 PNG 失败：" + (err instanceof Error ? err.message : String(err));
        }
    }

    async function handleExternalChange(mapId: string): Promise<void> {
        if (Date.now() < ignoreSelfEventsUntil) return;
        const listRes = await bridge.listMaps();
        if (listRes.ok) maps.value = listRes.maps;
        if (currentMap.value?.id === mapId && !dirty.value) {
            await openMap(mapId);
        }
    }

    async function loadInitial(): Promise<void> {
        await Promise.all([refreshMapList(), refreshProjectAssets(), loadAiConfig()]);
    }

    const selectedRouteDistance = computed(() => {
        if (!selectedRoute.value || !currentMap.value) return 0;
        return polylineDistance(selectedRoute.value.points, currentMap.value);
    });

    const measureTotalDistance = computed(() => {
        if (!currentMap.value || measurePoints.value.length < 2) return 0;
        return polylineDistance(measurePoints.value, currentMap.value);
    });

    return {
        ready,
        loading,
        saving,
        dirty,
        errorMessage,
        statusMessage,
        maps,
        currentMap,
        projectImages,
        projectMdFiles,
        backgroundDataUrl,
        aiConfig,
        aiConfigSaving,
        aiRendering,
        aiRenderMode,
        aiStyle,
        aiCustomInstructions,
        aiRefineExisting,
        aiAutoHideTerrains,
        lastAiRender,
        compiledAiPromptPreview,
        activeTool,
        locked,
        activeTerrainKind,
        activePinIcon,
        activeFactionColor,
        activeRouteColor,
        activeRiverColor,
        selection,
        draftPoints,
        measurePoints,
        timelineEnabled,
        activeChapter,
        maxChapter,
        layers,
        canUndo,
        canRedo,
        visibleRegions,
        visibleRoutes,
        visiblePins,
        selectedTerrain,
        selectedRiver,
        selectedRegion,
        selectedRoute,
        selectedPin,
        selectedRouteDistance,
        measureTotalDistance,
        loadInitial,
        refreshMapList,
        refreshProjectAssets,
        openMap,
        createMap,
        saveCurrentMap,
        deleteCurrentMap,
        setBackgroundImage,
        generateStarterContinent,
        setTool,
        addDraftPoint,
        popDraftPoint,
        cancelDraft,
        commitDraft,
        placePinAt,
        movePin,
        moveVertex,
        insertVertex,
        removeVertex,
        reorderTerrain,
        deleteSelected,
        deleteItemByKind,
        clearAllTerrains,
        pushUndoSnapshot,
        undo,
        redo,
        exportSvgToProjectPng,
        saveAiConfig,
        runAiRender,
        cancelAiRender,
        applyLastRenderAsBase,
        saveLastRenderToIllustrations,
        handleExternalChange,
        dispose: () => {
            if (aiAbortController) {
                aiAbortController.abort();
                aiAbortController = null;
            }
            if (lastAiRender.value?.previewUrl) {
                URL.revokeObjectURL(lastAiRender.value.previewUrl);
                lastAiRender.value = null;
            }
        },
    };
}

export type AtlasStore = ReturnType<typeof createAtlasStore>;
