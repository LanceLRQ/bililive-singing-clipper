# bililive-singing-clipper

部署在 Ubuntu GPU 服务器上的私有 Web 直播歌曲识别与切片系统，用于从长时间直播录制视频中自动识别主播唱歌时间段、网页端预览微调切片区间并在人工确认后批量导出。

## 路径职责

| 路径 | 职责 |
|---|---|
| `backend/` | FastAPI 业务接口、SQLAlchemy 10 表模型与 Alembic 迁移、`PathGuard` 路径安全层、Celery 任务入口及 pytest 测试 |
| `frontend/` | React 19 + TypeScript + Vite + Tailwind CSS 4 深色工作台前端及 Nginx 静态与反代配置 |
| `docker-compose.yml` | Postgres、Redis、API、FFmpeg Worker、AI Worker 与 Web 网关容器编排 |
| `docker-compose.gpu.yml` | 在支持的宿主机上为 AI 容器启用 NVIDIA GPU 的 Compose 覆写配置 |

## 约定

- 软件名称统一为 `bililive-singing-clipper`。
- 识别与切片严格分离：AI 分析完成只保存识别结果和候选切片区间，绝不自动执行 FFmpeg 导出，必须经用户主动确认后才能创建导出任务。
- 同一录制文件的 AI 识别结果必须持久化缓存，再次打开直接恢复不重复推理；AI 原始识别结果、人工修正切片区间与最终导出任务三者独立持久化，仅在用户主动触发「重新识别」时重新运行模型并保留历史版本。
- 文件访问与命令安全：录制目录 A（默认只读）与切片目录 B 限制在管理员配置的允许根目录内，禁止路径穿越、软链接越权及覆盖原始录制文件；FFmpeg 参数必须安全构造，严禁直接拼接不可信命令字符串；视频流接口支持权限校验与 HTTP Range 且不暴露服务器绝对路径；不上传任何音视频到第三方服务。
- 运行与部署：基于 Ubuntu GPU 服务器通过 Docker Compose 部署，优先使用 NVIDIA GPU 推理并在不可用时自动回退 CPU；长视频与音频采用流式或分块处理，不得整文件读入内存。

## 测试

- 后端安全、浏览、项目与迁移测试：`cd backend && uv run pytest -v`
- 后端代码检查：`cd backend && uv run ruff check app tests`
- 前端类型检查与构建：`cd frontend && pnpm typecheck && pnpm build`

## 完成标准

以下检查全部通过，改动才算完成：
- `cd backend && uv run pytest -v && uv run ruff check app tests`
- `cd frontend && pnpm typecheck && pnpm build`
- `docker compose --env-file .env.example config -q && docker compose --env-file .env.example -f docker-compose.yml -f docker-compose.gpu.yml config -q`

## 文档

- 公开文档放在 `docs/`。
- 过程文档（research、discussion、specs、plans、audit、reference、ui）放在 `docs/_internal/<category>/`。该目录已被 git 忽略：其中的文件和内容不进入提交、拉取请求和公开文件。
- 索引是 `docs/_internal/README.md`。创建或查找过程文档之前先读它，新文件在其中登记。
- 工作流类 skill 产出的规格和计划放到 `docs/_internal/specs/` 和 `docs/_internal/plans/`，不论该 skill 默认写到哪里。
- 本机备注（当前阶段、硬约束、本机路径）在 `docs/_internal/LOCAL.md`。该文件存在时，开工前先读它。

## 语言

文档使用中文编写。回复跟随对方使用的语言，无法判断时默认使用中文。代码标识符、命令和路径保持原样。
