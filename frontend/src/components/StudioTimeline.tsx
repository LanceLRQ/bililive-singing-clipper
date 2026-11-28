import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Copy,
  Merge,
  Plus,
  Redo2,
  Save,
  Scissors,
  Sparkles,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { DetectionSegment, WaveformData } from "@/api/types";
import { getClipColor } from "@/lib/clipColors";
import { formatDuration, SEGMENT_LABEL_META } from "@/lib/format";
import { useThemeStore } from "@/store/themeStore";
import { useTimelineStore, type EditableSegment } from "@/store/timelineStore";

interface StudioTimelineProps {
  durationSec: number;
  currentTimeSec: number;
  waveform?: WaveformData;
  detections: DetectionSegment[];
  hasCompletedAnalysis: boolean;
  clippingDisabled?: boolean;
  clippingDisabledReason?: string;
  waveformDisabled?: boolean;
  autoClipMinSec?: number;
  autoClipMaxSec?: number;
  onSeek: (timeSec: number) => void;
  onGenerateWaveform: () => void;
  isGeneratingWaveform: boolean;
  onAutoGenerateClips: () => void;
  isAutoGenerating: boolean;
  onSave: () => void;
  isSaving: boolean;
}

interface ClipDragState {
  key: string;
  mode: "move" | "left" | "right";
  startX: number;
  origStartMs: number;
  origEndMs: number;
  snapshot: EditableSegment[];
  moved: boolean;
}

interface BoxCreateState {
  startX: number;
  anchorMs: number;
  currentMs: number;
  moved: boolean;
}

interface SafariGestureEvent extends Event {
  scale: number;
  clientX?: number;
}

const REFERENCE_LEGEND = [
  { key: "singing", label: "唱歌", color: SEGMENT_LABEL_META.singing.color },
  { key: "singing_acapella", label: "清唱", color: SEGMENT_LABEL_META.singing_acapella.color },
  { key: "instrumental", label: "伴奏", color: SEGMENT_LABEL_META.instrumental.color },
  { key: "speech", label: "说话", color: SEGMENT_LABEL_META.speech.color },
];

