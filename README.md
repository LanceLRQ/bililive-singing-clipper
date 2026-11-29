# bililive-singing-clipper

私有的直播录播歌曲自动识别与可视化切片工作台，专为长时间直播录制视频（`.flv` / `.mp4` / `.mkv` / `.ts` / `.mov` / `.avi` / `.webm` 等）设计。系统支持 **Ubuntu GPU 服务器（Docker Compose Web 版）** 与 **macOS / Windows PC 独立桌面端（Tauri v2 + Python Sidecar）** 两种运行形态，全程本地离线处理音视频，不向任何第三方服务上传数据。

## 核心特性

1. **AI 自动识别，不自动切片**：后台以有界时间分块流式解码音频（绝不整文件读入内存），结合 `duclvQ/smad`（说话 / 伴奏 / 歌声四分类）与 `MIT/ast-finetuned-audioset-10-10-0.4593`（清唱、哼唱与边界复核）自动标注唱歌候选区间；**分析完成只保存候选时间段，必须经人工复核与确认后才执行 FFmpeg 导出**。
2. **三层独立持久化缓存**：AI 原始识别结果与版本历史、人工修正后的切片区间、最终导出任务三层数据完全独立存储。同一文件再次打开直接恢复缓存不重复推理；支持按「仅需手动复核」「强制重新识别」生成新版本并对比不同版本结果。
3. **双轨时间轴可视化工作台**：支持 `.flv`（`mpegts.js`）与常规格式 HTTP Range 拖动播放、能量波形预览、仅限时间轴区间的指针锚定平滑缩放、双轨片段拖拽微调、增删合并拆分、Undo/Redo 与高频快捷键，并提供浅色 / 深色 / 跟随系统主题记忆。
4. **B 站录播文件规则解析与时间分组**：内置 bililive-recorder 录播目录与文件名正则解析（可在系统设置自定义并实时样例测试），在文件列表按录制日期自动分组并识别主播、房间号、开播时间与直播标题。
5. **硬件加速重编码与批量导出**：支持重编码（H.264 / H.265 + CRF）、无损流复制与纯音频提取三种模式。在支持的环境中自动实测探测 NVIDIA NVENC/CUDA 或 Apple VideoToolbox 硬件编码器，不可用时无缝回退 `libx264` / `libx265`，并实时展示单片段进度与 ETA。
6. **目录隔离与防僵尸进程**：录制目录（A）默认只读、切片输出目录（B）强制与目录 A 分离校验，拦截路径穿越、越权软链接与源文件覆盖。桌面端具备 Rust 进程组 / Job Object、`stdin` 管道、父进程心跳与媒体子进程集中回收四层清理机制，退出与异常终止均不遗留僵尸进程。

## 运行模式对比

| 维度 | Web 服务端模式（Ubuntu Docker） | PC 桌面独立端（macOS / Windows） |
| --- | --- | --- |
| 运行依赖 | Docker Compose + PostgreSQL 16 + Redis 7 | 单安装包运行（内置 Python Sidecar + SQLite） |
| 账号与认证 | JWT 会话认证 + 管理员/操作员分级权限 | 本机回环端口 + 随机一次性通信令牌，免登录进入 |
| 目录选择 | 管理员在白名单根目录内配置目录 A / B | 原生系统文件夹选择器，直选本机任意目录并持久化 |
| AI 计算加速 | NVIDIA CUDA GPU（自动回退 CPU） | NVIDIA CUDA GPU / Apple Silicon MPS（自动回退 CPU） |
| 首次启动与模型 | 容器启动后按环境变量与镜像拉取模型 | 首次启动 3 步引导；默认包内置全部模型，支持离线识别 |

---

## 快速开始：PC 桌面端（macOS / Windows）

PC 桌面端完全使用**本地便携脚本**完成构建与打包，不依赖 GitHub Actions。构建前需确保本机已安装 Git、Node.js（推荐 24 LTS）、`pnpm` 11、Rust `stable`、Python 3.11+ 与 `uv`（详细前置环境安装见 [桌面端构建与使用文档](docs/desktop.md)）。

### 1. 一键本地构建打包

在目标系统与 CPU 架构下从仓库根目录运行对应脚本：

- **macOS（Bash / Zsh）**：

  ```sh
  ./scripts/build_desktop.sh
  ```

- **Windows x64（PowerShell）**：

  ```powershell
  .\scripts\build_desktop.ps1
  ```

默认执行 AI 全量版构建（`--variant ai`），会自动通过国内镜像 `https://hf-mirror.com` 下载并内置 **SMAD（约 3.2 MiB）** 与 **AST（约 330 MiB，`safetensors`）** 两个模型至应用资源目录，安装后即可完全离线运行 AI 识别；同时启用断线断点续传重试与冗余 `.bin` 过滤，控制安装包体积。

### 2. 常用构建变体与参数示例

```sh
# macOS：构建仅含人工剪辑与导出功能的轻量版（不含 PyTorch 与模型）
./scripts/build_desktop.sh --variant lite

# macOS：仅内置 SMAD 主模型，并指定自定义模型镜像
./scripts/build_desktop.sh --models smad --hf-endpoint https://huggingface.co

# macOS：将静态编译的 FFmpeg / FFprobe 一并打入应用
./scripts/build_desktop.sh --ffmpeg-dir ./portable-ffmpeg/bin --bundle-ffmpeg
```

