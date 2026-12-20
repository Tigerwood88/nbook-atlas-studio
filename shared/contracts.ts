import {Type} from "typebox";
import type {Static} from "typebox";

import {definePlugin, remoteService} from "@notnotype/nb-plugin-sdk";
import {command} from "@notnotype/nb-plugin-sdk/commands";

export const plugin = definePlugin({
    id: "atlas.studio",
    version: "0.2.5",
    locations: ["server", "project", "browser"],
});

export const PointSchema = Type.Object({
    x: Type.Number({minimum: 0, maximum: 1}),
    y: Type.Number({minimum: 0, maximum: 1}),
}, {additionalProperties: false});

export type MapPoint = Static<typeof PointSchema>;

export const TerrainKindSchema = Type.Union([
    Type.Literal("land"),
    Type.Literal("forest"),
    Type.Literal("mountain"),
    Type.Literal("snow"),
    Type.Literal("desert"),
    Type.Literal("swamp"),
    Type.Literal("water"),
    Type.Literal("volcano"),
    Type.Literal("ruins"),
]);

export type TerrainKind = Static<typeof TerrainKindSchema>;

export const TerrainBlockSchema = Type.Object({
    id: Type.String({minLength: 1}),
    name: Type.String(),
    kind: TerrainKindSchema,
    polygon: Type.Array(PointSchema),
    color: Type.String(),
    opacity: Type.Number({minimum: 0.05, maximum: 1}),
    smooth: Type.Boolean(),
    showLabel: Type.Optional(Type.Boolean()),
    notes: Type.Optional(Type.String()),
}, {additionalProperties: false});

export type TerrainBlock = Static<typeof TerrainBlockSchema>;

export const MapRiverSchema = Type.Object({
    id: Type.String({minLength: 1}),
    name: Type.String(),
    points: Type.Array(PointSchema),
    color: Type.String(),
    width: Type.Number({minimum: 1, maximum: 16}),
    smooth: Type.Boolean(),
    showLabel: Type.Optional(Type.Boolean()),
    notes: Type.Optional(Type.String()),
}, {additionalProperties: false});

export type MapRiver = Static<typeof MapRiverSchema>;

export const FactionRegionSchema = Type.Object({
    id: Type.String({minLength: 1}),
    name: Type.String(),
    polygon: Type.Array(PointSchema),
    fillColor: Type.String(),
    strokeColor: Type.String(),
    opacity: Type.Number({minimum: 0.05, maximum: 0.9}),
    dashed: Type.Boolean(),
    smooth: Type.Optional(Type.Boolean()),
    fromChapter: Type.Optional(Type.Union([Type.Integer({minimum: 0}), Type.Null()])),
    toChapter: Type.Optional(Type.Union([Type.Integer({minimum: 0}), Type.Null()])),
    notes: Type.Optional(Type.String()),
}, {additionalProperties: false});

export type FactionRegion = Static<typeof FactionRegionSchema>;

export const RouteStyleSchema = Type.Union([
    Type.Literal("solid"),
    Type.Literal("dashed"),
    Type.Literal("dotted"),
]);

export type RouteStyle = Static<typeof RouteStyleSchema>;

export const MapRouteSchema = Type.Object({
    id: Type.String({minLength: 1}),
    name: Type.String(),
    points: Type.Array(PointSchema),
    color: Type.String(),
    width: Type.Number({minimum: 1, maximum: 12}),
    style: RouteStyleSchema,
    arrow: Type.Boolean(),
    smooth: Type.Boolean(),
    travelModeId: Type.Optional(Type.String()),
    fromChapter: Type.Optional(Type.Union([Type.Integer({minimum: 0}), Type.Null()])),
    toChapter: Type.Optional(Type.Union([Type.Integer({minimum: 0}), Type.Null()])),
    notes: Type.Optional(Type.String()),
}, {additionalProperties: false});

export type MapRoute = Static<typeof MapRouteSchema>;

export const PinIconSchema = Type.Union([
    Type.Literal("capital"),
    Type.Literal("city"),
    Type.Literal("village"),
    Type.Literal("camp"),
    Type.Literal("fortress"),
    Type.Literal("port"),
    Type.Literal("ruins"),
    Type.Literal("sanctuary"),
    Type.Literal("mine"),
    Type.Literal("danger"),
    Type.Literal("character"),
    Type.Literal("marker"),
]);

export type PinIcon = Static<typeof PinIconSchema>;

export const MapPinSchema = Type.Object({
    id: Type.String({minLength: 1}),
    name: Type.String(),
    x: Type.Number({minimum: 0, maximum: 1}),
    y: Type.Number({minimum: 0, maximum: 1}),
    icon: PinIconSchema,
    color: Type.String(),
    faction: Type.Optional(Type.String()),
    summary: Type.Optional(Type.String()),
    linkedFile: Type.Optional(Type.String()),
    fromChapter: Type.Optional(Type.Union([Type.Integer({minimum: 0}), Type.Null()])),
    toChapter: Type.Optional(Type.Union([Type.Integer({minimum: 0}), Type.Null()])),
}, {additionalProperties: false});