export function StudioTimeline({
  durationSec,
  currentTimeSec,
  waveform,
  detections,
  hasCompletedAnalysis,
  clippingDisabled = false,
  clippingDisabledReason,
  waveformDisabled = false,
  autoClipMinSec = 120,
  autoClipMaxSec = 300,
  onSeek,
  onGenerateWaveform,
  isGeneratingWaveform,
  onAutoGenerateClips,
  isAutoGenerating,
  onSave,
  isSaving,
}: StudioTimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const clipTrackRef = useRef<HTMLDivElement>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement>(null);

  const [containerWidth, setContainerWidth] = useState(900);
  const [dragState, setDragState] = useState<ClipDragState | null>(null);
  const [boxCreate, setBoxCreate] = useState<BoxCreateState | null>(null);
  const [isDraggingPlayhead, setIsDraggingPlayhead] = useState(false);

  const dragRef = useRef<ClipDragState | null>(null);
  const boxRef = useRef<BoxCreateState | null>(null);
  const itemsRef = useRef<EditableSegment[]>([]);
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;
  const containerWidthRef = useRef(containerWidth);
  containerWidthRef.current = containerWidth;
  const pendingScrollLeftRef = useRef<number | null>(null);
  const isTouchPinchingRef = useRef(false);
  const isSafariGestureRef = useRef(false);

  const {
    items,
    past,
    future,
    selectedKeys,
    activeKey,
    dirty,
    zoom,
    setZoom,
    selectSegment,
    pushSnapshot,
    previewUpdate,
    commitUpdate,
    addSegment,
    duplicateSegment,
    deleteSegment,
    mergeSelected,
    splitAt,
    undo,
    redo,
  } = useTimelineStore();

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  itemsRef.current = items;
  const resolvedTheme = useThemeStore((s) => s.resolved);
  const isDraggingClip = dragState !== null;
  const isBoxCreating = boxCreate !== null;

  const canEdit = durationSec > 0;
  const canClipEdit = canEdit && !clippingDisabled;
  const durationMs = Math.max(1000, Math.round(durationSec * 1000));
  const currentMs = Math.max(0, Math.min(durationMs, Math.round(currentTimeSec * 1000)));
  const activeSegment = items.find((i) => i.clientKey === activeKey) ?? null;
  const activeIndex = activeSegment
    ? items.findIndex((i) => i.clientKey === activeSegment.clientKey)
    : -1;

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

  const applyAnchoredZoom = useCallback(
    (nextZoomRaw: number, anchorOffsetX: number) => {
      const scroller = scrollRef.current;
      const cw = containerWidthRef.current;
      const currentZoom = zoomRef.current;
      const nextZoom = Math.max(1, Math.min(60, nextZoomRaw));
      if (Math.abs(nextZoom - currentZoom) < 0.0001) return;

      if (scroller && cw > 0) {
        const oldWidth = Math.max(cw, cw * currentZoom);
        const newWidth = Math.max(cw, cw * nextZoom);
        const safeAnchorX = Math.max(0, Math.min(scroller.clientWidth, anchorOffsetX));
        const currentScrollLeft = pendingScrollLeftRef.current ?? scroller.scrollLeft;
        const ratio = (currentScrollLeft + safeAnchorX) / oldWidth;
        pendingScrollLeftRef.current = Math.max(0, ratio * newWidth - safeAnchorX);
      }

      zoomRef.current = nextZoom;
      setZoom(nextZoom);
    },
    [setZoom]
  );

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller && pendingScrollLeftRef.current !== null) {
      scroller.scrollLeft = pendingScrollLeftRef.current;
      pendingScrollLeftRef.current = null;
    }
  }, [timelineWidth]);

  // Native non-passive zoom listeners inside timeline only:
  // intercepts Ctrl/Meta+wheel (trackpad pinch), Safari gestures, and two-finger touch pinch.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;

    let touchStartDist = 0;
    let touchBaseZoom = 1;
    let gestureBaseZoom = 1;

    const getTouchDistAndMid = (t1: Touch, t2: Touch) => ({
      dist: Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY),
      midClientX: (t1.clientX + t2.clientX) / 2,
    });

    const handleWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      if (isSafariGestureRef.current) return;

      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= 100;
      const clamped = Math.max(-45, Math.min(45, dy));
      const factor = Math.exp(-clamped * 0.008);
      const anchorX = e.clientX - scroller.getBoundingClientRect().left;
      applyAnchoredZoom(zoomRef.current * factor, anchorX);
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const { dist } = getTouchDistAndMid(e.touches[0], e.touches[1]);
        if (dist >= 10) {
          isTouchPinchingRef.current = true;
          touchStartDist = dist;
          touchBaseZoom = zoomRef.current;
        }
      } else if (e.touches.length > 2) {
        isTouchPinchingRef.current = false;
        touchStartDist = 0;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (e.touches.length === 2 && touchStartDist >= 10) {
        isTouchPinchingRef.current = true;
        const { dist, midClientX } = getTouchDistAndMid(e.touches[0], e.touches[1]);
        const anchorX = midClientX - scroller.getBoundingClientRect().left;
        applyAnchoredZoom(touchBaseZoom * (dist / touchStartDist), anchorX);
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        isTouchPinchingRef.current = false;
        touchStartDist = 0;
      }
    };

    const handleGestureStart = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (isTouchPinchingRef.current) return;
      isSafariGestureRef.current = true;
      gestureBaseZoom = zoomRef.current;
    };

    const handleGestureChange = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (isTouchPinchingRef.current) return;
      const ge = e as SafariGestureEvent;
      if (typeof ge.scale !== "number" || !Number.isFinite(ge.scale) || ge.scale <= 0) return;
      const rect = scroller.getBoundingClientRect();
      const anchorX = typeof ge.clientX === "number" ? ge.clientX - rect.left : rect.width / 2;
      applyAnchoredZoom(gestureBaseZoom * ge.scale, anchorX);
    };

    const handleGestureEnd = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      isSafariGestureRef.current = false;
    };

    scroller.addEventListener("wheel", handleWheel, { passive: false });
    scroller.addEventListener("touchstart", handleTouchStart, { passive: false });
    scroller.addEventListener("touchmove", handleTouchMove, { passive: false });
    scroller.addEventListener("touchend", handleTouchEnd, { passive: true });
    scroller.addEventListener("touchcancel", handleTouchEnd, { passive: true });
    scroller.addEventListener("gesturestart", handleGestureStart, { passive: false });
    scroller.addEventListener("gesturechange", handleGestureChange, { passive: false });
    scroller.addEventListener("gestureend", handleGestureEnd, { passive: false });

    return () => {
      scroller.removeEventListener("wheel", handleWheel);
      scroller.removeEventListener("touchstart", handleTouchStart);
      scroller.removeEventListener("touchmove", handleTouchMove);
      scroller.removeEventListener("touchend", handleTouchEnd);
      scroller.removeEventListener("touchcancel", handleTouchEnd);
      scroller.removeEventListener("gesturestart", handleGestureStart);
      scroller.removeEventListener("gesturechange", handleGestureChange);
      scroller.removeEventListener("gestureend", handleGestureEnd);
    };
  }, [applyAnchoredZoom]);

  const msToPx = useCallback(
    (ms: number) => (ms / durationMs) * timelineWidth,
    [durationMs, timelineWidth]
  );

  const pxToMs = useCallback(
    (px: number) => Math.max(0, Math.min(durationMs, Math.round((px / timelineWidth) * durationMs))),
    [durationMs, timelineWidth]
  );

  // Waveform envelope rendering
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas || !waveform || waveform.status !== "ready" || waveform.peaks.length === 0) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const w = timelineWidth;
    const h = 40;
    canvas.width = Math.min(16384, Math.floor(w * dpr));
    canvas.height = Math.floor(h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const scaleX = canvas.width / w;
    ctx.scale(scaleX, dpr);
    ctx.clearRect(0, 0, w, h);
    const rootStyle = getComputedStyle(document.documentElement);
    const groundColor = rootStyle.getPropertyValue("--ground").trim() || "#09090b";
    const waveBarColor = rootStyle.getPropertyValue("--wave-bar").trim() || "#3e3e48";
    ctx.fillStyle = groundColor;
    ctx.fillRect(0, 0, w, h);

    const peaks = waveform.peaks;
    const barCount = Math.min(Math.floor(w / 2), peaks.length);
    const barW = Math.max(1, w / barCount);
    const midY = h / 2;

    ctx.fillStyle = waveBarColor;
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
  }, [waveform, timelineWidth, resolvedTheme]);

  // Clip block drag (move / resize left & right)
  useEffect(() => {
    if (!isDraggingClip) return;

    const handleMove = (e: MouseEvent) => {
      const currentDrag = dragRef.current;
      if (!currentDrag) return;
      const dx = e.clientX - currentDrag.startX;
      if (!currentDrag.moved && Math.abs(dx) <= 3) {
        return;
      }

      if (!currentDrag.moved) {
        currentDrag.moved = true;
        setDragState({ ...currentDrag });
      }

      const deltaMs = Math.round((dx / timelineWidth) * durationMs);
      if (currentDrag.mode === "move") {
        const span = currentDrag.origEndMs - currentDrag.origStartMs;
        let nextStart = Math.max(0, currentDrag.origStartMs + deltaMs);
        let nextEnd = nextStart + span;
        if (nextEnd > durationMs) {
          nextEnd = durationMs;
          nextStart = Math.max(0, nextEnd - span);
        }
        previewUpdate(currentDrag.key, { start_ms: nextStart, end_ms: nextEnd });
      } else if (currentDrag.mode === "left") {
        const nextStart = Math.max(
          0,
          Math.min(currentDrag.origEndMs - 1000, currentDrag.origStartMs + deltaMs)
        );
        previewUpdate(currentDrag.key, { start_ms: nextStart });
      } else {
        const nextEnd = Math.min(
          durationMs,
          Math.max(currentDrag.origStartMs + 1000, currentDrag.origEndMs + deltaMs)
        );
        previewUpdate(currentDrag.key, { end_ms: nextEnd });
      }
    };

    const handleUp = () => {
      const finished = dragRef.current;
      if (finished?.moved) {
        pushSnapshot(finished.snapshot);
      } else if (finished) {
        const clicked = itemsRef.current.find((i) => i.clientKey === finished.key);
        if (clicked) {
          onSeekRef.current(clicked.start_ms / 1000);
        }
      }
      dragRef.current = null;
      setDragState(null);
    };

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [isDraggingClip, timelineWidth, durationMs, previewUpdate, pushSnapshot]);

  // Empty-track drag box selection to create new clip region
  useEffect(() => {
    if (!isBoxCreating) return;

    const handleMove = (e: MouseEvent) => {
      const box = boxRef.current;
      const trackEl = clipTrackRef.current;
      if (!box || !trackEl) return;
      const rect = trackEl.getBoundingClientRect();
      const nextMs = pxToMs(e.clientX - rect.left);
      const moved = box.moved || Math.abs(e.clientX - box.startX) > 6;
      const updated = { ...box, currentMs: nextMs, moved };
      boxRef.current = updated;
      setBoxCreate(updated);
    };

    const handleUp = () => {
      const box = boxRef.current;
      boxRef.current = null;
      setBoxCreate(null);
      if (!box) return;
      if (box.moved && Math.abs(box.currentMs - box.anchorMs) >= 1000) {
        const startMs = Math.min(box.anchorMs, box.currentMs);
        const endMs = Math.max(box.anchorMs, box.currentMs);
        addSegment(startMs, endMs);
      } else {
        onSeekRef.current(box.anchorMs / 1000);
      }
    };

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [isBoxCreating, pxToMs, addSegment]);

  // Playhead scrubbing drag
  useEffect(() => {
    if (!isDraggingPlayhead) return;

    const handleMove = (e: MouseEvent) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect) return;
      onSeek(pxToMs(e.clientX - rect.left) / 1000);
    };

    const handleUp = () => setIsDraggingPlayhead(false);

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [isDraggingPlayhead, pxToMs, onSeek]);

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

  const handleQuickAdd = () => {
    if (!canClipEdit) return;
    const defaultDur = Math.min(60_000, Math.max(10_000, Math.round((durationMs / zoom) * 0.12)));
    const end = Math.min(durationMs, currentMs + defaultDur);
    const start = end <= currentMs + 1000 ? Math.max(0, end - defaultDur) : currentMs;
    if (end > start) {
      addSegment(start, end);
    }
  };

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden select-none">
      {/* Top header: Title + AI reference legend + Waveform/Zoom controls */}
      <div className="px-3 py-2 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--faint)]">
          <span className="text-[13px] font-medium text-[var(--text)] whitespace-nowrap">多轨时间轴</span>
          {REFERENCE_LEGEND.map((item) => (
            <span key={item.key} className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: item.color }}
              />
              {item.label}
            </span>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(!waveform || waveform.status !== "ready") && (
            <button
              type="button"
              onClick={onGenerateWaveform}
              disabled={isGeneratingWaveform || !canEdit || waveformDisabled}
              title={waveformDisabled ? "建档并启动 AI 识别后可提取波形" : undefined}
              className="h-7 whitespace-nowrap shrink-0 rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2.5 text-xs text-[var(--warn-fg)] hover:bg-[var(--warn-bg-hover)] disabled:opacity-40"
            >
              {isGeneratingWaveform ? "提取波形..." : "生成波形"}
            </button>
          )}
          <button
            type="button"
            onClick={centerPlayhead}
            className="h-7 whitespace-nowrap shrink-0 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2.5 text-xs text-[var(--text)] hover:bg-[var(--active)]"
          >
            定位播放头
          </button>
          <button
            type="button"
            onClick={() => setZoom(zoom / 1.5)}
            disabled={zoom <= 1}
            className="h-7 w-7 shrink-0 inline-flex items-center justify-center rounded-md border border-[var(--control)] bg-[var(--raised)] text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-35"
            title="缩小时间轴"
            aria-label="缩小时间轴"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <input
            type="range"
            min={1}
            max={60}
            step={0.5}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="w-16 sm:w-20 h-1 accent-[var(--accent)] cursor-pointer"
            title="时间轴缩放"
            aria-label="时间轴缩放"
          />
          <button
            type="button"
            onClick={() => setZoom(zoom * 1.5)}
            disabled={zoom >= 60}
            className="h-7 w-7 shrink-0 inline-flex items-center justify-center rounded-md border border-[var(--control)] bg-[var(--raised)] text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-35"
            title="放大时间轴"
            aria-label="放大时间轴"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <span className="w-10 text-right text-xs text-[var(--muted)] tabular-nums shrink-0">
            {zoom.toFixed(1)}x
          </span>
        </div>
      </div>

      {/* Synchronized scrollable multi-track canvas */}
      <div
        ref={scrollRef}
        style={{ touchAction: "pan-x pan-y" }}
        className="overflow-x-auto bg-[var(--ground)]"
      >
        <div
          ref={trackRef}
          style={{ width: `${timelineWidth}px` }}
          className="relative"
        >
          {/* Track 1: Ruler */}
          <div
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onSeek(pxToMs(e.clientX - rect.left) / 1000);
            }}
            className="relative h-6 border-b border-[var(--border)] bg-[var(--surface)] cursor-pointer"
          >
            {ticks.map((sec) => (
              <div
                key={sec}
                style={{ left: `${msToPx(sec * 1000)}px` }}
                className="absolute top-0 bottom-0 border-l border-[var(--control)] pl-1.5 text-[11px] leading-6 text-[var(--faint)] tabular-nums"
              >
                {formatDuration(sec * 1000)}
              </div>
            ))}
          </div>

          {/* Track 2: Waveform (read-only) */}
          <div
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onSeek(pxToMs(e.clientX - rect.left) / 1000);
            }}
            className="relative h-10 border-b border-[var(--rule)] cursor-pointer"
          >
            {waveform?.status === "ready" ? (
              <canvas
                ref={waveCanvasRef}
                style={{ width: `${timelineWidth}px`, height: "40px" }}
                className="block"
              />
            ) : (
              <div className="h-full flex items-center px-3 text-xs text-[var(--faint)]">
                波形轨道（点击上方「生成波形」后显示声学包络）
              </div>
            )}
          </div>

          {/* Track 3: Immutable AI Detection Reference Track (dedicated top label lane + non-occluded bars below) */}
          <div
            onClick={(e) => {
              if (e.target !== e.currentTarget) return;
              const rect = e.currentTarget.getBoundingClientRect();
              onSeek(pxToMs(e.clientX - rect.left) / 1000);
            }}
            className="relative h-12 border-b border-[var(--rule)] bg-[var(--track-ref-bg)] cursor-pointer"
          >
            <div className="sticky left-2 top-1 z-10 inline-flex items-center px-1 text-[11px] leading-none text-[var(--faint)] pointer-events-none">
              AI 参考（只读）
            </div>
            {detections.map((det) => {
              const left = msToPx(det.start_ms);
              const w = Math.max(2, msToPx(det.end_ms) - left);
              const meta = SEGMENT_LABEL_META[det.label] ?? SEGMENT_LABEL_META.unknown;
              const isSinging = det.label === "singing" || det.label === "singing_acapella";
              const isInstrumental = det.label === "instrumental";

              const style = isSinging
                ? {
                    left: `${left}px`,
                    width: `${w}px`,
                    backgroundColor: resolvedTheme === "light" ? `${meta.color}42` : `${meta.color}88`,
                    borderColor: `${meta.color}cc`,
                  }
                : isInstrumental
                  ? {
                      left: `${left}px`,
                      width: `${w}px`,
                      backgroundColor: resolvedTheme === "light" ? `${meta.color}26` : `${meta.color}38`,
                      borderColor: `${meta.color}66`,
                    }
                  : {
                      left: `${left}px`,
                      width: `${w}px`,
                      backgroundColor: "rgba(118, 118, 128, 0.16)",
                      borderColor: "rgba(118, 118, 128, 0.25)",
                    };

              return (
                <button
                  key={det.id}
                  type="button"
                  title={`AI 参考 · ${meta.label} (${formatDuration(det.start_ms)} - ${formatDuration(det.end_ms)})`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSeek(det.start_ms / 1000);
                  }}
                  style={style}
                  className={`absolute top-5 bottom-1 rounded-sm border text-[11px] truncate px-1 text-left ${
                    isSinging
                      ? "text-[var(--text)] font-medium hover:brightness-95 dark:hover:brightness-110 z-[1]"
                      : "text-[var(--faint)] hover:brightness-95"
                  }`}
                >
                  {isSinging && w > 36 ? meta.label : ""}
                </button>
              );
            })}
          </div>

          {/* Track 4: Dedicated Interactive Manual Clip Track (dedicated top label lane + clean clip lane below) */}
          <div
            ref={clipTrackRef}
            title={
              clippingDisabled
                ? clippingDisabledReason || "请先完成 AI 识别后启用切片功能"
                : "在空白处双击或拖拽框选新增剪辑区间，拖动区间主体平移或边界微调"
            }
            onMouseDown={(e) => {
              if (e.button !== 0 || e.target !== e.currentTarget) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const anchorMs = pxToMs(e.clientX - rect.left);
              if (!canClipEdit) {
                if (canEdit) {
                  onSeek(anchorMs / 1000);
                }
                return;
              }
              const nextBox: BoxCreateState = {
                startX: e.clientX,
                anchorMs,
                currentMs: anchorMs,
                moved: false,
              };
              boxRef.current = nextBox;
              setBoxCreate(nextBox);
            }}
            onDoubleClick={(e) => {
              if (!canClipEdit || e.target !== e.currentTarget) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const clickMs = pxToMs(e.clientX - rect.left);
              const defaultDur = Math.min(
                60_000,
                Math.max(10_000, Math.round((durationMs / zoom) * 0.12))
              );
              const end = Math.min(durationMs, clickMs + defaultDur);
              const start = end <= clickMs + 1000 ? Math.max(0, end - defaultDur) : clickMs;
              if (end > start) {
                addSegment(start, end);
              }
            }}
            className={`relative h-[68px] border-t border-[var(--border)] bg-[var(--track-clip-bg)] ${
              clippingDisabled ? "cursor-pointer opacity-60" : "cursor-crosshair"
            }`}
          >
            <div className="sticky left-2 top-1 z-10 inline-flex items-center px-1 text-[11px] leading-none text-[var(--info-fg)] pointer-events-none">
              剪辑轨道
            </div>
            {clippingDisabled && items.length === 0 && (
              <div className="pointer-events-none absolute inset-0 top-4 flex items-center justify-center text-xs text-[var(--faint)]">
                完成 AI 识别后启用切片编辑
              </div>
            )}

            {/* Drag box-selection preview */}
            {boxCreate?.moved && (
              <div
                style={{
                  left: `${msToPx(Math.min(boxCreate.anchorMs, boxCreate.currentMs))}px`,
                  width: `${Math.max(
                    4,
                    msToPx(Math.max(boxCreate.anchorMs, boxCreate.currentMs)) -
                      msToPx(Math.min(boxCreate.anchorMs, boxCreate.currentMs))
                  )}px`,
                }}
                className="pointer-events-none absolute top-5 bottom-1.5 rounded border-2 border-dashed border-[var(--info-fg)] bg-[var(--info-bg)]/70 z-20 flex items-center justify-center"
              >
                <span className="rounded bg-[var(--ground)] px-1.5 py-0.5 text-[11px] text-[var(--info-fg)] tabular-nums whitespace-nowrap border border-[var(--info-border)]">
                  {formatDuration(Math.min(boxCreate.anchorMs, boxCreate.currentMs))} –{" "}
                  {formatDuration(Math.max(boxCreate.anchorMs, boxCreate.currentMs))}
                </span>
              </div>
            )}

            {/* Clip blocks */}
            {items.map((seg, idx) => {
              const left = msToPx(seg.start_ms);
              const w = Math.max(12, msToPx(seg.end_ms) - left);
              const color = getClipColor(idx);
              const isSelected = selectedKeys.includes(seg.clientKey);
              const isActive = activeKey === seg.clientKey;
              const isDraggingThis = dragState?.moved && dragState.key === seg.clientKey;

              return (
                <div
                  key={seg.clientKey}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    if (!canClipEdit || e.button !== 0) return;
                    const multi = e.ctrlKey || e.metaKey || e.shiftKey;
                    selectSegment(seg.clientKey, multi);
                    if (multi) return;
                    const nextDrag: ClipDragState = {
                      key: seg.clientKey,
                      mode: "move",
                      startX: e.clientX,
                      origStartMs: seg.start_ms,
                      origEndMs: seg.end_ms,
                      snapshot: items,
                      moved: false,
                    };
                    dragRef.current = nextDrag;
                    setDragState(nextDrag);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  style={{
                    left: `${left}px`,
                    width: `${w}px`,
                    backgroundColor: resolvedTheme === "light" ? `${color}38` : `${color}b8`,
                    borderColor: isActive ? "var(--text)" : color,
                  }}
                  className={`group absolute top-5 bottom-1.5 rounded border flex items-center px-2 text-xs transition-opacity ${
                    canClipEdit ? "cursor-grab active:cursor-grabbing" : "cursor-not-allowed opacity-70"
                  } ${
                    isActive
                      ? "ring-1 ring-[var(--text)] z-10"
                      : isSelected
                        ? "ring-1 ring-[var(--info-fg)] z-[5]"
                        : "hover:brightness-95"
                  }`}
                >
                  {/* Left resize handle */}
                  <div
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      if (!canClipEdit || e.button !== 0) return;
                      selectSegment(seg.clientKey, false);
                      const nextDrag: ClipDragState = {
                        key: seg.clientKey,
                        mode: "left",
                        startX: e.clientX,
                        origStartMs: seg.start_ms,
                        origEndMs: seg.end_ms,
                        snapshot: items,
                        moved: false,
                      };
                      dragRef.current = nextDrag;
                      setDragState(nextDrag);
                    }}
                    className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-[var(--text)]/20 rounded-l flex items-center justify-center"
                    title="拖动微调起点"
                  >
                    <span className="h-4 w-0.5 rounded bg-[var(--text)]/60 opacity-0 group-hover:opacity-100" />
                  </div>

                  {/* Block label */}
                  <div
                    className={`flex items-center gap-1 truncate pointer-events-none ${
                      resolvedTheme === "light" ? "text-[var(--text)]" : "text-white"
                    }`}
                  >
                    <span className="truncate font-medium">
                      {seg.sort_order}. {seg.title || "片段"}
                    </span>
                  </div>

                  {/* Live tooltip while dragging */}
                  {isDraggingThis && (
                    <div className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 z-30 rounded bg-[var(--ground)] border border-[var(--control)] px-2 py-0.5 text-[11px] text-[var(--text)] tabular-nums whitespace-nowrap">
                      {formatDuration(seg.start_ms)} - {formatDuration(seg.end_ms)} (
                      {formatDuration(seg.end_ms - seg.start_ms)})
                    </div>
                  )}

                  {/* Right resize handle */}
                  <div
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      if (!canClipEdit || e.button !== 0) return;
                      selectSegment(seg.clientKey, false);
                      const nextDrag: ClipDragState = {
                        key: seg.clientKey,
                        mode: "right",
                        startX: e.clientX,
                        origStartMs: seg.start_ms,
                        origEndMs: seg.end_ms,
                        snapshot: items,
                        moved: false,
                      };
                      dragRef.current = nextDrag;
                      setDragState(nextDrag);
                    }}
                    className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-[var(--text)]/20 rounded-r flex items-center justify-center"
                    title="拖动微调终点"
                  >
                    <span className="h-4 w-0.5 rounded bg-[var(--text)]/60 opacity-0 group-hover:opacity-100" />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Scrubbable red playhead cursor */}
          <div
            style={{ left: `${playheadPx}px` }}
            className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[var(--negative)] z-20"
          >
            <button
              type="button"
              aria-label="拖动播放头"
              onMouseDown={(e) => {
                e.stopPropagation();
                setIsDraggingPlayhead(true);
              }}
              className="pointer-events-auto absolute -top-0.5 left-1/2 -translate-x-1/2 w-3 h-3 cursor-ew-resize bg-transparent"
              title="拖动定位播放头"
            >
              <span
                className="block mx-auto w-0 h-0"
                style={{
                  borderLeft: "5px solid transparent",
                  borderRight: "5px solid transparent",
                  borderTop: "7px solid var(--negative)",
                }}
              />
            </button>
          </div>
        </div>
      </div>

      {/* Dedicated Clip Track Action Footer */}
      <div className="px-3 py-2 border-t border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[var(--faint)] shrink-0">当前选区:</span>
          {!clippingDisabled && activeSegment ? (
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="inline-block h-2.5 w-2.5 rounded-sm shrink-0"
                style={{ backgroundColor: getClipColor(Math.max(0, activeIndex)) }}
              />
              <span className="font-medium text-[var(--text)] truncate max-w-44">
                {activeSegment.sort_order}. {activeSegment.title}
              </span>
              <span className="text-[var(--muted)] tabular-nums shrink-0">
                <button
                  type="button"
                  onClick={() => onSeek(activeSegment.start_ms / 1000)}
                  className="hover:text-[var(--text)] hover:underline"
                >
                  {formatDuration(activeSegment.start_ms)}
                </button>
                {" – "}
                <button
                  type="button"
                  onClick={() => onSeek(activeSegment.end_ms / 1000)}
                  className="hover:text-[var(--text)] hover:underline"
                >
                  {formatDuration(activeSegment.end_ms)}
                </button>
                <span className="ml-1 text-[var(--faint)]">
                  ({formatDuration(activeSegment.end_ms - activeSegment.start_ms)})
                </span>
              </span>
            </div>
          ) : (
            <span className="text-[var(--faint)] truncate">
              {clippingDisabled
                ? clippingDisabledReason || "请先完成 AI 识别后启用切片功能"
                : "在剪辑轨道双击或拖拽空白处创建剪辑区间"}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!canClipEdit || !activeSegment || currentMs >= activeSegment.end_ms - 1000}
            onClick={() => activeSegment && commitUpdate(activeSegment.clientKey, { start_ms: currentMs })}
            className="h-7 whitespace-nowrap rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40"
            title="将播放头位置设为起点 (I)"
          >
            设为起点 (I)
          </button>
          <button
            type="button"
            disabled={!canClipEdit || !activeSegment || currentMs <= activeSegment.start_ms + 1000}
            onClick={() => activeSegment && commitUpdate(activeSegment.clientKey, { end_ms: currentMs })}
            className="h-7 whitespace-nowrap rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40"
            title="将播放头位置设为终点 (O)"
          >
            设为终点 (O)
          </button>
          <button
            type="button"
            disabled={!canClipEdit}
            onClick={handleQuickAdd}
            className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" /> 新增
          </button>
          <button
            type="button"
            disabled={!canClipEdit || !activeSegment}
            onClick={() => activeSegment && duplicateSegment(activeSegment.clientKey)}
            className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40"
          >
            <Copy className="h-3.5 w-3.5" /> 复制
          </button>
          <button
            type="button"
            disabled={!canClipEdit || !activeSegment}
            onClick={() => activeSegment && splitAt(activeSegment.clientKey, currentMs)}
            className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40"
            title="在播放头位置拆分当前区间 (S)"
          >
            <Scissors className="h-3.5 w-3.5" /> 拆分 (S)
          </button>
          <button
            type="button"
            disabled={!canClipEdit || selectedKeys.length < 2}
            onClick={() => mergeSelected()}
            className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40"
            title="按 Ctrl/Cmd 多选多个区间后合并 (M)"
          >
            <Merge className="h-3.5 w-3.5" /> 合并 ({selectedKeys.length})
          </button>
          <button
            type="button"
            disabled={!canClipEdit || !activeSegment}
            onClick={() => activeSegment && deleteSegment(activeSegment.clientKey)}
            className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2 text-[var(--danger-fg)] hover:bg-[var(--danger-bg-hover)] disabled:opacity-40"
            title="删除当前区间 (Delete)"
          >
            <Trash2 className="h-3.5 w-3.5" /> 删除
          </button>

          <div className="mx-0.5 h-4 w-px bg-[var(--border)]" />

          <button
            type="button"
            disabled={clippingDisabled || !hasCompletedAnalysis || isAutoGenerating}
            onClick={onAutoGenerateClips}
            className="h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2.5 text-[var(--warn-fg)] hover:bg-[var(--warn-bg-hover)] disabled:opacity-40"
            title={`根据 AI 识别出的密集唱歌区（${autoClipMinSec}–${autoClipMaxSec} 秒）自动创建剪辑区间`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {isAutoGenerating
              ? "生成中..."
              : `AI 自动生成 (${autoClipMinSec}-${autoClipMaxSec}s)`}
          </button>

          <button
            type="button"
            disabled={!canClipEdit || past.length === 0}
            onClick={undo}
            title="撤销 (Ctrl/Cmd+Z)"
            aria-label="撤销"
            className="h-7 w-7 shrink-0 inline-flex items-center justify-center rounded-md border border-[var(--control)] bg-[var(--raised)] text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!canClipEdit || future.length === 0}
            onClick={redo}
            title="重做 (Ctrl/Cmd+Shift+Z)"
            aria-label="重做"
            className="h-7 w-7 shrink-0 inline-flex items-center justify-center rounded-md border border-[var(--control)] bg-[var(--raised)] text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-35"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={!canClipEdit || !dirty || isSaving}
            onClick={onSave}
            className={`h-7 whitespace-nowrap inline-flex items-center gap-1 rounded-md px-2.5 font-medium transition-colors ${
              dirty && canClipEdit
                ? "bg-[var(--primary-bg)] text-[var(--primary-ink)] hover:bg-[var(--primary-hover)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--faint)]"
            } disabled:opacity-50`}
          >
            <Save className="h-3.5 w-3.5" />
            {isSaving ? "保存中..." : dirty ? "保存剪辑*" : "已保存"}
          </button>
        </div>
      </div>
    </div>
  );
}
