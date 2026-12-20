import type {
    DistanceUnit,
    MapDocument,
    MapPoint,
    TerrainBlock,
    TravelMode,
} from "./contracts";

export function clamp01(v: number): number {
    return Math.min(1, Math.max(0, Math.round(v * 10000) / 10000));
}

export function distanceBetweenPoints(
    a: MapPoint,
    b: MapPoint,
    map: Pick<MapDocument, "width" | "height" | "worldWidth">,
): number {
    const aspect = map.height / Math.max(1, map.width);
    const dx = (b.x - a.x) * map.worldWidth;
    const dy = (b.y - a.y) * map.worldWidth * aspect;
    return Math.hypot(dx, dy);
}

export function polylineDistance(
    points: ReadonlyArray<MapPoint>,
    map: Pick<MapDocument, "width" | "height" | "worldWidth">,
): number {
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
        total += distanceBetweenPoints(points[i - 1]!, points[i]!, map);
    }
    return total;
}

export function bearingDegrees(
    from: MapPoint,
    to: MapPoint,
    map: Pick<MapDocument, "width" | "height">,
): {degrees: number; cardinal: string} {
    const aspect = map.height / Math.max(1, map.width);
    const dx = to.x - from.x;
    const dy = (to.y - from.y) * aspect;
    // 0° = North (up, -y), 90° = East (+x), 180° = South (+y), 270° = West (-x)
    const rad = Math.atan2(dx, -dy);
    const deg = ((rad * 180) / Math.PI + 360) % 360;
    const dirs = [
        "正北", "北偏东", "东北", "东偏北",
        "正东", "东偏南", "东南", "南偏东",
        "正南", "南偏西", "西南", "西偏南",
        "正西", "西偏北", "西北", "北偏西",
    ];
    const idx = Math.round(deg / 22.5) % 16;
    return {degrees: Math.round(deg), cardinal: dirs[idx]!};
}

export function unitShortLabel(unit: DistanceUnit): string {
    switch (unit) {
        case "km": return "km";
        case "li": return "里";
        case "mi": return "mi";
        case "m": return "m";
    }
}

export function formatDistance(dist: number, unit: DistanceUnit): string {
    const label = unitShortLabel(unit);
    if (dist >= 100) return String(Math.round(dist)) + " " + label;
    if (dist >= 10) return dist.toFixed(1) + " " + label;
    return dist.toFixed(2) + " " + label;
}

export function estimateTravelDays(
    distance: number,
    travelModes: ReadonlyArray<TravelMode>,
): Array<{id: string; name: string; days: number; formatted: string}> {
    return travelModes.map((m) => {
        const days = distance / Math.max(0.1, m.speedPerDay);
        let formatted: string;
        if (days < 0.5) {
            const hours = Math.max(0.5, days * 12);
            formatted = hours.toFixed(1) + " 小时";
        } else if (days < 10) {
            formatted = days.toFixed(1) + " 天";
        } else {
            formatted = Math.round(days) + " 天";
        }
        return {id: m.id, name: m.name, days, formatted};
    });
}

export function polygonCentroid(points: ReadonlyArray<MapPoint>): MapPoint {
    if (points.length === 0) return {x: 0.5, y: 0.5};
    if (points.length < 3) {
        let sx = 0;
        let sy = 0;
        for (const p of points) {
            sx += p.x;
            sy += p.y;
        }
        return {x: sx / points.length, y: sy / points.length};
    }
    let area2 = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < points.length; i += 1) {
        const a = points[i]!;
        const b = points[(i + 1) % points.length]!;
        const cross = a.x * b.y - b.x * a.y;
        area2 += cross;
        cx += (a.x + b.x) * cross;
        cy += (a.y + b.y) * cross;
    }
    if (Math.abs(area2) < 1e-7) {
        let sx = 0;
        let sy = 0;
        for (const p of points) {
            sx += p.x;
            sy += p.y;
        }
        return {x: sx / points.length, y: sy / points.length};
    }
    return {x: cx / (3 * area2), y: cy / (3 * area2)};
}

export function isVisibleAtChapter(
    item: {fromChapter?: number | null; toChapter?: number | null},
    chapter: number | null,
): boolean {
    if (chapter === null) return true;
    if (typeof item.fromChapter === "number" && chapter < item.fromChapter) return false;
    if (typeof item.toChapter === "number" && chapter > item.toChapter) return false;
    return true;
}

/**
 * 将归一化多边形转为 SVG 路径（支持 Catmull-Rom 闭合平滑曲线，让手点地形拥有自然海岸线）
 */
