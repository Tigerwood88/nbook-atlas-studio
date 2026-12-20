import type {AiImageSize, AiMapConfig} from "../shared/contracts";

export interface ReferenceImageInput {
    mimeType: string;
    base64: string;
}

export interface RenderedImageResult {
    bytes: Uint8Array;
    mimeType: string;
}

interface NodeBufferLike {
    from(input: string, encoding: "base64"): Uint8Array;
    from(input: Uint8Array): {toString(encoding: "base64"): string};
}

function getRuntimeBuffer(): NodeBufferLike | undefined {
    return (globalThis as {Buffer?: NodeBufferLike}).Buffer;
}

export function base64ToBytes(b64: string): Uint8Array {
    const clean = b64.replace(/\s+/g, "");
    const Buf = getRuntimeBuffer();
    if (Buf) {
        const view = Buf.from(clean, "base64");
        const out = new Uint8Array(view.byteLength);
        out.set(view);
        return out;
    }
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
    const Buf = getRuntimeBuffer();
    if (Buf) return Buf.from(bytes).toString("base64");
    let bin = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(bin);
}

function detectMimeFromBytes(bytes: Uint8Array, fallback = "image/png"): string {
    if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
        return "image/png";
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return "image/jpeg";
    }
    if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) {
        return "image/webp";
    }
    return fallback;
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, {once: true});
    });
}

function friendlyHttpError(status: number, body: string): string {
    const snippet = body.trim().slice(0, 260);
    if (status === 401 || status === 403) {
        return `HTTP ${String(status)} 鉴权失败：请检查 Nano Banana / AI 接口密钥与模型权限（${snippet}）`;
    }
    if (status === 429) {
        return `HTTP 429 请求限流或配额不足（${snippet}）`;
    }
    return `HTTP ${String(status)}：${snippet || "接口返回异常"}`;
}

