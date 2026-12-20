<script setup lang="ts">
import {computed, ref, watch} from "vue";

import type {ViewContext} from "@notnotype/nb-plugin-sdk/workbench";
import {
    AlertDialog,
    Badge,
    Button,
    Field,
    IconButton,
    Input,
    NumberInput,
    SearchSelect,
    Select,
    Switch,
    Textarea,
} from "@notnotype/nb-plugin-sdk/components";

import type {CanvasTheme, DistanceUnit, PinIcon, RouteStyle, TerrainKind} from "../shared/contracts";
import {estimateTravelDays, formatDistance} from "../shared/geometry";
import {
    DISTANCE_UNIT_LABELS,
    FACTION_SWATCHES,
    PIN_ICONS,
    TERRAIN_PRESETS,
    TERRAIN_PRESET_MAP,
    THEME_PALETTES,
} from "../shared/presets";
import AiRenderPanel from "./AiRenderPanel.vue";
import ElementListPanel from "./ElementListPanel.vue";
import AtlasCanvas from "./AtlasCanvas.vue";
import type {AtlasStore, AtlasTool} from "./atlas-store";

const props = defineProps<{
    context: ViewContext;
    store: AtlasStore;
}>();

const fullscreen = ref(false);
const showInspector = ref(false);
const drawerTab = ref<"inspect" | "ai">("inspect");
const showCreateBox = ref(false);
const newMapName = ref("泰拉大陆");
const deleteConfirmOpen = ref(false);

const inlineCanvasRef = ref<InstanceType<typeof AtlasCanvas> | null>(null);
const modalCanvasRef = ref<InstanceType<typeof AtlasCanvas> | null>(null);

watch(
    () => props.context.visible.value,
    (vis) => {
        if (vis && !props.store.dirty.value) {
            void props.store.refreshMapList();
        }
    },
);

watch(
    () => props.store.selection.value,
    (sel) => {
        if (sel) {
            drawerTab.value = "inspect";
            showInspector.value = true;
        }
    },
);

const mapOptions = computed(() =>
    props.store.maps.value.map((m) => ({
        value: m.id,
        label: m.name,
        description: `${String(m.terrainCount)}地形 · ${String(m.regionCount)}势力 · ${String(m.pinCount)}点`,
    })),
);

const themeOptions = Object.values(THEME_PALETTES).map((p) => ({value: p.id, label: p.label}));
const unitOptions = (Object.keys(DISTANCE_UNIT_LABELS) as DistanceUnit[]).map((u) => ({value: u, label: DISTANCE_UNIT_LABELS[u]}));
const terrainKindOptions = TERRAIN_PRESETS.map((t) => ({value: t.kind, label: t.label}));
const pinIconOptions = PIN_ICONS.map((p) => ({value: p.id, label: p.glyph + " " + p.label}));

const routeStyleOptions: Array<{value: RouteStyle; label: string}> = [
    {value: "dashed", label: "虚线（行军 / 探索）"},
    {value: "solid", label: "实线（官道 / 商路）"},
    {value: "dotted", label: "点线（隐秘 / 航道）"},
];

const imageOptions = computed(() => [
    {value: "__none__", label: "无底图（纯矢量地形模式）"},
    ...props.store.projectImages.value.map((img) => ({value: img, label: img})),
]);

const mdFileOptions = computed(() => [
    {value: "__none__", label: "不关联文件"},
    ...props.store.projectMdFiles.value.map((f) => ({value: f, label: f})),
]);

const toolDefs: ReadonlyArray<{id: AtlasTool; label: string; icon: string; tip: string}> = [
    {id: "pan", label: "平移", icon: "i-lucide-hand", tip: "纯浏览与拖动画布，绝不误拖图钉或顶点"},
    {id: "select", label: "编辑", icon: "i-lucide-mouse-pointer-2", tip: "选中并移动图钉、编辑多边形/路线顶点（需拖动超过6px防误触）"},
    {id: "terrain", label: "地形块", icon: "i-lucide-mountain", tip: "绘制陆地/山脉/森林/雪原/湖泊等无底图地形块（双击闭合）"},
    {id: "river", label: "河流", icon: "i-lucide-waves", tip: "绘制独立河流与水系曲线（双击完成）"},
    {id: "region", label: "势力", icon: "i-lucide-flag", tip: "圈画势力疆域多边形（支持章节演进）"},
    {id: "route", label: "路线", icon: "i-lucide-route", tip: "绘制行军/商路折线（自动算里程与天数）"},
    {id: "pin", label: "图钉", icon: "i-lucide-map-pin", tip: "点击放置城池/要塞/遗迹/营地等地点"},
    {id: "measure", label: "测距", icon: "i-lucide-ruler", tip: "临时测算距离、方位角与行军耗时"},
];

async function handleCreateMap(withContinent: boolean) {
    const ok = await props.store.createMap(newMapName.value, withContinent);
    if (ok) showCreateBox.value = false;
}

async function handleExportPng() {
    const activeCanvas = fullscreen.value ? modalCanvasRef.value : inlineCanvasRef.value;
    const svg = activeCanvas?.getSvgElement();
    if (!svg) return;
    await props.store.exportSvgToProjectPng(svg);
}

async function captureActiveSketch(): Promise<string | undefined> {
    const activeCanvas = fullscreen.value ? modalCanvasRef.value : inlineCanvasRef.value;
    return await activeCanvas?.captureSketchBase64(896);
}

function openAiDrawer() {
    drawerTab.value = "ai";
    showInspector.value = true;
}

function toggleInspectDrawer() {
    if (showInspector.value && drawerTab.value === "inspect") {
        showInspector.value = false;
    } else {
        drawerTab.value = "inspect";
        showInspector.value = true;
    }
}

function addTravelMode() {
    const map = props.store.currentMap.value;
    if (!map) return;
    props.store.pushUndoSnapshot();
    map.travelModes.push({id: "mode-" + String(Date.now()).slice(-5), name: "新出行方式", speedPerDay: 60});
}

function removeTravelMode(idx: number) {
    const map = props.store.currentMap.value;
    if (!map || map.travelModes.length <= 1) return;
    props.store.pushUndoSnapshot();
    map.travelModes.splice(idx, 1);
}