export type MapPin = Static<typeof MapPinSchema>;

export const DistanceUnitSchema = Type.Union([
    Type.Literal("km"),
    Type.Literal("li"),
    Type.Literal("mi"),
    Type.Literal("m"),
]);

export type DistanceUnit = Static<typeof DistanceUnitSchema>;

export const CanvasThemeSchema = Type.Union([
    Type.Literal("parchment"),
    Type.Literal("ocean"),
    Type.Literal("night"),
    Type.Literal("tactical"),
]);

export type CanvasTheme = Static<typeof CanvasThemeSchema>;

export const TravelModeSchema = Type.Object({
    id: Type.String({minLength: 1}),
    name: Type.String(),
    speedPerDay: Type.Number({minimum: 0.1}),
}, {additionalProperties: false});

export type TravelMode = Static<typeof TravelModeSchema>;

export const MapDocumentSchema = Type.Object({
    id: Type.String({minLength: 1}),
    name: Type.String({minLength: 1}),
    description: Type.Optional(Type.String()),
    width: Type.Integer({minimum: 400, maximum: 8192}),
    height: Type.Integer({minimum: 300, maximum: 8192}),
    theme: CanvasThemeSchema,
    backgroundImage: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    backgroundOpacity: Type.Optional(Type.Number({minimum: 0.1, maximum: 1})),
    showGrid: Type.Boolean(),
    showCompass: Type.Boolean(),
    worldWidth: Type.Number({minimum: 1}),
    distanceUnit: DistanceUnitSchema,
    travelModes: Type.Array(TravelModeSchema),
    terrains: Type.Array(TerrainBlockSchema),
    rivers: Type.Optional(Type.Array(MapRiverSchema)),
    regions: Type.Array(FactionRegionSchema),
    routes: Type.Array(MapRouteSchema),
    pins: Type.Array(MapPinSchema),
    updatedAt: Type.String(),
}, {additionalProperties: false});

export type MapDocument = Static<typeof MapDocumentSchema>;

export const MapIndexEntrySchema = Type.Object({
    id: Type.String({minLength: 1}),
    name: Type.String({minLength: 1}),
    updatedAt: Type.String(),
    pinCount: Type.Integer({minimum: 0}),
    regionCount: Type.Integer({minimum: 0}),
    routeCount: Type.Integer({minimum: 0}),
    terrainCount: Type.Integer({minimum: 0}),
}, {additionalProperties: false});

export type MapIndexEntry = Static<typeof MapIndexEntrySchema>;

export const MapChangedPayloadSchema = Type.Object({
    mapId: Type.String(),
    action: Type.Union([Type.Literal("saved"), Type.Literal("deleted")]),
    updatedAt: Type.String(),
}, {additionalProperties: false});

export type MapChangedPayload = Static<typeof MapChangedPayloadSchema>;

// =========================================================================
// AI Map Renderer (Nano Banana / Gemini Native + OpenAI Compatible)
// =========================================================================
export const AiProviderSchema = Type.Union([
    Type.Literal("gemini-native"),
    Type.Literal("openai-chat"),
    Type.Literal("openai-images"),
]);

export type AiProvider = Static<typeof AiProviderSchema>;

export const AiMapStyleSchema = Type.Union([
    Type.Literal("parchment-ink"),
    Type.Literal("nautical-copper"),
    Type.Literal("relief-satellite"),
    Type.Literal("dark-tactical"),
]);

export type AiMapStyle = Static<typeof AiMapStyleSchema>;

export const AiRenderModeSchema = Type.Union([
    Type.Literal("clean-base"),
    Type.Literal("illustrated"),
]);

export type AiRenderMode = Static<typeof AiRenderModeSchema>;

export const AiImageSizeSchema = Type.Union([
    Type.Literal("1K"),
    Type.Literal("2K"),
    Type.Literal("4K"),
]);

export type AiImageSize = Static<typeof AiImageSizeSchema>;

export const AiMapConfigSchema = Type.Object({
    provider: AiProviderSchema,
    endpoint: Type.String(),
    apiKey: Type.String(),
    model: Type.String(),
    defaultStyle: AiMapStyleSchema,
    defaultMode: AiRenderModeSchema,
    imageSize: AiImageSizeSchema,
}, {additionalProperties: false});

export type AiMapConfig = Static<typeof AiMapConfigSchema>;

export const AiRenderRequestSchema = Type.Object({
    map: MapDocumentSchema,
    mode: AiRenderModeSchema,
    style: AiMapStyleSchema,
    customInstructions: Type.Optional(Type.String()),
    sketchBase64: Type.Optional(Type.String()),
    existingBgBase64: Type.Optional(Type.String()),
    existingBgMime: Type.Optional(Type.String()),
    refineExisting: Type.Optional(Type.Boolean()),
    promptOverride: Type.Optional(Type.String()),
    aspectRatio: Type.Optional(Type.String()),
    imageSize: Type.Optional(AiImageSizeSchema),
}, {additionalProperties: false});

