# macOS 与 Windows 桌面版

桌面版在本机完成录制文件预览、唱歌识别和切片导出。Tauri v2 打开工作台并启动一个 Python 后端进程（Sidecar），后端只监听本机回环地址的随机端口。每次启动使用单独的认证令牌，进入工作台无需填写账号。再次打开应用会聚焦已有窗口，共用同一后台进程。SQLite 保存项目和任务记录，本地线程池执行任务，桌面版可独立于 Docker、PostgreSQL 和 Redis 运行。

## 安装和首次使用

| 平台 | 安装 |
| --- | --- |
| macOS | 选择与 Mac 芯片架构匹配的构建，打开 `.dmg`，把应用拖入“应用程序”后启动。也可以直接运行本机构建的 `.app`。 |
| Windows x64 | 运行 `-setup.exe`（NSIS）或 `.msi` 安装，随后从开始菜单启动。窗口使用 Microsoft Edge WebView2，在缺少该组件的机器上安装 Evergreen Runtime。[Microsoft WebView2 下载](https://developer.microsoft.com/microsoft-edge/webview2/) |

首次启动会打开桌面环境引导。

1. **选择工作目录。** 用原生文件夹选择器选择可读的录制目录和可写的切片输出目录，点击「保存并继续」校验。两个目录不能互相包含。
2. **检测 FFmpeg 与计算环境。** 核对 FFmpeg、FFprobe 的状态、路径与计算设备。工具缺失时可安装系统版本、从文件选择器指定路径，或将可执行文件放入「打开应用 bin 目录」打开的文件夹，再点「重新检测」。
3. **准备 AI 模型。** 默认 AI 包内置 SMAD（约 3.2 MiB）和 AST（约 330 MiB，safetensors），可离线运行识别。模型缺失时可选择国内镜像 `https://hf-mirror.com`、官方源 `https://huggingface.co` 或填写自定义 URL，再下载单个模型或全部缺失模型。也可以跳过下载，稍后在「系统设置」中管理模型。Lite 版可浏览视频、手工标点和切片导出。

进入工作台后，从录制目录打开视频项目，播放并调整时间轴。AI 版可点击「开始 AI 识别」，或复用同一文件的识别结果。人工确认区间后点击「确认并导出」，在「切片任务」中查看进度。需要重配环境时，在「系统设置」中点击「重新打开环境引导」。

### 数据和媒体工具的位置

桌面外壳把下列应用数据目录传给 Sidecar。目录中的 `app.db` 保存设置、项目、识别历史、人工区间和导出记录，`cache/` 缓存波形，`models/` 缓存模型。备份时先退出应用，再复制该目录。录制文件和导出成品分别备份。

| macOS | Windows |
| --- | --- |
| `~/Library/Application Support/com.bililive.singing-clipper/` | `%APPDATA%\com.bililive.singing-clipper\` |

未指定自定义路径时，桌面外壳启动时依次检查 `FFMPEG_PATH` / `FFPROBE_PATH`、应用资源的 `bin/`、应用数据的 `bin/`、`PATH` 及平台常见安装位置。自定义路径保存后立即生效，清空对应字段即可恢复自动检测。打开应用 `bin/` 与重新检测的操作均可在引导和「系统设置」中使用。

## 从源码开发

以下命令从仓库根目录开始。开发需要 Git、Node.js（可用 24 LTS）、pnpm 11、Rust stable、Python 3.11 或以上版本、uv，以及两个 FFmpeg 工具。示例选用 Python 3.11，以便两个平台使用相同的 Python 次版本。

### macOS

安装 Xcode Command Line Tools，按 Rust 官网说明使用 rustup 安装 stable。若使用 Homebrew，可用以下命令安装其余依赖。[Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/) · [Rust 安装](https://rust-lang.org/tools/install/)

```sh
xcode-select --install
# 命令行工具安装完成后
brew install node uv ffmpeg
npm install --global pnpm@11
rustc -vV
uv python install 3.11
cd backend
uv sync --locked --python 3.11
cd ../frontend
pnpm install --frozen-lockfile
pnpm tauri:dev
```

### Windows x64（PowerShell）

安装 Visual Studio Build Tools，勾选“使用 C++ 的桌面开发”、MSVC x64/x86 工具集和 Windows SDK。安装 WebView2 Evergreen Runtime 和 rustup，再在新打开的 PowerShell 中选择 MSVC x64 工具链。若已有 Node.js LTS 或 uv，可跳过相应的 WinGet 命令。[Tauri Windows 系统依赖](https://v2.tauri.app/start/prerequisites/#windows) · [Rust 安装](https://rust-lang.org/tools/install/) · [uv 安装](https://docs.astral.sh/uv/getting-started/installation/)

```powershell
winget install --id OpenJS.NodeJS.LTS -e
winget install --id astral-sh.uv -e
# 重新打开 PowerShell，令安装器修改的 PATH 生效
npm install --global pnpm@11
rustup default stable-x86_64-pc-windows-msvc
rustc -vV
uv python install 3.11
cd backend
uv sync --locked --python 3.11
cd ../frontend
pnpm install --frozen-lockfile
pnpm tauri:dev
```

`rustc -vV` 的 `host` 应为 `x86_64-pc-windows-msvc`，Python 和 FFmpeg 也选 x64。开发启动会同时运行 Vite 和桌面外壳。只运行 `pnpm dev` 启动的是浏览器前端。

开发时，已指定且存在的 `BSC_SIDECAR_BIN` 优先。默认使用 `backend/.venv` 的 Python 启动 `-m app.desktop_entry`，也可用 `BSC_PYTHON_BIN` 指定解释器。设置 `BSC_PREFER_PACKAGED_SIDECAR=1` 后优先测试冻结产物。外壳查找资源目录的 `resources/sidecar/`、`sidecar/`。开发时还可找到源码树中的 `frontend/src-tauri/resources/sidecar/`。系统 Python 只作开发回退。安装版使用已打包的后端。

## 本地便携打包（推荐，无 GitHub Actions）

在目标操作系统与 CPU 架构上安装上节的构建工具，然后从仓库根目录运行本地脚本。Shell 与 PowerShell 脚本都调用 `scripts/build_desktop.py`，按选项准备模型、媒体工具与 Python Sidecar，再构建 Tauri 安装包。各变体共用资源和输出目录。

macOS 或使用 Bash 的本地环境：

```sh
./scripts/build_desktop.sh
./scripts/build_desktop.sh --variant lite
./scripts/build_desktop.sh --models smad --hf-endpoint https://huggingface.co
./scripts/build_desktop.sh --ffmpeg-dir ./portable-ffmpeg/bin --bundle-ffmpeg
```

Windows x64（PowerShell）：

```powershell
.\scripts\build_desktop.ps1
.\scripts\build_desktop.ps1 -Variant lite
.\scripts\build_desktop.ps1 -Torch cpu
.\scripts\build_desktop.ps1 -Torch cu124 -Portable -FfmpegDir .\portable-ffmpeg\bin
.\scripts\build_desktop.ps1 -Models none -NoBundleFfmpeg
```

也可用 Python 3.11 或以上版本直接调用。在 Windows 用 `python` 替换 `python3`。

```sh
python3 scripts/build_desktop.py --help
python3 scripts/build_desktop.py --variant ai --refresh-models --skip-tauri
python3 scripts/build_desktop.py --variant ai --skip-sidecar
```

| Shell / Python 参数 | PowerShell 参数 | 作用 |
| --- | --- | --- |
| `--variant ai\|lite` | `-Variant` | 默认为 AI 版，含本地 AI 依赖。Lite 版支持播放、波形、人工剪辑与导出。 |
| `--models all\|smad\|none` | `-Models` | 内置全部模型、仅 SMAD 或不内置。AI 版默认 `all`，Lite 版默认 `none`。 |
| `--hf-endpoint URL` | `-HfEndpoint` | 构建时下载模型的镜像。默认使用 `HF_ENDPOINT`，未设置时使用 `https://hf-mirror.com`。 |
| `--torch default\|cpu\|cu124\|cu121\|cu118` | `-Torch` | 选择 AI 版的 PyTorch 构建。macOS 使用 `default`，Windows NVIDIA GPU 可按驱动选择 CUDA 构建。 |
| `--ffmpeg-dir DIR` | `-FfmpegDir` | 指定同时包含 FFmpeg、FFprobe 和配套 DLL（如有）的便携目录。 |
| `--bundle-ffmpeg` / `--no-bundle-ffmpeg` | `-BundleFfmpeg` / `-NoBundleFfmpeg` | 强制内置媒体工具或跳过内置。缺省时自动检测并尝试内置。 |
| `--refresh-models` | `-RefreshModels` | 重新下载所选模型。 |
| `--skip-sidecar` | `-SkipSidecar` | 复用已有的本平台、同变体 Sidecar。 |
| `--skip-tauri` | `-SkipTauri` | 仅准备模型、工具和 Sidecar，跳过安装包构建。 |
| `--portable` | `-Portable` | Windows 生成便携 ZIP，包含主程序和已准备的 Sidecar、模型及媒体工具。 |

默认输出目录为 `frontend/src-tauri/target/release/bundle/`。macOS 的 `macos/` 和 `dmg/` 下分别生成 `.app` 和 `.dmg`。Windows 的 `nsis/` 和 `msi/` 下生成安装程序。Windows 首次构建可能需要联网获取打包工具。若 `light.exe` 构建 MSI 失败，可检查 Windows 的 VBSCRIPT 可选功能。[Tauri Windows 安装包文档](https://v2.tauri.app/distribute/windows-installer/)

Windows CUDA 版的 Sidecar 体积较大，生成 MSI 或 NSIS 时可能触发打包工具的容量限制。使用 `-Portable` 将交付物写入 `bundle/portable/`。完整解压到同一个目录，再运行其中的 `bililive-singing-clipper.exe`。需要安装程序时可选 `-Torch cpu`，FFmpeg 仍会独立检测 NVENC。

### FFmpeg 打包与系统检测

脚本默认从 `PATH` 查找同目录的 FFmpeg 与 FFprobe。传入 `--ffmpeg-dir` 可指定便携工具目录。macOS 用 `otool -L` 检查 Mach-O 动态链接，并检查 `@rpath` 指向的位置。依赖 Homebrew 等构建机动态库的版本会被自动跳过。目标 Mac 可执行 `brew install ffmpeg`，也可在构建时通过 `--ffmpeg-dir` 提供静态构建。Windows 会将指定目录中的 `.dll` 连同 `ffmpeg.exe`、`ffprobe.exe` 一同放入应用资源 `bin/`。

未内置媒体工具时，Windows 可运行 `winget install Gyan.FFmpeg`，或解压便携版本并将可执行文件与配套 DLL 放入应用数据的 `bin/`。也可直接在引导里指定两个可执行文件。

### macOS ad-hoc 自签名

本地脚本默认设置 `APPLE_SIGNING_IDENTITY="-"` 和 `CI=true`，使用无需 Apple Developer 证书的 ad-hoc 自签名，并跳过 DMG 的 Finder 图标排布步骤。从其他机器复制或下载后，若 Gatekeeper 提示「无法验证开发者」或「已损坏」，确认安装包来源可信，将应用拖入「应用程序」后执行：

```sh
xattr -cr /Applications/bililive-singing-clipper.app
```

### 检查 NVIDIA 编码

AI 推理依赖 PyTorch CUDA。高质量视频重编码使用 FFmpeg 的编码器。Windows 的 NVENC 需要支持该功能的 NVIDIA GPU、兼容的驱动，以及包含 `h264_nvenc` 或 `hevc_nvenc` 的 FFmpeg 构建。可在 PowerShell 中执行以下短测试。第一行列出已编入的编码器，第二行实际编码一帧，成功退出说明 H.264 NVENC 可用。[NVIDIA 的 FFmpeg 加速指南](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.0/ffmpeg-with-nvidia-gpu/index.html)

```powershell
ffmpeg -hide_banner -encoders | Select-String nvenc
ffmpeg -hide_banner -loglevel error -f lavfi -i color=size=256x256:rate=1 -frames:v 1 -c:v h264_nvenc -f null -
```

导出会用实际编码探针选择硬件编码器，macOS 也会探测 VideoToolbox。硬件路径不可用时，H.264/H.265 可分别退回 `libx264` / `libx265`，所用 FFmpeg 需包含对应软件编码器。使用“重编码”模式测试这一步，流复制不会调用视频编码器。

## 退出时怎样回收进程

1. **Rust 外壳管理进程树。** macOS 将 Sidecar 放入独立进程组，停机时先等待后端退出，超时才向整组发送 SIGTERM，必要时升级为 SIGKILL 并等待子进程结束。Windows 隐藏后台控制台，将 Sidecar 及其后代纳入启用 `KILL_ON_JOB_CLOSE` 的 Job Object。正常退出时可主动终止 Job，主进程被强制结束时由系统在句柄关闭后终止任务树。
2. **Python 后端监视宿主。** 外壳持有标准输入管道的写端，Sidecar 同时检查管道 EOF 和父 PID。任一路检测到主进程退出，即停止接收工作、取消排队任务并清理子进程。超时的退出路径有强制终止兜底。
3. **后端跟踪媒体进程。** 每次启动 FFmpeg 或 FFprobe 时登记句柄，操作完成后回收。应用退出时集中终止仍在运行的实例并等待结束。这样也能覆盖正在生成的波形和运行中的编码任务。
4. **窗口关闭走同步清理。** 外壳先向本地后端查询排队或运行中的识别、导出和波形任务，有任务时请用户选择继续工作或确认退出。确认后请求本地停机接口 `POST /api/system/shutdown`。外壳在退出钩子和资源释放时同步等待 Sidecar 回收。

下次启动时，后端将遗留的排队或运行中识别、导出记录标为失败，保留已有识别检查点和已完成的导出文件。重试由用户发起。

## macOS 与 Windows 实机验收

在两个系统上分别从**安装好的应用**执行。Windows 请在任意可访问的盘符上选取测试目录，例如将录制和导出分别放在两个不同的盘符。准备一段同时含说话和唱歌、带音轨的 H.264/AAC MP4，另备一个实际录制的 FLV。使用两个新建测试目录。为方便观察在途进程，再准备一段能持续运行十几秒以上的长视频用于波形或重编码。以下各项描述预期结果，可在验收时逐项记录系统版本、应用版本和结果。

| 项目 | 操作和通过条件 |
| --- | --- |
| 安装与启动 | 从 Finder 或开始菜单启动，确认应用能读取设置。Lite 版可完成手工剪辑，AI 版可检测本地 AI 运行库。 |
| 首次启动 3 步引导 | 在全新应用数据下启动。保存两个目录，检查工具和设备，查看模型并进入工作台。退出重开后直接进入工作台，可在「系统设置」重新打开引导。 |
| 内置模型离线识别 | 安装默认 AI 包，断开外网，用尚未识别的样本启动 AI 识别。SMAD 和 AST 应显示「已内置」，识别完成后能查看候选区间。 |
| 国内镜像与工具路径热生效 | 用未内置模型的 AI 包切换国内镜像并下载，确认进度与缓存状态。指定另一份有效的 FFmpeg 和 FFprobe，确认路径立即更新，再清空自定义路径并确认恢复自动检测。 |
| 目录持久化 | 选择录制目录和切片目录并保存，退出重开，两个路径一致，能列出刚才的文件。尝试选取相同或互相嵌套的目录，应有校验提示。 |
| 播放和波形 | 分别打开 MP4、FLV 项目，播放并拖到靠后位置，核对画面、声音和时间点。为有音轨的文件生成波形，退出重开后仍有波形。在支持查看网络请求的开发版中，带 Range 的媒体请求应返回 206 及 Content-Range。 |
| 识别及缓存 | 在 AI 版运行识别，检查所用设备、原始识别记录和候选区间。此时切片目录无新文件，导出任务数不变。调整并保存一个区间后重开项目，区间和识别版本保持。主动重新识别并确认后才出现新版本。 |
| Windows 推理设备 | 使用装有 CUDA 版 PyTorch 的 AI 包，在兼容 NVIDIA 显卡上设为优先 CUDA 并完成识别。在同一测试集上改选 CPU，或在无 CUDA 的机器上以自动模式运行。核对各次识别日志中的实际执行设备及成功状态。 |
| Windows 视频编码 | 选择 H.264 重编码并确认导出。在支持 NVENC 的机器核对任务日志中的 `h264_nvenc`，在无硬件编码器的机器核对 `libx264`，两份成品均应能播放。 |
| 人工确认导出 | 先取消导出确认框，任务数保持不变。再次打开并确认导出两个区间，在“切片任务”中看到进度和成品，逐个播放核对边界、音轨与时长，原录制文件保持原大小和修改时间。 |
| 空闲时正常退出 | 记下应用和 Sidecar 的 PID，关闭窗口。稍后检查这两个 PID 均已结束，原本机监听端口已释放。重新启动能再次打开项目。 |
| 有任务时取消退出 | 对长视频启动识别、波形或重编码，在任务仍活动时关闭窗口。取消退出后窗口保持打开，原任务继续推进。每种任务分别验证。 |
| 有任务时确认退出 | 重做上一项并确认退出。核对主进程、Sidecar 及本次 FFmpeg/FFprobe 的 PID 均已结束。重开后无任务自行重跑。已完成的输出仍可播放。 |
| 任务本身的取消 | 在项目中取消正在进行的识别，等待处理完当前分块并看见取消状态。在“切片任务”中取消正在运行的长导出，确认任务停止且窗口可继续使用。 |
| 强制结束主进程 | 在长视频重编码期间记下主进程、Sidecar 和 FFmpeg 的 PID，只强制结束该应用的主进程。几秒后确认对应子孙 PID 和监听端口消失。重开后检查中断任务、原有识别版本和已完成文件，确认重试前无新输出。 |

macOS 可在“活动监视器”选择“所有进程（按层次）”记录 PID，也可用 `ps -axo pid,ppid,pgid,comm` 查看从属关系，`lsof -nP -a -p <Sidecar_PID> -iTCP -sTCP:LISTEN` 记录监听端口。最后一项用 `kill -KILL <主进程_PID>`，之后用 `ps -p <PID>` 和 `lsof -nP -iTCP:<端口> -sTCP:LISTEN` 逐项复查。请将尖括号占位符替换为本次测试的数值。

Windows 可在任务管理器的「详细信息」页对本次应用主进程选择「结束任务」，然后核对记录的 `bsc-sidecar.exe`（源码模式为 `python.exe`）以及对应的 `ffmpeg.exe` 均已结束。在 PowerShell 中用 `Get-CimInstance Win32_Process | Select-Object Name,ProcessId,ParentProcessId` 确认进程树，用 `Get-NetTCPConnection -OwningProcess <Sidecar_PID> -State Listen` 记下端口。最后一项执行 `Stop-Process -Id <主进程_PID> -Force`，然后用 `Get-Process -Id <PID> -ErrorAction SilentlyContinue` 和 `Get-NetTCPConnection -LocalPort <端口> -State Listen -ErrorAction SilentlyContinue` 检查。无对应结果表示本次实例已回收。只核对本次记录的 PID，以免影响其他应用恰好也在运行的 FFmpeg。
