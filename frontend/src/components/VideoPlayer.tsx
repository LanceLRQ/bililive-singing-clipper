import {
  FormEvent,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import mpegts from "mpegts.js";
import { formatDuration, parseTimestampInput } from "@/lib/format";

export interface VideoPlayerSeekOptions {
  preservePlaying?: boolean;
  fromUser?: boolean;
}

export interface VideoPlayerHandle {
  seekTo: (seconds: number, options?: VideoPlayerSeekOptions) => void;
  play: () => Promise<void>;
  pause: () => void;
  togglePlay: () => void;
  getElement: () => HTMLVideoElement | null;
}

interface VideoPlayerProps {
  streamUrl: string;
  extension: string;
  title?: string;
  fallbackDurationSec?: number;
  onVideoElement?: (el: HTMLVideoElement | null) => void;
  onTimeUpdate?: (seconds: number) => void;
  onDurationChange?: (seconds: number) => void;
  onPlayStateChange?: (playing: boolean) => void;
  onUserSeek?: (seconds: number) => void;
}

interface MpegtsMseControllerLike {
  _sourceBuffers?: Record<string, SourceBuffer | null | undefined>;
  _pendingSegments?: Record<string, unknown[]>;
  _pendingRemoveRanges?: Record<string, Array<{ start: number; end: number }>>;
  _lastInitSegments?: Record<string, unknown>;
  _mediaSource?: MediaSource | null;
  _doRemoveRanges?: () => void;
  _doAppendSegments?: () => void;
  _hasPendingRemoveRanges?: () => boolean;
  flush: () => void;
}

interface MpegtsLoadingControllerLike {
  _paused?: boolean;
  _media_element?: HTMLMediaElement | null;
  e?: { onMediaTimeUpdate?: EventListener } | null;
}

interface MpegtsPlayerInternal {
  _player_engine?: {
    _mse_controller?: MpegtsMseControllerLike | null;
    _loading_controller?: MpegtsLoadingControllerLike | null;
    _transmuxer?: unknown;
    _onRequestPauseTransmuxer?: () => void;
  } | null;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const BOUNDED_RANGE_CHUNK_BYTES = 1024 * 1024;
const CONTENT_RANGE_RE = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i;

type RuntimeMediaSegment = mpegts.MediaSegment & {
  redirectedURL?: string;
  cors?: boolean;
  withCredentials?: boolean;
  referrerPolicy?: string;
};

class BoundedRangeFetchLoader extends mpegts.BaseLoader {
  private readonly _seekHandler: mpegts.SeekHandler;
  private readonly _config: mpegts.Config;
  private _dataSource: RuntimeMediaSegment | null = null;
  private _range: mpegts.Range = { from: 0, to: -1 };
  private _requestAbort = false;
  private _abortController: AbortController | null = null;
  private _totalLength: number | null = null;
  private _contentLength: number | null = null;
  private _receivedLength = 0;

  constructor(seekHandler: mpegts.SeekHandler, config: mpegts.Config) {
    super("bounded-range-fetch-loader");
    this._needStash = false;
    this._seekHandler = seekHandler;
    this._config = config;
  }

  override open(dataSource: RuntimeMediaSegment, range: mpegts.Range): void {
    this._dataSource = dataSource;
    this._range = range;
    this._requestAbort = false;
    this._receivedLength = 0;
    this._totalLength = null;
    this._contentLength = null;
    this._status = mpegts.LoaderStatus.kConnecting;
    void this._fetchLoop();
  }

  override abort(): void {
    this._requestAbort = true;
    if (this._abortController) {
      try {
        this._abortController.abort();
      } catch {
        // 忽略终止竞态异常
      }
      this._abortController = null;
    }
    this._status = mpegts.LoaderStatus.kComplete;
  }

  override destroy(): void {
    if (this.isWorking()) {
      this.abort();
    }
    this._dataSource = null;
    super.destroy();
  }

  private async _streamFallback200(res: Response): Promise<void> {
    const lengthHeader = res.headers.get("Content-Length");
    if (lengthHeader !== null) {
      const len = Number.parseInt(lengthHeader, 10);
      if (Number.isFinite(len) && len > 0) {
        this._contentLength = len;
        this.onContentLengthKnown?.(len);
      }
    }

    if (!res.body) {
      const fullBuf = await res.arrayBuffer();
      const bytes = new Uint8Array(fullBuf);
      for (let offset = 0; offset < bytes.byteLength; offset += BOUNDED_RANGE_CHUNK_BYTES) {
        if (this._requestAbort) {
          this._status = mpegts.LoaderStatus.kComplete;
          return;
        }
        const endOffset = Math.min(offset + BOUNDED_RANGE_CHUNK_BYTES, bytes.byteLength);
        const slice = bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + endOffset);
        this._status = mpegts.LoaderStatus.kBuffering;
        const byteStart = this._range.from + this._receivedLength;
        this._receivedLength += slice.byteLength;
        this.onDataArrival?.(slice, byteStart, this._receivedLength);
        await Promise.resolve();
      }
      if (!this._requestAbort) {
        this._status = mpegts.LoaderStatus.kComplete;
        this.onComplete?.(this._range.from, this._range.from + this._receivedLength - 1);
      }
      return;
    }

    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (this._requestAbort) {
        void reader.cancel().catch(() => {});
        this._status = mpegts.LoaderStatus.kComplete;
        return;
      }
      if (done) {
        this._status = mpegts.LoaderStatus.kComplete;
        this.onComplete?.(this._range.from, this._range.from + this._receivedLength - 1);
        return;
      }
      if (!value || value.byteLength === 0) continue;
      for (let offset = 0; offset < value.byteLength; offset += BOUNDED_RANGE_CHUNK_BYTES) {
        if (this._requestAbort) {
          void reader.cancel().catch(() => {});
          this._status = mpegts.LoaderStatus.kComplete;
          return;
        }
        const endOffset = Math.min(offset + BOUNDED_RANGE_CHUNK_BYTES, value.byteLength);
        const slice = value.buffer.slice(value.byteOffset + offset, value.byteOffset + endOffset);
        this._status = mpegts.LoaderStatus.kBuffering;
        const byteStart = this._range.from + this._receivedLength;
        this._receivedLength += slice.byteLength;
        this.onDataArrival?.(slice, byteStart, this._receivedLength);
        await Promise.resolve();
      }
    }
  }

  private async _fetchLoop(): Promise<void> {
    let controller: AbortController | null = null;
    try {
      while (!this._requestAbort && this._dataSource) {
        const dataSource = this._dataSource;
        const from = this._range.from + this._receivedLength;
        const limitEnd =
          this._range.to !== -1
            ? this._range.to
            : this._totalLength !== null
              ? this._totalLength - 1
              : Number.POSITIVE_INFINITY;

        if (from > limitEnd) {
          this._status = mpegts.LoaderStatus.kComplete;
          this.onComplete?.(this._range.from, this._range.from + this._receivedLength - 1);
          return;
        }

        const to = Number.isFinite(limitEnd)
          ? Math.min(from + BOUNDED_RANGE_CHUNK_BYTES - 1, limitEnd)
          : from + BOUNDED_RANGE_CHUNK_BYTES - 1;

        let sourceURL = dataSource.url;
        if (this._config.reuseRedirectedURL && dataSource.redirectedURL !== undefined) {
          sourceURL = dataSource.redirectedURL;
        }

        const seekConfig = this._seekHandler.getConfig(sourceURL, { from, to });
        const headers = new Headers();
        if (seekConfig.headers instanceof Headers) {
          seekConfig.headers.forEach((value, key) => headers.append(key, value));
        } else if (seekConfig.headers && typeof seekConfig.headers === "object") {
          for (const [key, value] of Object.entries(
            seekConfig.headers as Record<string, string>
          )) {
            headers.append(key, value);
          }
        }
        if (this._config.headers && typeof this._config.headers === "object") {
          for (const [key, value] of Object.entries(this._config.headers)) {
            headers.append(key, value);
          }
        }

        controller = new AbortController();
        this._abortController = controller;

        const res = await fetch(seekConfig.url, {
          method: "GET",
          headers,
          mode: dataSource.cors === false ? "same-origin" : "cors",
          credentials: dataSource.withCredentials ? "include" : "same-origin",
          cache: "default",
          referrerPolicy:
            (dataSource.referrerPolicy as ReferrerPolicy | undefined) ??
            "no-referrer-when-downgrade",
          signal: controller.signal,
        });

        if (this._abortController === controller) {
          this._abortController = null;
        }

        if (this._requestAbort) {
          void res.body?.cancel().catch(() => {});
          this._status = mpegts.LoaderStatus.kComplete;
          return;
        }

        if (res.status === 416 && this._receivedLength > 0) {
          this._status = mpegts.LoaderStatus.kComplete;
          this.onComplete?.(this._range.from, this._range.from + this._receivedLength - 1);
          return;
        }

        if (!res.ok || res.status < 200 || res.status > 299) {
          this._status = mpegts.LoaderStatus.kError;
          this.onError?.(
            mpegts.LoaderErrors.HTTP_STATUS_CODE_INVALID as unknown as mpegts.LoaderErrors,
            {
              code: res.status,
              msg: res.statusText,
            }
          );
          return;
        }

        if (res.url && res.url !== seekConfig.url) {
          this.onURLRedirect?.(this._seekHandler.removeURLParameters(res.url));
        }

        if (res.status === 200) {
          await this._streamFallback200(res);
          return;
        }

        const contentRange = res.headers.get("Content-Range");
        const match = contentRange?.match(CONTENT_RANGE_RE);
        if (match && match[3] !== "*") {
          const parsedTotal = Number(match[3]);
          if (Number.isFinite(parsedTotal) && parsedTotal > 0) {
            this._totalLength = parsedTotal;
          }
        }

        if (this._contentLength === null) {
          if (this._range.to !== -1) {
            this._contentLength = this._range.to - this._range.from + 1;
          } else if (this._totalLength !== null) {
            this._contentLength = Math.max(0, this._totalLength - this._range.from);
          }
          if (this._contentLength !== null && this._contentLength > 0) {
            this.onContentLengthKnown?.(this._contentLength);
          }
        }

        const buf = await res.arrayBuffer();
        if (this._requestAbort) {
          this._status = mpegts.LoaderStatus.kComplete;
          return;
        }
        if (buf.byteLength === 0) {
          this._status = mpegts.LoaderStatus.kComplete;
          this.onComplete?.(this._range.from, this._range.from + this._receivedLength - 1);
          return;
        }

        this._status = mpegts.LoaderStatus.kBuffering;
        const byteStart = this._range.from + this._receivedLength;
        this._receivedLength += buf.byteLength;
        this.onDataArrival?.(buf, byteStart, this._receivedLength);

        // 让 deferred pause microtask 先执行并在需要时中止后续分片请求
        await Promise.resolve();
        if (this._requestAbort) {
          return;
        }

        if (
          buf.byteLength < to - from + 1 ||
          (this._totalLength !== null &&
            this._range.from + this._receivedLength >= this._totalLength)
        ) {
          this._status = mpegts.LoaderStatus.kComplete;
          this.onComplete?.(this._range.from, this._range.from + this._receivedLength - 1);
          return;
        }
      }
    } catch (err) {
      if (
        this._requestAbort ||
        controller?.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        this._status = mpegts.LoaderStatus.kComplete;
        return;
      }
      this._status = mpegts.LoaderStatus.kError;
      this.onError?.(
        mpegts.LoaderErrors.EXCEPTION as unknown as mpegts.LoaderErrors,
        {
          code: -1,
          msg: err instanceof Error ? err.message : String(err),
        }
      );
    }
  }
}

