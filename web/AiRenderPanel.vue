<script setup lang="ts">
import {computed, ref} from "vue";

import {
    Badge,
    Button,
    Field,
    IconButton,
    Input,
    Select,
    Switch,
    Textarea,
} from "@notnotype/nb-plugin-sdk/components";
import ImagePreviewDialog from "./ImagePreviewDialog.vue";

import {AI_STYLE_PRESETS} from "../shared/ai-prompt";
import type {AiImageSize, AiMapStyle, AiProvider, AiRenderMode} from "../shared/contracts";
import type {AtlasStore} from "./atlas-store";

const props = defineProps<{
    store: AtlasStore;
    captureSketch: () => Promise<string | undefined>;
}>();

const showApiKey = ref(false);
const showPromptPreview = ref(false);
const showApiSettings = ref(!props.store.aiConfig.value.apiKey.trim());
const lightboxOpen = ref(false);

const providerOptions: Array<{value: AiProvider; label: string; description: string}> = [
    {value: "gemini-native", label: "Gemini 原生协议", description: "/v1beta/models/{model}:generateContent"},
    {value: "openai-chat", label: "OpenAI Chat 兼容中转", description: "/v1/chat/completions（多模态出图）"},
    {value: "openai-images", label: "OpenAI Images 兼容", description: "/v1/images/edits & generations"},
];

const modelOptions = [
    {value: "gemini-2.5-flash-image", label: "Nano Banana (gemini-2.5-flash-image)"},
    {value: "gemini-3-pro-image-preview", label: "Nano Banana Pro (gemini-3-pro-image-preview)"},
    {value: "gemini-3.1-flash-image-preview", label: "Nano Banana 2 (gemini-3.1-flash-image-preview)"},
    {value: "gpt-image-1", label: "OpenAI gpt-image-1"},
    {value: "__custom__", label: "自定义模型 ID…"},
];

const knownModels = new Set(modelOptions.map((m) => m.value).filter((v) => v !== "__custom__"));

const modelSelectVal = computed({
    get: () => (knownModels.has(props.store.aiConfig.value.model) ? props.store.aiConfig.value.model : "__custom__"),
    set: (v: string) => {
        if (v !== "__custom__") props.store.aiConfig.value.model = v;
        else if (knownModels.has(props.store.aiConfig.value.model)) props.store.aiConfig.value.model = "";
    },
});

const modeOptions: Array<{value: AiRenderMode; label: string; description: string}> = [
    {value: "clean-base", label: "纯净无字写实底图（推荐）", description: "严禁生成文字，自动设为底图叠加交互图钉/势力/行军线"},
    {value: "illustrated", label: "出版级手绘中文插图", description: "羊皮卷轴 + 指南针 + 手写中文地名，自动存至 插图/"},
];

const styleOptions = AI_STYLE_PRESETS.map((s) => ({
    value: s.id,
    label: s.label,
    description: s.description,
}));

const sizeOptions: Array<{value: AiImageSize; label: string}> = [
    {value: "1K", label: "1K（快速预览）"},
    {value: "2K", label: "2K（推荐高清）"},
    {value: "4K", label: "4K（超清大图，需 Pro 支持）"},
];

function onProviderChange(next: string) {
    const p = next as AiProvider;
    props.store.aiConfig.value.provider = p;
    const ep = props.store.aiConfig.value.endpoint.trim();
    if (!ep || ep === "https://generativelanguage.googleapis.com" || ep === "https://api.openai.com/v1") {
        props.store.aiConfig.value.endpoint = p === "gemini-native"
            ? "https://generativelanguage.googleapis.com"
            : "https://api.openai.com/v1";
    }
}

async function handleRender() {
    const sketch = await props.captureSketch();
    await props.store.runAiRender(sketch);
}
</script>