function parseOptionalChapter(raw: string): number | null {
    const t = raw.trim();
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function onTerrainKindChange(kind: TerrainKind) {
    const ter = props.store.selectedTerrain.value;
    if (!ter) return;
    props.store.pushUndoSnapshot();
    ter.kind = kind;
    const preset = TERRAIN_PRESET_MAP.get(kind);
    if (preset) {
        ter.color = preset.defaultColor;
        ter.opacity = preset.defaultOpacity;
    }
}

const selectedRouteEstimates = computed(() => {
    const map = props.store.currentMap.value;
    if (!map || !props.store.selectedRoute.value) return [];
    return estimateTravelDays(props.store.selectedRouteDistance.value, map.travelModes);
});

const inspectorTitle = computed(() => {
    if (drawerTab.value === "ai") return "Nano Banana 写实渲染";
    if (props.store.selectedPin.value) return "编辑地点图钉";
    if (props.store.selectedTerrain.value) return "编辑地形块";
    if (props.store.selectedRiver.value) return "编辑河流";
    if (props.store.selectedRegion.value) return "编辑势力疆域";
    if (props.store.selectedRoute.value) return "编辑行军路线";
    return "地图属性与图层";
});
</script>

<template>
    <div class="atlas-root">
        <!-- 顶部主操作栏 -->
        <div class="atlas-topbar">
            <div class="atlas-topbar__left">
                <Select
                    v-if="props.store.maps.value.length > 0"
                    :model-value="props.store.currentMap.value?.id ?? ''"
                    :options="mapOptions"
                    size="sm"
                    @update:model-value="(id) => id && props.store.openMap(id)"
                />
                <span v-else class="atlas-empty-title">世界地图工作室</span>
            </div>
            <div class="atlas-topbar__actions">
                <IconButton icon-class="i-lucide-plus" aria-label="新建地图" title="新建地图" size="sm" @click="showCreateBox = !showCreateBox" />
                <IconButton
                    icon-class="i-lucide-save"
                    aria-label="保存地图"
                    :title="props.store.dirty.value ? '保存修改 (Ctrl+S)' : '已保存'"
                    size="sm"
                    :disabled="!props.store.currentMap.value || props.store.saving.value"
                    @click="props.store.saveCurrentMap()"
                />
                <IconButton
                    icon-class="i-lucide-wand-sparkles"
                    aria-label="Nano Banana 写实地图渲染"
                    title="调用 Nano Banana 渲染写实羊皮纸底图 / 出版级插图"
                    size="sm"
                    :disabled="!props.store.currentMap.value"
                    @click="openAiDrawer"
                />
                <IconButton
                    :icon-class="props.store.locked.value ? 'i-lucide-lock' : 'i-lucide-unlock'"
                    :aria-label="props.store.locked.value ? '解锁点位编辑' : '锁定全部点位防误拖'"
                    :title="props.store.locked.value ? '已锁定点位（点击解锁）' : '锁定点位防止误拖'"
                    size="sm"
                    :disabled="!props.store.currentMap.value"
                    @click="props.store.locked.value = !props.store.locked.value"
                />
                <IconButton
                    icon-class="i-lucide-undo-2"
                    aria-label="撤销"
                    title="撤销 (Ctrl+Z)"
                    size="sm"
                    :disabled="!props.store.canUndo.value"
                    @click="props.store.undo()"
                />
                <IconButton
                    icon-class="i-lucide-sliders-horizontal"
                    aria-label="属性与图层设置"
                    title="属性与图层设置"
                    size="sm"
                    :disabled="!props.store.currentMap.value"
                    @click="toggleInspectDrawer"
                />
                <IconButton
                    icon-class="i-lucide-maximize-2"
                    aria-label="全屏大画布"
                    title="展开全屏大画布工作台"
                    size="sm"
                    :disabled="!props.store.currentMap.value"
                    @click="fullscreen = true"
                />
                <IconButton
                    icon-class="i-lucide-image-down"
                    aria-label="导出为 PNG"
                    title="将当前地图导出为 PNG 写入作品 插图/"
                    size="sm"
                    :disabled="!props.store.currentMap.value"
                    @click="handleExportPng"
                />
                <IconButton
                    icon-class="i-lucide-refresh-cw"
                    aria-label="刷新地图"
                    title="刷新作品地图与素材列表"
                    size="sm"
                    @click="props.store.loadInitial()"
                />
            </div>
        </div>

        <!-- 新建地图展开条 -->
        <div v-if="showCreateBox" class="atlas-create-bar">
            <Input v-model="newMapName" placeholder="地图名称（如：泰拉大陆、北境战略图）" size="sm" />
            <div class="atlas-row-2">
                <Button size="sm" variant="primary" icon-class="i-lucide-sparkles" @click="handleCreateMap(true)">新建并生成大陆</Button>
                <Button size="sm" variant="secondary" icon-class="i-lucide-waves" @click="handleCreateMap(false)">新建空白海洋</Button>
            </div>
        </div>

        <!-- 状态 / 错误提示条 -->
        <p v-if="props.store.errorMessage.value" class="atlas-banner atlas-banner--danger" role="alert">
            {{ props.store.errorMessage.value }}
        </p>
        <p v-else-if="props.store.statusMessage.value" class="atlas-banner atlas-banner--info" aria-live="polite">
            <span>{{ props.store.statusMessage.value }}</span>
            <Badge v-if="props.store.dirty.value" tone="warning" size="sm">未保存</Badge>
        </p>

        <!-- 空态引导 -->
        <div v-if="!props.store.currentMap.value" class="atlas-empty">
            <i class="i-lucide-map atlas-empty__icon" />
            <strong>当前作品还没有地图</strong>
            <p class="atlas-muted">无需底图即可先用地形块与河流定好大陆骨架，再一键调用 Nano Banana 渲出钢笔淡彩羊皮纸写实地图！</p>
            <Input v-model="newMapName" placeholder="输入第一张地图名称…" size="sm" />
            <div class="atlas-empty__btns">
                <Button variant="primary" size="sm" icon-class="i-lucide-sparkles" @click="handleCreateMap(true)">生成自然海岸大陆（推荐）</Button>
                <Button variant="secondary" size="sm" icon-class="i-lucide-waves" @click="handleCreateMap(false)">从空白海洋开始画</Button>
            </div>
        </div>

        <!-- 正常编辑主体 -->
        <template v-else>
            <div class="atlas-toolbar">
                <button
                    v-for="t in toolDefs"
                    :key="t.id"
                    type="button"
                    class="atlas-tool-btn"
                    :class="{'is-active': props.store.activeTool.value === t.id}"
                    :title="t.tip"
                    @click="props.store.setTool(t.id)"
                >
                    <i :class="t.icon" />
                    <span>{{ t.label }}</span>
                </button>
            </div>

            <!-- 工具子参数条 -->
            <div v-if="props.store.activeTool.value === 'terrain'" class="atlas-subbar">
                <button
                    v-for="tp in TERRAIN_PRESETS"
                    :key="tp.kind"
                    type="button"
                    class="atlas-swatch-chip"
                    :class="{'is-active': props.store.activeTerrainKind.value === tp.kind}"
                    @click="props.store.activeTerrainKind.value = tp.kind"
                >
                    <span class="atlas-dot" :style="{background: tp.defaultColor}" />
                    <span>{{ tp.label.split(' / ')[0] }}</span>
                </button>
            </div>
            <div v-else-if="props.store.activeTool.value === 'river'" class="atlas-subbar">
                <span class="atlas-subbar-label">水系色：</span>
                <button
                    v-for="c in ['#3b82b6', '#0284c7', '#0ea5e9', '#1d4ed8', '#0d9488']"
                    :key="c"
                    type="button"
                    class="atlas-color-dot"
                    :class="{'is-active': props.store.activeRiverColor.value === c}"
                    :style="{background: c}"
                    @click="props.store.activeRiverColor.value = c"
                />
            </div>
            <div v-else-if="props.store.activeTool.value === 'region'" class="atlas-subbar">
                <span class="atlas-subbar-label">势力色：</span>
                <button
                    v-for="c in FACTION_SWATCHES"
                    :key="c"
                    type="button"
                    class="atlas-color-dot"
                    :class="{'is-active': props.store.activeFactionColor.value === c}"
                    :style="{background: c}"
                    @click="props.store.activeFactionColor.value = c"
                />
            </div>
            <div v-else-if="props.store.activeTool.value === 'route'" class="atlas-subbar">
                <span class="atlas-subbar-label">路线色：</span>
                <button
                    v-for="c in ['#b91c1c', '#1d4ed8', '#15803d', '#b45309', '#7e22ce', '#0f172a']"
                    :key="c"
                    type="button"
                    class="atlas-color-dot"
                    :class="{'is-active': props.store.activeRouteColor.value === c}"
                    :style="{background: c}"
                    @click="props.store.activeRouteColor.value = c"
                />
            </div>
            <div v-else-if="props.store.activeTool.value === 'pin'" class="atlas-subbar">
                <button
                    v-for="pi in PIN_ICONS"
                    :key="pi.id"
                    type="button"
                    class="atlas-swatch-chip"
                    :class="{'is-active': props.store.activePinIcon.value === pi.id}"
                    @click="props.store.activePinIcon.value = pi.id"
                >
                    <span class="atlas-dot" :style="{background: pi.defaultColor}" />
                    <span>{{ pi.label.split(' / ')[0] }}</span>
                </button>
            </div>

            <!-- 画布与侧栏抽屉 -->
            <div class="atlas-workspace">
                <AtlasCanvas v-if="!fullscreen" ref="inlineCanvasRef" :store="props.store" />

                <div v-if="showInspector && !fullscreen" class="atlas-drawer">
                    <div class="atlas-drawer__head">
                        <div class="atlas-drawer-tabs">
                            <button
                                type="button"
                                class="atlas-tab-pill"
                                :class="{'is-active': drawerTab === 'inspect'}"
                                @click="drawerTab = 'inspect'"
                            >
                                {{ drawerTab === 'inspect' ? inspectorTitle : '属性/图层' }}
                            </button>
                            <button
                                type="button"
                                class="atlas-tab-pill"
                                :class="{'is-active': drawerTab === 'ai'}"
                                @click="drawerTab = 'ai'"
                            >
                                AI 渲染
                            </button>
                        </div>
                        <IconButton icon-class="i-lucide-x" aria-label="收起" size="sm" @click="showInspector = false" />
                    </div>
                    <div class="atlas-drawer__body">
                        <AiRenderPanel
                            v-if="drawerTab === 'ai'"
                            :store="props.store"
                            :capture-sketch="captureActiveSketch"
                        />

                        <!-- 选中图钉 -->
                        <template v-else-if="props.store.selectedPin.value">
                            <Field label="地点名称"><Input v-model="props.store.selectedPin.value.name" size="sm" /></Field>
                            <div class="atlas-row-2">
                                <Field label="图标">
                                    <Select :model-value="props.store.selectedPin.value.icon" :options="pinIconOptions" size="sm" @update:model-value="(v) => { props.store.selectedPin.value!.icon = v as PinIcon; }" />
                                </Field>
                                <Field label="颜色"><input v-model="props.store.selectedPin.value.color" type="color" class="atlas-color-input" /></Field>
                            </div>
                            <Field label="所属势力"><Input v-model="props.store.selectedPin.value.faction" size="sm" /></Field>
                            <Field label="地理 / 剧情简介"><Textarea v-model="props.store.selectedPin.value.summary" :rows="3" /></Field>
                            <Field label="关联书内档案 (.md)">
                                <SearchSelect
                                    :model-value="props.store.selectedPin.value.linkedFile || '__none__'"
                                    :options="mdFileOptions"
                                    size="sm"
                                    @update:model-value="(v) => { props.store.selectedPin.value!.linkedFile = v === '__none__' ? '' : v; }"
                                />
                            </Field>
                            <div class="atlas-row-2">
                                <Field label="起始章">
                                    <Input :model-value="props.store.selectedPin.value.fromChapter != null ? String(props.store.selectedPin.value.fromChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedPin.value!.fromChapter = parseOptionalChapter(v); }" />
                                </Field>
                                <Field label="结束章">
                                    <Input :model-value="props.store.selectedPin.value.toChapter != null ? String(props.store.selectedPin.value.toChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedPin.value!.toChapter = parseOptionalChapter(v); }" />
                                </Field>
                            </div>
                            <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除此图钉</Button>
                        </template>

                        <!-- 选中地形块 -->
                        <template v-else-if="props.store.selectedTerrain.value">
                            <Field label="地形名称"><Input v-model="props.store.selectedTerrain.value.name" size="sm" /></Field>
                            <Field label="地形类型">
                                <Select :model-value="props.store.selectedTerrain.value.kind" :options="terrainKindOptions" size="sm" @update:model-value="(v) => onTerrainKindChange(v as TerrainKind)" />
                            </Field>
                            <div class="atlas-row-2">
                                <Field label="填充色"><input v-model="props.store.selectedTerrain.value.color" type="color" class="atlas-color-input" /></Field>
                                <Field label="不透明度">
                                    <NumberInput :model-value="String(props.store.selectedTerrain.value.opacity)" min="0.1" max="1" step="0.05" size="sm" @update:model-value="(v) => { const n = Number(v); if (Number.isFinite(n)) props.store.selectedTerrain.value!.opacity = Math.min(1, Math.max(0.05, n)); }" />
                                </Field>
                            </div>
                            <div class="atlas-switch-row"><span>平滑自然海岸线</span><Switch v-model="props.store.selectedTerrain.value.smooth" size="sm" /></div>
                            <div class="atlas-switch-row">
                                <span>显示地形名称</span>
                                <Switch :model-value="Boolean(props.store.selectedTerrain.value.showLabel)" size="sm" @update:model-value="(v) => { props.store.selectedTerrain.value!.showLabel = v; }" />
                            </div>
                            <div class="atlas-row-2">
                                <Button size="sm" variant="secondary" @click="props.store.reorderTerrain(props.store.selectedTerrain.value!.id, -1)">下移一层</Button>
                                <Button size="sm" variant="secondary" @click="props.store.reorderTerrain(props.store.selectedTerrain.value!.id, 1)">上移一层</Button>
                            </div>
                            <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除此地形块</Button>
                        </template>

                        <!-- 选中河流 -->
                        <template v-else-if="props.store.selectedRiver.value">
                            <Field label="河流名称"><Input v-model="props.store.selectedRiver.value.name" size="sm" /></Field>
                            <div class="atlas-row-2">
                                <Field label="河水颜色"><input v-model="props.store.selectedRiver.value.color" type="color" class="atlas-color-input" /></Field>
                                <Field label="河道宽度">
                                    <NumberInput :model-value="String(props.store.selectedRiver.value.width)" min="1" max="16" step="1" size="sm" @update:model-value="(v) => { const n = Number(v); if (Number.isFinite(n)) props.store.selectedRiver.value!.width = Math.min(16, Math.max(1, n)); }" />
                                </Field>
                            </div>
                            <div class="atlas-switch-row"><span>平滑蜿蜒河道</span><Switch v-model="props.store.selectedRiver.value.smooth" size="sm" /></div>
                            <div class="atlas-switch-row">
                                <span>显示河名</span>
                                <Switch :model-value="props.store.selectedRiver.value.showLabel !== false" size="sm" @update:model-value="(v) => { props.store.selectedRiver.value!.showLabel = v; }" />
                            </div>
                            <Field label="水系备注"><Textarea v-model="props.store.selectedRiver.value.notes" :rows="2" /></Field>
                            <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除此河流</Button>
                        </template>

                        <!-- 选中势力疆域 -->
                        <template v-else-if="props.store.selectedRegion.value">
                            <Field label="势力名称"><Input v-model="props.store.selectedRegion.value.name" size="sm" /></Field>
                            <div class="atlas-row-2">
                                <Field label="填充色"><input v-model="props.store.selectedRegion.value.fillColor" type="color" class="atlas-color-input" /></Field>
                                <Field label="边界色"><input v-model="props.store.selectedRegion.value.strokeColor" type="color" class="atlas-color-input" /></Field>
                            </div>
                            <Field label="半透明浓度">
                                <NumberInput :model-value="String(props.store.selectedRegion.value.opacity)" min="0.05" max="0.9" step="0.05" size="sm" @update:model-value="(v) => { const n = Number(v); if (Number.isFinite(n)) props.store.selectedRegion.value!.opacity = Math.min(0.9, Math.max(0.05, n)); }" />
                            </Field>
                            <div class="atlas-switch-row"><span>虚线疆界</span><Switch v-model="props.store.selectedRegion.value.dashed" size="sm" /></div>
                            <div class="atlas-row-2">
                                <Field label="生效起始章"><Input :model-value="props.store.selectedRegion.value.fromChapter != null ? String(props.store.selectedRegion.value.fromChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedRegion.value!.fromChapter = parseOptionalChapter(v); }" /></Field>
                                <Field label="失效结束章"><Input :model-value="props.store.selectedRegion.value.toChapter != null ? String(props.store.selectedRegion.value.toChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedRegion.value!.toChapter = parseOptionalChapter(v); }" /></Field>
                            </div>
                            <Field label="势力备注"><Textarea v-model="props.store.selectedRegion.value.notes" :rows="2" /></Field>
                            <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除此势力疆域</Button>
                        </template>

                        <!-- 选中路线 -->
                        <template v-else-if="props.store.selectedRoute.value">
                            <Field label="路线名称"><Input v-model="props.store.selectedRoute.value.name" size="sm" /></Field>
                            <div class="atlas-metric-box">
                                <strong>全长：{{ formatDistance(props.store.selectedRouteDistance.value, props.store.currentMap.value!.distanceUnit) }}</strong>
                                <div class="atlas-metric-list">
                                    <span v-for="est in selectedRouteEstimates" :key="est.id">{{ est.name }}：{{ est.formatted }}</span>
                                </div>
                            </div>
                            <div class="atlas-row-2">
                                <Field label="线型"><Select :model-value="props.store.selectedRoute.value.style" :options="routeStyleOptions" size="sm" @update:model-value="(v) => { props.store.selectedRoute.value!.style = v as RouteStyle; }" /></Field>
                                <Field label="颜色"><input v-model="props.store.selectedRoute.value.color" type="color" class="atlas-color-input" /></Field>
                            </div>
                            <div class="atlas-switch-row"><span>终点方向箭头</span><Switch v-model="props.store.selectedRoute.value.arrow" size="sm" /></div>
                            <div class="atlas-switch-row"><span>平滑路径曲线</span><Switch v-model="props.store.selectedRoute.value.smooth" size="sm" /></div>
                            <div class="atlas-row-2">
                                <Field label="起始章"><Input :model-value="props.store.selectedRoute.value.fromChapter != null ? String(props.store.selectedRoute.value.fromChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedRoute.value!.fromChapter = parseOptionalChapter(v); }" /></Field>
                                <Field label="结束章"><Input :model-value="props.store.selectedRoute.value.toChapter != null ? String(props.store.selectedRoute.value.toChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedRoute.value!.toChapter = parseOptionalChapter(v); }" /></Field>
                            </div>
                            <Field label="行军备注"><Textarea v-model="props.store.selectedRoute.value.notes" :rows="2" /></Field>
                            <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除此路线</Button>
                        </template>

                        <!-- 地图全局设置 -->
                        <template v-else>
                            <Field label="地图名称"><Input v-model="props.store.currentMap.value!.name" size="sm" /></Field>
                            <Field label="海洋 / 纸面主题">
                                <Select :model-value="props.store.currentMap.value!.theme" :options="themeOptions" size="sm" @update:model-value="(v) => { props.store.currentMap.value!.theme = v as CanvasTheme; }" />
                            </Field>
                            <Button size="sm" variant="secondary" icon-class="i-lucide-sparkles" block @click="props.store.generateStarterContinent()">一键追加随机大陆地形块</Button>
                            <Field label="底图（可用 Nano Banana 生成或选本地图）">
                                <SearchSelect :model-value="props.store.currentMap.value!.backgroundImage || '__none__'" :options="imageOptions" size="sm" @update:model-value="(v) => props.store.setBackgroundImage(v === '__none__' ? null : v)" />
                            </Field>
                            <div class="atlas-row-2">
                                <Field label="地图横宽里程">
                                    <NumberInput :model-value="String(props.store.currentMap.value!.worldWidth)" min="1" max="1000000" step="100" size="sm" @update:model-value="(v) => { const n = Number(v); if (Number.isFinite(n) && n >= 1) props.store.currentMap.value!.worldWidth = n; }" />
                                </Field>
                                <Field label="距离单位">
                                    <Select :model-value="props.store.currentMap.value!.distanceUnit" :options="unitOptions" size="sm" @update:model-value="(v) => { props.store.currentMap.value!.distanceUnit = v as DistanceUnit; }" />
                                </Field>
                            </div>

                            <div class="atlas-card-mini">
                                <div class="atlas-card-mini__head">
                                    <span>出行速度预设（每天里程）</span>
                                    <IconButton icon-class="i-lucide-plus" aria-label="新增速度" size="sm" @click="addTravelMode" />
                                </div>
                                <div v-for="(tm, idx) in props.store.currentMap.value!.travelModes" :key="tm.id" class="atlas-tm-row">
                                    <Input v-model="tm.name" size="sm" />
                                    <NumberInput :model-value="String(tm.speedPerDay)" min="1" max="50000" step="5" size="sm" @update:model-value="(v) => { const n = Number(v); if (Number.isFinite(n) && n > 0) tm.speedPerDay = n; }" />
                                    <IconButton icon-class="i-lucide-trash-2" aria-label="删除" size="sm" :disabled="props.store.currentMap.value!.travelModes.length <= 1" @click="removeTravelMode(idx)" />
                                </div>
                            </div>

                            <div class="atlas-card-mini">
                                <span class="atlas-card-mini__title">图层显隐</span>
                                <div class="atlas-switch-row"><span>写实底图</span><Switch v-model="props.store.layers.value.background" size="sm" /></div>
                                <div class="atlas-switch-row"><span>矢量地形块</span><Switch v-model="props.store.layers.value.terrains" size="sm" /></div>
                                <div class="atlas-switch-row"><span>独立河流</span><Switch v-model="props.store.layers.value.rivers" size="sm" /></div>
                                <div class="atlas-switch-row"><span>势力疆域</span><Switch v-model="props.store.layers.value.regions" size="sm" /></div>
                                <div class="atlas-switch-row"><span>行军路线</span><Switch v-model="props.store.layers.value.routes" size="sm" /></div>
                                <div class="atlas-switch-row"><span>地点图钉</span><Switch v-model="props.store.layers.value.pins" size="sm" /></div>
                                <div class="atlas-switch-row"><span>文字标注</span><Switch v-model="props.store.layers.value.labels" size="sm" /></div>
                                <div class="atlas-switch-row"><span>常驻路线名称与里程</span><Switch v-model="props.store.layers.value.routeLabels" size="sm" /></div>
                                <div class="atlas-switch-row"><span>经纬网格</span><Switch v-model="props.store.currentMap.value!.showGrid" size="sm" /></div>
                                <div class="atlas-switch-row"><span>指南针玫瑰</span><Switch v-model="props.store.currentMap.value!.showCompass" size="sm" /></div>
                            </div>

                            <ElementListPanel :store="props.store" />

                            <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="deleteConfirmOpen = true">删除当前地图</Button>
                        </template>
                    </div>
                </div>
            </div>

            <!-- 底部章节时间轴 -->
            <div class="atlas-timeline">
                <div class="atlas-timeline__toggle">
                    <Switch v-model="props.store.timelineEnabled.value" size="sm" />
                    <span>章节演进</span>
                </div>
                <template v-if="props.store.timelineEnabled.value">
                    <input v-model.number="props.store.activeChapter.value" type="range" min="1" :max="props.store.maxChapter.value" class="atlas-timeline__range" />
                    <Badge tone="accent" size="sm">第 {{ props.store.activeChapter.value }} 章</Badge>
                </template>
                <span v-else class="atlas-muted">显示全部章节要素</span>
            </div>
        </template>

        <!-- 全屏大画布工作台 -->
        <Teleport to="body">
            <div v-if="fullscreen && props.store.currentMap.value" class="atlas-modal-mask" @click.self="fullscreen = false">
                <div class="atlas-modal">
                    <div class="atlas-modal__head">
                        <div class="atlas-modal__title">
                            <i class="i-lucide-map" />
                            <strong>{{ props.store.currentMap.value.name }}</strong>
                            <Badge v-if="props.store.dirty.value" tone="warning" size="sm">未保存</Badge>
                        </div>
                        <div class="atlas-toolbar atlas-toolbar--inline">
                            <button
                                v-for="t in toolDefs"
                                :key="'m-' + t.id"
                                type="button"
                                class="atlas-tool-btn"
                                :class="{'is-active': props.store.activeTool.value === t.id}"
                                :title="t.tip"
                                @click="props.store.setTool(t.id)"
                            >
                                <i :class="t.icon" />
                                <span>{{ t.label }}</span>
                            </button>
                        </div>
                        <div class="atlas-topbar__actions">
                            <Button size="sm" :variant="drawerTab === 'ai' ? 'primary' : 'secondary'" icon-class="i-lucide-wand-sparkles" @click="drawerTab = drawerTab === 'ai' ? 'inspect' : 'ai'">
                                Nano Banana 渲染
                            </Button>
                            <Button size="sm" variant="secondary" icon-class="i-lucide-undo-2" :disabled="!props.store.canUndo.value" @click="props.store.undo()">撤销</Button>
                            <Button size="sm" variant="secondary" icon-class="i-lucide-image-down" @click="handleExportPng">导出 PNG</Button>
                            <Button size="sm" variant="primary" icon-class="i-lucide-save" :loading="props.store.saving.value" @click="props.store.saveCurrentMap()">保存</Button>
                            <IconButton icon-class="i-lucide-x" aria-label="退出全屏" size="sm" @click="fullscreen = false" />
                        </div>
                    </div>

                    <div v-if="props.store.activeTool.value === 'terrain'" class="atlas-subbar">
                        <button v-for="tp in TERRAIN_PRESETS" :key="'mt-' + tp.kind" type="button" class="atlas-swatch-chip" :class="{'is-active': props.store.activeTerrainKind.value === tp.kind}" @click="props.store.activeTerrainKind.value = tp.kind">
                            <span class="atlas-dot" :style="{background: tp.defaultColor}" /><span>{{ tp.label }}</span>
                        </button>
                    </div>
                    <div v-else-if="props.store.activeTool.value === 'river'" class="atlas-subbar">
                        <span class="atlas-subbar-label">河水色：</span>
                        <button v-for="c in ['#3b82b6', '#0284c7', '#0ea5e9', '#1d4ed8', '#0d9488']" :key="'mv-' + c" type="button" class="atlas-color-dot" :class="{'is-active': props.store.activeRiverColor.value === c}" :style="{background: c}" @click="props.store.activeRiverColor.value = c" />
                    </div>
                    <div v-else-if="props.store.activeTool.value === 'region'" class="atlas-subbar">
                        <span class="atlas-subbar-label">势力色：</span>
                        <button v-for="c in FACTION_SWATCHES" :key="'mr-' + c" type="button" class="atlas-color-dot" :class="{'is-active': props.store.activeFactionColor.value === c}" :style="{background: c}" @click="props.store.activeFactionColor.value = c" />
                    </div>
                    <div v-else-if="props.store.activeTool.value === 'route'" class="atlas-subbar">
                        <span class="atlas-subbar-label">路线色：</span>
                        <button v-for="c in ['#b91c1c', '#1d4ed8', '#15803d', '#b45309', '#7e22ce', '#0f172a']" :key="'ml-' + c" type="button" class="atlas-color-dot" :class="{'is-active': props.store.activeRouteColor.value === c}" :style="{background: c}" @click="props.store.activeRouteColor.value = c" />
                    </div>
                    <div v-else-if="props.store.activeTool.value === 'pin'" class="atlas-subbar">
                        <button v-for="pi in PIN_ICONS" :key="'mp-' + pi.id" type="button" class="atlas-swatch-chip" :class="{'is-active': props.store.activePinIcon.value === pi.id}" @click="props.store.activePinIcon.value = pi.id">
                            <span class="atlas-dot" :style="{background: pi.defaultColor}" /><span>{{ pi.label }}</span>
                        </button>
                    </div>

                    <div class="atlas-modal__body">
                        <AtlasCanvas ref="modalCanvasRef" :store="props.store" />
                        <div class="atlas-modal__sidebar">
                            <div class="atlas-drawer__head">
                                <div class="atlas-drawer-tabs">
                                    <button type="button" class="atlas-tab-pill" :class="{'is-active': drawerTab === 'inspect'}" @click="drawerTab = 'inspect'">属性 / 图层</button>
                                    <button type="button" class="atlas-tab-pill" :class="{'is-active': drawerTab === 'ai'}" @click="drawerTab = 'ai'">AI 写实渲染</button>
                                </div>
                                <Button v-if="drawerTab === 'inspect' && props.store.selection.value" size="sm" variant="subtle" @click="props.store.selection.value = null">
                                    全局设置
                                </Button>
                            </div>
                            <div class="atlas-drawer__body">
                                <AiRenderPanel
                                    v-if="drawerTab === 'ai'"
                                    :store="props.store"
                                    :capture-sketch="captureActiveSketch"
                                />
                                <template v-else-if="props.store.selectedPin.value">
                                    <Field label="地点名称"><Input v-model="props.store.selectedPin.value.name" size="sm" /></Field>
                                    <div class="atlas-row-2">
                                        <Field label="图标"><Select :model-value="props.store.selectedPin.value.icon" :options="pinIconOptions" size="sm" @update:model-value="(v) => { props.store.selectedPin.value!.icon = v as PinIcon; }" /></Field>
                                        <Field label="颜色"><input v-model="props.store.selectedPin.value.color" type="color" class="atlas-color-input" /></Field>
                                    </div>
                                    <Field label="所属势力"><Input v-model="props.store.selectedPin.value.faction" size="sm" /></Field>
                                    <Field label="简介"><Textarea v-model="props.store.selectedPin.value.summary" :rows="3" /></Field>
                                    <div class="atlas-row-2">
                                        <Field label="起始章"><Input :model-value="props.store.selectedPin.value.fromChapter != null ? String(props.store.selectedPin.value.fromChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedPin.value!.fromChapter = parseOptionalChapter(v); }" /></Field>
                                        <Field label="结束章"><Input :model-value="props.store.selectedPin.value.toChapter != null ? String(props.store.selectedPin.value.toChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedPin.value!.toChapter = parseOptionalChapter(v); }" /></Field>
                                    </div>
                                    <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除图钉</Button>
                                </template>
                                <template v-else-if="props.store.selectedTerrain.value">
                                    <Field label="地形名称"><Input v-model="props.store.selectedTerrain.value.name" size="sm" /></Field>
                                    <Field label="地形类型"><Select :model-value="props.store.selectedTerrain.value.kind" :options="terrainKindOptions" size="sm" @update:model-value="(v) => onTerrainKindChange(v as TerrainKind)" /></Field>
                                    <div class="atlas-row-2">
                                        <Field label="填充色"><input v-model="props.store.selectedTerrain.value.color" type="color" class="atlas-color-input" /></Field>
                                        <Field label="透明度"><NumberInput :model-value="String(props.store.selectedTerrain.value.opacity)" min="0.1" max="1" step="0.05" size="sm" @update:model-value="(v) => { const n = Number(v); if (Number.isFinite(n)) props.store.selectedTerrain.value!.opacity = Math.min(1, Math.max(0.05, n)); }" /></Field>
                                    </div>
                                    <div class="atlas-switch-row"><span>平滑海岸线</span><Switch v-model="props.store.selectedTerrain.value.smooth" size="sm" /></div>
                                    <div class="atlas-switch-row"><span>显示地名</span><Switch :model-value="Boolean(props.store.selectedTerrain.value.showLabel)" size="sm" @update:model-value="(v) => { props.store.selectedTerrain.value!.showLabel = v; }" /></div>
                                    <div class="atlas-row-2">
                                        <Button size="sm" variant="secondary" @click="props.store.reorderTerrain(props.store.selectedTerrain.value!.id, -1)">下移一层</Button>
                                        <Button size="sm" variant="secondary" @click="props.store.reorderTerrain(props.store.selectedTerrain.value!.id, 1)">上移一层</Button>
                                    </div>
                                    <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除地形块</Button>
                                </template>
                                <template v-else-if="props.store.selectedRiver.value">
                                    <Field label="河流名称"><Input v-model="props.store.selectedRiver.value.name" size="sm" /></Field>
                                    <div class="atlas-row-2">
                                        <Field label="河水颜色"><input v-model="props.store.selectedRiver.value.color" type="color" class="atlas-color-input" /></Field>
                                        <Field label="宽度"><NumberInput :model-value="String(props.store.selectedRiver.value.width)" min="1" max="16" step="1" size="sm" @update:model-value="(v) => { const n = Number(v); if (Number.isFinite(n)) props.store.selectedRiver.value!.width = Math.min(16, Math.max(1, n)); }" /></Field>
                                    </div>
                                    <div class="atlas-switch-row"><span>平滑河道</span><Switch v-model="props.store.selectedRiver.value.smooth" size="sm" /></div>
                                    <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除河流</Button>
                                </template>
                                <template v-else-if="props.store.selectedRegion.value">
                                    <Field label="势力名称"><Input v-model="props.store.selectedRegion.value.name" size="sm" /></Field>
                                    <div class="atlas-row-2">
                                        <Field label="填充色"><input v-model="props.store.selectedRegion.value.fillColor" type="color" class="atlas-color-input" /></Field>
                                        <Field label="边界色"><input v-model="props.store.selectedRegion.value.strokeColor" type="color" class="atlas-color-input" /></Field>
                                    </div>
                                    <div class="atlas-switch-row"><span>虚线疆界</span><Switch v-model="props.store.selectedRegion.value.dashed" size="sm" /></div>
                                    <div class="atlas-row-2">
                                        <Field label="起始章"><Input :model-value="props.store.selectedRegion.value.fromChapter != null ? String(props.store.selectedRegion.value.fromChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedRegion.value!.fromChapter = parseOptionalChapter(v); }" /></Field>
                                        <Field label="结束章"><Input :model-value="props.store.selectedRegion.value.toChapter != null ? String(props.store.selectedRegion.value.toChapter) : ''" placeholder="全程" size="sm" @update:model-value="(v) => { props.store.selectedRegion.value!.toChapter = parseOptionalChapter(v); }" /></Field>
                                    </div>
                                    <Field label="势力备注"><Textarea v-model="props.store.selectedRegion.value.notes" :rows="2" /></Field>
                                    <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除疆域</Button>
                                </template>
                                <template v-else-if="props.store.selectedRoute.value">
                                    <Field label="路线名称"><Input v-model="props.store.selectedRoute.value.name" size="sm" /></Field>
                                    <div class="atlas-metric-box">
                                        <strong>全长：{{ formatDistance(props.store.selectedRouteDistance.value, props.store.currentMap.value.distanceUnit) }}</strong>
                                        <div class="atlas-metric-list"><span v-for="est in selectedRouteEstimates" :key="est.id">{{ est.name }}：{{ est.formatted }}</span></div>
                                    </div>
                                    <div class="atlas-row-2">
                                        <Field label="线型"><Select :model-value="props.store.selectedRoute.value.style" :options="routeStyleOptions" size="sm" @update:model-value="(v) => { props.store.selectedRoute.value!.style = v as RouteStyle; }" /></Field>
                                        <Field label="颜色"><input v-model="props.store.selectedRoute.value.color" type="color" class="atlas-color-input" /></Field>
                                    </div>
                                    <div class="atlas-switch-row"><span>方向箭头</span><Switch v-model="props.store.selectedRoute.value.arrow" size="sm" /></div>
                                    <div class="atlas-switch-row"><span>平滑曲线</span><Switch v-model="props.store.selectedRoute.value.smooth" size="sm" /></div>
                                    <Button size="sm" variant="danger" icon-class="i-lucide-trash-2" block @click="props.store.deleteSelected()">删除路线</Button>
                                </template>
                                <template v-else>
                                    <Field label="画布主题"><Select :model-value="props.store.currentMap.value.theme" :options="themeOptions" size="sm" @update:model-value="(v) => { props.store.currentMap.value!.theme = v as CanvasTheme; }" /></Field>
                                    <Button size="sm" variant="secondary" icon-class="i-lucide-sparkles" block @click="props.store.generateStarterContinent()">一键追加随机大陆地形块</Button>
                                    <Field label="底图"><SearchSelect :model-value="props.store.currentMap.value.backgroundImage || '__none__'" :options="imageOptions" size="sm" @update:model-value="(v) => props.store.setBackgroundImage(v === '__none__' ? null : v)" /></Field>
                                    <div class="atlas-row-2">
                                        <Field label="横宽里程"><NumberInput :model-value="String(props.store.currentMap.value.worldWidth)" min="1" max="1000000" step="100" size="sm" @update:model-value="(v) => { const n = Number(v); if (Number.isFinite(n) && n >= 1) props.store.currentMap.value!.worldWidth = n; }" /></Field>
                                        <Field label="单位"><Select :model-value="props.store.currentMap.value.distanceUnit" :options="unitOptions" size="sm" @update:model-value="(v) => { props.store.currentMap.value!.distanceUnit = v as DistanceUnit; }" /></Field>
                                    </div>
                                    <div class="atlas-card-mini">
                                        <span class="atlas-card-mini__title">图层显隐</span>
                                        <div class="atlas-switch-row"><span>写实底图</span><Switch v-model="props.store.layers.value.background" size="sm" /></div>
                                        <div class="atlas-switch-row"><span>矢量地形块</span><Switch v-model="props.store.layers.value.terrains" size="sm" /></div>
                                        <div class="atlas-switch-row"><span>独立河流</span><Switch v-model="props.store.layers.value.rivers" size="sm" /></div>
                                        <div class="atlas-switch-row"><span>势力疆域</span><Switch v-model="props.store.layers.value.regions" size="sm" /></div>
                                        <div class="atlas-switch-row"><span>行军路线</span><Switch v-model="props.store.layers.value.routes" size="sm" /></div>
                                        <div class="atlas-switch-row"><span>地点图钉</span><Switch v-model="props.store.layers.value.pins" size="sm" /></div>
                                        <div class="atlas-switch-row"><span>文字标注</span><Switch v-model="props.store.layers.value.labels" size="sm" /></div>
                                <div class="atlas-switch-row"><span>常驻路线名称与里程</span><Switch v-model="props.store.layers.value.routeLabels" size="sm" /></div>
                                        <div class="atlas-switch-row"><span>经纬网格</span><Switch v-model="props.store.currentMap.value.showGrid" size="sm" /></div>
                                    </div>
                                    <ElementListPanel :store="props.store" />
                                </template>
                            </div>
                        </div>
                    </div>

                    <div class="atlas-timeline">
                        <div class="atlas-timeline__toggle">
                            <Switch v-model="props.store.timelineEnabled.value" size="sm" />
                            <span>章节演进</span>
                        </div>
                        <template v-if="props.store.timelineEnabled.value">
                            <input v-model.number="props.store.activeChapter.value" type="range" min="1" :max="props.store.maxChapter.value" class="atlas-timeline__range" />
                            <Badge tone="accent" size="sm">第 {{ props.store.activeChapter.value }} 章</Badge>
                        </template>
                        <span v-else class="atlas-muted">提示：画完地形骨架 → 点右上角「Nano Banana 渲染」即可生成写实羊皮纸底图或出版级插图</span>
                    </div>
                </div>
            </div>
        </Teleport>

        <AlertDialog
            v-model:open="deleteConfirmOpen"
            title="删除当前地图"
            :description="`确定删除地图「${props.store.currentMap.value?.name ?? ''}」吗？对应的 project://maps/ JSON 文件将被移除。`"
            confirm-label="删除地图"
            cancel-label="取消"
            tone="danger"
            @confirm="props.store.deleteCurrentMap()"
        />
    </div>
</template>

<style scoped>
.atlas-root {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--bg-panel);
    color: var(--text-main);
    font-size: var(--text-xs);
}