async function fetchWithRetry(
    url: string,
    init: RequestInit,
    signal: AbortSignal,
    timeoutMs = 150_000,
): Promise<Response> {
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
        if (signal.aborted) throw new Error("已取消渲染");
        const combined = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
        try {
            const res = await fetch(url, {...init, signal: combined});
            if (res.ok) return res;
            if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < 2) {
                await sleepWithSignal(2000 * attempt, signal);
                continue;
            }
            return res;
        } catch (err) {
            lastErr = err;
            if (signal.aborted) throw new Error("已取消渲染");
            if (attempt < 2) {
                await sleepWithSignal(1800, signal);
                continue;
            }
        }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function resolveGeminiUrl(rawEndpoint: string, model: string): string {
    const clean = rawEndpoint.trim().replace(/\/+$/u, "") || "https://generativelanguage.googleapis.com";
    if (clean.includes(":generateContent")) return clean;
    if (/\/v1(?:beta|alpha)?$/i.test(clean)) {
        return `${clean}/models/${encodeURIComponent(model)}:generateContent`;
    }
    return `${clean}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

function resolveOpenAiUrl(rawEndpoint: string, suffix: "/chat/completions" | "/images/generations" | "/images/edits"): string {
    const clean = rawEndpoint.trim().replace(/\/+$/u, "") || "https://api.openai.com/v1";
    if (clean.endsWith(suffix)) return clean;
    if (clean.endsWith("/chat/completions") || clean.endsWith("/images/generations") || clean.endsWith("/images/edits")) {
        return clean.replace(/\/(?:chat\/completions|images\/(?:generations|edits))$/i, suffix);
    }
    if (/\/v1$/i.test(clean)) return clean + suffix;
    return clean + "/v1" + suffix;
}

async function fetchImageFromUrl(url: string, signal: AbortSignal): Promise<RenderedImageResult> {
    const res = await fetch(url, {signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)])});
    if (!res.ok) throw new Error("下载生成图片失败：HTTP " + String(res.status));
    const bytes = new Uint8Array(await res.arrayBuffer());
    const mimeType = detectMimeFromBytes(bytes, res.headers.get("content-type")?.split(";")[0] || "image/png");
    return {bytes, mimeType};
}

function parseDataUrl(dataUrl: string): RenderedImageResult | null {
    const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
    if (!m) return null;
    const bytes = base64ToBytes(m[2]!);
    return {bytes, mimeType: detectMimeFromBytes(bytes, m[1]!)};
}

async function callGeminiNative(
    config: AiMapConfig,
    prompt: string,
    refs: ReadonlyArray<ReferenceImageInput>,
    aspectRatio: string,
    imageSize: AiImageSize,
    signal: AbortSignal,
): Promise<RenderedImageResult> {
    const url = resolveGeminiUrl(config.endpoint, config.model.trim() || "gemini-2.5-flash-image");
    const isGoogleOfficial = /googleapis\.com/i.test(url);

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "x-goog-api-key": config.apiKey.trim(),
    };
    if (!isGoogleOfficial) {
        headers["Authorization"] = "Bearer " + config.apiKey.trim();
    }

    const parts: Array<Record<string, unknown>> = [{text: prompt}];
    for (const ref of refs) {
        parts.push({
            inlineData: {
                mimeType: ref.mimeType,
                data: ref.base64,
            },
        });
    }

    const isProModel = /pro|3\.1|3-|banana/i.test(config.model);
    const makeBody = (includeImageConfig: boolean) => JSON.stringify({
        contents: [{role: "user", parts}],
        generationConfig: {
            responseModalities: ["TEXT", "IMAGE"],
            ...(includeImageConfig ? {
                imageConfig: {
                    aspectRatio,
                    ...(isProModel ? {imageSize} : {}),
                },
            } : {}),
        },
    });

    let res = await fetchWithRetry(url, {method: "POST", headers, body: makeBody(true)}, signal);
    // Fallback if a relay or older model rejects imageConfig
    if (!res.ok && res.status === 400) {
        const firstErr = await res.text().catch(() => "");
        if (/imageConfig|imageSize|aspectRatio|Unknown name/i.test(firstErr)) {
            res = await fetchWithRetry(url, {method: "POST", headers, body: makeBody(false)}, signal);
        } else {
            throw new Error(friendlyHttpError(res.status, firstErr));
        }
    }

    if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        throw new Error(friendlyHttpError(res.status, errBody));
    }

    const json = await res.json() as {
        candidates?: Array<{
            content?: {
                parts?: Array<{
                    text?: string;
                    inlineData?: {mimeType?: string; data?: string};
                    inline_data?: {mime_type?: string; data?: string};
                }>;
            };
        }>;
    };

    const textNotes: string[] = [];
    for (const cand of json.candidates ?? []) {
        for (const part of cand.content?.parts ?? []) {
            const inline = part.inlineData ?? part.inline_data;
            if (inline?.data) {
                const bytes = base64ToBytes(inline.data);
                const rawMime = ("mimeType" in inline ? inline.mimeType : undefined) ?? ("mime_type" in inline ? inline.mime_type : undefined) ?? "image/png";
                const mime = detectMimeFromBytes(bytes, rawMime);
                return {bytes, mimeType: mime};
            }
            if (part.text) textNotes.push(part.text);
        }
    }

    throw new Error("模型未返回图片数据" + (textNotes.length > 0 ? "（模型回复：" + textNotes.join(" ").slice(0, 180) + "）" : ""));
}

async function callOpenAiChat(
    config: AiMapConfig,
    prompt: string,
    refs: ReadonlyArray<ReferenceImageInput>,
    aspectRatio: string,
    signal: AbortSignal,
): Promise<RenderedImageResult> {
    const url = resolveOpenAiUrl(config.endpoint, "/chat/completions");
    const content: Array<Record<string, unknown>> = [{type: "text", text: prompt + `\n\nTarget aspect ratio: ${aspectRatio}.`}];
    for (const ref of refs) {
        content.push({
            type: "image_url",
            image_url: {url: `data:${ref.mimeType};base64,${ref.base64}`},
        });
    }

    const res = await fetchWithRetry(
        url,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + config.apiKey.trim(),
            },
            body: JSON.stringify({
                model: config.model.trim() || "gemini-2.5-flash-image",
                messages: [{role: "user", content}],
                stream: false,
            }),
        },
        signal,
    );

    if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        throw new Error(friendlyHttpError(res.status, errBody));
    }

    const json = await res.json() as {
        choices?: Array<{
            message?: {
                content?: string | Array<Record<string, unknown>>;
                images?: Array<{image_url?: {url?: string}; url?: string; b64_json?: string}>;
            };
        }>;
    };

    const msg = json.choices?.[0]?.message;
    // 1. OpenRouter / modern relay message.images[]
    for (const img of msg?.images ?? []) {
        if (img.b64_json) {
            const bytes = base64ToBytes(img.b64_json);
            return {bytes, mimeType: detectMimeFromBytes(bytes)};
        }
        const imgUrl = img.image_url?.url ?? img.url;
        if (imgUrl) {
            const parsed = parseDataUrl(imgUrl);
            if (parsed) return parsed;
            if (/^https?:\/\//i.test(imgUrl)) return await fetchImageFromUrl(imgUrl, signal);
        }
    }

    // 2. Multimodal array content
    if (Array.isArray(msg?.content)) {
        for (const block of msg.content) {
            const b64 = typeof block.b64_json === "string" ? block.b64_json : undefined;
            if (b64) {
                const bytes = base64ToBytes(b64);
                return {bytes, mimeType: detectMimeFromBytes(bytes)};
            }
            const imgObj = block.image_url as {url?: string} | undefined;
            const u = imgObj?.url ?? (typeof block.url === "string" ? block.url : undefined);
            if (u) {
                const parsed = parseDataUrl(u);
                if (parsed) return parsed;
                if (/^https?:\/\//i.test(u)) return await fetchImageFromUrl(u, signal);
            }
        }
    }

    // 3. Markdown data URL or HTTPS image URL inside string content
    if (typeof msg?.content === "string") {
        const dataMatch = /data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/.exec(msg.content);
        if (dataMatch) {
            const bytes = base64ToBytes(dataMatch[2]!);
            return {bytes, mimeType: detectMimeFromBytes(bytes, dataMatch[1]!)};
        }
        const mdUrlMatch = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/.exec(msg.content)
            ?? /(https?:\/\/[^\s)"']+\.(?:png|jpe?g|webp)(?:\?[^\s)"']*)?)/i.exec(msg.content);
        if (mdUrlMatch?.[1]) {
            return await fetchImageFromUrl(mdUrlMatch[1], signal);
        }
        throw new Error("接口未返回图片（模型回复：" + msg.content.slice(0, 180) + "）");
    }

    throw new Error("OpenAI 兼容接口响应中未找到图片数据");
}

async function callOpenAiImages(
    config: AiMapConfig,
    prompt: string,
    refs: ReadonlyArray<ReferenceImageInput>,
    aspectRatio: string,
    signal: AbortSignal,
): Promise<RenderedImageResult> {
    const size = aspectRatio === "2:3" || aspectRatio === "3:4" || aspectRatio === "9:16" || aspectRatio === "4:5"
        ? "1024x1536"
        : aspectRatio === "3:2" || aspectRatio === "4:3" || aspectRatio === "16:9" || aspectRatio === "5:4"
            ? "1536x1024"
            : "1024x1024";

    let res: Response;
    if (refs.length > 0) {
        const editUrl = resolveOpenAiUrl(config.endpoint, "/images/edits");
        const form = new FormData();
        form.append("model", config.model.trim() || "gpt-image-1");
        form.append("prompt", prompt);
        form.append("size", size);
        const firstRef = refs[0]!;
        const refBytes = base64ToBytes(firstRef.base64);
        const refBuf = new Uint8Array(new ArrayBuffer(refBytes.byteLength));
        refBuf.set(refBytes);
        form.append("image", new Blob([refBuf], {type: firstRef.mimeType}), "sketch.png");

        res = await fetchWithRetry(
            editUrl,
            {
                method: "POST",
                headers: {"Authorization": "Bearer " + config.apiKey.trim()},
                body: form,
            },
            signal,
        );
        // Fallback to pure generation if relay doesn't support /images/edits
        if (!res.ok && (res.status === 404 || res.status === 405)) {
            const genUrl = resolveOpenAiUrl(config.endpoint, "/images/generations");
            res = await fetchWithRetry(
                genUrl,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": "Bearer " + config.apiKey.trim(),
                    },
                    body: JSON.stringify({
                        model: config.model.trim() || "gpt-image-1",
                        prompt,
                        size,
                        response_format: "b64_json",
                    }),
                },
                signal,
            );
        }
    } else {
        const genUrl = resolveOpenAiUrl(config.endpoint, "/images/generations");
        res = await fetchWithRetry(
            genUrl,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + config.apiKey.trim(),
                },
                body: JSON.stringify({
                    model: config.model.trim() || "gpt-image-1",
                    prompt,
                    size,
                    response_format: "b64_json",
                }),
            },
            signal,
        );
    }

    if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        throw new Error(friendlyHttpError(res.status, errBody));
    }

    const json = await res.json() as {
        data?: Array<{b64_json?: string; url?: string}>;
    };
    const item = json.data?.[0];
    if (item?.b64_json) {
        const bytes = base64ToBytes(item.b64_json);
        return {bytes, mimeType: detectMimeFromBytes(bytes)};
    }
    if (item?.url) {
        return await fetchImageFromUrl(item.url, signal);
    }
    throw new Error("OpenAI Images 接口响应中未找到图片数据");
}

export async function renderWithNanoBanana(options: {
    config: AiMapConfig;
    prompt: string;
    references: ReadonlyArray<ReferenceImageInput>;
    aspectRatio: string;
    imageSize: AiImageSize;
    signal: AbortSignal;
}): Promise<RenderedImageResult> {
    const {config, prompt, references, aspectRatio, imageSize, signal} = options;
    if (!config.apiKey.trim()) {
        throw new Error("请先在「AI 渲染」设置里填写 Nano Banana / Gemini 或中转站 API Key");
    }

    switch (config.provider) {
        case "gemini-native":
            return await callGeminiNative(config, prompt, references, aspectRatio, imageSize, signal);
        case "openai-chat":
            return await callOpenAiChat(config, prompt, references, aspectRatio, signal);
        case "openai-images":
            return await callOpenAiImages(config, prompt, references, aspectRatio, signal);
    }
}
