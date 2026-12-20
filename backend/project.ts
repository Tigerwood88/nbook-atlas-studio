import {eventSource, provideRemote} from "@notnotype/nb-plugin-sdk";
import {workspaceFilesKey} from "@notnotype/nb-plugin-sdk/files";
import type {WorkspaceFiles} from "@notnotype/nb-plugin-sdk/files";

import {atlasProjectContract, plugin} from "../shared/contracts";
import type {MapChangedPayload, MapDocument, MapIndexEntry} from "../shared/contracts";

const PROJECT_SCHEME = "project:" + "//";
const USER_SCHEME = "user:" + "//";
const MAPS_DIR = "maps";
const RENDER_CACHE_DIR = "atlas-studio-cache";
const IGNORED_DIRS = new Set(["node_modules", "dist", "插图", "upload", "uploads", "maps", "assets"]);
const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".webp"];

interface NodeBufferLike {
    from(input: Uint8Array): {toString(encoding: "base64"): string};
    from(input: string, encoding: "base64"): Uint8Array;
}

function getRuntimeBuffer(): NodeBufferLike | undefined {
    return (globalThis as {Buffer?: NodeBufferLike}).Buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
    const Buf = getRuntimeBuffer();
    if (Buf) return Buf.from(bytes).toString("base64");
    let bin = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
    const Buf = getRuntimeBuffer();
    if (Buf) {
        const view = Buf.from(b64, "base64");
        const out = new Uint8Array(view.byteLength);
        out.set(view);
        return out;
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
    }
    return out;
}

function sanitizeId(raw: string): string {
    const clean = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    return clean || "map-" + String(Date.now()).slice(-6);
}

function sanitizeFileName(raw: string): string {
    const clean = raw.trim().replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");
    return clean || "atlas-export";
}

function mimeFromExt(relPath: string): string {
    const lower = relPath.toLowerCase();
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".webp")) return "image/webp";
    return "image/png";
}

async function collectImagesInDir(
    files: WorkspaceFiles,
    relDir: string,
    out: string[],
    signal: AbortSignal,
): Promise<void> {
    const listed = await files.list(PROJECT_SCHEME + relDir, {signal});
    if (!listed.ok || ("kind" in listed.value && listed.value.kind === "virtual")) return;
    for (const entry of listed.value.entries) {
        if (!("kind" in entry) || entry.kind !== "file") continue;
        const lower = entry.name.toLowerCase();
        if (IMAGE_EXTS.some((ext) => lower.endsWith(ext))) {
            out.push(relDir + "/" + entry.name);
        }
    }
}

async function collectMdFiles(
    files: WorkspaceFiles,
    relDir: string,
    out: string[],
    signal: AbortSignal,
    depth = 0,
): Promise<void> {
    if (depth > 8 || out.length >= 2000) return;
    const addr = relDir ? PROJECT_SCHEME + relDir : PROJECT_SCHEME;
    const listed = await files.list(addr, {signal});
    if (!listed.ok || ("kind" in listed.value && listed.value.kind === "virtual")) return;
    for (const entry of listed.value.entries) {
        if (!("kind" in entry)) continue;
        if (entry.name.startsWith(".")) continue;
        const rel = relDir ? relDir + "/" + entry.name : entry.name;
        if (entry.kind === "directory") {
            if (IGNORED_DIRS.has(entry.name)) continue;
            await collectMdFiles(files, rel, out, signal, depth + 1);
        } else if (entry.kind === "file" && entry.name.toLowerCase().endsWith(".md")) {
            out.push(rel);
        }
    }
}