.atlas-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--border-color);
    background: var(--bg-subtle);
    flex-shrink: 0;
}

.atlas-topbar__left { flex: 1; min-width: 0; }
.atlas-empty-title { font-weight: var(--weight-strong); color: var(--text-main); }
.atlas-topbar__actions { display: flex; align-items: center; gap: var(--space-1); flex-shrink: 0; }

.atlas-create-bar {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border-bottom: 1px solid var(--border-color);
    background: var(--bg-subtle);
    flex-shrink: 0;
}

.atlas-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    margin: 0;
    padding: var(--space-2) var(--space-3);
    font-size: var(--text-2xs);
    flex-shrink: 0;
}

.atlas-banner--danger { background: var(--status-danger-bg); color: var(--status-danger); border-bottom: 1px solid var(--status-danger-border); }
.atlas-banner--info { background: var(--status-info-bg); color: var(--status-info); border-bottom: 1px solid var(--status-info-border); }

.atlas-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-3);
    padding: var(--space-6);
    text-align: center;
    max-width: 340px;
    margin: 0 auto;
}

.atlas-empty__icon { font-size: 36px; color: var(--accent-main); opacity: 0.85; }
.atlas-empty__btns { display: flex; flex-direction: column; gap: var(--space-2); width: 100%; }

.atlas-toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--border-color);
    background: var(--bg-panel);
    flex-shrink: 0;
}

