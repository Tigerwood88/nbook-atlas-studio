# 世界地图工作室 (`atlas.studio`)

面向长篇小说的 [NeuroBook](https://github.com/notnotype/neuro-book) 交互式世界地图插件：支持大陆与地形块绘制、势力疆域、地点图钉、行军路线、章节演进时间轴、AI 写实底图渲染（Nano Banana / OpenAI 兼容接口）以及 Agent 地理防穿帮联动。

- **插件 ID**：`atlas.studio`
- **当前版本**：`0.2.6`
- **兼容 NeuroBook**：`^0.21.2`

## v0.2.6 更新

适配 NeuroBook 0.21.2。Agent 工具使用新版调用上下文，图片预览改用新版对话框，支持原图查看、下载和复制提示词。

## 主要功能

- **无底图矢量制图**：内置地形块（陆地、森林、山脉、雪峰、沙漠等）、独立河流、势力疆域、地点图钉与行军路线绘制，支持撤销/重做与缩放平移。
- **章节演进与行程测算**：按章节范围展示势力与路线演进，自动测算两点或路径距离及行程天数。
- **AI 写实地图渲染**：可选将当前矢量草图发往用户自行配置的 Gemini（Nano Banana）或 OpenAI 兼容接口生成写实羊皮纸底图或出版级插图，并一键保存到作品 `插图/` 目录。
- **Agent 原生联动**：提供 `atlas_list_maps`、`atlas_get_map`、`atlas_measure_distance`、`atlas_upsert_pin`、`atlas_upsert_route`、`atlas_upsert_terrain`、`atlas_upsert_region`、`atlas_upsert_river`、`atlas_render_ai_map` 工具，辅助写作时核对地理方位与行程时间。

## 运行位置、网络与文件说明

- **运行位置**：`server`（配置存储与 Agent 工具）、`project`（读写当前作品的地图数据与插图）、`browser`（侧栏地图工作台视图）。
- **文件读写**：通过 NeuroBook 宿主文件接口（`@notnotype/nb-plugin-sdk/files`）读写当前作品目录下的 `maps/`（地图 JSON）与 `插图/`（导出的渲染图），并将 AI 接口配置保存在插件用户层私有存储中（不包含在作品目录内）。
- **网络访问**：仅在用户主动触发「AI 写实渲染」时，向用户自行填写的 API 地址（默认 `https://generativelanguage.googleapis.com`）发送当前地图草图与制图 Prompt；不收集任何遥测数据，也不预置任何 API Key。

## 安装方式

### 方式一：通过 GitHub 直接安装（推荐）

在 NeuroBook 中进入 **设置 → 插件 → 安装…**，输入仓库地址 `Tigerwood88/nbook-atlas-studio`，确认后重启 NeuroBook 即可；或使用命令行：

```sh
nbook plugin install Tigerwood88/nbook-atlas-studio
```

### 方式二：安装 Release 插件包

从本仓库的 [Releases](https://github.com/Tigerwood88/nbook-atlas-studio/releases) 页面下载 `atlas.studio-0.2.6.nbook.zip`，在 NeuroBook **设置 → 插件 → 安装…** 中填入该 `.nbook.zip` 文件的本地路径并重启。

## 开发与发版

```sh
bun install --frozen-lockfile
bun run typecheck   # vue-tsc --noEmit 类型检查
bun run build       # 构建到 dist/
bun run pack        # 打包到 release/（生成 .nbook.zip 与 nbook-plugin.json）
```

推送与 `package.json` 版本一致的标签（如 `v0.2.6`）后，`.github/workflows/release.yml` 会自动构建、打包并将 `atlas.studio-0.2.6.nbook.zip` 与 `nbook-plugin.json` 上传到对应的 GitHub Release。

### 本地构建说明

使用 Bun 1.4.4 或更高版本。随源码提供的插件 SDK 由 NeuroBook 官方 [v0.21.2](https://github.com/notnotype/neuro-book/tree/v0.21.2/packages/neuro-book/plugin-sdk) 的 `build:sdk` 命令构建，许可与第三方声明在压缩包内。Agent 工具已按新版接口传递完整调用上下文。
