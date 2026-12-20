<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref, watch} from "vue";

import type {MapPoint, RouteStyle} from "../shared/contracts";
import {
    bearingDegrees,
    buildPolygonPath,
    buildPolylinePath,
    clamp01,
    estimateTravelDays,
    formatDistance,
    polygonCentroid,
    polylineDistance,
} from "../shared/geometry";
import {
    PIN_ICON_MAP,
    TERRAIN_PRESET_MAP,
    THEME_PALETTES,
} from "../shared/presets";
import type {AtlasStore} from "./atlas-store";

const props = defineProps<{
    store: AtlasStore;
}>();

const DRAG_THRESHOLD_PX = 6;

const viewportEl = ref<HTMLElement | null>(null);
const svgEl = ref<SVGSVGElement | null>(null);

const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const hoverPoint = ref<MapPoint | null>(null);
const hoveredRouteId = ref<string | null>(null);
const spaceHeld = ref(false);

type VertexKind = "terrain" | "river" | "region" | "route";

type DragState =
    | {
        mode: "pan";
        startClientX: number;
        startClientY: number;
        origPanX: number;
        origPanY: number;
        moved: boolean;
    }
    | {
        mode: "pin";
        pinId: string;
        startClientX: number;
        startClientY: number;
        origX: number;
        origY: number;
        offsetX: number;
        offsetY: number;
        active: boolean;
    }
    | {
        mode: "vertex";
        kind: VertexKind;
        itemId: string;
        index: number;
        startClientX: number;
        startClientY: number;
        offsetX: number;
        offsetY: number;
        active: boolean;
    }
    | null;

const drag = ref<DragState>(null);

const map = computed(() => props.store.currentMap.value);
const palette = computed(() => THEME_PALETTES[map.value?.theme ?? "parchment"]);
const invScale = computed(() => 1 / Math.max(0.35, zoom.value));
const canEditPositions = computed(() => props.store.activeTool.value === "select" && !props.store.locked.value && !spaceHeld.value);

function fitToViewport() {
    const vp = viewportEl.value;
    const m = map.value;
    if (!vp || !m) return;
    const rect = vp.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pad = 20;
    const scaleX = (rect.width - pad * 2) / m.width;
    const scaleY = (rect.height - pad * 2) / m.height;
    const nextZoom = Math.min(2, Math.max(0.12, Math.min(scaleX, scaleY)));
    zoom.value = nextZoom;
    panX.value = (rect.width - m.width * nextZoom) / 2;
    panY.value = (rect.height - m.height * nextZoom) / 2;
}

function resetZoom100() {
    const vp = viewportEl.value;
    const m = map.value;
    if (!vp || !m) return;
    const rect = vp.getBoundingClientRect();
    zoom.value = 1;
    panX.value = (rect.width - m.width) / 2;
    panY.value = (rect.height - m.height) / 2;
}

watch(
    () => map.value ? `${map.value.id}:${String(map.value.width)}x${String(map.value.height)}` : "",
    (key, prevKey) => {
        if (!key || key === prevKey) return;
        requestAnimationFrame(() => fitToViewport());
    },
    {immediate: true},
);

let resizeObs: ResizeObserver | null = null;
onMounted(() => {
    if (viewportEl.value && typeof ResizeObserver !== "undefined") {
        resizeObs = new ResizeObserver(() => {
            if (zoom.value === 1 && panX.value === 0 && panY.value === 0) {
                fitToViewport();
            }
        });
        resizeObs.observe(viewportEl.value);
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
});

onBeforeUnmount(() => {
    resizeObs?.disconnect();
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("blur", onWindowBlur);
});

function isInputFocused(target: EventTarget | null): boolean {
    const tag = (target as HTMLElement | null)?.tagName?.toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select";
}

function onWindowBlur() {
    spaceHeld.value = false;
    drag.value = null;
}

function onKeyUp(e: KeyboardEvent) {
    if (e.code === "Space") {
        spaceHeld.value = false;
    }
}

function onKeyDown(e: KeyboardEvent) {
    if (isInputFocused(e.target)) return;
    if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        spaceHeld.value = true;
        return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) props.store.redo();
        else props.store.undo();
        return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void props.store.saveCurrentMap();
        return;
    }
    if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        zoomStep(1.2);
        return;
    }
    if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        zoomStep(1 / 1.2);
        return;
    }
    if (e.key === "0") {
        e.preventDefault();
        fitToViewport();
        return;
    }
    if (e.key === "Escape") {
        if (props.store.draftPoints.value.length > 0 || props.store.measurePoints.value.length > 0) {
            props.store.cancelDraft();
        } else {
            props.store.selection.value = null;
            props.store.setTool("pan");
        }
        return;
    }
    if (e.key === "Enter" && props.store.draftPoints.value.length > 0) {
        e.preventDefault();
        props.store.commitDraft();
        return;
    }
    if (e.key === "Backspace" && (props.store.draftPoints.value.length > 0 || props.store.measurePoints.value.length > 0)) {
        e.preventDefault();
        props.store.popDraftPoint();
        return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && props.store.selection.value && canEditPositions.value) {
        props.store.deleteSelected();
    }
}

function clientToNormalized(clientX: number, clientY: number): MapPoint | null {
    const vp = viewportEl.value;
    const m = map.value;
    if (!vp || !m) return null;
    const rect = vp.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const localX = (clientX - rect.left - panX.value) / zoom.value;
    const localY = (clientY - rect.top - panY.value) / zoom.value;
    return {
        x: clamp01(localX / m.width),
        y: clamp01(localY / m.height),
    };
}