.atlas-toolbar--inline { border-bottom: none; padding: 0; background: transparent; }

.atlas-tool-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-size: var(--text-2xs);
    cursor: pointer;
}

.atlas-tool-btn:hover { background: var(--bg-hover); color: var(--text-main); }
.atlas-tool-btn.is-active { background: var(--accent-main); border-color: var(--accent-main); color: var(--text-inverse); font-weight: var(--weight-strong); }

.atlas-subbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--border-color);
    background: var(--bg-subtle);
    flex-shrink: 0;
}

.atlas-subbar-label { font-size: var(--text-2xs); color: var(--text-muted); margin-right: var(--space-1); }

.atlas-swatch-chip {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: 2px var(--space-2);
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--bg-panel);
    color: var(--text-secondary);
    font-size: var(--text-2xs);
    cursor: pointer;
}

.atlas-swatch-chip.is-active { border-color: var(--accent-main); color: var(--text-main); font-weight: var(--weight-strong); box-shadow: 0 0 0 1px var(--accent-main); }
.atlas-dot { width: 9px; height: 9px; border-radius: var(--radius-pill); border: 1px solid rgba(0, 0, 0, 0.25); flex-shrink: 0; }
.atlas-color-dot { width: 18px; height: 18px; border-radius: var(--radius-pill); border: 2px solid transparent; cursor: pointer; padding: 0; }
.atlas-color-dot.is-active { border-color: var(--text-main); transform: scale(1.12); }

