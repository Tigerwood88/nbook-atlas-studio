import type {
    CanvasTheme,
    DistanceUnit,
    MapDocument,
    PinIcon,
    TerrainKind,
    TravelMode,
} from "./contracts";

export interface TerrainStylePreset {
    kind: TerrainKind;
    label: string;
    defaultColor: string;
    strokeColor: string;
    defaultOpacity: number;
    pattern: "none" | "forest" | "mountain" | "snow" | "desert" | "swamp" | "water" | "volcano" | "ruins";
}

export const TERRAIN_PRESETS: ReadonlyArray<TerrainStylePreset> = [
    {kind: "land", label: "陆地 / 平原", defaultColor: "#d8c9a3", strokeColor: "#8f7a53", defaultOpacity: 0.96, pattern: "none"},
    {kind: "forest", label: "森林 / 丛林", defaultColor: "#638c5a", strokeColor: "#3e5f37", defaultOpacity: 0.84, pattern: "forest"},
    {kind: "mountain", label: "山脉 / 高原", defaultColor: "#9c8d7b", strokeColor: "#5f5346", defaultOpacity: 0.88, pattern: "mountain"},
    {kind: "snow", label: "雪原 / 冰川", defaultColor: "#e6eef5", strokeColor: "#9ab1c4", defaultOpacity: 0.9, pattern: "snow"},
    {kind: "desert", label: "沙漠 / 戈壁", defaultColor: "#dfbe7d", strokeColor: "#a8874a", defaultOpacity: 0.88, pattern: "desert"},
    {kind: "swamp", label: "沼泽 / 湿地", defaultColor: "#6f826a", strokeColor: "#475743", defaultOpacity: 0.82, pattern: "swamp"},
    {kind: "water", label: "内海 / 湖泊", defaultColor: "#5d93b8", strokeColor: "#356585", defaultOpacity: 0.9, pattern: "water"},
    {kind: "volcano", label: "火山 / 焦土", defaultColor: "#8a4b43", strokeColor: "#572620", defaultOpacity: 0.86, pattern: "volcano"},
    {kind: "ruins", label: "遗迹 / 禁区", defaultColor: "#7e7894", strokeColor: "#4c4661", defaultOpacity: 0.82, pattern: "ruins"},
];

export const TERRAIN_PRESET_MAP = new Map<TerrainKind, TerrainStylePreset>(
    TERRAIN_PRESETS.map((p) => [p.kind, p]),
);

export interface ThemePalette {
    id: CanvasTheme;
    label: string;
    oceanBg: string;
    oceanGrid: string;
    coastGlow: string;
    labelColor: string;
    labelHalo: string;
    compassColor: string;
}

export const THEME_PALETTES: Readonly<Record<CanvasTheme, ThemePalette>> = {
    parchment: {
        id: "parchment",
        label: "羊皮纸航海",
        oceanBg: "#c9d6d8",
        oceanGrid: "rgba(74, 88, 92, 0.22)",
        coastGlow: "rgba(96, 134, 146, 0.35)",
        labelColor: "#2d241b",
        labelHalo: "rgba(247, 241, 227, 0.88)",
        compassColor: "#5c4a35",
    },
    ocean: {
        id: "ocean",
        label: "经典蔚蓝海图",
        oceanBg: "#7fa9c9",
        oceanGrid: "rgba(255, 255, 255, 0.2)",
        coastGlow: "rgba(216, 238, 252, 0.55)",
        labelColor: "#1b2733",
        labelHalo: "rgba(248, 251, 255, 0.9)",
        compassColor: "#eef6fc",
    },
    night: {
        id: "night",
        label: "深海暗夜战略",
        oceanBg: "#172230",
        oceanGrid: "rgba(148, 184, 219, 0.16)",
        coastGlow: "rgba(88, 166, 214, 0.32)",
        labelColor: "#eef4fa",
        labelHalo: "rgba(16, 24, 34, 0.88)",
        compassColor: "#8fb7dc",
    },
    tactical: {
        id: "tactical",
        label: "古卷牛皮纸",
        oceanBg: "#e3d6bc",
        oceanGrid: "rgba(107, 83, 52, 0.2)",
        coastGlow: "rgba(128, 102, 68, 0.28)",
        labelColor: "#2e2115",
        labelHalo: "rgba(246, 238, 220, 0.9)",
        compassColor: "#6b5234",
    },
};

export interface PinIconMeta {
    id: PinIcon;
    label: string;
    defaultColor: string;
    glyph: string;
}

export const PIN_ICONS: ReadonlyArray<PinIconMeta> = [
    {id: "capital", label: "王都 / 主城", defaultColor: "#d97706", glyph: "★"},
    {id: "city", label: "城邦 / 城镇", defaultColor: "#2563eb", glyph: "◆"},
    {id: "village", label: "村落 / 部族", defaultColor: "#16a34a", glyph: "●"},
    {id: "camp", label: "营地 / 前哨", defaultColor: "#ea580c", glyph: "▲"},
    {id: "fortress", label: "要塞 / 关隘", defaultColor: "#64748b", glyph: "■"},
    {id: "port", label: "港口 / 渡口", defaultColor: "#0284c7", glyph: "⚓"},
    {id: "ruins", label: "前文明 / 遗迹", defaultColor: "#7c3aed", glyph: "◈"},
    {id: "sanctuary", label: "圣地 / 神殿", defaultColor: "#ca8a04", glyph: "✦"},
    {id: "mine", label: "矿脉 / 资源", defaultColor: "#92400e", glyph: "❖"},
    {id: "danger", label: "险地 / 魔境", defaultColor: "#dc2626", glyph: "!"},
    {id: "character", label: "角色驻点", defaultColor: "#db2777", glyph: "◎"},
    {id: "marker", label: "普通标记", defaultColor: "#475569", glyph: "•"},
];

export const PIN_ICON_MAP = new Map<PinIcon, PinIconMeta>(
    PIN_ICONS.map((p) => [p.id, p]),
);

export const DISTANCE_UNIT_LABELS: Readonly<Record<DistanceUnit, string>> = {
    km: "公里 (km)",
    li: "华里 (里)",
    mi: "英里 (mi)",
    m: "米 (m)",
};

export const DEFAULT_TRAVEL_MODES: ReadonlyArray<TravelMode> = [
    {id: "walk", name: "步行", speedPerDay: 30},
    {id: "march", name: "大军行军", speedPerDay: 22},
    {id: "mount", name: "骑乘 / 快马", speedPerDay: 100},
    {id: "ship", name: "海船 / 河运", speedPerDay: 160},
];

export const FACTION_SWATCHES = [
    "#ef4444",
    "#f97316",
    "#eab308",
    "#22c55e",
    "#06b6d4",
    "#3b82f6",
    "#8b5cf6",
    "#ec4899",
];

export function createEmptyMap(id: string, name: string): MapDocument {
    return {
        id,
        name,
        description: "",
        width: 1600,
        height: 1000,
        theme: "parchment",
        backgroundImage: null,
        backgroundOpacity: 1,
        showGrid: true,
        showCompass: true,
        worldWidth: 2000,
        distanceUnit: "km",
        travelModes: DEFAULT_TRAVEL_MODES.map((m) => ({...m})),
        terrains: [],
        rivers: [],
        regions: [],
        routes: [],
        pins: [],
        updatedAt: new Date().toISOString(),
    };
}
