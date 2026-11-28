# macOS 与 Windows 桌面版

桌面版在本机完成录制文件预览、唱歌识别和切片导出。Tauri v2 打开工作台并启动一个 Python 后端进程（Sidecar），后端只监听本机回环地址的随机端口。每次启动使用单独的认证令牌，进入工作台无需填写账号。再次打开应用会聚焦已有窗口，共用同一后台进程。SQLite 保存项目和任务记录，本地线程池执行任务，桌面版可独立于 Docker、PostgreSQL 和 Redis 运行。

## 安装和首次使用

| 平台 | 安装 |
| --- | --- |
| macOS | 选择与 Mac 芯片架构匹配的构建，打开 `.dmg`，把应用拖入“应用程序”后启动。也可以直接运行本机构建的 `.app`。 |
| Windows x64 | 运行 `-setup.exe`（NSIS）或 `.msi` 安装，随后从开始菜单启动。窗口使用 Microsoft Edge WebView2，在缺少该组件的机器上安装 Evergreen Runtime。[Microsoft WebView2 下载](https://developer.microsoft.com/microsoft-edge/webview2/) |

安装包携带 Python 后端及其打包时选定的依赖。预览探测、波形、分析音轨和导出还需要与本机系统匹配的 `ffmpeg` 和 `ffprobe`。仓库的默认打包配置只收集 Sidecar 目录，FFmpeg 工具须另行准备。macOS 可执行 `brew install ffmpeg`。Windows 可从 FFmpeg 下载页选择 Windows 构建，解压后将包含两个可执行文件的 `bin` 目录加入用户 `PATH`，再重新启动桌面应用。[FFmpeg 下载](https://ffmpeg.org/download.html)

1. 打开“设置”，用原生文件夹选择器分别选择可读的“录制目录”和可写的“切片目录”并保存。选两个互不包含的目录，原始录制保留在前者。
2. 在录制目录中打开视频项目。可以播放、拖动进度、生成波形，并在时间轴上调整和保存剪辑区间。
3. 使用 AI 版时，点击“开始 AI 识别”。首次运行需能访问模型下载端点，权重写入本机缓存。音视频在本机处理。识别结果、人工修改的区间、导出任务分别保存。再次打开相同文件可复用识别结果。点击“重新识别”并确认会产生新版本。
4. 确定区间后点击“确认并导出”，检查区间和输出设置，再提交。可在“切片任务”中查看进度，完成后在选定的切片目录中取文件。

### 数据和媒体工具的位置

桌面外壳把下列应用数据目录传给 Sidecar。目录中的 `app.db` 保存设置、项目、识别历史、人工区间和导出记录，`cache/` 缓存波形，`models/` 缓存模型。备份时先退出应用，再复制该目录。录制文件和导出成品分别备份。

| macOS | Windows |
| --- | --- |
| `~/Library/Application Support/com.bililive.singing-clipper/` | `%APPDATA%\com.bililive.singing-clipper\` |

桌面外壳依次检查 `FFMPEG_PATH` / `FFPROBE_PATH` 指定的可执行文件、应用资源目录的 `bin/`、上述应用数据目录的 `bin/`、`PATH` 及平台常见安装位置（如 Homebrew、WinGet、Scoop、Chocolatey 和 Program Files）。从 Finder 或开始菜单启动时，可直接将两份可执行文件放入应用数据目录的 `bin/`。打开工作台查看 FFmpeg、FFprobe 检测状态。终端里可用以下命令检查所安装的版本。

```sh
ffmpeg -version
ffprobe -version
```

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

## 构建基础版或 AI 版

在目标系统和目标 CPU 架构上先生成 Sidecar，再构建 Tauri 安装包。两个版本共用产物目录，每次构建前确认所需版本。[PyInstaller 的平台与目录式打包](https://pyinstaller.org/en/stable/operating-mode.html)

| 版本 | 内容与用途 |
| --- | --- |
| 基础版 | FastAPI、SQLite、Alembic 迁移及本地任务执行器，可播放、生成波形、人工剪辑和导出。适合调试界面、验证安装和退出。AI 识别需要 AI 版。 |
| AI 版 | 在上述功能上打入当前环境的 PyTorch、Transformers、librosa、NumPy、SciPy、safetensors 及 Hugging Face Hub。模型权重按需下载到 `models/huggingface/`。 |

以下两组选其一。从仓库根目录进入 `backend` 后执行。基础版命令在两种系统上相同。

```sh
cd backend
uv sync --locked --python 3.11
uv pip install pyinstaller
uv run --no-sync python ../scripts/build_desktop_sidecar.py
```

AI 版先同步项目的 `ai` 依赖，然后单独安装匹配平台的 PyTorch。macOS 可用以下命令，支持 MPS 的 Apple Silicon 可使用 GPU。可用设备的自动选择顺序是 CUDA、MPS、CPU。

```sh
cd backend
uv sync --locked --python 3.11 --extra ai
uv pip install pyinstaller torch
uv run --no-sync python ../scripts/build_desktop_sidecar.py --with-ai
```

Windows x64 的 CPU 版示例见下。需要 NVIDIA 加速时，在 PyTorch 官方安装页选择 Windows、Pip 和与本机驱动匹配的 CUDA 构建，将示例中安装 `torch` 的索引替换为官方给出的索引，随后运行检测命令。检测值为 `True` 才表示此解释器可用 CUDA。检测值为 `False` 时，应用选择 CPU 推理。CPU 推理仍需要 PyTorch 和模型权重。[PyTorch 安装选择器](https://pytorch.org/get-started/locally/)

```powershell
cd backend
uv sync --locked --python 3.11 --extra ai
uv pip install pyinstaller
uv pip install torch --index-url https://download.pytorch.org/whl/cpu
uv run --no-sync python -c "import torch; print(torch.__version__, torch.version.cuda, torch.cuda.is_available())"
uv run --no-sync python ../scripts/build_desktop_sidecar.py --with-ai
```

`uv run --no-sync` 使用刚刚安装好额外依赖的环境。脚本检查必需模块，调用 `backend/desktop_sidecar.spec` 生成 PyInstaller 的目录式产物，最后运行产物的 `--help`。可执行文件为 `frontend/src-tauri/resources/sidecar/bsc-sidecar`（Windows 为 `bsc-sidecar.exe`），发布时须保留同目录的 `_internal/`。脚本的自检只覆盖进程启动。实际推理应使用下面的录制样本验证。

保持在 `backend` 目录，完成 Tauri 构建。

```sh
cd ../frontend
pnpm install --frozen-lockfile
pnpm tauri:build
```

默认构建输出在 `frontend/src-tauri/target/release/bundle/`。macOS 在 `macos/` 中生成 `.app`、在 `dmg/` 中生成磁盘映像。Windows 在 `nsis/`、`msi/` 中生成相应安装程序。Windows 首次打包需允许 Tauri 获取打包工具。若 `light.exe` 构建 MSI 报错，可按 Tauri 指南检查 Windows 的 VBSCRIPT 可选功能。面向其他用户分发时，macOS 可用 Developer ID 签名并公证，Windows 可用受信任的代码签名证书签署产物。[Tauri macOS 分发](https://v2.tauri.app/distribute/dmg/) · [Tauri Windows 安装包](https://v2.tauri.app/distribute/windows-installer/)

在无图形会话的 macOS 构建机上运行 `CI=true pnpm tauri:build`，可以跳过 Finder 排列磁盘映像图标的步骤。Windows 在上面的 `frontend` 目录执行以下 PowerShell 命令可启动本次构建的 NSIS 安装程序。需要 MSI 时，打开同级 `msi` 目录中的安装包即可。

```powershell
$installer = Get-ChildItem .\src-tauri\target\release\bundle\nsis\*-setup.exe |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
Start-Process -FilePath $installer.FullName -Wait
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
| 安装与启动 | 从 Finder 或开始菜单启动，进入工作台且可读取设置。确认 FFmpeg 与 FFprobe 均可用，基础版可完成手工剪辑，AI 版能识别模型运行时。 |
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