.atlas-workspace { position: relative; flex: 1; display: flex; flex-direction: column; min-height: 0; overflow: hidden; }

.atlas-drawer {
    display: flex;
    flex-direction: column;
    max-height: 56%;
    border-top: 1px solid var(--border-color);
    background: var(--bg-panel);
    flex-shrink: 0;
}

.atlas-drawer__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--divider);
    background: var(--bg-subtle);
    flex-shrink: 0;
}

.atlas-drawer-tabs {
    display: flex;
    align-items: center;
    gap: var(--space-1);
}

.atlas-tab-pill {
    padding: 2px var(--space-3);
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--bg-panel);
    color: var(--text-secondary);
    font-size: var(--text-2xs);
    cursor: pointer;
}

.atlas-tab-pill.is-active {
    background: var(--accent-main);
    border-color: var(--accent-main);
    color: var(--text-inverse);
    font-weight: var(--weight-strong);
}

.atlas-drawer__body {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-3);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
}

.atlas-row-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
.atlas-switch-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); font-size: var(--text-xs); color: var(--text-secondary); }
.atlas-color-input { width: 100%; height: 28px; padding: 2px; border-radius: var(--radius-control); border: 1px solid var(--border-color); background: var(--bg-input); cursor: pointer; }

.atlas-card-mini {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    border: 1px solid var(--border-color);
}

