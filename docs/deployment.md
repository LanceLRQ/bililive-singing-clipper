# 部署指南

`bililive-singing-clipper` 基于 Docker Compose 部署在 Ubuntu 服务器上，默认采用 **AI 分析与视频导出两阶段分离** 架构；通过 `docker-compose.gpu.yml` 同时为 `ai-worker`（CUDA AI 推理）和 `ffmpeg-worker`（CUDA/NVENC 高质量重编码）启用 NVIDIA GPU，无 GPU 或显卡不可用时自动回退 CPU。

## 1. 环境要求

- Ubuntu 22.04 / 24.04 LTS（x86_64）
- Docker Engine（含 Docker Compose v2+）
- 如需 GPU 加速：安装 NVIDIA 驱动及 `nvidia-container-toolkit`（确保 `docker info` 可见 `nvidia` runtime）

## 2. 准备配置文件

复制环境变量示例文件并按实际服务器目录修改：

```bash
cp .env.example .env
```

关键配置说明：

| 变量名 | 说明 |
|---|---|
| `APP_PORT` | Web 访问端口（默认 `8090`） |
| `SECRET_KEY` | 会话 JWT 签名密钥（生产环境务必替换为长随机字符串） |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | 首次启动自动创建的管理员账号与密码 |
| `HOST_DATA_DIR` | 项目运行数据根目录（默认 `./data`，含 `postgres`、`redis`、`cache`、`models`） |
| `HOST_RECORDING_DIR` | 宿主机录制文件目录 A，默认只读挂载到容器 `/data/recordings` |
| `HOST_EXPORT_DIR` | 宿主机切片导出目录 B，挂载到容器 `/data/exports` |
| `ALLOWED_RECORDING_ROOTS` / `ALLOWED_EXPORT_ROOTS` | 容器内允许访问的根目录白名单，防止越权访问 |
| `HF_ENDPOINT` | HuggingFace 模型拉取端点（默认 `https://hf-mirror.com`） |
| `AI_DEVICE` | 推理设备偏好（`auto` 优先 CUDA 并自动回退 CPU，或指定 `cpu`） |
| `AI_MODEL_PROFILE` | `smad_plus_ast_selective`（推荐）、`smad_only` 或 `smad_plus_ast_full` |
| `AUTO_CLIP_MIN_DURATION_SEC` / `AUTO_CLIP_MAX_DURATION_SEC` | AI 自动生成剪辑区间的默认最小时长与最大时长（秒，默认 `120`–`300`） |

## 3. 启动服务

### GPU 服务器启动（推荐，同时启用 AI 推理与 NVENC 视频导出加速）

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
```

### 纯 CPU 服务器启动

```bash
docker compose -f docker-compose.yml up -d --build
```

启动后通过浏览器访问 `http://<服务器IP>:8090` 并使用 `.env` 中设置的管理员账号登录。

## 4. 数据持久化与挂载安全

项目运行数据默认统一持久化到项目根目录下的 `${HOST_DATA_DIR:-./data}` 目录（该目录已加入 `.gitignore`）：

- `./data/postgres`：PostgreSQL 数据库持久化目录，保存项目、AI 识别历史版本、人工区间与导出记录。
- `./data/redis`：Redis 任务队列持久化目录。
- `./data/models`：持久化缓存 HuggingFace 模型权重（容器内 `/models`），重启容器不重复下载。
- `./data/cache`：持久化缓存已生成的音频能量波形（容器内 `/data/cache`）。
- **目录 A 与目录 B 隔离**：录制目录默认以 `:ro` 只读方式挂载入容器，API 层通过规范化实路径白名单拦截 `..` 与越权软链接，确保任何操作都无法修改或覆盖原始录制文件。

## 5. 重启恢复与常用运维

查看服务状态与日志：

```bash
docker compose ps
docker compose logs -f api ai-worker ffmpeg-worker
```

容器重启后，`ai-worker` 与 `ffmpeg-worker` 会自动扫描中断的识别任务（沿用 `checkpoint_json` 断点续跑）以及用户已确认但中断的导出任务并重新排队恢复；管理员也可通过系统恢复接口手动触发恢复扫描。

备份数据库：

```bash
docker compose exec postgres pg_dump -U clipper bililive_clipper > backup_$(date +%Y%m%d).sql
```
