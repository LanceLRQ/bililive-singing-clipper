# bililive-singing-clipper

部署在 Ubuntu GPU 服务器上的私有 Web 直播歌曲识别与切片系统，用于从长时间直播录制视频中自动识别主播唱歌时间段、网页端预览与时间轴微调切片区间，并在人工确认后批量导出。

## 核心工作流与原则

1. **目录隔离浏览**：管理员设置录制目录 A（默认只读）与切片输出目录 B，通过浏览器直接浏览服务端录制文件。
2. **AI 自动识别（不自动切片）**：后台分块流式解码音频，利用 `duclvQ/smad` 与可选 AudioSet AST 辅助模型区分「唱歌 / 清唱 / 带 BGM 说话 / 纯伴奏 / 待复核」，GPU 不可用时自动回退 CPU。
3. **三层持久化缓存**：同一录制文件再次打开直接恢复结果不重复推理；AI 原始识别、人工修正区间与导出任务三层独立存储，重新识别保留历史版本并支持对比。
4. **可视化复核与时间轴编辑**：支持 `.flv`（`mpegts.js`）与 `.mp4` / `.mkv` / `.ts` / `.webm` 等 HTTP Range 拖动播放、缩放时间轴拖拽微调、增删合并拆分、Undo/Redo、快捷键与前后余量试听。
5. **人工确认后批量导出**：只有用户确认片段、目录 B 目标路径与编码参数后，才调用 FFmpeg 执行切片导出。

## 技术架构

- **前端**：React 19 + TypeScript + Vite + Tailwind CSS 4 + Zustand + TanStack Query + `mpegts.js`
- **后端与队列**：FastAPI + SQLAlchemy 2 + Alembic + Celery + Redis 7 + PostgreSQL 16
- **AI 与媒体**：PyTorch + Transformers（`duclvQ/smad` + `MIT/ast-finetuned-audioset-10-10-0.4593`）+ FFmpeg / FFprobe

## 快速开始

请查阅 [部署指南](docs/deployment.md) 完成环境变量配置与 Docker Compose 启动。

## 状态

已完成核心功能六阶段开发并通过自动化测试与构建验证。

## 许可

MIT License。详见 [LICENSE](LICENSE)。
