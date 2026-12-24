<script setup lang="ts">
import {ref, watch} from "vue";
import {Button, CopyButton, ModalDialog} from "@notnotype/nb-plugin-sdk/components";

const props = defineProps<{
    open: boolean;
    src: string;
    alt: string;
    downloadName?: string;
    copyText?: string;
    copyLabel?: string;
}>();
const emit = defineEmits<{"update:open": [value: boolean]}>();
const actual = ref(false);
const failed = ref(false);
watch(() => [props.open, props.src], () => {
    actual.value = false;
    failed.value = false;
});
</script>

<template>
    <ModalDialog :open="open" title="图片预览" width="90vw" max-height="94vh"
        closable :show-footer="false" :dirty="false" @update:open="emit('update:open', $event)">
        <div v-if="open && src" class="picture-preview">
            <div class="preview-actions">
                <Button v-if="!failed" size="sm" variant="secondary" @click="actual = !actual">
                    {{ actual ? "适应窗口" : "查看原图" }}
                </Button>
                <CopyButton v-if="copyText" :text="copyText" :label="copyLabel || '复制提示词'" />
                <a v-if="downloadName && !failed" :href="src" :download="downloadName">下载图片</a>
            </div>
            <p v-if="failed" role="alert">无法加载预览，请重新打开图片。</p>
            <div v-else class="preview-frame" :class="{actual}" tabindex="0" aria-label="图片">
                <img :src="src" :alt="alt" @error="failed = true" />
            </div>
        </div>
    </ModalDialog>
</template>

<style scoped>
.preview-actions { display: flex; align-items: center; justify-content: center; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.preview-actions a { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
.preview-frame { overflow: auto; max-height: 69vh; overscroll-behavior: contain; }
.preview-frame img { display: block; margin: auto; max-width: 100%; max-height: 69vh; width: auto; height: auto; }
.preview-frame.actual img { max-width: none; max-height: none; }
</style>