.atlas-card-mini__head { display: flex; align-items: center; justify-content: space-between; font-weight: var(--weight-strong); }
.atlas-card-mini__title { font-weight: var(--weight-strong); }
.atlas-tm-row { display: grid; grid-template-columns: 1fr 74px auto; gap: var(--space-1); align-items: center; }

.atlas-metric-box {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-control);
    background: var(--status-info-bg);
    border: 1px solid var(--status-info-border);
    color: var(--text-main);
}

.atlas-metric-list { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-3); font-size: var(--text-2xs); color: var(--text-secondary); }

.atlas-timeline {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    border-top: 1px solid var(--border-color);
    background: var(--bg-subtle);
    flex-shrink: 0;
}

.atlas-timeline__toggle { display: flex; align-items: center; gap: var(--space-2); white-space: nowrap; }
.atlas-timeline__range { flex: 1; min-width: 60px; accent-color: var(--accent-main); }
.atlas-muted { margin: 0; font-size: var(--text-2xs); color: var(--text-muted); line-height: 1.45; }

.atlas-modal-mask {
    position: fixed;
    inset: 0;
    z-index: 900;
    background: var(--overlay-bg);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--space-4);
}

.atlas-modal {
    width: 96vw;
    height: 92vh;
    display: flex;
    flex-direction: column;
    border-radius: var(--radius-panel);
    background: var(--bg-panel);
    border: 1px solid var(--border-color);
    box-shadow: var(--elevation-dialog);
    overflow: hidden;
    color: var(--text-main);
    font-size: var(--text-xs);
}

.atlas-modal__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-4);
    border-bottom: 1px solid var(--border-color);
    background: var(--bg-subtle);
    flex-shrink: 0;
}

.atlas-modal__title { display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-sm); }
.atlas-modal__body { flex: 1; display: flex; min-height: 0; overflow: hidden; }

.atlas-modal__sidebar {
    width: 316px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    border-left: 1px solid var(--border-color);
    background: var(--bg-panel);
    min-height: 0;
}
</style>