export function buildPolygonPath(
    points: ReadonlyArray<MapPoint>,
    width: number,
    height: number,
    smooth: boolean,
): string {
    const n = points.length;
    if (n === 0) return "";
    const px = points.map((p) => ({x: p.x * width, y: p.y * height}));
    if (!smooth || n < 3) {
        return "M " + px.map((p) => p.x.toFixed(1) + " " + p.y.toFixed(1)).join(" L ") + " Z";
    }
    let d = `M ${px[0]!.x.toFixed(1)} ${px[0]!.y.toFixed(1)}`;
    const tension = 0.22;
    for (let i = 0; i < n; i += 1) {
        const p0 = px[(i - 1 + n) % n]!;
        const p1 = px[i]!;
        const p2 = px[(i + 1) % n]!;
        const p3 = px[(i + 2) % n]!;
        const cp1x = p1.x + (p2.x - p0.x) * tension;
        const cp1y = p1.y + (p2.y - p0.y) * tension;
        const cp2x = p2.x - (p3.x - p1.x) * tension;
        const cp2y = p2.y - (p3.y - p1.y) * tension;
        d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }
    return d + " Z";
}

/**
 * 将归一化折线转为 SVG 路径（支持平滑曲线）
 */
export function buildPolylinePath(
    points: ReadonlyArray<MapPoint>,
    width: number,
    height: number,
    smooth: boolean,
): string {
    const n = points.length;
    if (n === 0) return "";
    const px = points.map((p) => ({x: p.x * width, y: p.y * height}));
    if (!smooth || n < 3) {
        return "M " + px.map((p) => p.x.toFixed(1) + " " + p.y.toFixed(1)).join(" L ");
    }
    let d = `M ${px[0]!.x.toFixed(1)} ${px[0]!.y.toFixed(1)}`;
    const tension = 0.2;
    for (let i = 0; i < n - 1; i += 1) {
        const p0 = px[Math.max(0, i - 1)]!;
        const p1 = px[i]!;
        const p2 = px[i + 1]!;
        const p3 = px[Math.min(n - 1, i + 2)]!;
        const cp1x = p1.x + (p2.x - p0.x) * tension;
        const cp1y = p1.y + (p2.y - p0.y) * tension;
        const cp2x = p2.x - (p3.x - p1.x) * tension;
        const cp2y = p2.y - (p3.y - p1.y) * tension;
        d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }
    return d;
}

function seededRand(seed: number): () => number {
    let s = (seed >>> 0) || 1234567;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

function generateBlob(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    count: number,
    rng: () => number,
    jagged = 0.24,
): MapPoint[] {
    const p1 = rng() * Math.PI * 2;
    const p2 = rng() * Math.PI * 2;
    const p3 = rng() * Math.PI * 2;
    const pts: MapPoint[] = [];
    for (let i = 0; i < count; i += 1) {
        const a = (i / count) * Math.PI * 2;
        const wave =
            1
            + jagged * 0.55 * Math.sin(2 * a + p1)
            + jagged * 0.35 * Math.cos(3 * a + p2)
            + jagged * 0.25 * Math.sin(5 * a + p3)
            + (rng() - 0.5) * jagged * 0.45;
        pts.push({
            x: clamp01(cx + Math.cos(a) * rx * wave),
            y: clamp01(cy + Math.sin(a) * ry * wave),
        });
    }
    return pts;
}

/**
 * 一键生成自然海岸线示例大陆（主大陆 + 北境雪原 + 中央山脉 + 东林 + 内陆湖 + 外海离岛）
 */
export function generateSampleTerrains(seed = Date.now()): TerrainBlock[] {
    const rng = seededRand(seed);
    const uid = (tag: string) => tag + "-" + String(seed).slice(-5) + "-" + String(Math.floor(rng() * 900 + 100));

    return [
        {
            id: uid("land"),
            name: "主大陆",
            kind: "land",
            polygon: generateBlob(0.47, 0.52, 0.34, 0.33, 24, rng, 0.26),
            color: "#d8c9a3",
            opacity: 0.96,
            smooth: true,
            showLabel: false,
        },
        {
            id: uid("isle"),
            name: "东海列岛",
            kind: "land",
            polygon: generateBlob(0.84, 0.64, 0.08, 0.1, 12, rng, 0.28),
            color: "#d8c9a3",
            opacity: 0.96,
            smooth: true,
            showLabel: true,
        },
        {
            id: uid("snow"),
            name: "北境冰原",
            kind: "snow",
            polygon: generateBlob(0.45, 0.27, 0.2, 0.09, 14, rng, 0.22),
            color: "#e6eef5",
            opacity: 0.9,
            smooth: true,
            showLabel: true,
        },
        {
            id: uid("mountain"),
            name: "脊背山脉",
            kind: "mountain",
            polygon: generateBlob(0.43, 0.44, 0.16, 0.065, 14, rng, 0.24),
            color: "#9c8d7b",
            opacity: 0.88,
            smooth: true,
            showLabel: true,
        },
        {
            id: uid("forest"),
            name: "苍翠古林",
            kind: "forest",
            polygon: generateBlob(0.61, 0.56, 0.12, 0.11, 14, rng, 0.22),
            color: "#638c5a",
            opacity: 0.84,
            smooth: true,
            showLabel: true,
        },
        {
            id: uid("water"),
            name: "翡翠内湖",
            kind: "water",
            polygon: generateBlob(0.36, 0.58, 0.06, 0.055, 12, rng, 0.2),
            color: "#5d93b8",
            opacity: 0.9,
            smooth: true,
            showLabel: true,
        },
    ];
}
