import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ZoomIn, ZoomOut } from "lucide-react";
import type { DetectionSegment, WaveformData } from "@/api/types";
import { formatDuration, SEGMENT_LABEL_META } from "@/lib/format";
import { useTimelineStore, type EditableSegment } from "@/store/timelineStore";

interface StudioTimelineProps {
  durationSec: number;
  currentTimeSec: number;
  waveform?: WaveformData;
  detections: DetectionSegment[];
  onSeek: (timeSec: number) => void;
  onGenerateWaveform: () => void;
  isGeneratingWaveform: boolean;
}

interface DragState {
  key: string;
  mode: "move" | "left" | "right";
  startX: number;
  origStartMs: number;
  origEndMs: number;
  snapshot: EditableSegment[];
}

export function StudioTimeline({
  durationSec,
  currentTimeSec,
  waveform,
  detections,
  onSeek,
  onGenerateWaveform,
  isGeneratingWaveform,
}: StudioTimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement>(null);

  const [containerWidth, setContainerWidth] = useState(900);
  const [dragState, setDragState] = useState<DragState | null>(null);

  const {
    items,
    selectedKeys,
    activeKey,
    zoom,
    setZoom,
    selectSegment,
    pushSnapshot,
    previewUpdate,
    addSegment,
  } = useTimelineStore();

  const durationMs = Math.max(1000, Math.round(durationSec * 1000));

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setContainerWidth(entry.contentRect.width);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const timelineWidth = Math.max(containerWidth, containerWidth * zoom);

  const msToPx = useCallback(
    (ms: number) => (ms / durationMs) * timelineWidth,
    [durationMs, timelineWidth]
  );

  const pxToMs = useCallback(
    (px: number) => Math.max(0, Math.min(durationMs, Math.round((px / timelineWidth) * durationMs))),
    [durationMs, timelineWidth]
  );

  // Render waveform canvas inside timeline
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas || !waveform || waveform.status !== "ready" || waveform.peaks.length === 0) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const w = timelineWidth;
    const h = 48;
    canvas.width = Math.min(16384, Math.floor(w * dpr));
    canvas.height = Math.floor(h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const scaleX = canvas.width / w;
    ctx.scale(scaleX, dpr);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0b0d12";
    ctx.fillRect(0, 0, w, h);

    const peaks = waveform.peaks;
    const barCount = Math.min(Math.floor(w / 2), peaks.length);
    const barW = Math.max(1, w / barCount);
    const midY = h / 2;

    ctx.fillStyle = "#3b4761";
    for (let i = 0; i < barCount; i++) {
      const s = Math.floor((i / barCount) * peaks.length);
      const e = Math.max(s + 1, Math.floor(((i + 1) / barCount) * peaks.length));
      let p = 0;
      for (let j = s; j < e; j++) {
        if (peaks[j] > p) p = peaks[j];
      }
      const barH = Math.max(2, p * (h - 6));
      ctx.fillRect(i * barW, midY - barH / 2, Math.max(1, barW - 0.5), barH);
    }
  }, [waveform, timelineWidth]);

  // Global mouse handlers for segment edge dragging
  useEffect(() => {
    if (!dragState) return;
    const handleMove = (e: MouseEvent) => {
      const dx = e.clientX - dragState.startX;
      const deltaMs = Math.round((dx / timelineWidth) * durationMs);
      if (dragState.mode === "move") {
        const span = dragState.origEndMs - dragState.origStartMs;
        let nextStart = Math.max(0, dragState.origStartMs + deltaMs);
        let nextEnd = nextStart + span;
        if (nextEnd > durationMs) {
          nextEnd = durationMs;
          nextStart = Math.max(0, nextEnd - span);
        }
        previewUpdate(dragState.key, { start_ms: nextStart, end_ms: nextEnd });
      } else if (dragState.mode === "left") {
        const nextStart = Math.max(0, Math.min(dragState.origEndMs - 500, dragState.origStartMs + deltaMs));
        previewUpdate(dragState.key, { start_ms: nextStart });
      } else {
        const nextEnd = Math.min(durationMs, Math.max(dragState.origStartMs + 500, dragState.origEndMs + deltaMs));
        previewUpdate(dragState.key, { end_ms: nextEnd });
      }
    };
    const handleUp = () => {
      pushSnapshot(dragState.snapshot);
      setDragState(null);
    };
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [dragState, timelineWidth, durationMs, previewUpdate, pushSnapshot]);

  const ticks = useMemo(() => {
    const pps = timelineWidth / Math.max(1, durationSec);
    let stepSec = 600;
    if (pps > 30) stepSec = 5;
    else if (pps > 15) stepSec = 10;
    else if (pps > 6) stepSec = 30;
    else if (pps > 2.5) stepSec = 60;
    else if (pps > 1) stepSec = 180;
    else if (pps > 0.4) stepSec = 300;
    const result: number[] = [];
    for (let s = 0; s <= durationSec; s += stepSec) {
      result.push(s);
    }
    return result;
  }, [timelineWidth, durationSec]);

  const playheadPx = msToPx(currentTimeSec * 1000);

  const centerPlayhead = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    scroller.scrollLeft = Math.max(0, playheadPx - scroller.clientWidth / 2);
  };

  return (
    <div className="rounded-lg border border-[#232838] bg-[#13161f] overflow-hidden select-none">
      <div className="px-3 py-2 border-b border-[#232838] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          <span className="font-medium text-slate-200">多轨时间轴</span>
          <span>● 琥珀: 唱歌</span>
          <span>● 青绿: 清唱</span>
          <span>● 灰蓝: 说话</span>
          <span>● 黄: 待复核</span>
          <span className="hidden sm:inline text-slate-500">· 双击切片轨空白新增 · 拖动边界微调</span>
        </div>
        <div className="flex items-center gap-2">
          {(!waveform || waveform.status !== "ready") && (
            <button
              type="button"
              onClick={onGenerateWaveform}
              disabled={isGeneratingWaveform}
              className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300"
            >
              {isGeneratingWaveform ? "提取波形..." : "生成波形"}
            </button>
          )}
          <button
            type="button"
            onClick={centerPlayhead}
            className="rounded border border-[#2a3145] px-2 py-0.5 text-[11px] text-slate-300 hover:bg-[#1e2436]"
          >
            定位播放头
          </button>
          <button
            type="button"
            onClick={() => setZoom(zoom / 1.5)}
            className="rounded border border-[#2a3145] p-1 text-slate-300 hover:bg-[#1e2436]"
            title="缩小时间轴"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="w-10 text-center font-mono text-[11px] text-slate-300 tabular-nums">
            {zoom.toFixed(1)}x
          </span>
          <button
            type="button"
            onClick={() => setZoom(zoom * 1.5)}
            className="rounded border border-[#2a3145] p-1 text-slate-300 hover:bg-[#1e2436]"
            title="放大时间轴"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="overflow-x-auto bg-[#0b0d12]">
        <div
          ref={trackRef}
          style={{ width: `${timelineWidth}px` }}
          className="relative"
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              setZoom(e.deltaY < 0 ? zoom * 1.25 : zoom / 1.25);
            }
          }}
        >
          {/* Ruler track */}
          <div
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onSeek(pxToMs(e.clientX - rect.left) / 1000);
            }}
            className="relative h-6 border-b border-[#232838] bg-[#10131b] cursor-pointer"
          >
            {ticks.map((sec) => (
              <div
                key={sec}
                style={{ left: `${msToPx(sec * 1000)}px` }}
                className="absolute top-0 bottom-0 border-l border-[#2a3145] pl-1 text-[10px] font-mono text-slate-400 tabular-nums"
              >
                {formatDuration(sec * 1000)}
              </div>
            ))}
          </div>

          {/* Waveform track */}
          <div
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onSeek(pxToMs(e.clientX - rect.left) / 1000);
            }}
            className="relative h-12 border-b border-[#1c2130] cursor-pointer"
          >
            {waveform?.status === "ready" ? (
              <canvas
                ref={waveCanvasRef}
                style={{ width: `${timelineWidth}px`, height: "48px" }}
                className="block"
              />
            ) : (
              <div className="h-full flex items-center px-3 text-[11px] text-slate-600">
                波形轨道（点击上方「生成波形」后显示声学包络）
              </div>
            )}
          </div>

          {/* Layer A: Immutable AI detections */}
          <div className="relative h-7 border-b border-[#1c2130] bg-[#0e1118]">
            {detections.map((det) => {
              const left = msToPx(det.start_ms);
              const w = Math.max(2, msToPx(det.end_ms) - left);
              const meta = SEGMENT_LABEL_META[det.label] ?? SEGMENT_LABEL_META.unknown;
              return (
                <button
                  key={det.id}
                  type="button"
                  title={`${meta.label} ${(det.confidence * 100).toFixed(0)}% (${formatDuration(det.start_ms)} - ${formatDuration(det.end_ms)})`}
                  onClick={() => onSeek(det.start_ms / 1000)}
                  style={{
                    left: `${left}px`,
                    width: `${w}px`,
                    backgroundColor: `${meta.color}40`,
                    borderColor: `${meta.color}99`,
                  }}
                  className="absolute top-1 bottom-1 rounded-sm border text-[9px] text-slate-200 truncate px-1 text-left hover:brightness-125"
                >
                  {w > 34 ? meta.label : ""}
                </button>
              );
            })}
          </div>

          {/* Layer B: User editable clip segments */}
          <div
            onDoubleClick={(e) => {
              if (e.target !== e.currentTarget) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const clickMs = pxToMs(e.clientX - rect.left);
              const defaultDur = Math.min(30_000, Math.max(8_000, Math.round(durationMs * 0.05)));
              addSegment(clickMs, Math.min(durationMs, clickMs + defaultDur));
            }}
            className="relative h-12 bg-[#0b0d12]"
          >
            {items.map((seg) => {
              const left = msToPx(seg.start_ms);
              const w = Math.max(8, msToPx(seg.end_ms) - left);
              const isSelected = selectedKeys.includes(seg.clientKey);
              const isActive = activeKey === seg.clientKey;
              const fp = seg.is_false_positive;

              return (
                <div
                  key={seg.clientKey}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    selectSegment(seg.clientKey, e.ctrlKey || e.metaKey || e.shiftKey);
                    setDragState({
                      key: seg.clientKey,
                      mode: "move",
                      startX: e.clientX,
                      origStartMs: seg.start_ms,
                      origEndMs: seg.end_ms,
                      snapshot: items,
                    });
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
                      onSeek(seg.start_ms / 1000);
                    }
                  }}
                  style={{ left: `${left}px`, width: `${w}px` }}
                  className={`absolute top-1.5 bottom-1.5 rounded border cursor-grab active:cursor-grabbing flex items-center px-2 text-[11px] transition-colors ${
                    fp
                      ? "bg-slate-800/40 border-slate-700/60 text-slate-500 line-through"
                      : isActive
                        ? "bg-amber-500/35 border-amber-400 text-white ring-1 ring-amber-400/60"
                        : isSelected
                          ? "bg-sky-500/30 border-sky-400 text-sky-100"
                          : seg.is_confirmed
                            ? "bg-emerald-500/25 border-emerald-500/70 text-emerald-100"
                            : "bg-amber-500/20 border-amber-500/50 text-amber-100"
                  }`}
                >
                  {/* Left resize handle */}
                  <div
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      selectSegment(seg.clientKey, false);
                      setDragState({
                        key: seg.clientKey,
                        mode: "left",
                        startX: e.clientX,
                        origStartMs: seg.start_ms,
                        origEndMs: seg.end_ms,
                        snapshot: items,
                      });
                    }}
                    className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/50 rounded-l"
                  />

                  <div className="flex items-center gap-1 truncate pointer-events-none">
                    {seg.is_confirmed && <Check className="h-3 w-3 text-emerald-300 shrink-0" />}
                    <span className="truncate font-medium">
                      {seg.sort_order}. {seg.title || "片段"}
                    </span>
                  </div>

                  {/* Right resize handle */}
                  <div
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      selectSegment(seg.clientKey, false);
                      setDragState({
                        key: seg.clientKey,
                        mode: "right",
                        startX: e.clientX,
                        origStartMs: seg.start_ms,
                        origEndMs: seg.end_ms,
                        snapshot: items,
                      });
                    }}
                    className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/50 rounded-r"
                  />
                </div>
              );
            })}
          </div>

          {/* Playhead vertical cursor */}
          <div
            style={{ left: `${playheadPx}px` }}
            className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-rose-400 z-20"
          >
            <div className="w-2.5 h-2.5 -ml-1 bg-rose-400 rotate-45 -mt-1" />
          </div>
        </div>
      </div>
    </div>
  );
}
