import {commandServiceKey} from "@notnotype/nb-plugin-sdk/commands";
import {OPEN_VIEW_COMMAND, view} from "@notnotype/nb-plugin-sdk/workbench";

import {
    atlasProjectContract,
    atlasServerContract,
    openAtlasCommand,
    plugin,
} from "../shared/contracts";
import {createAtlasStore} from "./atlas-store";
import type {AtlasBridge} from "./atlas-store";

const panel = view(plugin, {
    name: "panel",
    icon: "i-lucide-map",
    layout: "fill",
    minimumSize: {width: 300},
    load: () => import("./AtlasPanel.vue"),
});

function formatErr(res: {code: string; detail?: unknown}): string {
    if (res.code === "target-gone" || res.code === "unavailable") {
        return "当前窗口未打开作品或服务暂不可用";
    }
    if (res.detail && typeof res.detail === "object" && "message" in res.detail) {
        return String((res.detail as {message: unknown}).message);
    }
    return res.code;
}

export const browserPlugin = plugin.definition([
    plugin.entry({
        location: "browser",
        activationEvents: ["onStartup"],
        dependencies: [{key: commandServiceKey}],
        contributions: {panel, open: openAtlasCommand},
        activate: (context) => {
            const server = context.remote.use(atlasServerContract);
            const project = context.remote.use(atlasProjectContract);
            const commands = context.services.require(commandServiceKey);

            const bridge: AtlasBridge = {
                listMaps: async () => {
                    const res = await project.listMaps({});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, maps: [...res.value.maps]};
                },
                loadMap: async (id) => {
                    const res = await project.loadMap({id});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, doc: res.value};
                },
                saveMap: async (doc) => {
                    const res = await project.saveMap(doc);
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, updatedAt: res.value.updatedAt};
                },
                deleteMap: async (id) => {
                    const res = await project.deleteMap({id});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true};
                },
                listProjectImages: async () => {
                    const res = await project.listProjectImages({});
                    return res.ok ? [...res.value.images] : [];
                },
                readImageDataUrl: async (relPath) => {
                    const res = await project.readImageDataUrl({relPath});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, dataUrl: res.value.dataUrl};
                },
                saveCachedRender: async (renderId, targetDir, fileName) => {
                    const res = await project.saveCachedRender({renderId, targetDir, fileName});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, relativePath: res.value.relativePath};
                },
                saveExportPng: async (fileName, pngBase64) => {
                    const res = await project.saveExportPng({fileName, pngBase64});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, relativePath: res.value.relativePath};
                },
                listMarkdownFiles: async () => {
                    const res = await project.listMarkdownFiles({});
                    return res.ok ? [...res.value.files] : [];
                },
                getAiConfig: async () => {
                    const res = await server.getAiConfig({});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, config: res.value};
                },
                saveAiConfig: async (config) => {
                    const res = await server.saveAiConfig(config);
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true};
                },
                renderAiMap: async (req, signal) => {
                    const res = await server.renderAiMap(req, {signal, timeout: 180_000});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, output: res.value};
                },
                readRenderChunk: async (renderId, offset, length) => {
                    const res = await server.readRenderChunk({renderId, offset, length});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, value: res.value};
                },
            };

            const store = createAtlasStore(bridge);
            context.onStop(() => store.dispose());
            void store.loadInitial();

            void project.events.mapChanged.subscribe(
                {},
                (payload) => {
                    void store.handleExternalChange(payload.mapId);
                },
                {
                    onResync: () => {
                        void store.refreshMapList();
                    },
                },
            );

            return {
                contributions: {
                    panel: panel.implement(() => ({store})),
                    open: openAtlasCommand.implement(async () => {
                        const res = await commands.execute(OPEN_VIEW_COMMAND, {viewId: panel.id});
                        return res.ok ? {ok: true, value: null} : {ok: false, code: "execution-error", reason: res.reason};
                    }),
                },
            };
        },
    }),
]);