```powershell
# Windows x64：NVIDIA GPU（CUDA 12.4）AI 版便携 ZIP，内置 FFmpeg
.\scripts\build_desktop.ps1 -Torch cu124 -Portable -FfmpegDir .\portable-ffmpeg\bin

# Windows x64：仅内置基础 CPU 版 PyTorch，不内置模型（首次使用时从国内镜像下载）
.\scripts\build_desktop.ps1 -Torch cpu -Models none

# Windows x64：轻量人工剪辑版
.\scripts\build_desktop.ps1 -Variant lite
```

> 更多参数（如 `-RefreshModels`、`-SkipSidecar`、`-SkipTauri`、`--no-bundle-ffmpeg` 等）与 Cross-check 说明见 [桌面端构建与使用文档](docs/desktop.md)。

### 3. 首次启动引导与 macOS 自签名说明

1. **首次启动 3 步引导**：安装启动后自动进入引导向导，依次配置只读录制目录与可写切片目录、校验 `FFmpeg` / `FFprobe` 与硬件计算设备（支持直接选定可执行文件并即时热生效，或一键打开应用 `bin/` 目录）、查看内置模型状态或通过国内镜像 / 官方源 / 自定义 URL 按需补齐模型。之后可在「系统设置」随时点击「重新打开环境引导」。
2. **macOS 无证书 ad-hoc 自签名**：本地打包默认采用 `APPLE_SIGNING_IDENTITY="-"` 自签名（无需 Apple 开发者证书）。若将 `.app` 或 `.dmg` 拷往其他 Mac 并遇到 Gatekeeper 提示「无法验证开发者」或「已损坏」，在确认安装包来源可信并将其拖入「应用程序」后执行：

   ```sh
   xattr -cr /Applications/bililive-singing-clipper.app
   ```

3. **FFmpeg 准备**：在 macOS 上，打包脚本会自动检测通过 `otool -L` 发现的 Homebrew 动态链接版 FFmpeg 并跳过打包（避免缺少构建机 dylib 导致跨机不可用）；在目标 Mac 运行 `brew install ffmpeg` 或构建时通过 `--ffmpeg-dir` 提供静态构建即可使用。Windows 用户可通过 `--ffmpeg-dir` 内置便携版 FFmpeg，或安装后用 `winget install Gyan.FFmpeg` / 在引导中直接指定可执行文件。

---

## 快速开始：Ubuntu 服务器（Docker Compose）

适合部署在常开的 Ubuntu 22.04 / 24.04 GPU 服务器上通过浏览器多人协同操作：

1. **准备配置**：

   ```bash
   cp .env.example .env
   ```

   按实际情况修改 `.env` 中的 `SECRET_KEY`、`ADMIN_PASSWORD`、`HOST_RECORDING_DIR`（目录 A）、`HOST_EXPORT_DIR`（目录 B）以及 `HF_ENDPOINT`（默认 `https://hf-mirror.com`）。

2. **启动容器栈**：

   ```bash
   # NVIDIA GPU 服务器（同时启用 CUDA AI 推理与 NVENC 视频导出加速）
   docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build

   # 纯 CPU 服务器
   docker compose -f docker-compose.yml up -d --build
   ```

3. **访问与使用**：浏览器访问 `http://<服务器IP>:8090`（端口可在 `.env` 中通过 `APP_PORT` 调整）并使用管理员账号登录。容器默认通过 `:ro` 只读挂载录制目录，并支持重启后断点续跑与任务自动恢复。详见 [部署指南](docs/deployment.md)。

---

## 技术栈与目录结构

- **后端（`backend/`）**：FastAPI + SQLAlchemy 2（10 表模型）+ Alembic + Celery / 本地任务执行器 + PyTorch + Transformers + FFmpeg/FFprobe
- **前端与桌面壳（`frontend/`）**：React 19 + TypeScript + Vite + Tailwind CSS 4 + Zustand + TanStack Query + `mpegts.js` + Tauri v2（`frontend/src-tauri/`）
- **打包与工具（`scripts/`）**：桌面 Sidecar 构建（`scripts/build_desktop_sidecar.py`）与全平台一键便携打包（`scripts/build_desktop.{py,sh,ps1}`）
- **容器编排**：[docker-compose.yml](docker-compose.yml) 与 NVIDIA GPU 覆写 [docker-compose.gpu.yml](docker-compose.gpu.yml)

---

## 开发与自检

在提交任何修改前运行全套质量门禁：

```bash
# 后端单元测试与 Lint
cd backend && uv run pytest -v && uv run ruff check app tests

# 前端类型检查、Lint 与生产构建
cd ../frontend && pnpm typecheck && pnpm lint && pnpm build

# Tauri Rust 格式化、单元测试与编译检查
cd src-tauri && cargo fmt --check && cargo test && cargo check

# Docker Compose 编排校验
cd ../.. && docker compose --env-file .env.example config -q && \
  docker compose --env-file .env.example -f docker-compose.yml -f docker-compose.gpu.yml config -q
```

---

## 相关文档与许可

- [桌面端构建与使用文档（macOS / Windows 细节与实机验收清单）](docs/desktop.md)
- [服务端 Docker Compose 部署指南](docs/deployment.md)
- 开源许可：MIT License，详见 [LICENSE](LICENSE)。