<template>
    <div class="ai-box">
        <div class="ai-head">
            <div class="ai-head__title">
                <i class="i-lucide-wand-sparkles" />
                <strong>Nano Banana 写实地图渲染</strong>
            </div>
            <Button size="sm" variant="subtle" @click="showApiSettings = !showApiSettings">
                {{ showApiSettings ? "收起接口配置" : "接口配置" }}
            </Button>
        </div>

        <!-- 接口与密钥配置区 -->
        <div v-if="showApiSettings || !props.store.aiConfig.value.apiKey.trim()" class="ai-card">
            <Field label="接口协议">
                <Select
                    :model-value="props.store.aiConfig.value.provider"
                    :options="providerOptions"
                    size="sm"
                    @update:model-value="onProviderChange"
                />
            </Field>
            <Field
                label="接口地址 (Endpoint)"
                :description="props.store.aiConfig.value.provider === 'gemini-native'
                    ? '官方默认 https://generativelanguage.googleapis.com，填中转站域名自动补 /v1beta/models/{model}:generateContent'
                    : '填中转站基础 URL（如 https://your-proxy.example.com/v1）'"
            >
                <Input v-model="props.store.aiConfig.value.endpoint" size="sm" />
            </Field>
            <Field label="API Key">
                <div class="ai-row-grow">
                    <Input
                        v-model="props.store.aiConfig.value.apiKey"
                        :type="showApiKey ? 'text' : 'password'"
                        placeholder="AIza... 或 sk-..."
                        size="sm"
                    />
                    <IconButton
                        :icon-class="showApiKey ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                        :aria-label="showApiKey ? '隐藏密钥' : '显示密钥'"
                        size="sm"
                        @click="showApiKey = !showApiKey"
                    />
                </div>
            </Field>
            <Field label="模型">
                <Select v-model="modelSelectVal" :options="modelOptions" size="sm" />
            </Field>
            <Field v-if="modelSelectVal === '__custom__'" label="自定义模型 ID">
                <Input v-model="props.store.aiConfig.value.model" placeholder="例如 gemini-2.5-flash-image-preview" size="sm" />
            </Field>
            <Field label="分辨率档位（Pro 模型生效）">
                <Select
                    :model-value="props.store.aiConfig.value.imageSize"
                    :options="sizeOptions"
                    size="sm"
                    @update:model-value="(v) => { props.store.aiConfig.value.imageSize = v as AiImageSize; }"
                />
            </Field>
            <Button
                size="sm"
                variant="secondary"
                icon-class="i-lucide-save"
                :loading="props.store.aiConfigSaving.value"
                block
                @click="props.store.saveAiConfig()"
            >
                保存接口配置
            </Button>
        </div>

        <!-- 渲染模式与画风 -->
        <Field label="渲染模式">
            <Select
                :model-value="props.store.aiRenderMode.value"
                :options="modeOptions"
                size="sm"
                @update:model-value="(v) => { props.store.aiRenderMode.value = v as AiRenderMode; }"
            />
        </Field>
        <Field label="地图美术风格">
            <Select
                :model-value="props.store.aiStyle.value"
                :options="styleOptions"
                size="sm"
                @update:model-value="(v) => { props.store.aiStyle.value = v as AiMapStyle; }"
            />
        </Field>

        <div class="ai-switches">
            <div v-if="props.store.aiRenderMode.value === 'clean-base'" class="ai-switch-row">
                <span>设为底图后自动隐藏粗糙矢量地形块</span>
                <Switch v-model="props.store.aiAutoHideTerrains.value" size="sm" />
            </div>
            <div v-if="props.store.backgroundDataUrl.value" class="ai-switch-row">
                <span>基于当前底图图生图精修（保持整体一致）</span>
                <Switch v-model="props.store.aiRefineExisting.value" size="sm" />
            </div>
        </div>

        <Field label="补充绘图 / 修改要求（可选）">
            <Textarea
                v-model="props.store.aiCustomInstructions.value"
                placeholder="例如：西侧龙脊山脉画成险峻连绵的冰封雪峰，东侧盘古海加上神秘海雾，南边沙漠画出金色阶梯金字塔群…"
                :rows="3"
            />
        </Field>

        <div class="ai-row-grow">
            <Button
                variant="primary"
                size="sm"
                icon-class="i-lucide-wand-sparkles"
                :loading="props.store.aiRendering.value"
                :disabled="props.store.aiRendering.value"
                block
                @click="handleRender"
            >
                {{ props.store.aiRendering.value
                    ? "Nano Banana 正在绘制写实地图…"
                    : (props.store.aiRenderMode.value === "clean-base" ? "渲染写实无字底图" : "渲染出版级中文插图") }}
            </Button>
            <Button
                v-if="props.store.aiRendering.value"
                variant="danger"
                size="sm"
                icon-class="i-lucide-x"
                @click="props.store.cancelAiRender()"
            >
                取消
            </Button>
        </div>

        <Button size="sm" variant="subtle" block @click="showPromptPreview = !showPromptPreview">
            {{ showPromptPreview ? "收起自动编译的制图 Prompt" : "查看自动编译的制图 Prompt" }}
        </Button>
        <pre v-if="showPromptPreview" class="ai-pre">{{ props.store.compiledAiPromptPreview.value }}</pre>

        <!-- 最近一次渲染结果预览 -->
        <div v-if="props.store.lastAiRender.value" class="ai-card">
            <div class="ai-head">
                <Badge tone="success" size="sm">
                    {{ props.store.lastAiRender.value.mode === "clean-base" ? "无字底图" : "出版级插图" }}
                </Badge>
                <IconButton
                    icon-class="i-lucide-maximize-2"
                    aria-label="放大查看"
                    title="放大查看原图"
                    size="sm"
                    @click="lightboxOpen = true"
                />
            </div>
            <button type="button" class="ai-preview-btn" @click="lightboxOpen = true">
                <img
                    class="ai-preview-img"
                    :src="props.store.lastAiRender.value.previewUrl"
                    alt="Nano Banana 渲染地图"
                />
            </button>
            <p v-if="props.store.lastAiRender.value.savedPath" class="ai-muted">
                已存至：{{ props.store.lastAiRender.value.savedPath }}
            </p>
            <div class="ai-row-2">
                <Button size="sm" variant="secondary" icon-class="i-lucide-layers" @click="props.store.applyLastRenderAsBase()">
                    设为当前底图
                </Button>
                <Button size="sm" variant="secondary" icon-class="i-lucide-image-plus" @click="props.store.saveLastRenderToIllustrations()">
                    存至 插图/
                </Button>
            </div>
        </div>

        <ImagePreviewDialog
            v-if="props.store.lastAiRender.value"
            v-model:open="lightboxOpen"
            :src="props.store.lastAiRender.value.previewUrl"
            alt="Nano Banana 渲染地图"
            :download-name="props.store.lastAiRender.value.suggestedFileName"
            :copy-text="props.store.lastAiRender.value.promptUsed"
            copy-label="复制制图 Prompt"
        />
    </div>
</template>

<style scoped>
.ai-box {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
}

.ai-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
}

.ai-head__title {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--text-main);
}

.ai-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    border: 1px solid var(--border-color);
}

.ai-row-grow {
    display: flex;
    align-items: center;
    gap: var(--space-2);
}

.ai-row-grow > :first-child {
    flex: 1;
    min-width: 0;
}

.ai-row-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-2);
}

.ai-switches {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
}

.ai-switch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    font-size: var(--text-xs);
    color: var(--text-secondary);
}

.ai-pre {
    margin: 0;
    padding: var(--space-2);
    border-radius: var(--radius-control);
    background: var(--bg-input);
    border: 1px solid var(--border-color);
    font-family: var(--font-mono);
    font-size: var(--text-2xs);
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 170px;
    overflow: auto;
}

.ai-preview-btn {
    padding: 0;
    border: none;
    background: transparent;
    cursor: zoom-in;
    display: block;
    width: 100%;
}

.ai-preview-img {
    width: 100%;
    height: auto;
    display: block;
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
}

.ai-muted {
    margin: 0;
    font-size: var(--text-2xs);
    color: var(--text-muted);
    overflow-wrap: anywhere;
}
</style>