function onWheel(e: WheelEvent) {
    const vp = viewportEl.value;
    if (!vp) return;
    e.preventDefault();
    const rect = vp.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    // Smooth zoom step (supports both mouse wheel and trackpad pinch)
    const step = Math.min(0.22, Math.max(0.06, Math.abs(e.deltaY) * 0.0014));
    const factor = e.deltaY < 0 ? 1 + step : 1 / (1 + step);
    const nextZoom = Math.min(6, Math.max(0.12, zoom.value * factor));
    const ratio = nextZoom / zoom.value;
    panX.value = mx - (mx - panX.value) * ratio;
    panY.value = my - (my - panY.value) * ratio;
    zoom.value = nextZoom;
}

function zoomStep(mult: number) {
    const vp = viewportEl.value;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const nextZoom = Math.min(6, Math.max(0.12, zoom.value * mult));
    const ratio = nextZoom / zoom.value;
    panX.value = cx - (cx - panX.value) * ratio;
    panY.value = cy - (cy - panY.value) * ratio;
    zoom.value = nextZoom;
}

function startPan(e: PointerEvent) {
    drag.value = {
        mode: "pan",
        startClientX: e.clientX,
        startClientY: e.clientY,
        origPanX: panX.value,
        origPanY: panY.value,
        moved: false,
    };
    viewportEl.value?.setPointerCapture?.(e.pointerId);
}

function onViewportPointerDown(e: PointerEvent) {
    if (!map.value) return;

    // Middle mouse, Space + Left, Alt + Left, or Right-drag (when no active draft) ALWAYS pan
    const isRightPan = e.button === 2 && props.store.draftPoints.value.length === 0 && props.store.measurePoints.value.length === 0;
    if (e.button === 1 || isRightPan || (e.button === 0 && (spaceHeld.value || e.altKey))) {
        e.preventDefault();
        startPan(e);
        return;
    }

    if (e.button !== 0) return;

    const tool = props.store.activeTool.value;

    // Dedicated PAN mode: left-drag strictly pans the viewport, never drags or places items
    if (tool === "pan") {
        startPan(e);
        return;
    }

    // Dedicated SELECT/EDIT mode: clicking empty canvas deselects; does NOT unexpectedly pan
    if (tool === "select") {
        props.store.selection.value = null;
        return;
    }

    const pt = clientToNormalized(e.clientX, e.clientY);
    if (!pt) return;

    if (tool === "pin") {
        if (props.store.locked.value) return;
        props.store.placePinAt(pt);
        return;
    }

    if (tool === "terrain" || tool === "region") {
        if (props.store.locked.value) return;
        const first = props.store.draftPoints.value[0];
        if (first && props.store.draftPoints.value.length >= 3) {
            const dx = (pt.x - first.x) * map.value.width * zoom.value;
            const dy = (pt.y - first.y) * map.value.height * zoom.value;
            if (Math.hypot(dx, dy) < 16) {
                props.store.commitDraft();
                return;
            }
        }
        props.store.addDraftPoint(pt);
        return;
    }

    if (tool === "river" || tool === "route") {
        if (props.store.locked.value) return;
        props.store.addDraftPoint(pt);
        return;
    }

    if (tool === "measure") {
        props.store.addDraftPoint(pt);
    }
}

function onViewportDoubleClick(e: MouseEvent) {
    const tool = props.store.activeTool.value;
    if ((tool === "terrain" || tool === "region" || tool === "route" || tool === "river") && props.store.draftPoints.value.length > 0) {
        e.preventDefault();
        const minLen = tool === "route" || tool === "river" ? 2 : 3;
        if (props.store.draftPoints.value.length > minLen) {
            props.store.popDraftPoint();
        }
        props.store.commitDraft();
    }
}

function onViewportContextMenu(e: MouseEvent) {
    e.preventDefault();
    if (props.store.draftPoints.value.length > 0 || props.store.measurePoints.value.length > 0) {
        props.store.popDraftPoint();
    }
}

function onViewportPointerMove(e: PointerEvent) {
    const pt = clientToNormalized(e.clientX, e.clientY);
    hoverPoint.value = pt;

    const d = drag.value;
    if (!d) return;

    if (d.mode === "pan") {
        const dx = e.clientX - d.startClientX;
        const dy = e.clientY - d.startClientY;
        if (Math.hypot(dx, dy) > 2) d.moved = true;
        panX.value = d.origPanX + dx;
        panY.value = d.origPanY + dy;
        return;
    }

    if (!pt) return;

    if (d.mode === "pin") {
        if (!d.active) {
            if (Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) < DRAG_THRESHOLD_PX) return;
            props.store.pushUndoSnapshot();
            d.active = true;
        }
        // Apply grab offset so pin NEVER snaps/jumps to cursor!
        props.store.movePin(d.pinId, {x: pt.x + d.offsetX, y: pt.y + d.offsetY}, false);
        return;
    }

    if (d.mode === "vertex") {
        if (!d.active) {
            if (Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) < DRAG_THRESHOLD_PX) return;
            props.store.pushUndoSnapshot();
            d.active = true;
        }
        props.store.moveVertex(d.kind, d.itemId, d.index, {x: pt.x + d.offsetX, y: pt.y + d.offsetY});
    }
}

function onViewportPointerUp(e: PointerEvent) {
    if (!drag.value) return;
    drag.value = null;
    viewportEl.value?.releasePointerCapture?.(e.pointerId);
}