function patchMpegtsSafeFlush(player: mpegts.Player): void {
  const engine = (player as unknown as MpegtsPlayerInternal)._player_engine;
  const mse = engine?._mse_controller;
  if (!engine || !mse) return;

  const origPause = engine._onRequestPauseTransmuxer;
  if (typeof origPause === "function") {
    engine._onRequestPauseTransmuxer = function deferredPauseTransmuxer() {
      queueMicrotask(() => {
        if (engine._loading_controller?._paused && engine._transmuxer) {
          origPause.call(engine);
        }
      });
    };
  }

  mse.flush = function patchedFlush(this: MpegtsMseControllerLike) {
    const lc = engine._loading_controller;
    if (lc) {
      lc._paused = false;
      const timeUpdateListener = lc.e?.onMediaTimeUpdate;
      if (lc._media_element && timeUpdateListener) {
        lc._media_element.removeEventListener("timeupdate", timeUpdateListener);
      }
    }

    const sourceBuffers = this._sourceBuffers;
    const pendingSegments = this._pendingSegments;
    const pendingRemoveRanges = this._pendingRemoveRanges;
    const lastInitSegments = this._lastInitSegments;
    const ms = this._mediaSource;
    if (!sourceBuffers || !pendingSegments || !pendingRemoveRanges) return;

    const types = Object.keys(sourceBuffers);
    let anyIdleCanRemove = false;

    for (const type of types) {
      const sb = sourceBuffers[type];
      if (!sb) continue;

      const ps = pendingSegments[type];
      if (Array.isArray(ps)) {
        ps.splice(0, ps.length);
      }
      const prr = pendingRemoveRanges[type];
      if (Array.isArray(prr)) {
        prr.splice(0, prr.length);
      }

      if (!ms || ms.readyState === "closed") {
        continue;
      }

      // WebKit/WKWebView 在 sb.updating 为 true 时若立即 abort + remove 会死锁状态机：
      // 仅在 idle 时调用 abort，正在 updating 时交给 updateend 后顺延执行 remove
      if (!sb.updating && ms.readyState === "open") {
        try {
          sb.abort();
        } catch {
          // 忽略状态竞态异常
        }
      }

      if (sb.buffered.length > 0 && Array.isArray(prr)) {
        const start = sb.buffered.start(0);
        const bufferedEnd = sb.buffered.end(sb.buffered.length - 1);
        const finiteMediaDuration =
          Number.isFinite(ms.duration) && ms.duration > 0 ? ms.duration : 0;
        const end = Math.max(bufferedEnd + 60, finiteMediaDuration + 1);
        if (end > start) {
          prr.push({ start, end });
          if (!sb.updating) {
            anyIdleCanRemove = true;
          }
        }
      }
    }

    if (anyIdleCanRemove) {
      this._doRemoveRanges?.();
    }

    // macOS WKWebView UA 不含 Safari/ 导致 mpegts 跳过 initSegment 重注，统一补齐避免 remove 后解码器卡住
    if (ms && ms.readyState !== "closed") {
      let hasAppendedInit = false;
      for (const type of types) {
        const sb = sourceBuffers[type];
        const ps = pendingSegments[type];
        const lastInit = lastInitSegments?.[type];
        if (sb && lastInit && Array.isArray(ps)) {
          ps.push(lastInit);
          hasAppendedInit = true;
        }
      }
      if (hasAppendedInit && ms.readyState === "open" && !this._hasPendingRemoveRanges?.()) {
        this._doAppendSegments?.();
      }
    }
  };
}

