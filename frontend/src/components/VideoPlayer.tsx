import { FormEvent, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import mpegts from "mpegts.js";
import { formatDuration, parseTimestampInput } from "@/lib/format";

interface VideoPlayerProps {
  streamUrl: string;
  extension: string;
  title?: string;
  fallbackDurationSec?: number;
  onVideoElement?: (el: HTMLVideoElement | null) => void;
  onTimeUpdate?: (seconds: number) => void;
  onDurationChange?: (seconds: number) => void;
  onPlayStateChange?: (playing: boolean) => void;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export function VideoPlayer({
  streamUrl,
  extension,
  title,
  fallbackDurationSec = 0,
  onVideoElement,
  onTimeUpdate,
  onDurationChange,
  onPlayStateChange,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(fallbackDurationSec);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [jumpInput, setJumpInput] = useState("");
  const [playerError, setPlayerError] = useState<string | null>(null);

  const ext = extension.toLowerCase().replace(/^\./, "");
  const useMpegts = ext === "flv" || ext === "ts";

  useEffect(() => {
    setDuration(fallbackDurationSec);
  }, [fallbackDurationSec]);

  useEffect(() => {
    const el = videoRef.current;
    onVideoElement?.(el);
    return () => onVideoElement?.(null);
  }, [onVideoElement]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    setPlayerError(null);

    if (!useMpegts) {
      el.src = streamUrl;
      el.load();
      return () => {
        el.pause();
        el.removeAttribute("src");
        el.load();
      };
    }

    if (!mpegts.isSupported()) {
      setPlayerError("当前浏览器不支持 MSE，无法流式播放 FLV/TS 视频。");
      return;
    }

    const player = mpegts.createPlayer(
      {
        type: ext === "ts" ? "mpegts" : "flv",
        url: streamUrl,
        hasAudio: true,
        hasVideo: true,
      },
      {
        enableWorker: false,
        lazyLoadMaxDuration: 120,
        seekType: "range",
      }
    );

    player.on(mpegts.Events.ERROR, (errorType, errorDetail) => {
      setPlayerError(`流式播放异常：${String(errorType)} (${String(errorDetail)})`);
    });

    player.attachMediaElement(el);
    player.load();

    return () => {
      player.pause();
      player.unload();
      player.detachMediaElement();
      player.destroy();
    };
  }, [streamUrl, ext, useMpegts]);

  const effectiveDuration = Math.max(duration, fallbackDurationSec);

  const seekTo = (sec: number) => {
    const el = videoRef.current;
    if (!el) return;
    const clamped = Math.max(0, effectiveDuration > 0 ? Math.min(sec, effectiveDuration) : sec);
    el.currentTime = clamped;
    setCurrentTime(clamped);
    onTimeUpdate?.(clamped);
  };

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play();
    } else {
      el.pause();
    }
  };

  const handleRateChange = (rate: number) => {
    const el = videoRef.current;
    setPlaybackRate(rate);
    if (el) el.playbackRate = rate;
  };

  const handleJumpSubmit = (e: FormEvent) => {
    e.preventDefault();
    const target = parseTimestampInput(jumpInput);
    if (target !== null) {
      seekTo(target);
    }
  };

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div className="relative w-full aspect-video max-h-[44vh] bg-black flex items-center justify-center">
        <video
          ref={videoRef}
          title={title}
          playsInline
          preload="metadata"
          onClick={togglePlay}
          onPlay={() => {
            setPlaying(true);
            onPlayStateChange?.(true);
          }}
          onPause={() => {
            setPlaying(false);
            onPlayStateChange?.(false);
          }}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            setCurrentTime(t);
            onTimeUpdate?.(t);
          }}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) {
              setDuration(d);
              onDurationChange?.(d);
            }
          }}
          onDurationChange={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) {
              setDuration(d);
              onDurationChange?.(d);
            }
          }}
          className="w-full h-full cursor-pointer object-contain"
        />
      </div>

      {playerError && (
        <div className="bg-[var(--danger-surface)] border-t border-[var(--danger-border)] px-3 py-1.5 text-xs text-[var(--danger-fg)]">
          {playerError}
        </div>
      )}

      <div className="border-t border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 space-y-2">
        <input
          type="range"
          min={0}
          max={effectiveDuration > 0 ? effectiveDuration : 100}
          step={0.1}
          value={Math.min(currentTime, effectiveDuration > 0 ? effectiveDuration : 100)}
          onChange={(e) => seekTo(Number(e.target.value))}
          aria-label="播放进度"
          className="w-full h-1.5 accent-[var(--accent)] cursor-pointer"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={togglePlay}
              className="h-7 inline-flex items-center gap-1 rounded-md bg-[var(--primary-bg)] px-2.5 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] transition-colors"
            >
              {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {playing ? "暂停" : "播放"}
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime - 15)}
              className="h-7 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
            >
              -15s
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime - 5)}
              className="h-7 inline-flex items-center gap-0.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
            >
              <RotateCcw className="h-3 w-3" /> 5s
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime + 5)}
              className="h-7 inline-flex items-center gap-0.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
            >
              5s <RotateCw className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime + 15)}
              className="h-7 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
            >
              +15s
            </button>
            <span className="ml-1.5 text-[var(--text)] tabular-nums">
              {formatDuration(currentTime * 1000)}{" "}
              <span className="text-[var(--faint)]">/ {formatDuration(effectiveDuration * 1000)}</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <form onSubmit={handleJumpSubmit} className="flex items-center gap-1">
              <input
                type="text"
                value={jumpInput}
                onChange={(e) => setJumpInput(e.target.value)}
                placeholder="HH:MM:SS"
                aria-label="跳转时间戳"
                className="h-7 w-24 rounded-md border border-[var(--control)] bg-[var(--ground)] px-2 text-xs text-[var(--text)] placeholder-[var(--faint)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                className="h-7 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
              >
                跳转
              </button>
            </form>

            <select
              value={playbackRate}
              onChange={(e) => handleRateChange(Number(e.target.value))}
              aria-label="播放倍速"
              className="h-7 rounded-md border border-[var(--control)] bg-[var(--ground)] px-2 text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
            >
              {SPEED_OPTIONS.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}x
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}
