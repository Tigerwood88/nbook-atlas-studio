import type {MapDocument, MapPoint} from "../shared/contracts";
import {THEME_PALETTES} from "../shared/presets";

function parseHexColor(hex: string): [number, number, number] {
    const clean = hex.trim().replace(/^#/, "");
    if (clean.length === 3) {
        const r = parseInt(clean[0]! + clean[0]!, 16);
        const g = parseInt(clean[1]! + clean[1]!, 16);
        const b = parseInt(clean[2]! + clean[2]!, 16);
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
    }
    if (clean.length >= 6) {
        const r = parseInt(clean.slice(0, 2), 16);
        const g = parseInt(clean.slice(2, 4), 16);
        const b = parseInt(clean.slice(4, 6), 16);
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
    }
    return [180, 180, 180];
}

function blendPixel(buf: Uint8Array, idx: number, r: number, g: number, b: number, a: number) {
    const inv = 1 - a;
    buf[idx] = Math.round(buf[idx]! * inv + r * a);
    buf[idx + 1] = Math.round(buf[idx + 1]! * inv + g * a);
    buf[idx + 2] = Math.round(buf[idx + 2]! * inv + b * a);
    buf[idx + 3] = 255;
}

function fillPolygonScanline(
    buf: Uint8Array,
    w: number,
    h: number,
    pts: ReadonlyArray<MapPoint>,
    rgb: [number, number, number],
    alpha: number,
) {
    if (pts.length < 3) return;
    const vx = pts.map((p) => p.x * w);
    const vy = pts.map((p) => p.y * h);
    let minY = h;
    let maxY = 0;
    for (const y of vy) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(h - 1, Math.ceil(maxY));
    const nodes: number[] = [];

    for (let y = y0; y <= y1; y += 1) {
        nodes.length = 0;
        const py = y + 0.5;
        let j = pts.length - 1;
        for (let i = 0; i < pts.length; i += 1) {
            const yi = vy[i]!;
            const yj = vy[j]!;
            if ((yi < py && yj >= py) || (yj < py && yi >= py)) {
                nodes.push(vx[i]! + ((py - yi) / (yj - yi)) * (vx[j]! - vx[i]!));
            }
            j = i;
        }
        nodes.sort((a, b) => a - b);
        for (let k = 0; k + 1 < nodes.length; k += 2) {
            const xStart = Math.max(0, Math.ceil(nodes[k]!));
            const xEnd = Math.min(w - 1, Math.floor(nodes[k + 1]!));
            for (let x = xStart; x <= xEnd; x += 1) {
                blendPixel(buf, (y * w + x) * 4, rgb[0], rgb[1], rgb[2], alpha);
            }
        }
    }
}

function drawCircle(
    buf: Uint8Array,
    w: number,
    h: number,
    cx: number,
    cy: number,
    radius: number,
    rgb: [number, number, number],
    alpha: number,
) {
    const r2 = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius));
    const x1 = Math.min(w - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const y1 = Math.min(h - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y += 1) {
        const dy = y - cy;
        for (let x = x0; x <= x1; x += 1) {
            const dx = x - cx;
            if (dx * dx + dy * dy <= r2) {
                blendPixel(buf, (y * w + x) * 4, rgb[0], rgb[1], rgb[2], alpha);
            }
        }
    }
}

function drawThickSegment(
    buf: Uint8Array,
    w: number,
    h: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    radius: number,
    rgb: [number, number, number],
) {
    const dist = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(dist / Math.max(1, radius * 0.5)));
    for (let s = 0; s <= steps; s += 1) {
        const t = s / steps;
        drawCircle(buf, w, h, ax + (bx - ax) * t, ay + (by - ay) * t, radius, rgb, 1);
    }
}

// CRC32 for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
        c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
        c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
}

async function zlibDeflate(raw: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
    const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * 纯服务端零依赖把 MapDocument 的地形块、河流与城池点光栅化为干净构图参考 PNG（给 Nano Banana 控图用）
 */
export async function rasterizeMapSketchPng(map: MapDocument, maxEdge = 640): Promise<Uint8Array> {
    const scale = maxEdge / Math.max(map.width, map.height);
    const w = Math.max(128, Math.round(map.width * scale));
    const h = Math.max(128, Math.round(map.height * scale));

    const rgba = new Uint8Array(w * h * 4);
    const oceanRgb = parseHexColor(THEME_PALETTES[map.theme]?.oceanBg ?? "#b9ced4");
    for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = oceanRgb[0];
        rgba[i + 1] = oceanRgb[1];
        rgba[i + 2] = oceanRgb[2];
        rgba[i + 3] = 255;
    }

    // 1. Terrains
    for (const ter of map.terrains) {
        fillPolygonScanline(rgba, w, h, ter.polygon, parseHexColor(ter.color), ter.opacity);
    }

    // 2. Rivers
    for (const rv of map.rivers ?? []) {
        const rgb = parseHexColor(rv.color || "#3b82f6");
        const radius = Math.max(1.5, rv.width * scale * 0.55);
        for (let i = 1; i < rv.points.length; i += 1) {
            const a = rv.points[i - 1]!;
            const b = rv.points[i]!;
            drawThickSegment(rgba, w, h, a.x * w, a.y * h, b.x * w, b.y * h, radius, rgb);
        }
    }

    // Note: intentionally omit colored pin dots from the layout sketch so AI never copies UI dots onto artwork

    // Build filtered PNG scanlines (filter type 0)
    const raw = new Uint8Array(new ArrayBuffer(h * (1 + w * 4)));
    for (let y = 0; y < h; y += 1) {
        const rowOff = y * (1 + w * 4);
        raw[rowOff] = 0;
        raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), rowOff + 1);
    }

    const compressed = await zlibDeflate(raw);
    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, w, false);
    ihdrView.setUint32(4, h, false);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const c1 = makePngChunk("IHDR", ihdr);
    const c2 = makePngChunk("IDAT", compressed);
    const c3 = makePngChunk("IEND", new Uint8Array(0));

    const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
    let pos = 0;
    for (const part of [sig, c1, c2, c3]) {
        png.set(part, pos);
        pos += part.length;
    }
    return png;
}