function onSelectItem(e: PointerEvent, kind: "terrain" | "river" | "region" | "route" | "pin", id: string) {
    // Allow panning right through elements when holding Space/Alt or using middle/right button
    if (spaceHeld.value || e.altKey || e.button !== 0) return;

    const tool = props.store.activeTool.value;

    // In PAN mode: clicking a pin/region/route selects it for reading, but dragging still pans the map!
    if (tool === "pan") {
        props.store.selection.value = {kind, id};
        return;
    }

    if (tool !== "select") return;

    e.stopPropagation();
    props.store.selection.value = {kind, id};

    if (kind === "pin" && !props.store.locked.value && map.value) {
        const pin = map.value.pins.find((p) => p.id === id);
        const pt = clientToNormalized(e.clientX, e.clientY);
        if (pin && pt) {
            drag.value = {
                mode: "pin",
                pinId: id,
                startClientX: e.clientX,
                startClientY: e.clientY,
                origX: pin.x,
                origY: pin.y,
                offsetX: pin.x - pt.x,
                offsetY: pin.y - pt.y,
                active: false,
            };
            viewportEl.value?.setPointerCapture?.(e.pointerId);
        }
    }
}

function onVertexPointerDown(e: PointerEvent, kind: VertexKind, itemId: string, index: number, vPt: MapPoint) {
    if (!canEditPositions.value || e.button !== 0) return;
    e.stopPropagation();
    const pt = clientToNormalized(e.clientX, e.clientY);
    if (!pt) return;
    drag.value = {
        mode: "vertex",
        kind,
        itemId,
        index,
        startClientX: e.clientX,
        startClientY: e.clientY,
        offsetX: vPt.x - pt.x,
        offsetY: vPt.y - pt.y,
        active: false,
    };
    viewportEl.value?.setPointerCapture?.(e.pointerId);
}

function onVertexDblClick(e: MouseEvent, kind: VertexKind, itemId: string, index: number) {
    if (!canEditPositions.value) return;
    e.stopPropagation();
    props.store.removeVertex(kind, itemId, index);
}

function onMidpointClick(e: PointerEvent, kind: VertexKind, itemId: string, afterIdx: number, pt: MapPoint) {
    if (!canEditPositions.value || e.button !== 0) return;
    e.stopPropagation();
    props.store.insertVertex(kind, itemId, afterIdx, pt);
}

function strokeDashFor(style: RouteStyle, width: number): string | undefined {
    if (style === "dashed") return `${String(width * 3.2)} ${String(width * 2)}`;
    if (style === "dotted") return `${String(width * 0.9)} ${String(width * 2.2)}`;
    return undefined;
}

const activeEditableVertices = computed<{
    kind: VertexKind;
    id: string;
    closed: boolean;
    points: MapPoint[];
} | null>(() => {
    if (!canEditPositions.value) return null;
    if (props.store.selectedTerrain.value) {
        return {kind: "terrain", id: props.store.selectedTerrain.value.id, closed: true, points: props.store.selectedTerrain.value.polygon};
    }
    if (props.store.selectedRiver.value) {
        return {kind: "river", id: props.store.selectedRiver.value.id, closed: false, points: props.store.selectedRiver.value.points};
    }
    if (props.store.selectedRegion.value) {
        return {kind: "region", id: props.store.selectedRegion.value.id, closed: true, points: props.store.selectedRegion.value.polygon};
    }
    if (props.store.selectedRoute.value) {
        return {kind: "route", id: props.store.selectedRoute.value.id, closed: false, points: props.store.selectedRoute.value.points};
    }
    return null;
});

const activeMidpoints = computed(() => {
    const info = activeEditableVertices.value;
    if (!info || info.points.length < 2) return [];
    const out: Array<{afterIndex: number; pt: MapPoint}> = [];
    const n = info.points.length;
    const count = info.closed ? n : n - 1;
    for (let i = 0; i < count; i += 1) {
        const a = info.points[i]!;
        const b = info.points[(i + 1) % n]!;
        out.push({afterIndex: i, pt: {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}});
    }
    return out;
});

const draftPreviewPath = computed(() => {
    if (!map.value || props.store.draftPoints.value.length === 0) return "";
    const pts = hoverPoint.value
        ? [...props.store.draftPoints.value, hoverPoint.value]
        : props.store.draftPoints.value;
    const isClosed = props.store.activeTool.value === "terrain" || props.store.activeTool.value === "region";
    return isClosed && pts.length >= 3
        ? buildPolygonPath(pts, map.value.width, map.value.height, false)
        : buildPolylinePath(pts, map.value.width, map.value.height, false);
});

const draftLiveDistance = computed(() => {
    if (!map.value || props.store.activeTool.value !== "route") return "";
    const pts = hoverPoint.value && props.store.draftPoints.value.length >= 1
        ? [...props.store.draftPoints.value, hoverPoint.value]
        : props.store.draftPoints.value;
    if (pts.length < 2) return "";
    return formatDistance(polylineDistance(pts, map.value), map.value.distanceUnit);
});

const measureInfo = computed(() => {
    if (!map.value || props.store.measurePoints.value.length < 2) return null;
    const pts = props.store.measurePoints.value;
    const dist = polylineDistance(pts, map.value);
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    const bearing = bearingDegrees(first, last, map.value);
    const estimates = estimateTravelDays(dist, map.value.travelModes);
    return {formatted: formatDistance(dist, map.value.distanceUnit), bearing, estimates};
});

const scaleBar = computed(() => {
    if (!map.value) return {px: 120, label: "200 km"};
    const targetWorld = map.value.worldWidth * 0.14;
    const pow = Math.pow(10, Math.floor(Math.log10(Math.max(1, targetWorld))));
    const candidates = [1, 2, 2.5, 5, 10].map((m) => m * pow);
    let nice = candidates[0]!;
    for (const c of candidates) {
        if (Math.abs(c - targetWorld) < Math.abs(nice - targetWorld)) nice = c;
    }
    const px = (nice / map.value.worldWidth) * map.value.width;
    return {
        px: Math.max(40, Math.min(map.value.width * 0.3, px)),
        label: formatDistance(nice, map.value.distanceUnit),
    };
});

