import { useEffect, useRef } from "react";
import { Activity } from "lucide-react";
import type { WaveformData } from "@/api/types";

interface WaveformPreviewProps {
  waveform?: WaveformData;
  durationSec: number;
  currentTimeSec: number;
  onSeek: (timeSec: number) => void;
  onGenerate: () => void;
  isGenerating: boolean;
}

export function WaveformPreview({
  waveform,
  durationSec,
  currentTimeSec,
  onSeek,
  onGenerate,
  isGenerating,
}: WaveformPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !waveform || waveform.status !== "ready" || waveform.peaks.length === 0) {
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return;

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#0b0d12";
    ctx.fillRect(0, 0, width, height);

    const peaks = waveform.peaks;
    const progressRatio = durationSec > 0 ? Math.min(1, Math.max(0, currentTimeSec / durationSec)) : 0;
    const progressX = progressRatio * width;

    const midY = height / 2;
    const barCount = Math.min(width, peaks.length);
    const barWidth = Math.max(1, width / barCount);

    for (let i = 0; i < barCount; i++) {
      const startIdx = Math.floor((i / barCount) * peaks.length);
      const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) / barCount) * peaks.length));
      let peak = 0;
      for (let j = startIdx; j < endIdx; j++) {
        if (peaks[j] > peak) peak = peaks[j];
      }
      const x = i * barWidth;
      const barH = Math.max(2, peak * (height - 10));
      ctx.fillStyle = x <= progressX ? "#f59e0b" : "#334155";
      ctx.fillRect(x, midY - barH / 2, Math.max(1, barWidth - 0.5), barH);
    }

    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(progressX - 1, 0, 2, height);
  }, [waveform, durationSec, currentTimeSec]);

  if (!waveform || waveform.status !== "ready") {
    return (
      <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3 flex items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 text-slate-400">
          <Activity className="h-4 w-4 text-amber-400" />
          <span>
            {waveform?.status === "queued"
              ? "后台正在生成音频波形..."
              : "尚未提取音频波形包络，生成后可可视化定位演唱段落。"}
          </span>
        </div>
        <button
          type="button"
          onClick={onGenerate}
          disabled={isGenerating}
          className="rounded bg-amber-500/20 border border-amber-500/40 px-3 py-1 text-amber-300 hover:bg-amber-500/30 disabled:opacity-50"
        >
          {isGenerating ? "提取中..." : "生成音频波形"}
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-[#232838] bg-[#13161f] p-2.5 space-y-1.5">
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>音频能量波形（窗口 {waveform.window_ms} ms，共 {waveform.sample_count} 点）</span>
        <span>点击波形跳转播放</span>
      </div>
      <canvas
        ref={canvasRef}
        onClick={(e) => {
          if (durationSec <= 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          onSeek(ratio * durationSec);
        }}
        className="w-full h-16 rounded cursor-pointer block"
      />
    </div>
  );
}
