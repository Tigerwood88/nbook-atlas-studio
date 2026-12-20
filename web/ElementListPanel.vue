<script setup lang="ts">
import {computed, ref} from "vue";

import {AlertDialog, Button, IconButton} from "@notnotype/nb-plugin-sdk/components";

import type {AtlasStore} from "./atlas-store";

const props = defineProps<{
    store: AtlasStore;
}>();

const openGroup = ref<"pins" | "regions" | "routes" | "terrains" | "rivers">("pins");
const clearConfirmOpen = ref(false);

const map = computed(() => props.store.currentMap.value);

const tabs = computed(() => {
    const m = map.value;
    if (!m) return [];
    return [
        {id: "pins" as const, label: "图钉", count: m.pins.length},
        {id: "regions" as const, label: "势力", count: m.regions.length},
        {id: "routes" as const, label: "路线", count: m.routes.length},
        {id: "terrains" as const, label: "地形", count: m.terrains.length},
        {id: "rivers" as const, label: "河流", count: m.rivers?.length ?? 0},
    ];
});

function pick(kind: "pin" | "region" | "route" | "terrain" | "river", id: string) {
    props.store.selection.value = {kind, id};
}
</script>

<template>
    <div v-if="map" class="elem-box">
        <div class="elem-head">
            <span class="elem-title">图层元素清单</span>
            <Button
                v-if="map.terrains.length > 0 || (map.rivers?.length ?? 0) > 0"
                size="sm"
                variant="subtle"
                title="清空全部旧矢量地形块与河流（保留底图、图钉、势力与路线）"
                @click="clearConfirmOpen = true"
            >
                清草图
            </Button>
        </div>

        <div class="elem-tabs">
            <button
                v-for="t in tabs"
                :key="t.id"
                type="button"
                class="elem-tab"
                :class="{'is-active': openGroup === t.id}"
                @click="openGroup = t.id"
            >
                {{ t.label }}({{ t.count }})
            </button>
        </div>

        <div class="elem-list">
            <template v-if="openGroup === 'pins'">
                <p v-if="map.pins.length === 0" class="elem-empty">暂无地点图钉</p>
                <div v-for="item in map.pins" :key="item.id" class="elem-row">
                    <button type="button" class="elem-pick" @click="pick('pin', item.id)">
                        <span class="elem-dot" :style="{background: item.color}" />
                        <span class="elem-name">{{ item.name }}</span>
                    </button>
                    <IconButton icon-class="i-lucide-trash-2" aria-label="删除" size="sm" @click="props.store.deleteItemByKind('pin', item.id)" />
                </div>
            </template>

            <template v-else-if="openGroup === 'regions'">
                <p v-if="map.regions.length === 0" class="elem-empty">暂无势力疆域</p>
                <div v-for="item in map.regions" :key="item.id" class="elem-row">
                    <button type="button" class="elem-pick" @click="pick('region', item.id)">
                        <span class="elem-dot" :style="{background: item.fillColor}" />
                        <span class="elem-name">{{ item.name }}</span>
                    </button>
                    <IconButton icon-class="i-lucide-trash-2" aria-label="删除" size="sm" @click="props.store.deleteItemByKind('region', item.id)" />
                </div>
            </template>

            <template v-else-if="openGroup === 'routes'">
                <p v-if="map.routes.length === 0" class="elem-empty">暂无路线</p>
                <div v-for="item in map.routes" :key="item.id" class="elem-row">
                    <button type="button" class="elem-pick" @click="pick('route', item.id)">
                        <span class="elem-dot" :style="{background: item.color}" />
                        <span class="elem-name">{{ item.name }}</span>
                    </button>
                    <IconButton icon-class="i-lucide-trash-2" aria-label="删除" size="sm" @click="props.store.deleteItemByKind('route', item.id)" />
                </div>
            </template>

            <template v-else-if="openGroup === 'terrains'">
                <p v-if="map.terrains.length === 0" class="elem-empty">暂无矢量地形块</p>
                <div v-for="item in map.terrains" :key="item.id" class="elem-row">
                    <button type="button" class="elem-pick" @click="pick('terrain', item.id)">
                        <span class="elem-dot" :style="{background: item.color}" />
                        <span class="elem-name">{{ item.name }}</span>
                    </button>
                    <IconButton icon-class="i-lucide-trash-2" aria-label="删除" size="sm" @click="props.store.deleteItemByKind('terrain', item.id)" />
                </div>
            </template>

            <template v-else>
                <p v-if="(map.rivers?.length ?? 0) === 0" class="elem-empty">暂无独立河流</p>
                <div v-for="item in map.rivers ?? []" :key="item.id" class="elem-row">
                    <button type="button" class="elem-pick" @click="pick('river', item.id)">
                        <span class="elem-dot" :style="{background: item.color}" />
                        <span class="elem-name">{{ item.name }}</span>
                    </button>
                    <IconButton icon-class="i-lucide-trash-2" aria-label="删除" size="sm" @click="props.store.deleteItemByKind('river', item.id)" />
                </div>
            </template>
        </div>

        <AlertDialog
            v-model:open="clearConfirmOpen"
            title="清空矢量地形草图"
            description="将删除当前地图的全部矢量地形块与独立河流（保留写实底图、地点图钉、势力疆域和行军路线；也可按 Ctrl+Z 撤销）。"
            confirm-label="确认清空"
            cancel-label="取消"
            tone="danger"
            @confirm="props.store.clearAllTerrains()"
        />
    </div>
</template>

<style scoped>
.elem-box {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    border: 1px solid var(--border-color);
}

.elem-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
}

.elem-title {
    font-weight: var(--weight-strong);
    color: var(--text-main);
}

.elem-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
}

.elem-tab {
    padding: 2px var(--space-2);
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--bg-panel);
    color: var(--text-secondary);
    font-size: var(--text-2xs);
    cursor: pointer;
}

.elem-tab.is-active {
    background: var(--accent-main);
    border-color: var(--accent-main);
    color: var(--text-inverse);
    font-weight: var(--weight-strong);
}

.elem-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 180px;
    overflow-y: auto;
}

.elem-row {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    border-radius: var(--radius-control);
    padding: 1px var(--space-1);
}

.elem-row:hover {
    background: var(--bg-hover);
}

.elem-pick {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    border: none;
    background: transparent;
    color: var(--text-main);
    font-size: var(--text-2xs);
    text-align: left;
    padding: var(--space-1);
    cursor: pointer;
}

.elem-dot {
    width: 8px;
    height: 8px;
    border-radius: var(--radius-pill);
    flex-shrink: 0;
}

.elem-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.elem-empty {
    margin: var(--space-1) 0;
    font-size: var(--text-2xs);
    color: var(--text-muted);
    text-align: center;
}
</style>
