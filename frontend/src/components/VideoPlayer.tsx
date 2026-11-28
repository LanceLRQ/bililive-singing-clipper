import { FormEvent, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import mpegts from "mpegts.js";
import { formatDuration } from "@/lib/format";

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

export function parseTimestampInput(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    return Number(cleaned);
  }
  const parts = cleaned.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (nums.length === 2) {
    return nums[0] * 60 + nums[1];
  }
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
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
    <div className="rounded-lg border border-[#232838] bg-[#0e1118] overflow-hidden">
      <div className="relative w-full aspect-video bg-black">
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
        <div className="bg-rose-950/70 border-t border-rose-800/80 px-3 py-1.5 text-xs text-rose-200">
          {playerError}
        </div>
      )}

      <div className="border-t border-[#232838] bg-[#13161f] px-3 py-2.5 space-y-2">
        <input
          type="range"
          min={0}
          max={effectiveDuration > 0 ? effectiveDuration : 100}
          step={0.1}
          value={Math.min(currentTime, effectiveDuration > 0 ? effectiveDuration : 100)}
          onChange={(e) => seekTo(Number(e.target.value))}
          className="w-full h-1.5 accent-amber-500 cursor-pointer"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex items-center gap-1 rounded bg-amber-500 px-2.5 py-1 font-medium text-slate-950 hover:bg-amber-400"
            >
              {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {playing ? "暂停" : "播放"}
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime - 15)}
              className="rounded border border-[#2a3145] px-2 py-1 text-slate-300 hover:bg-[#1d2332]"
            >
              -15s
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime - 5)}
              className="inline-flex items-center gap-0.5 rounded border border-[#2a3145] px-2 py-1 text-slate-300 hover:bg-[#1d2332]"
            >
              <RotateCcw className="h-3 w-3" /> 5s
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime + 5)}
              className="inline-flex items-center gap-0.5 rounded border border-[#2a3145] px-2 py-1 text-slate-300 hover:bg-[#1d2332]"
            >
              5s <RotateCw className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime + 15)}
              className="rounded border border-[#2a3145] px-2 py-1 text-slate-300 hover:bg-[#1d2332]"
            >
              +15s
            </button>
            <span className="ml-2 font-mono text-slate-200 tabular-nums">
              {formatDuration(currentTime * 1000)} / {formatDuration(effectiveDuration * 1000)}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <form onSubmit={handleJumpSubmit} className="flex items-center gap-1">
              <input
                type="text"
                value={jumpInput}
                onChange={(e) => setJumpInput(e.target.value)}
                placeholder="HH:MM:SS"
                className="w-24 rounded border border-[#2a3145] bg-[#0b0d12] px-2 py-1 text-xs font-mono text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded border border-[#2a3145] px-2 py-1 text-slate-300 hover:bg-[#1d2332]"
              >
                跳转
              </button>
            </form>

            <select
              value={playbackRate}
              onChange={(e) => handleRateChange(Number(e.target.value))}
              className="rounded border border-[#2a3145] bg-[#0b0d12] px-2 py-1 text-slate-200"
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
