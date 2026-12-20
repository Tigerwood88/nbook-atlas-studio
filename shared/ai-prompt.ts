import type {
    AiMapConfig,
    AiMapStyle,
    AiRenderMode,
    MapDocument,
    PinIcon,
    TerrainKind,
} from "./contracts";
import {polygonCentroid} from "./geometry";

export const DEFAULT_AI_MAP_CONFIG: AiMapConfig = {
    provider: "gemini-native",
    endpoint: "https://generativelanguage.googleapis.com",
    apiKey: "",
    model: "gemini-2.5-flash-image",
    defaultStyle: "parchment-ink",
    defaultMode: "clean-base",
    imageSize: "2K",
};

export interface AiStylePresetMeta {
    id: AiMapStyle;
    label: string;
    description: string;
    promptDirective: string;
}

export const AI_STYLE_PRESETS: ReadonlyArray<AiStylePresetMeta> = [
    {
        id: "parchment-ink",
        label: "钢笔淡彩羊皮纸（推荐）",
        description: "手绘黑墨勾线 + 淡彩水彩晕染 + 雪峰阴影与微缩城郭，宛如出版级奇幻地图",
        promptDirective: "Hand-drawn fantasy RPG cartography map in fine black ink lineart with delicate watercolor washes, hand-illustrated mountains with crisp snow-capped ridges and fine hatched shading, dense clustered watercolor forest tree canopies, hand-drawn coastal shoreline ripple lines, miniature illustrated walled towns and castles, warm aged parchment paper texture.",
    },
    {
        id: "nautical-copper",
        label: "古典铜版航海图",
        description: "大航海时代古铜版雕刻风，带航向罗盘辐射线与海浪纹",
        promptDirective: "Antique 17th-century Renaissance nautical copperplate engraving chart on warm sepia vellum, intricate cross-hatched mountain ranges, delicate stippled ocean shorelines, fine rhumb lines across the sea, classical cartographic artistry.",
    },
    {
        id: "relief-satellite",
        label: "奇幻立体地形浮雕",
        description: "俯视卫星质感地形图，强化山脉海拔光影与自然生态过渡",
        promptDirective: "High-detail top-down shaded relief topographic world map, realistic natural biome transitions, dramatic oblique directional hillshading across snow-capped mountain ranges, deep emerald forests, arid golden deserts, volcanic dark basalt basins, and turquoise shallow coastal shelves.",
    },
    {
        id: "dark-tactical",
        label: "暗夜战棋羊皮图",
        description: "深炭蓝海面配暖金/琥珀地形浮雕，适合暗色主题与战争推演",
        promptDirective: "Moody dark war-room strategic parchment map, deep slate-indigo sea with subtle engraved wave contours, dark burnished bronze and muted olive-gold landmasses, crisp illuminated ridge lines, high-contrast tabletop campaign map aesthetic.",
    },
];

export const AI_STYLE_MAP = new Map<AiMapStyle, AiStylePresetMeta>(
    AI_STYLE_PRESETS.map((s) => [s.id, s]),
);

const TERRAIN_EN: Record<TerrainKind, string> = {
    land: "rolling green-gold plains, meadows, and gentle hills",
    forest: "dense woodland forest canopy",
    mountain: "rugged towering mountain range with jagged snow-dusted peaks",
    snow: "frozen tundra, glaciers, and snowfield",
    desert: "vast golden sand dunes and arid desert wastes",
    swamp: "misty marshland and giant bioluminescent fungal forest",
    water: "inland lake or sea basin",
    volcano: "volcanic basalt highland with smoking peaks and lava fissures",
    ruins: "ancient ruined megalithic wasteland",
};

const PIN_ARCHETYPE_EN: Record<PinIcon, string> = {
    capital: "grand walled capital city",
    city: "walled fantasy town",
    village: "small rustic village",
    camp: "nomadic tent encampment",
    fortress: "fortified citadel / wooden dam fortress",
    port: "coastal harbor city with docks",
    ruins: "ancient ruins / monument",
    sanctuary: "sacred temple / sanctuary",
    mine: "mountain mining stronghold",
    danger: "ominous rift / perilous cavern",
    character: "camp",
    marker: "landmark",
};

function describePosition(x: number, y: number): string {
    const horiz = x < 0.25 ? "far west" : x < 0.42 ? "west" : x > 0.75 ? "far east" : x > 0.58 ? "east" : "central";
    const vert = y < 0.22 ? "far north" : y < 0.42 ? "north" : y > 0.78 ? "far south" : y > 0.58 ? "south" : "middle";
    if (horiz === "central" && vert === "middle") return "center";
    if (horiz === "central") return vert;
    if (vert === "middle") return horiz;
    return `${vert}-${horiz}`;
}