const cursorClass = computed(() => {
    if (drag.value?.mode === "pan") return "is-grabbing";
    if (spaceHeld.value || props.store.activeTool.value === "pan") return "is-grab";
    if (props.store.activeTool.value === "select") return "is-default";
    return "is-crosshair";
});

async function captureSketchBase64(maxEdge = 896): Promise<string | undefined> {
    const m = map.value;
    if (!m) return undefined;
    const scale = maxEdge / Math.max(m.width, m.height);
    const w = Math.max(256, Math.round(m.width * scale));
    const h = Math.max(256, Math.round(m.height * scale));

    const parts: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(m.width)} ${String(m.height)}" width="${String(w)}" height="${String(h)}">`,
        `<rect x="0" y="0" width="${String(m.width)}" height="${String(m.height)}" fill="${palette.value.oceanBg}"/>`,
    ];

    for (const ter of m.terrains) {
        const d = buildPolygonPath(ter.polygon, m.width, m.height, ter.smooth);
        const stroke = TERRAIN_PRESET_MAP.get(ter.kind)?.strokeColor ?? "#666666";
        parts.push(`<path d="${d}" fill="${ter.color}" fill-opacity="${String(ter.opacity)}" stroke="${stroke}" stroke-width="${ter.kind === "land" ? "2.5" : "1.2"}" stroke-linejoin="round"/>`);
    }

    for (const rv of m.rivers ?? []) {
        const d = buildPolylinePath(rv.points, m.width, m.height, rv.smooth);
        parts.push(`<path d="${d}" fill="none" stroke="${rv.color || "#3b82b6"}" stroke-width="${String(rv.width)}" stroke-linecap="round" stroke-linejoin="round"/>`);
    }

    parts.push("</svg>");
    const blob = new Blob([parts.join("")], {type: "image/svg+xml;charset=utf-8"});
    const url = URL.createObjectURL(blob);
    try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = (e) => reject(e);
            el.src = url;
        });
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return undefined;
        ctx.drawImage(img, 0, 0, w, h);
        return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
    } finally {
        URL.revokeObjectURL(url);
    }
}

defineExpose({
    fitToViewport,
    resetZoom100,
    getSvgElement: () => svgEl.value,
    captureSketchBase64,
});
</script>