export type AiRenderRequest = Static<typeof AiRenderRequestSchema>;

export const AiRenderOutputSchema = Type.Object({
    renderId: Type.String(),
    mimeType: Type.String(),
    byteLength: Type.Integer({minimum: 0}),
    promptUsed: Type.String(),
    suggestedFileName: Type.String(),
}, {additionalProperties: false});

export type AiRenderOutput = Static<typeof AiRenderOutputSchema>;

const Empty = Type.Object({}, {additionalProperties: false});
const ErrorDetail = Type.Object({message: Type.String()}, {additionalProperties: false});

export const atlasServerContract = remoteService(plugin, {
    name: "server",
    version: 1,
    provider: "server",
    callers: ["browser"],
    methods: {
        getAiConfig: {
            input: Empty,
            output: AiMapConfigSchema,
            effect: "read",
            errors: {"storage-failed": ErrorDetail},
        },
        saveAiConfig: {
            input: AiMapConfigSchema,
            output: Type.Object({savedAt: Type.String()}, {additionalProperties: false}),
            effect: "write",
            errors: {"storage-failed": ErrorDetail},
        },
        renderAiMap: {
            input: AiRenderRequestSchema,
            output: AiRenderOutputSchema,
            effect: "write",
            errors: {
                "missing-config": ErrorDetail,
                "api-error": ErrorDetail,
                "invalid-image": ErrorDetail,
                "storage-failed": ErrorDetail,
            },
        },
        readRenderChunk: {
            input: Type.Object({
                renderId: Type.String({minLength: 1}),
                offset: Type.Integer({minimum: 0}),
                length: Type.Integer({minimum: 1, maximum: 262144}),
            }, {additionalProperties: false}),
            output: Type.Object({
                chunkBase64: Type.String(),
                totalBytes: Type.Integer({minimum: 0}),
                eof: Type.Boolean(),
            }, {additionalProperties: false}),
            effect: "read",
            errors: {"not-found": ErrorDetail, "file-failed": ErrorDetail},
        },
    },
});

export const atlasProjectContract = remoteService(plugin, {
    name: "project",
    version: 1,
    provider: "project",
    callers: ["browser"],
    methods: {
        listMaps: {
            input: Empty,
            output: Type.Object({maps: Type.Array(MapIndexEntrySchema)}, {additionalProperties: false}),
            effect: "read",
            errors: {"file-failed": ErrorDetail},
        },
        loadMap: {
            input: Type.Object({id: Type.String({minLength: 1})}, {additionalProperties: false}),
            output: MapDocumentSchema,
            effect: "read",
            errors: {"not-found": ErrorDetail, "file-failed": ErrorDetail},
        },
        saveMap: {
            input: MapDocumentSchema,
            output: Type.Object({updatedAt: Type.String()}, {additionalProperties: false}),
            effect: "write",
            errors: {"file-failed": ErrorDetail},
        },
        deleteMap: {
            input: Type.Object({id: Type.String({minLength: 1})}, {additionalProperties: false}),
            output: Type.Boolean(),
            effect: "write",
            errors: {"file-failed": ErrorDetail},
        },
        listProjectImages: {
            input: Empty,
            output: Type.Object({images: Type.Array(Type.String())}, {additionalProperties: false}),
            effect: "read",
            errors: {"file-failed": ErrorDetail},
        },
        readImageDataUrl: {
            input: Type.Object({relPath: Type.String({minLength: 1})}, {additionalProperties: false}),
            output: Type.Object({dataUrl: Type.String()}, {additionalProperties: false}),
            effect: "read",
            errors: {"not-found": ErrorDetail, "file-failed": ErrorDetail},
        },
        saveCachedRender: {
            input: Type.Object({
                renderId: Type.String({minLength: 1}),
                targetDir: Type.Union([Type.Literal("maps"), Type.Literal("illustrations")]),
                fileName: Type.String({minLength: 1}),
            }, {additionalProperties: false}),
            output: Type.Object({relativePath: Type.String()}, {additionalProperties: false}),
            effect: "write",
            errors: {"file-failed": ErrorDetail},
        },
        saveExportPng: {
            input: Type.Object({
                fileName: Type.String({minLength: 1}),
                pngBase64: Type.String({minLength: 1}),
            }, {additionalProperties: false}),
            output: Type.Object({relativePath: Type.String()}, {additionalProperties: false}),
            effect: "write",
            errors: {"file-failed": ErrorDetail},
        },
        listMarkdownFiles: {
            input: Empty,
            output: Type.Object({files: Type.Array(Type.String())}, {additionalProperties: false}),
            effect: "read",
            errors: {"file-failed": ErrorDetail},
        },
    },
    events: {
        mapChanged: {
            filter: Empty,
            payload: MapChangedPayloadSchema,
        },
    },
});

export const openAtlasCommand = command(plugin, {
    name: "open",
    description: "Open the World Atlas Studio panel",
    effect: "read",
});