export const VideoPlayer = forwardRef<VideoPlayerHandle, VideoPlayerProps>(function VideoPlayer(
  {
    streamUrl,
    extension,
    title,
    fallbackDurationSec = 0,
    onVideoElement,
    onTimeUpdate,
    onDurationChange,
    onPlayStateChange,
    onUserSeek,
  },
  ref
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<mpegts.Player | null>(null);
  const rangeInputRef = useRef<HTMLInputElement>(null);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [duration, setDuration] = useState(fallbackDurationSec);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [jumpInput, setJumpInput] = useState("");
  const [playerError, setPlayerError] = useState<string | null>(null);

  const durationRef = useRef(duration);
  durationRef.current = duration;
  const fallbackDurationRef = useRef(fallbackDurationSec);
  fallbackDurationRef.current = fallbackDurationSec;

  const shouldResumeAfterSeekRef = useRef(false);
  const userPausedRef = useRef(false);
  const isScrubbingRef = useRef(false);
  const scrubTimeRef = useRef<number | null>(null);
  const wasPlayingBeforeScrubRef = useRef(false);

  const onVideoElementRef = useRef(onVideoElement);
  onVideoElementRef.current = onVideoElement;
  const onTimeUpdateRef = useRef(onTimeUpdate);
  onTimeUpdateRef.current = onTimeUpdate;
  const onDurationChangeRef = useRef(onDurationChange);
  onDurationChangeRef.current = onDurationChange;
  const onPlayStateChangeRef = useRef(onPlayStateChange);
  onPlayStateChangeRef.current = onPlayStateChange;
  const onUserSeekRef = useRef(onUserSeek);
  onUserSeekRef.current = onUserSeek;

  const ext = extension.toLowerCase().replace(/^\./, "");
  const useMpegts = ext === "flv" || ext === "ts";

  useEffect(() => {
    if (fallbackDurationSec > 0) {
      setDuration((prev) => (prev > 0 ? prev : fallbackDurationSec));
    }
  }, [fallbackDurationSec]);

  useEffect(() => {
    const el = videoRef.current;
    onVideoElementRef.current?.(el);
    return () => onVideoElementRef.current?.(null);
  }, []);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    setPlayerError(null);
    setPlaying(false);
    setCurrentTime(0);
    setScrubTime(null);
    setDuration(fallbackDurationRef.current);
    shouldResumeAfterSeekRef.current = false;
    userPausedRef.current = false;
    isScrubbingRef.current = false;
    scrubTimeRef.current = null;

    if (!useMpegts) {
      playerRef.current = null;
      el.src = streamUrl;
      el.load();
      return () => {
        el.pause();
        el.removeAttribute("src");
        el.load();
      };
    }

    if (!mpegts.isSupported()) {
      playerRef.current = null;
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
        enableStashBuffer: false,
        lazyLoad: true,
        lazyLoadMaxDuration: 30,
        lazyLoadRecoverDuration: 15,
        autoCleanupSourceBuffer: true,
        autoCleanupMaxBackwardDuration: 60,
        autoCleanupMinBackwardDuration: 30,
        seekType: "range",
        customLoader: BoundedRangeFetchLoader,
      }
    );

    player.on(mpegts.Events.ERROR, (errorType, errorDetail) => {
      setPlayerError(`流式播放异常：${String(errorType)} (${String(errorDetail)})`);
    });

    player.attachMediaElement(el);
    patchMpegtsSafeFlush(player);
    player.load();
    playerRef.current = player;

    return () => {
      playerRef.current = null;
      player.pause();
      player.unload();
      player.detachMediaElement();
      player.destroy();
    };
  }, [streamUrl, ext, useMpegts]);

  const effectiveDuration = Math.max(duration, fallbackDurationSec);

  const resumePlaybackIfNeeded = useCallback((el: HTMLVideoElement) => {
    if (shouldResumeAfterSeekRef.current && !userPausedRef.current && el.paused && !el.ended) {
      void el.play().catch(() => {});
    }
  }, []);

  const alignTinyBufferOffset = useCallback((el: HTMLVideoElement) => {
    const { buffered, currentTime: t } = el;
    let nextStart: number | null = null;
    for (let i = 0; i < buffered.length; i += 1) {
      const start = buffered.start(i);
      const end = buffered.end(i);
      if (t >= start - 0.01 && t <= end) {
        return;
      }
      if (start > t && start - t < 1.5 && (nextStart === null || start < nextStart)) {
        nextStart = start;
      }
    }
    if (nextStart !== null) {
      el.currentTime = nextStart + 0.01;
    }
  }, []);

  const alignTinyBufferOffsetAndResume = useCallback(
    (el: HTMLVideoElement) => {
      alignTinyBufferOffset(el);
      resumePlaybackIfNeeded(el);
    },
    [alignTinyBufferOffset, resumePlaybackIfNeeded]
  );

  const seekTo = useCallback(
    (sec: number, options?: VideoPlayerSeekOptions) => {
      const el = videoRef.current;
      if (!el) return;
      const maxDur = Math.max(durationRef.current, fallbackDurationRef.current);
      const clamped = Math.max(0, maxDur > 0 ? Math.min(sec, maxDur) : sec);
      const keepPlaying = options?.preservePlaying ?? (!el.paused && !el.ended);

      if (keepPlaying) {
        userPausedRef.current = false;
        shouldResumeAfterSeekRef.current = true;
      }
      if (options?.fromUser !== false) {
        onUserSeekRef.current?.(clamped);
      }

      if (useMpegts && playerRef.current) {
        playerRef.current.currentTime = clamped;
      } else {
        el.currentTime = clamped;
      }

      setCurrentTime(clamped);
      onTimeUpdateRef.current?.(clamped);

      if (keepPlaying && el.paused) {
        void el.play().catch(() => {});
      }
    },
    [useMpegts]
  );

  const playVideo = useCallback(async () => {
    const el = videoRef.current;
    if (!el) return;
    userPausedRef.current = false;
    alignTinyBufferOffset(el);
    await el.play();
  }, [alignTinyBufferOffset]);

  const pauseVideo = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    userPausedRef.current = true;
    shouldResumeAfterSeekRef.current = false;
    el.pause();
  }, []);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      userPausedRef.current = false;
      alignTinyBufferOffset(el);
      void el.play().catch(() => {});
    } else {
      userPausedRef.current = true;
      shouldResumeAfterSeekRef.current = false;
      el.pause();
    }
  }, [alignTinyBufferOffset]);

  useImperativeHandle(
    ref,
    () => ({
      seekTo,
      play: playVideo,
      pause: pauseVideo,
      togglePlay,
      getElement: () => videoRef.current,
    }),
    [seekTo, playVideo, pauseVideo, togglePlay]
  );

  useEffect(() => {
    const handlePointerEnd = () => {
      if (!isScrubbingRef.current) return;
      const target = scrubTimeRef.current;
      const preservePlaying = wasPlayingBeforeScrubRef.current;
      isScrubbingRef.current = false;
      scrubTimeRef.current = null;
      wasPlayingBeforeScrubRef.current = false;
      setScrubTime(null);
      if (target !== null) {
        seekTo(target, { preservePlaying, fromUser: true });
      }
      rangeInputRef.current?.blur();
    };

    window.addEventListener("pointerup", handlePointerEnd);
    window.addEventListener("pointercancel", handlePointerEnd);
    return () => {
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
    };
  }, [seekTo]);

  const handleRateChange = (rate: number) => {
    const el = videoRef.current;
    setPlaybackRate(rate);
    if (el) el.playbackRate = rate;
  };

  const handleJumpSubmit = (e: FormEvent) => {
    e.preventDefault();
    const target = parseTimestampInput(jumpInput);
    if (target !== null) {
      seekTo(target, { fromUser: true });
    }
  };

  const displayTime = scrubTime ?? currentTime;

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
            onPlayStateChangeRef.current?.(true);
          }}
          onPlaying={() => {
            shouldResumeAfterSeekRef.current = false;
            setPlaying(true);
            onPlayStateChangeRef.current?.(true);
          }}
          onPause={() => {
            setPlaying(false);
            onPlayStateChangeRef.current?.(false);
          }}
          onSeeked={(e) => {
            const el = e.currentTarget;
            alignTinyBufferOffsetAndResume(el);
            const t = el.currentTime;
            setCurrentTime(t);
            onTimeUpdateRef.current?.(t);
          }}
          onCanPlay={(e) => {
            alignTinyBufferOffsetAndResume(e.currentTarget);
          }}
          onWaiting={(e) => {
            alignTinyBufferOffsetAndResume(e.currentTarget);
          }}
          onStalled={(e) => {
            alignTinyBufferOffsetAndResume(e.currentTarget);
          }}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime;
            if (!isScrubbingRef.current) {
              setCurrentTime(t);
            }
            onTimeUpdateRef.current?.(t);
          }}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) {
              setDuration(d);
              onDurationChangeRef.current?.(d);
            }
          }}
          onDurationChange={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) {
              setDuration(d);
              onDurationChangeRef.current?.(d);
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
          ref={rangeInputRef}
          type="range"
          min={0}
          max={effectiveDuration > 0 ? effectiveDuration : 100}
          step={0.1}
          value={Math.min(displayTime, effectiveDuration > 0 ? effectiveDuration : 100)}
          onPointerDown={() => {
            const el = videoRef.current;
            isScrubbingRef.current = true;
            scrubTimeRef.current = null;
            wasPlayingBeforeScrubRef.current = Boolean(el && !el.paused && !el.ended);
          }}
          onChange={(e) => {
            const nextVal = Number(e.target.value);
            if (isScrubbingRef.current) {
              scrubTimeRef.current = nextVal;
              setScrubTime(nextVal);
            } else {
              seekTo(nextVal, { fromUser: true });
            }
          }}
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
              onClick={() => seekTo(currentTime - 15, { fromUser: true })}
              className="h-7 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
            >
              -15s
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime - 5, { fromUser: true })}
              className="h-7 inline-flex items-center gap-0.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
            >
              <RotateCcw className="h-3 w-3" /> 5s
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime + 5, { fromUser: true })}
              className="h-7 inline-flex items-center gap-0.5 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
            >
              5s <RotateCw className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => seekTo(currentTime + 15, { fromUser: true })}
              className="h-7 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)]"
            >
              +15s
            </button>
            <span className="ml-1.5 text-[var(--text)] tabular-nums">
              {formatDuration(displayTime * 1000)}{" "}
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
});