<template>
    <div
        ref="viewportEl"
        class="atlas-viewport"
        :class="cursorClass"
        @wheel="onWheel"
        @pointerdown="onViewportPointerDown"
        @pointermove="onViewportPointerMove"
        @pointerup="onViewportPointerUp"
        @pointercancel="onViewportPointerUp"
        @dblclick="onViewportDoubleClick"
        @contextmenu="onViewportContextMenu"
    >
        <div
            v-if="map"
            class="atlas-stage"
            :style="{
                width: String(map.width) + 'px',
                height: String(map.height) + 'px',
                transform: `translate(${panX.toFixed(1)}px, ${panY.toFixed(1)}px) scale(${zoom.toFixed(4)})`,
            }"
        >
            <svg
                ref="svgEl"
                class="atlas-svg"
                :viewBox="`0 0 ${String(map.width)} ${String(map.height)}`"
                :width="map.width"
                :height="map.height"
            >
                <defs>
                    <pattern id="pat-forest" width="22" height="22" patternUnits="userSpaceOnUse">
                        <circle cx="6" cy="7" r="4" fill="rgba(22, 54, 24, 0.28)" />
                        <circle cx="16" cy="15" r="4.5" fill="rgba(22, 54, 24, 0.24)" />
                        <circle cx="16" cy="5" r="2.6" fill="rgba(22, 54, 24, 0.2)" />
                    </pattern>
                    <pattern id="pat-mountain" width="30" height="24" patternUnits="userSpaceOnUse">
                        <path d="M2 20 L10 6 L18 20 M14 20 L21 9 L28 20" fill="none" stroke="rgba(48, 38, 28, 0.36)" stroke-width="1.7" stroke-linejoin="round" />
                    </pattern>
                    <pattern id="pat-snow" width="24" height="24" patternUnits="userSpaceOnUse">
                        <circle cx="5" cy="6" r="1.4" fill="rgba(255,255,255,0.65)" />
                        <circle cx="17" cy="14" r="1.8" fill="rgba(255,255,255,0.55)" />
                        <path d="M11 4 L13 4 M12 3 L12 5" stroke="rgba(120,150,180,0.4)" stroke-width="1" />
                    </pattern>
                    <pattern id="pat-desert" width="28" height="16" patternUnits="userSpaceOnUse">
                        <path d="M0 10 Q7 5 14 10 T28 10" fill="none" stroke="rgba(148, 108, 42, 0.3)" stroke-width="1.3" />
                    </pattern>
                    <pattern id="pat-swamp" width="26" height="18" patternUnits="userSpaceOnUse">
                        <path d="M4 13 L12 13 M15 8 L23 8 M8 13 L8 8 M19 8 L19 3" fill="none" stroke="rgba(35, 58, 38, 0.35)" stroke-width="1.2" />
                    </pattern>
                    <pattern id="pat-water" width="28" height="14" patternUnits="userSpaceOnUse">
                        <path d="M2 7 Q7 4 12 7 T22 7" fill="none" stroke="rgba(255, 255, 255, 0.32)" stroke-width="1.2" />
                    </pattern>
                    <pattern id="pat-volcano" width="24" height="24" patternUnits="userSpaceOnUse">
                        <path d="M3 19 L11 6 L19 19 M11 6 L11 3" fill="none" stroke="rgba(255, 120, 60, 0.45)" stroke-width="1.6" />
                    </pattern>
                    <pattern id="pat-ruins" width="20" height="20" patternUnits="userSpaceOnUse">
                        <rect x="2" y="2" width="7" height="7" fill="none" stroke="rgba(45, 36, 72, 0.3)" stroke-width="1" />
                        <rect x="11" y="11" width="7" height="7" fill="none" stroke="rgba(45, 36, 72, 0.25)" stroke-width="1" />
                    </pattern>

                    <marker
                        v-for="rt in props.store.visibleRoutes.value"
                        :key="'mk-' + rt.id"
                        :id="'arrow-' + rt.id"
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="5.5"
                        markerHeight="5.5"
                        orient="auto-start-reverse"
                    >
                        <path d="M 1 1 L 9 5 L 1 9 z" :fill="rt.color" />
                    </marker>
                </defs>

                <!-- 1. 海洋 / 羊皮纸画布底色 -->
                <rect x="0" y="0" :width="map.width" :height="map.height" :fill="palette.oceanBg" />

                <!-- 2. 可选底图（保持等比不拉伸） -->
                <image
                    v-if="props.store.layers.value.background && props.store.backgroundDataUrl.value"
                    :href="props.store.backgroundDataUrl.value"
                    x="0"
                    y="0"
                    :width="map.width"
                    :height="map.height"
                    preserveAspectRatio="xMidYMid meet"
                    :opacity="map.backgroundOpacity ?? 1"
                />

                <!-- 3. 经纬网格 -->
                <g v-if="props.store.layers.value.grid && map.showGrid" pointer-events="none">
                    <line v-for="i in 9" :key="'gx-' + String(i)" :x1="(map.width / 10) * i" y1="0" :x2="(map.width / 10) * i" :y2="map.height" :stroke="palette.oceanGrid" stroke-width="1" stroke-dasharray="4 6" />
                    <line v-for="j in 7" :key="'gy-' + String(j)" x1="0" :y1="(map.height / 8) * j" :x2="map.width" :y2="(map.height / 8) * j" :stroke="palette.oceanGrid" stroke-width="1" stroke-dasharray="4 6" />
                </g>

                <!-- 4. 地形块图层 -->
                <g v-if="props.store.layers.value.terrains">
                    <g
                        v-for="ter in map.terrains"
                        :key="ter.id"
                        :class="{'atlas-clickable': props.store.activeTool.value === 'select'}"
                        @pointerdown="onSelectItem($event, 'terrain', ter.id)"
                    >
                        <path v-if="ter.kind === 'land'" :d="buildPolygonPath(ter.polygon, map.width, map.height, ter.smooth)" fill="none" :stroke="palette.coastGlow" stroke-width="14" stroke-linejoin="round" />
                        <path
                            :d="buildPolygonPath(ter.polygon, map.width, map.height, ter.smooth)"
                            :fill="ter.color"
                            :fill-opacity="ter.opacity"
                            :stroke="props.store.selection.value?.kind === 'terrain' && props.store.selection.value.id === ter.id
                                ? '#2563eb'
                                : (TERRAIN_PRESET_MAP.get(ter.kind)?.strokeColor ?? '#666')"
                            :stroke-width="props.store.selection.value?.kind === 'terrain' && props.store.selection.value.id === ter.id ? 3 : (ter.kind === 'land' ? 2.4 : 1.4)"
                            stroke-linejoin="round"
                        />
                        <path v-if="(TERRAIN_PRESET_MAP.get(ter.kind)?.pattern ?? 'none') !== 'none'" :d="buildPolygonPath(ter.polygon, map.width, map.height, ter.smooth)" :fill="`url(#pat-${TERRAIN_PRESET_MAP.get(ter.kind)!.pattern})`" pointer-events="none" />
                        <text v-if="props.store.layers.value.labels && ter.showLabel && ter.name" :x="polygonCentroid(ter.polygon).x * map.width" :y="polygonCentroid(ter.polygon).y * map.height" text-anchor="middle" dominant-baseline="middle" :fill="palette.labelColor" :stroke="palette.labelHalo" stroke-width="3.5" paint-order="stroke" font-size="15" font-style="italic" font-weight="600" pointer-events="none">
                            {{ ter.name }}
                        </text>
                    </g>
                </g>

                <!-- 4.5 独立河流图层 -->
                <g v-if="props.store.layers.value.rivers && (map.rivers?.length ?? 0) > 0">
                    <g
                        v-for="rv in map.rivers"
                        :key="rv.id"
                        :class="{'atlas-clickable': props.store.activeTool.value === 'select'}"
                        @pointerdown="onSelectItem($event, 'river', rv.id)"
                    >
                        <path :d="buildPolylinePath(rv.points, map.width, map.height, rv.smooth)" fill="none" stroke="transparent" stroke-width="16" />
                        <path :d="buildPolylinePath(rv.points, map.width, map.height, rv.smooth)" fill="none" :stroke="palette.coastGlow" :stroke-width="rv.width + 4.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.7" />
                        <path :d="buildPolylinePath(rv.points, map.width, map.height, rv.smooth)" fill="none" :stroke="props.store.selection.value?.kind === 'river' && props.store.selection.value.id === rv.id ? '#2563eb' : rv.color" :stroke-width="rv.width" stroke-linecap="round" stroke-linejoin="round" />
                        <text v-if="props.store.layers.value.labels && rv.showLabel !== false && rv.name && rv.points.length >= 2" :x="rv.points[Math.floor(rv.points.length / 2)]!.x * map.width" :y="rv.points[Math.floor(rv.points.length / 2)]!.y * map.height - 9" text-anchor="middle" :fill="rv.color" :stroke="palette.labelHalo" stroke-width="3.5" paint-order="stroke" font-size="12.5" font-style="italic" font-weight="600" pointer-events="none">
                            {{ rv.name }}
                        </text>
                    </g>
                </g>

                <!-- 5. 势力疆域图层 -->
                <g v-if="props.store.layers.value.regions">
                    <g
                        v-for="reg in props.store.visibleRegions.value"
                        :key="reg.id"
                        :class="{'atlas-clickable': props.store.activeTool.value === 'select'}"
                        @pointerdown="onSelectItem($event, 'region', reg.id)"
                    >
                        <path
                            :d="buildPolygonPath(reg.polygon, map.width, map.height, reg.smooth !== false)"
                            :fill="reg.fillColor"
                            :fill-opacity="reg.opacity"
                            :stroke="props.store.selection.value?.kind === 'region' && props.store.selection.value.id === reg.id ? '#2563eb' : reg.strokeColor"
                            :stroke-width="props.store.selection.value?.kind === 'region' && props.store.selection.value.id === reg.id ? 3.5 : 2.2"
                            :stroke-dasharray="reg.dashed ? '10 6' : undefined"
                            stroke-linejoin="round"
                        />
                        <text v-if="props.store.layers.value.labels && reg.name" :x="polygonCentroid(reg.polygon).x * map.width" :y="polygonCentroid(reg.polygon).y * map.height" text-anchor="middle" dominant-baseline="middle" :fill="reg.strokeColor" :stroke="palette.labelHalo" stroke-width="4.5" paint-order="stroke" font-size="18" font-weight="700" letter-spacing="2" pointer-events="none">
                            {{ reg.name }}
                        </text>
                    </g>
                </g>

                <!-- 6. 行军与交通路线图层 -->
                <g v-if="props.store.layers.value.routes">
                    <g
                        v-for="rt in props.store.visibleRoutes.value"
                        :key="rt.id"
                        class="atlas-clickable"
                        @pointerdown="onSelectItem($event, 'route', rt.id)"
                        @pointerenter="hoveredRouteId = rt.id"
                        @pointerleave="hoveredRouteId = hoveredRouteId === rt.id ? null : hoveredRouteId"
                    >
                        <path :d="buildPolylinePath(rt.points, map.width, map.height, rt.smooth)" fill="none" stroke="transparent" stroke-width="14" />
                        <path :d="buildPolylinePath(rt.points, map.width, map.height, rt.smooth)" fill="none" :stroke="palette.labelHalo" :stroke-width="rt.width + 2.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.7" />
                        <path :d="buildPolylinePath(rt.points, map.width, map.height, rt.smooth)" fill="none" :stroke="(props.store.selection.value?.kind === 'route' && props.store.selection.value.id === rt.id) || hoveredRouteId === rt.id ? '#2563eb' : rt.color" :stroke-width="hoveredRouteId === rt.id ? rt.width + 1 : rt.width" :stroke-dasharray="strokeDashFor(rt.style, rt.width)" stroke-linecap="round" stroke-linejoin="round" :marker-end="rt.arrow ? `url(#arrow-${rt.id})` : undefined" />
                        <text
                            v-if="props.store.layers.value.labels && rt.name && rt.points.length >= 2 && (props.store.layers.value.routeLabels || hoveredRouteId === rt.id || (props.store.selection.value?.kind === 'route' && props.store.selection.value.id === rt.id))"
                            :x="rt.points[Math.floor(rt.points.length / 2)]!.x * map.width"
                            :y="rt.points[Math.floor(rt.points.length / 2)]!.y * map.height - 10"
                            text-anchor="middle"
                            :fill="rt.color"
                            :stroke="palette.labelHalo"
                            stroke-width="3.5"
                            paint-order="stroke"
                            font-size="13"
                            font-weight="600"
                            pointer-events="none"
                        >
                            {{ rt.name }} ({{ formatDistance(polylineDistance(rt.points, map), map.distanceUnit) }})
                        </text>
                    </g>
                </g>

                <!-- 7. 地点图钉图层 -->
                <g v-if="props.store.layers.value.pins">
                    <g
                        v-for="pin in props.store.visiblePins.value"
                        :key="pin.id"
                        :class="canEditPositions ? 'atlas-pin-move' : 'atlas-clickable'"
                        :transform="`translate(${(pin.x * map.width).toFixed(1)}, ${(pin.y * map.height).toFixed(1)}) scale(${Math.min(1.6, Math.max(0.5, invScale)).toFixed(3)})`"
                        @pointerdown="onSelectItem($event, 'pin', pin.id)"
                    >
                        <circle v-if="props.store.selection.value?.kind === 'pin' && props.store.selection.value.id === pin.id" r="18" fill="none" stroke="#2563eb" stroke-width="2.5" stroke-dasharray="4 3" data-export-ignore="true" />
                        <circle r="11.5" :fill="pin.color" stroke="#ffffff" stroke-width="2.4" />
                        <text text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-size="12" font-weight="700" pointer-events="none">
                            {{ PIN_ICON_MAP.get(pin.icon)?.glyph ?? "•" }}
                        </text>
                        <text v-if="props.store.layers.value.labels && pin.name" y="22" text-anchor="middle" :fill="palette.labelColor" :stroke="palette.labelHalo" stroke-width="4" paint-order="stroke" font-size="13.5" font-weight="700" pointer-events="none">
                            {{ pin.name }}
                        </text>
                    </g>
                </g>

                <!-- 8. 复古指南针与比例尺 -->
                <g v-if="map.showCompass" :transform="`translate(${String(map.width - 58)}, 58)`" pointer-events="none" opacity="0.82">
                    <circle r="28" fill="none" :stroke="palette.compassColor" stroke-width="1.3" />
                    <polygon points="0,-24 5,-5 0,-9 -5,-5" :fill="palette.compassColor" />
                    <polygon points="0,24 5,5 0,9 -5,5" fill="none" :stroke="palette.compassColor" stroke-width="1.2" />
                    <polygon points="24,0 5,5 9,0 5,-5" fill="none" :stroke="palette.compassColor" stroke-width="1.2" />
                    <polygon points="-24,0 -5,5 -9,0 -5,-5" fill="none" :stroke="palette.compassColor" stroke-width="1.2" />
                    <text y="-32" text-anchor="middle" :fill="palette.compassColor" font-size="11" font-weight="700">N</text>
                    <text y="41" text-anchor="middle" :fill="palette.compassColor" font-size="10">S</text>
                    <text x="34" y="4" text-anchor="middle" :fill="palette.compassColor" font-size="10">E</text>
                    <text x="-34" y="4" text-anchor="middle" :fill="palette.compassColor" font-size="10">W</text>
                </g>

                <g :transform="`translate(24, ${String(map.height - 28)})`" pointer-events="none">
                    <rect x="-8" y="-18" :width="scaleBar.px + 16" height="30" rx="4" :fill="palette.labelHalo" opacity="0.78" />
                    <path :d="`M 0 -4 L 0 4 L ${scaleBar.px.toFixed(1)} 4 L ${scaleBar.px.toFixed(1)} -4 M ${(scaleBar.px / 2).toFixed(1)} 0 L ${(scaleBar.px / 2).toFixed(1)} 4`" fill="none" :stroke="palette.labelColor" stroke-width="2" />
                    <text :x="scaleBar.px / 2" y="-5" text-anchor="middle" :fill="palette.labelColor" font-size="11.5" font-weight="700">
                        {{ scaleBar.label }}
                    </text>
                </g>

                <!-- 9. 编辑辅助层 -->
                <g data-export-ignore="true">
                    <template v-if="activeEditableVertices">
                        <circle
                            v-for="mid in activeMidpoints"
                            :key="'mid-' + String(mid.afterIndex)"
                            :cx="mid.pt.x * map.width"
                            :cy="mid.pt.y * map.height"
                            :r="5 * Math.min(1.5, invScale)"
                            fill="rgba(37, 99, 235, 0.35)"
                            stroke="#ffffff"
                            :stroke-width="1.5 * Math.min(1.5, invScale)"
                            class="atlas-midpoint"
                            @pointerdown="onMidpointClick($event, activeEditableVertices.kind, activeEditableVertices.id, mid.afterIndex, mid.pt)"
                        >
                            <title>点击在此边插入新顶点</title>
                        </circle>
                        <circle
                            v-for="(v, vIdx) in activeEditableVertices.points"
                            :key="'v-' + String(vIdx)"
                            :cx="v.x * map.width"
                            :cy="v.y * map.height"
                            :r="6.5 * Math.min(1.5, invScale)"
                            fill="#ffffff"
                            stroke="#2563eb"
                            :stroke-width="2.4 * Math.min(1.5, invScale)"
                            class="atlas-vertex"
                            @pointerdown="onVertexPointerDown($event, activeEditableVertices.kind, activeEditableVertices.id, vIdx, v)"
                            @dblclick="onVertexDblClick($event, activeEditableVertices.kind, activeEditableVertices.id, vIdx)"
                        >
                            <title>拖拽移动顶点；双击删除顶点</title>
                        </circle>
                    </template>

                    <template v-if="props.store.draftPoints.value.length > 0">
                        <path :d="draftPreviewPath" :fill="(props.store.activeTool.value === 'route' || props.store.activeTool.value === 'river') ? 'none' : 'rgba(37, 99, 235, 0.22)'" stroke="#2563eb" :stroke-width="2.5 * Math.min(1.5, invScale)" stroke-dasharray="6 4" pointer-events="none" />
                        <circle v-for="(dp, dIdx) in props.store.draftPoints.value" :key="'dp-' + String(dIdx)" :cx="dp.x * map.width" :cy="dp.y * map.height" :r="(dIdx === 0 ? 8 : 5.5) * Math.min(1.5, invScale)" :fill="dIdx === 0 ? '#2563eb' : '#ffffff'" stroke="#2563eb" :stroke-width="2 * Math.min(1.5, invScale)" pointer-events="none" />
                    </template>

                    <template v-if="props.store.measurePoints.value.length > 0">
                        <path v-if="props.store.measurePoints.value.length >= 2" :d="buildPolylinePath(props.store.measurePoints.value, map.width, map.height, false)" fill="none" stroke="#ef4444" :stroke-width="3 * Math.min(1.5, invScale)" stroke-dasharray="8 5" pointer-events="none" />
                        <circle v-for="(mp, mIdx) in props.store.measurePoints.value" :key="'mp-' + String(mIdx)" :cx="mp.x * map.width" :cy="mp.y * map.height" :r="6 * Math.min(1.5, invScale)" fill="#ef4444" stroke="#ffffff" :stroke-width="2 * Math.min(1.5, invScale)" pointer-events="none" />
                    </template>
                </g>
            </svg>
        </div>

        <!-- 左上角操作提示角标 -->
        <div v-if="map" class="atlas-mode-pill" @pointerdown.stop>
            <span v-if="spaceHeld">临时平移画布中（松开空格恢复）</span>
            <span v-else-if="props.store.activeTool.value === 'pan'">浏览平移模式（拖动画布，绝不误动图钉）</span>
            <span v-else-if="props.store.activeTool.value === 'select'">
                {{ props.store.locked.value ? "编辑模式（点位已锁定）" : "编辑模式（拖图钉/顶点；按住空格或右键平移）" }}
            </span>
            <span v-else>绘制中（按住空格或中键平移）</span>
        </div>

        <div v-if="props.store.draftPoints.value.length > 0" class="atlas-float-bar" @pointerdown.stop>
            <span>
                已点 {{ props.store.draftPoints.value.length }} 个点
                <template v-if="draftLiveDistance"> · 约 {{ draftLiveDistance }}</template>
                （右键撤回 · Enter/双击完成）
            </span>
            <button type="button" class="atlas-chip-btn is-primary" @click="props.store.commitDraft()">完成</button>
            <button type="button" class="atlas-chip-btn" @click="props.store.popDraftPoint()">撤回一点</button>
            <button type="button" class="atlas-chip-btn" @click="props.store.cancelDraft()">取消</button>
        </div>

        <div v-if="props.store.activeTool.value === 'measure' && measureInfo" class="atlas-measure-card" @pointerdown.stop>
            <div class="atlas-measure-card__head">
                <strong>总距 {{ measureInfo.formatted }}</strong>
                <span>{{ measureInfo.bearing.cardinal }} ({{ measureInfo.bearing.degrees }}°)</span>
                <button type="button" class="atlas-chip-btn" @click="props.store.cancelDraft()">清除</button>
            </div>
            <div class="atlas-measure-card__rows">
                <span v-for="est in measureInfo.estimates" :key="est.id">
                    {{ est.name }}：<strong>{{ est.formatted }}</strong>
                </span>
            </div>
        </div>

        <!-- 独立的右下角缩放与适配控件 -->
        <div v-if="map" class="atlas-zoom-bar" @pointerdown.stop>
            <button type="button" class="atlas-zoom-btn" title="缩小 (-)" @click="zoomStep(1 / 1.25)">−</button>
            <button type="button" class="atlas-zoom-btn atlas-zoom-pct" title="点击重置为 100%" @click="resetZoom100()">
                {{ Math.round(zoom * 100) }}%
            </button>
            <button type="button" class="atlas-zoom-btn" title="放大 (+)" @click="zoomStep(1.25)">+</button>
            <button type="button" class="atlas-zoom-btn atlas-zoom-fit" title="适应窗口 (0)" @click="fitToViewport()">适配</button>
        </div>
    </div>