/**
 * 清洗地名：剥离括号副标题、斜杠和 & 拼接词，保留简洁优雅的出版级中文短名（如「双狼峰（王巢 / 伊甸主营）」→「双狼峰」）
 */
function shortLabel(raw: string): string {
    return raw
        .replace(/[（(][^）)]*[）)]/g, "")
        .split(/[\/&｜|]/)[0]!
        .trim();
}

function isReddishHex(hex: string): boolean {
    const c = hex.replace(/^#/, "");
    if (c.length < 6) return false;
    const r = parseInt(c.slice(0, 2), 16);
    const g = parseInt(c.slice(2, 4), 16);
    const b = parseInt(c.slice(4, 6), 16);
    return Number.isFinite(r) && r > 135 && r > g * 1.35 && r > b * 1.35;
}

function describeTerrainBiome(kind: TerrainKind, color: string): string {
    if (kind === "forest" && isReddishHex(color)) {
        return "crimson-leaved autumn red pine forest";
    }
    return TERRAIN_EN[kind];
}

export function pickClosestAspectRatio(width: number, height: number): string {
    const ratio = width / Math.max(1, height);
    const choices: Array<{label: string; value: number}> = [
        {label: "1:1", value: 1},
        {label: "4:3", value: 4 / 3},
        {label: "3:4", value: 3 / 4},
        {label: "3:2", value: 3 / 2},
        {label: "2:3", value: 2 / 3},
        {label: "16:9", value: 16 / 9},
        {label: "9:16", value: 9 / 16},
        {label: "5:4", value: 5 / 4},
        {label: "4:5", value: 4 / 5},
    ];
    let best = choices[0]!;
    let bestDiff = Math.abs(ratio - best.value);
    for (const c of choices) {
        const diff = Math.abs(ratio - c.value);
        if (diff < bestDiff) {
            best = c;
            bestDiff = diff;
        }
    }
    return best.label;
}

export function compileAiMapPrompt(options: {
    map: MapDocument;
    mode: AiRenderMode;
    style: AiMapStyle;
    hasSketch: boolean;
    refineExisting?: boolean;
    customInstructions?: string;
}): string {
    const {map, mode, style, hasSketch, refineExisting, customInstructions} = options;
    const styleMeta = AI_STYLE_MAP.get(style) ?? AI_STYLE_PRESETS[0]!;

    const lines: string[] = [];

    if (refineExisting) {
        lines.push("Edit and refine the provided fantasy world map image while preserving its overall coastline silhouette, biome layout, and landmark placement.");
    } else if (hasSketch) {
        lines.push("Transform the attached colored layout sketch into a masterfully illustrated high-resolution fantasy cartography map.");
        lines.push("NATURAL CARTOGRAPHIC FIDELITY: Follow the macro continent shape, bays, peninsulas, biome positions, and river paths of the reference color layout, while enriching the shorelines with realistic fractal coastal erosion, sea cliffs, river deltas, fjords, capes, and scattered tiny coastal islets so the continent looks genuinely geological rather than blobby. Convert flat color blocks into rich hand-drawn cartographic landforms—NEVER draw flat UI dots, colored circles, or grid overlays.");
    } else {
        lines.push("Create a masterfully illustrated high-resolution top-down fantasy cartography world map.");
    }

    lines.push("ART STYLE: " + styleMeta.promptDirective);

    if (mode === "clean-base") {
        // Strictly English-only prompt with ZERO text / ZERO names so the model never prints labels
        lines.push("ABSOLUTE NO-TEXT BASE MAP RULE: Fill 100% of the canvas edge-to-edge as a clean cartographic base map. Include NO torn parchment frame margins, NO border, NO compass rose, NO legend, NO colored pin markers, and STRICTLY ZERO TEXT, ZERO LETTERS, ZERO CHARACTERS, ZERO NUMBERS, ZERO LABELS, ZERO WATERMARKS anywhere on the image. Every region must be pure illustrated geography only.");

        if (map.terrains.length > 0) {
            const tDesc = map.terrains.slice(0, 16).map((t) => {
                const c = polygonCentroid(t.polygon);
                return `- In the ${describePosition(c.x, c.y)}: ${describeTerrainBiome(t.kind, t.color)}`;
            });
            lines.push("LANDFORM & BIOME REGIONS (illustrate visually only, write NO text):\n" + tDesc.join("\n"));
        }

        const rivers = map.rivers ?? [];
        if (rivers.length > 0) {
            const rDesc = rivers.slice(0, 6).map((r) => {
                const start = r.points[0] ? describePosition(r.points[0].x, r.points[0].y) : "north";
                const end = r.points[r.points.length - 1] ? describePosition(r.points[r.points.length - 1]!.x, r.points[r.points.length - 1]!.y) : "east coast";
                return `- Winding river flowing from the ${start} toward the ${end}`;
            });
            lines.push("RIVERS & WATERWAYS (draw water only, no text):\n" + rDesc.join("\n"));
        }

        if (map.pins.length > 0) {
            const majorIcons = new Set<PinIcon>(["capital", "city", "fortress", "port", "sanctuary", "ruins"]);
            const keyPins = map.pins.filter((p) => majorIcons.has(p.icon)).slice(0, 12);
            if (keyPins.length > 0) {
                const pDesc = keyPins.map((p) =>
                    `- In the ${describePosition(p.x, p.y)}: tiny hand-drawn miniature ${PIN_ARCHETYPE_EN[p.icon]} illustration blended naturally into the terrain (no dot, no text)`,
                );
                lines.push("MINIATURE ARCHITECTURAL DETAILS (pure artwork, NO labels):\n" + pDesc.join("\n"));
            }
        }
    } else {
        // Publication-grade Chinese illustrated parchment map
        lines.push("PUBLICATION SCROLL ILLUSTRATION MODE: Render on a weathered antique parchment scroll with subtly ragged edges and watercolor patina. Place one ornate classical compass rose in an open corner with clear N (top), S (bottom), W (left), E (right) letters. Replace settlements with miniature hand-drawn castles/towns/villages—NEVER draw colored pin dots or numbers.");
        lines.push("TYPOGRAPHY DISCIPLINE: Write ONLY the exact short Chinese place names listed below in clean, crisp, traditional serif/brush Chinese calligraphy (no numbers, no percentages, no parentheses, no English words except compass N/S/E/W, never repeat the same name twice, never let labels collide or wrap awkwardly).");

        const usedLabels = new Set<string>();
        const takeLabel = (raw: string): string | null => {
            const clean = shortLabel(raw);
            if (!clean || usedLabels.has(clean)) return null;
            usedLabels.add(clean);
            return clean;
        };

        if (map.terrains.length > 0) {
            const tDesc: string[] = [];
            for (const t of map.terrains.slice(0, 14)) {
                const c = polygonCentroid(t.polygon);
                const biome = describeTerrainBiome(t.kind, t.color);
                const lbl = t.showLabel ? takeLabel(t.name) : null;
                if (lbl && tDesc.length < 10) {
                    tDesc.push(`- ${describePosition(c.x, c.y)}: ${biome}, labeled "${lbl}"`);
                } else {
                    tDesc.push(`- ${describePosition(c.x, c.y)}: ${biome} (unlabeled)`);
                }
            }
            lines.push("MAJOR LANDFORMS & BIOMES:\n" + tDesc.join("\n"));
        }

        const rivers = map.rivers ?? [];
        if (rivers.length > 0) {
            const rDesc = rivers.slice(0, 4).map((r) => {
                const start = r.points[0] ? describePosition(r.points[0].x, r.points[0].y) : "north";
                const end = r.points[r.points.length - 1] ? describePosition(r.points[r.points.length - 1]!.x, r.points[r.points.length - 1]!.y) : "east";
                const lbl = r.showLabel !== false ? takeLabel(r.name) : null;
                return `- Winding river from ${start} to ${end}${lbl ? ` (label ONCE along a gentle stretch: "${lbl}")` : ""}`;
            });
            lines.push("RIVERS:\n" + rDesc.join("\n"));
        }

        if (map.pins.length > 0) {
            // Prioritize key locations and keep total pin labels concise (<= 10) so text stays crisp and uncluttered
            const priority: Record<PinIcon, number> = {
                capital: 1, sanctuary: 2, fortress: 3, city: 4, port: 5, mine: 6, ruins: 7, village: 8, camp: 9, danger: 10, character: 11, marker: 12,
            };
            const sortedPins = [...map.pins].sort((a, b) => (priority[a.icon] ?? 99) - (priority[b.icon] ?? 99));
            const pDesc: string[] = [];
            for (const p of sortedPins) {
                if (pDesc.length >= 10) break;
                const lbl = takeLabel(p.name);
                if (!lbl) continue;
                pDesc.push(`- ${describePosition(p.x, p.y)}: miniature hand-drawn ${PIN_ARCHETYPE_EN[p.icon]}, labeled "${lbl}"`);
            }
            if (pDesc.length > 0) {
                lines.push("KEY LANDMARKS & SETTLEMENTS (keep labels neat and well-spaced):\n" + pDesc.join("\n"));
            }
        }
    }

    if (customInstructions?.trim()) {
        lines.push("ADDITIONAL AUTHOR ART DIRECTION: " + customInstructions.trim());
    }

    return lines.join("\n\n");
}