export const projectPlugin = plugin.definition([
    plugin.entry({
        location: "project",
        dependencies: [{key: workspaceFilesKey}],
        remoteProvides: [atlasProjectContract],
        activate: async (context) => {
            const files = context.services.require(workspaceFilesKey);
            const mapChanged = eventSource<MapChangedPayload>();

            const mapAddr = (id: string) => PROJECT_SCHEME + MAPS_DIR + "/" + sanitizeId(id) + ".map.json";

            return {
                remote: [
                    provideRemote(atlasProjectContract, () => ({
                        methods: {
                            listMaps: async (_input, {ok, signal}) => {
                                const listed = await files.list(PROJECT_SCHEME + MAPS_DIR, {signal});
                                if (!listed.ok || ("kind" in listed.value && listed.value.kind === "virtual")) {
                                    return ok({maps: []});
                                }
                                const maps: MapIndexEntry[] = [];
                                const decoder = new TextDecoder();
                                for (const entry of listed.value.entries) {
                                    if (!("kind" in entry) || entry.kind !== "file") continue;
                                    if (!entry.name.endsWith(".map.json")) continue;
                                    const raw = await files.read(PROJECT_SCHEME + MAPS_DIR + "/" + entry.name, {signal});
                                    if (!raw.ok) continue;
                                    try {
                                        const doc = JSON.parse(decoder.decode(raw.value.bytes)) as Partial<MapDocument>;
                                        if (!doc.id || !doc.name) continue;
                                        maps.push({
                                            id: doc.id,
                                            name: doc.name,
                                            updatedAt: doc.updatedAt || "",
                                            pinCount: Array.isArray(doc.pins) ? doc.pins.length : 0,
                                            regionCount: Array.isArray(doc.regions) ? doc.regions.length : 0,
                                            routeCount: Array.isArray(doc.routes) ? doc.routes.length : 0,
                                            terrainCount: Array.isArray(doc.terrains) ? doc.terrains.length : 0,
                                        });
                                    } catch {
                                        // ignore malformed json
                                    }
                                }
                                maps.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
                                return ok({maps});
                            },
                            loadMap: async ({id}, {ok, fail, signal}) => {
                                const raw = await files.read(mapAddr(id), {signal});
                                if (!raw.ok) {
                                    return raw.code === "not-found"
                                        ? fail("not-found", {message: "找不到地图文件：" + id})
                                        : fail("file-failed", {message: raw.code + ": " + raw.detail});
                                }
                                try {
                                    const doc = JSON.parse(new TextDecoder().decode(raw.value.bytes)) as MapDocument;
                                    return ok({...doc, rivers: Array.isArray(doc.rivers) ? doc.rivers : []});
                                } catch (err) {
                                    return fail("file-failed", {message: "地图 JSON 解析失败：" + (err instanceof Error ? err.message : String(err))});
                                }
                            },
                            saveMap: async (doc, {ok, fail, signal}) => {
                                const updatedAt = new Date().toISOString();
                                const safeDoc: MapDocument = {
                                    ...doc,
                                    id: sanitizeId(doc.id),
                                    rivers: doc.rivers ?? [],
                                    updatedAt,
                                };
                                const written = await files.write(
                                    mapAddr(safeDoc.id),
                                    JSON.stringify(safeDoc, null, 2) + "\n",
                                    {expect: "any", createParents: true, signal},
                                );
                                if (!written.ok) {
                                    return fail("file-failed", {message: written.code + ": " + written.detail});
                                }
                                mapChanged.emit({mapId: safeDoc.id, action: "saved", updatedAt});
                                return ok({updatedAt});
                            },
                            deleteMap: async ({id}, {ok, fail, signal}) => {
                                const safeId = sanitizeId(id);
                                const res = await files.delete([{address: mapAddr(safeId)}], {signal});
                                if (!res.ok) {
                                    return fail("file-failed", {message: res.code + ": " + res.detail});
                                }
                                mapChanged.emit({mapId: safeId, action: "deleted", updatedAt: new Date().toISOString()});
                                return ok(true);
                            },
                            listProjectImages: async (_input, {ok, signal}) => {
                                const images: string[] = [];
                                await collectImagesInDir(files, MAPS_DIR, images, signal);
                                await collectImagesInDir(files, "插图", images, signal);
                                images.sort((a, b) => a.localeCompare(b, "zh-CN"));
                                return ok({images});
                            },
                            readImageDataUrl: async ({relPath}, {ok, fail, signal}) => {
                                const clean = relPath.replace(/^\/+/, "");
                                const raw = await files.read(PROJECT_SCHEME + clean, {signal});
                                if (!raw.ok) {
                                    return raw.code === "not-found"
                                        ? fail("not-found", {message: "找不到图片：" + clean})
                                        : fail("file-failed", {message: raw.code + ": " + raw.detail});
                                }
                                const mime = mimeFromExt(clean);
                                const dataUrl = "data:" + mime + ";base64," + bytesToBase64(raw.value.bytes);
                                return ok({dataUrl});
                            },
                            saveCachedRender: async ({renderId, targetDir, fileName}, {ok, fail, signal}) => {
                                const safeId = sanitizeId(renderId);
                                const cached = await files.read(USER_SCHEME + RENDER_CACHE_DIR + "/" + safeId + ".bin", {signal});
                                if (!cached.ok) {
                                    return fail("file-failed", {message: "读取 AI 渲染缓存失败：" + cached.code});
                                }
                                const dir = targetDir === "maps" ? MAPS_DIR : "插图";
                                const extMatch = /\.(png|jpg|jpeg|webp)$/i.exec(fileName.trim());
                                const ext = extMatch ? extMatch[0]!.toLowerCase() : ".png";
                                const stem = sanitizeFileName(fileName.replace(/\.(png|jpg|jpeg|webp)$/i, ""));
                                const safeName = stem + ext;
                                const relPath = dir + "/" + safeName;
                                const written = await files.stage(PROJECT_SCHEME + relPath, async (sink) => {
                                    await sink.write(cached.value.bytes);
                                }, {expect: "any", createParents: true, signal});
                                if (!written.ok) {
                                    return fail("file-failed", {message: written.code + ": " + written.detail});
                                }
                                return ok({relativePath: relPath});
                            },
                            saveExportPng: async ({fileName, pngBase64}, {ok, fail, signal}) => {
                                const safeName = sanitizeFileName(fileName.replace(/\.png$/i, "")) + ".png";
                                const bytes = base64ToBytes(pngBase64);
                                const target = PROJECT_SCHEME + "插图/" + safeName;
                                const written = await files.stage(target, async (sink) => {
                                    await sink.write(bytes);
                                }, {expect: "any", createParents: true, signal});
                                if (!written.ok) {
                                    return fail("file-failed", {message: written.code + ": " + written.detail});
                                }
                                return ok({relativePath: "插图/" + safeName});
                            },
                            listMarkdownFiles: async (_input, {ok, signal}) => {
                                const filesOut: string[] = [];
                                await collectMdFiles(files, "", filesOut, signal);
                                filesOut.sort((a, b) => a.localeCompare(b, "zh-CN"));
                                return ok({files: filesOut});
                            },
                        },
                        events: {
                            mapChanged,
                        },
                    })),
                ],
            };
        },
    }),
]);