</template>

<style scoped>
.atlas-viewport {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 220px;
    overflow: hidden;
    background: var(--bg-input);
    user-select: none;
    touch-action: none;
}

.atlas-viewport.is-grab { cursor: grab; }
.atlas-viewport.is-grabbing { cursor: grabbing; }
.atlas-viewport.is-default { cursor: default; }
.atlas-viewport.is-crosshair { cursor: crosshair; }

.atlas-stage {
    position: absolute;
    left: 0;
    top: 0;
    transform-origin: 0 0;
    box-shadow: var(--elevation-panel);
}

.atlas-svg { display: block; }
.atlas-clickable { cursor: pointer; }
.atlas-pin-move { cursor: move; }
.atlas-vertex { cursor: move; }
.atlas-midpoint { cursor: cell; }

.atlas-mode-pill {
    position: absolute;
    left: var(--space-3);
    top: var(--space-3);
    padding: 2px var(--space-3);
    border-radius: var(--radius-control);
    background: color-mix(in srgb, var(--overlay-surface) 88%, transparent);
    border: 1px solid var(--border-color);
    font-size: var(--text-2xs);
    color: var(--text-secondary);
    pointer-events: none;
    z-index: 3;
}

.atlas-float-bar {
    position: absolute;
    top: var(--space-3);
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-panel);
    background: var(--overlay-surface);
    border: 1px solid var(--border-color);
    box-shadow: var(--elevation-popover);
    font-size: var(--text-2xs);
    color: var(--text-main);
    white-space: nowrap;
    z-index: 4;
}

.atlas-chip-btn {
    padding: 2px var(--space-3);
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--bg-subtle);
    color: var(--text-main);
    font-size: var(--text-2xs);
    cursor: pointer;
}

.atlas-chip-btn.is-primary {
    background: var(--accent-main);
    border-color: var(--accent-main);
    color: var(--text-inverse);
}

.atlas-measure-card {
    position: absolute;
    left: var(--space-3);
    bottom: var(--space-3);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius-panel);
    background: var(--overlay-surface);
    border: 1px solid var(--border-color);
    box-shadow: var(--elevation-popover);
    font-size: var(--text-xs);
    color: var(--text-main);
    max-width: 340px;
    z-index: 4;
}

.atlas-measure-card__head {
    display: flex;
    align-items: center;
    gap: var(--space-3);
}

.atlas-measure-card__rows {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
    font-size: var(--text-2xs);
    color: var(--text-secondary);
}

.atlas-zoom-bar {
    position: absolute;
    right: var(--space-3);
    bottom: var(--space-3);
    display: flex;
    align-items: center;
    border-radius: var(--radius-control);
    background: var(--overlay-surface);
    border: 1px solid var(--border-color);
    box-shadow: var(--elevation-popover);
    overflow: hidden;
    z-index: 4;
}

.atlas-zoom-btn {
    border: none;
    background: transparent;
    color: var(--text-main);
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-xs);
    font-family: var(--font-mono);
    cursor: pointer;
}

.atlas-zoom-btn:hover { background: var(--bg-hover); }

.atlas-zoom-pct {
    border-left: 1px solid var(--divider);
    border-right: 1px solid var(--divider);
    min-width: 50px;
}

.atlas-zoom-fit {
    border-left: 1px solid var(--divider);
    font-family: inherit;
    font-size: var(--text-2xs);
}
</style>
