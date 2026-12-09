"use client";

import { canPlayWithSound, useSoundUnlock } from "@/lib/sound-policy";
import Image from "next/image";
import { Check, ChevronLeft, ChevronRight, ExternalLink, Maximize2, Minimize2, Pause, Play, Share2, Volume2, VolumeX, X } from "lucide-react";
import { youtubeVideoIdFromUrl } from "@/lib/youtube";
import { vimeoEmbedSrc, vimeoFromUrl, vimeoThumbnailFromUrl } from "@/lib/vimeo";
import { mediaSrcFromBlob } from "@/lib/blob-media";
import { customHighlightPoster } from "@/lib/highlight-frames";
import { scrollVelocity } from "@/lib/scroll-velocity";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

type PlayerCommand = "mute" | "unMute" | "pauseVideo" | "playVideo" | "seekTo";

const YT_ORIGIN = "https://www.youtube.com";
const VIMEO_ORIGIN = "https://player.vimeo.com";

/** iOS / touch browsers rarely support element fullscreen — use cinema overlay instead. */
function prefersCinemaFullscreen(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(pointer: coarse)").matches ||
    window.matchMedia("(max-width: 1023px)").matches
  );
}

type FullscreenCapableElement = HTMLDivElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

async function requestElementFullscreen(el: HTMLElement) {
  const target = el as FullscreenCapableElement;
  const req =
    target.requestFullscreen?.bind(target) ??
    target.webkitRequestFullscreen?.bind(target);
  if (!req) throw new Error("Fullscreen API unavailable");
  await req();
}

function exitElementFullscreen() {
  const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> | void };
  if (document.fullscreenElement) {
    return document.exitFullscreen().catch(() => {});
  }
  if (doc.webkitExitFullscreen) {
    return Promise.resolve(doc.webkitExitFullscreen()).catch(() => {});
  }
  return Promise.resolve();
}

function isCardFullscreen(el: HTMLElement | null): boolean {
  if (!el) return false;
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return document.fullscreenElement === el || doc.webkitFullscreenElement === el;
}

function embedSrc(videoId: string, muted: boolean, startSeconds?: number): string {
  const params = new URLSearchParams({
    autoplay: "1",
    mute: muted ? "1" : "0",
    playsinline: "1",
    rel: "0",
    modestbranding: "1",
    controls: "0",
    enablejsapi: "1",
  });
  if (videoId) {
    params.set("loop", "1");
    params.set("playlist", videoId);
  }
  if (startSeconds != null && startSeconds > 0) {
    params.set("start", String(Math.floor(startSeconds)));
  }
  if (typeof window !== "undefined") {
    params.set("origin", window.location.origin);
  }
  return `https://www.youtube.com/embed/${videoId}?${params.toString()}`;
}

function postToPlayer(
  iframe: HTMLIFrameElement | null,
  command: PlayerCommand,
  args: (number | boolean)[] = [],
) {
  iframe?.contentWindow?.postMessage(
    JSON.stringify({ event: "command", func: command, args }),
    YT_ORIGIN,
  );
}

function listenToPlayer(iframe: HTMLIFrameElement | null) {
  iframe?.contentWindow?.postMessage(JSON.stringify({ event: "listening" }), YT_ORIGIN);
}

function postToVimeo(iframe: HTMLIFrameElement | null, method: string, value?: unknown) {
  const payload = value === undefined ? { method } : { method, value };
  iframe?.contentWindow?.postMessage(JSON.stringify(payload), VIMEO_ORIGIN);
}

function listenToVimeo(iframe: HTMLIFrameElement | null) {
  postToVimeo(iframe, "addEventListener", "play");
  postToVimeo(iframe, "addEventListener", "pause");
  postToVimeo(iframe, "addEventListener", "ended");
  postToVimeo(iframe, "addEventListener", "timeupdate");
}

/** Kick playback after the embed is ready — onLoad alone is often too early on mobile. */
function kickPlayback(iframe: HTMLIFrameElement | null, muted: boolean, provider: "youtube" | "vimeo") {
  if (!iframe) return;
  if (provider === "vimeo") {
    listenToVimeo(iframe);
    postToVimeo(iframe, "play");
    postToVimeo(iframe, "setMuted", muted);
    postToVimeo(iframe, "setVolume", muted ? 0 : 1);
    return;
  }
  listenToPlayer(iframe);
  postToPlayer(iframe, "playVideo");
  postToPlayer(iframe, muted ? "mute" : "unMute");
}

export type HighlightEditItem = {
  title: string;
  views: string;
  caption?: string;
  thumbnail: string;
  thumbUnoptimized?: boolean;
  href?: string;
  badge?: string;
  fileUrl?: string;
  posterUrl?: string;
};

type HighlightedEditsGalleryProps = {
  items: HighlightEditItem[];
  isDark: boolean;
  sectionTitleClass?: string;
};

function posterFor(item: HighlightEditItem): string {
  const custom = customHighlightPoster(item.posterUrl);
  if (custom) return custom;
  if (item.thumbnail && !item.thumbnail.startsWith("data:image/")) {
    return mediaSrcFromBlob(item.thumbnail) || item.thumbnail;
  }
  const yt = youtubeVideoIdFromUrl(item.href ?? "");
  if (yt) return `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`;
  return vimeoThumbnailFromUrl(item.href ?? "");
}

type CardProps = {
  item: HighlightEditItem;
  index: number;
  isActive: boolean;
  isDark: boolean;
  muted: boolean;
  playbackPaused: boolean;
  /** When set, skip open if the marquee just finished a drag. */
  dragGuardRef?: React.MutableRefObject<boolean>;
  /** Mobile rail: cinema fullscreen + always-visible control buttons. */
  touchUi?: boolean;
  /** Desktop marquee: wider portrait cards */
  desktopMarquee?: boolean;
  onPointerEnterCard?: () => void;
  onPointerLeaveCard?: () => void;
  onExpandedChange?: (expanded: boolean) => void;
  onOpen: () => void;
  onClose: () => void;
  onPause: () => void;
  onResume: () => void;
  onToggleMute: () => void;
  /** Browser refused sound for this play; parent shows the video as muted. */
  onAutoMuted?: () => void;
};

function HighlightCard({
  item,
  index: _index,
  isActive,
  isDark,
  muted,
  playbackPaused,
  dragGuardRef,
  touchUi = false,
  desktopMarquee = false,
  onPointerEnterCard,
  onPointerLeaveCard,
  onExpandedChange,
  onOpen,
  onClose,
  onPause,
  onResume,
  onToggleMute,
  onAutoMuted,
}: CardProps) {
  const poster = posterFor(item);
  const [posterSrc, setPosterSrc] = useState(poster);
  const fileUrl = mediaSrcFromBlob(item.fileUrl?.trim() ?? "");
  const useHosted = Boolean(fileUrl);
  const youtubeId = useHosted ? "" : youtubeVideoIdFromUrl(item.href ?? "");
  const vimeoRef = useHosted ? null : vimeoFromUrl(item.href ?? "");
  const provider: "youtube" | "vimeo" | null = youtubeId ? "youtube" : vimeoRef ? "vimeo" : null;
  const playable = useHosted || Boolean(provider);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const ignoreEndRef = useRef(false);
  const wasPausedRef = useRef(false);
  const playbackKickTimersRef = useRef<number[]>([]);
  const mutedRef = useRef(muted);
  const playbackPausedRef = useRef(playbackPaused);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const hideControlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iframeMounted = isActive && Boolean(provider);
  const videoMounted = isActive && useHosted;
  const playing = isActive && !playbackPaused;
  const [progress, setProgress] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cinemaMode, setCinemaMode] = useState(false);
  const expanded = isFullscreen || cinemaMode;
  // Always start muted in the embed URL — browsers allow that for autoplay.
  // Sound is restored immediately via postMessage when the parent has muted=false.
  /* Links for our own Share / Watch buttons (YouTube's built-in ones can't be clicked here). */
  const watchUrl = youtubeId
    ? `https://www.youtube.com/watch?v=${youtubeId}`
    : vimeoRef
      ? `https://vimeo.com/${vimeoRef.id}${vimeoRef.hash ? `/${vimeoRef.hash}` : ""}`
      : "";
  const shareUrl = watchUrl || (typeof window !== "undefined" ? `${window.location.origin}/#highlighted-edits` : "");
  const [linkCopied, setLinkCopied] = useState(false);
  const copiedTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);
  const handleShare = async () => {
    const title = item.title || "Video by Rishabh Diwaker";
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title, url: shareUrl });
        return;
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      window.prompt("Copy this link", shareUrl);
      return;
    }
    setLinkCopied(true);
    window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setLinkCopied(false), 1800);
  };

  const sessionEmbedSrc = useMemo(() => {
    if (!iframeMounted) return null;
    if (youtubeId) return embedSrc(youtubeId, true);
    if (vimeoRef) return vimeoEmbedSrc(vimeoRef, true);
    return null;
  }, [iframeMounted, youtubeId, vimeoRef]);

  useEffect(() => {
    setPosterSrc(poster);
  }, [poster]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    playbackPausedRef.current = playbackPaused;
  }, [playbackPaused]);

  const clearPlaybackKickTimers = useCallback(() => {
    playbackKickTimersRef.current.forEach((id) => window.clearTimeout(id));
    playbackKickTimersRef.current = [];
  }, []);

  const schedulePlaybackKick = useCallback(
    (iframe: HTMLIFrameElement | null, delayMs = 0) => {
      const id = window.setTimeout(() => {
        if (!playbackPausedRef.current) {
          kickPlayback(iframe, mutedRef.current, provider ?? "youtube");
        }
      }, delayMs);
      playbackKickTimersRef.current.push(id);
    },
    [provider],
  );

  const clearHideTimer = useCallback(() => {
    if (hideControlsTimerRef.current) {
      clearTimeout(hideControlsTimerRef.current);
      hideControlsTimerRef.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(() => {
    clearHideTimer();
    if (touchUi || !playing || playbackPaused) return;
    hideControlsTimerRef.current = setTimeout(() => setControlsVisible(false), 2000);
  }, [playing, playbackPaused, clearHideTimer, touchUi]);

  useEffect(() => {
    const sync = () => setIsFullscreen(isCardFullscreen(cardRef.current));
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("webkitfullscreenchange", sync);
    };
  }, []);

  useEffect(() => {
    onExpandedChange?.(expanded);
  }, [expanded, onExpandedChange]);

  /** Reparent to body so fixed cinema overlay escapes overflow-x rail clipping on mobile. */
  useEffect(() => {
    if (!cinemaMode) return;
    const el = cardRef.current;
    if (!el?.parentElement) return;

    const parent = el.parentElement;
    const placeholder = document.createComment("highlight-cinema-anchor");
    parent.insertBefore(placeholder, el);
    document.body.appendChild(el);

    return () => {
      if (placeholder.parentNode) {
        placeholder.parentNode.insertBefore(el, placeholder);
        placeholder.remove();
      }
    };
  }, [cinemaMode]);

  useEffect(() => {
    if (!isActive) {
      wasPausedRef.current = false;
      setCinemaMode(false);
      if (isCardFullscreen(cardRef.current)) {
        exitElementFullscreen();
      }
    }
  }, [isActive]);

  useEffect(() => {
    if (!expanded) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [expanded]);

  useEffect(() => {
    if (!cinemaMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCinemaMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cinemaMode]);

  useEffect(() => {
    clearHideTimer();
    if (!playing || playbackPaused) {
      setControlsVisible(true);
      return;
    }
    setControlsVisible(true);
    scheduleHideControls();
    return clearHideTimer;
  }, [playing, playbackPaused, scheduleHideControls, clearHideTimer]);

  const revealControls = () => {
    setControlsVisible(true);
    scheduleHideControls();
  };

  const bumpControlsTimer = () => {
    if (playing && !playbackPaused) scheduleHideControls();
  };

  const handlePointerMove = () => {
    if (!playing || playbackPaused) return;
    setControlsVisible(true);
    scheduleHideControls();
  };

  const handlePointerLeave = () => {
    if (playing && !playbackPaused) {
      clearHideTimer();
      setControlsVisible(false);
    }
  };

  const showControls = playbackPaused || !playing || controlsVisible || touchUi || cinemaMode;
  const controlsOpacityClass = showControls ? "opacity-100" : "opacity-0";
  const controlHitClass = showControls ? "pointer-events-auto" : "pointer-events-none";
  const topBarPinned = touchUi || cinemaMode;
  const topBarClass = topBarPinned
    ? "opacity-100 pointer-events-auto"
    : `${controlsOpacityClass} ${controlHitClass}`;
  const centerShowsPlay = playbackPaused;

  const handleTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    if (!touch) return;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = Math.abs(touch.clientX - start.x);
    const dy = Math.abs(touch.clientY - start.y);
    if (dx < 12 && dy < 12) revealControls();
  };

  useEffect(() => {
    if (!iframeMounted) {
      if (!videoMounted) setProgress(0);
      clearPlaybackKickTimers();
      return;
    }

    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      let data: {
        event?: string;
        method?: string;
        info?: number | { currentTime?: number; duration?: number };
        data?: { seconds?: number; duration?: number; percent?: number };
      };
      try {
        data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }

      if (provider === "vimeo") {
        const eventName = data.event || data.method;
        if (eventName === "ready" && !playbackPausedRef.current) {
          kickPlayback(iframeRef.current, mutedRef.current, "vimeo");
        }
        if (eventName === "ended" && !ignoreEndRef.current) {
          if (playbackPausedRef.current || wasPausedRef.current) return;
          postToVimeo(iframeRef.current, "setCurrentTime", 0);
          postToVimeo(iframeRef.current, "play");
          setProgress(0);
        }
        if (eventName === "timeupdate" && data.data && typeof data.data === "object") {
          const percent = data.data.percent;
          if (typeof percent === "number") {
            setProgress(Math.min(100, percent * 100));
          } else {
            const { seconds = 0, duration = 0 } = data.data;
            if (duration > 0) setProgress(Math.min(100, (seconds / duration) * 100));
          }
        }
        return;
      }

      if (data.event === "onReady" && !playbackPausedRef.current) {
        kickPlayback(iframeRef.current, mutedRef.current, "youtube");
      }
      if (
        data.event === "onStateChange" &&
        data.info === 2 &&
        !playbackPausedRef.current &&
        !wasPausedRef.current
      ) {
        postToPlayer(iframeRef.current, "playVideo");
      }
      if (data.event === "onStateChange" && data.info === 0 && !ignoreEndRef.current) {
        if (playbackPausedRef.current || wasPausedRef.current) return;
        postToPlayer(iframeRef.current, "seekTo", [0, true]);
        postToPlayer(iframeRef.current, "playVideo");
        setProgress(0);
      }
      if (data.event === "infoDelivery" && data.info && typeof data.info === "object") {
        const { currentTime = 0, duration = 0 } = data.info;
        if (duration > 0) setProgress(Math.min(100, (currentTime / duration) * 100));
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearPlaybackKickTimers();
    };
  }, [iframeMounted, onClose, clearPlaybackKickTimers, provider]);

  useEffect(() => {
    const video = videoRef.current;
    if (!videoMounted || !video) return;

    const syncProgress = () => {
      if (video.duration > 0) {
        setProgress(Math.min(100, (video.currentTime / video.duration) * 100));
      }
    };

    const onEnded = () => {
      if (ignoreEndRef.current || playbackPausedRef.current || wasPausedRef.current) return;
      video.currentTime = 0;
      void video.play().catch(() => {});
      setProgress(0);
    };

    video.addEventListener("timeupdate", syncProgress);
    video.addEventListener("ended", onEnded);
    return () => {
      video.removeEventListener("timeupdate", syncProgress);
      video.removeEventListener("ended", onEnded);
    };
  }, [videoMounted]);

  useEffect(() => {
    const video = videoRef.current;
    if (!videoMounted || !video) return;

    if (playbackPaused) {
      video.pause();
      wasPausedRef.current = true;
      return;
    }

    wasPausedRef.current = false;
    void video.play().catch(() => {});
  }, [videoMounted, playbackPaused]);

  useEffect(() => {
    const video = videoRef.current;
    if (!videoMounted || !video) return;
    video.muted = muted;
    if (!muted && !wasPausedRef.current) {
      void video.play().catch(() => {
        /* No click/tap on the page yet: keep playing, muted, until the first one. */
        video.muted = true;
        onAutoMuted?.();
        void video.play().catch(() => {});
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [muted, videoMounted]);

  useEffect(() => {
    if (!iframeMounted) return;
    if (playbackPaused) {
      if (provider === "vimeo") postToVimeo(iframeRef.current, "pause");
      else postToPlayer(iframeRef.current, "pauseVideo");
      wasPausedRef.current = true;
      return;
    }
    wasPausedRef.current = false;
    kickPlayback(iframeRef.current, muted, provider ?? "youtube");
    schedulePlaybackKick(iframeRef.current, 200);
    schedulePlaybackKick(iframeRef.current, 600);
    schedulePlaybackKick(iframeRef.current, 1200);
  }, [iframeMounted, playbackPaused, muted, schedulePlaybackKick, provider]);

  useEffect(() => {
    if (!iframeMounted) return;
    if (provider === "vimeo") {
      postToVimeo(iframeRef.current, "setMuted", muted);
      postToVimeo(iframeRef.current, "setVolume", muted ? 0 : 1);
      return;
    }
    postToPlayer(iframeRef.current, muted ? "mute" : "unMute");
  }, [muted, iframeMounted, provider]);

  useEffect(() => {
    if (!iframeMounted || playbackPaused) return;
    if (!wasPausedRef.current) return;
    if (provider === "vimeo") postToVimeo(iframeRef.current, "play");
    else postToPlayer(iframeRef.current, "playVideo");
    wasPausedRef.current = false;
  }, [playbackPaused, iframeMounted, provider]);

  const handleCenterPlay = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLButtonElement).blur();
    bumpControlsTimer();
    if (useHosted) {
      void videoRef.current?.play().catch(() => {});
    } else {
      kickPlayback(iframeRef.current, mutedRef.current, provider ?? "youtube");
    }
    wasPausedRef.current = false;
    onResume();
  };

  /** Pause playback without touching the click (used by the "Watch on YouTube" link). */
  const pausePlayback = () => {
    ignoreEndRef.current = true;
    if (useHosted) {
      videoRef.current?.pause();
    } else if (provider === "vimeo") {
      postToVimeo(iframeRef.current, "pause");
    } else {
      postToPlayer(iframeRef.current, "pauseVideo");
    }
    wasPausedRef.current = true;
    onPause();
    window.setTimeout(() => {
      ignoreEndRef.current = false;
    }, 300);
  };

  const handlePause = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLButtonElement).blur();
    bumpControlsTimer();
    ignoreEndRef.current = true;
    if (useHosted) {
      videoRef.current?.pause();
    } else if (provider === "vimeo") {
      postToVimeo(iframeRef.current, "pause");
    } else {
      postToPlayer(iframeRef.current, "pauseVideo");
    }
    wasPausedRef.current = true;
    onPause();
    window.setTimeout(() => {
      ignoreEndRef.current = false;
    }, 300);
  };

  const handleResume = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    handleCenterPlay(e);
  };

  const handleToggleMute = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLButtonElement).blur();
    bumpControlsTimer();
    onToggleMute();
  };

  const handleClose = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCinemaMode(false);
    exitElementFullscreen();
    ignoreEndRef.current = true;
    onClose();
    window.setTimeout(() => {
      ignoreEndRef.current = false;
    }, 300);
  };

  const exitExpanded = useCallback(async () => {
    setCinemaMode(false);
    await exitElementFullscreen();
  }, []);

  const toggleFullscreen = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLButtonElement).blur();
    bumpControlsTimer();
    setControlsVisible(true);

    if (expanded) {
      await exitExpanded();
      return;
    }

    if (touchUi || prefersCinemaFullscreen()) {
      flushSync(() => setCinemaMode(true));
      return;
    }

    const el = cardRef.current;
    if (!el) return;

    try {
      await requestElementFullscreen(el);
    } catch {
      setCinemaMode(true);
    }
  };

  // Viewfinder-style corner brackets instead of a full border — reads as
  // "camera/editor framing" rather than a generic card outline.
  const bracketColor = isDark ? "border-white/35" : "border-black/35";
  const corner = `pointer-events-none absolute h-4 w-4 ${bracketColor} z-20 transition-opacity duration-300`;

  const railShellClass = `group relative aspect-[9/16] w-[200px] shrink-0 snap-center overflow-hidden rounded-2xl sm:w-[220px] ${
    isDark ? "bg-white/5" : "bg-black/5"
  }`;
  const desktopMarqueeShellClass = `group relative aspect-[9/16] w-[min(18vw,300px)] shrink-0 overflow-hidden rounded-2xl ${
    isDark ? "bg-white/5" : "bg-black/5"
  }`;
  const cinemaShellClass =
    "!fixed !inset-0 !z-[200] !m-0 flex !h-dvh !w-dvw !max-w-none !shrink-0 items-center justify-center !rounded-none bg-black";

  return (
    <div
      ref={cardRef}
      data-active={isActive || undefined}
      data-cinema={cinemaMode || undefined}
      onPointerEnter={onPointerEnterCard}
      onPointerLeave={onPointerLeaveCard}
      className={`${cinemaMode ? cinemaShellClass : desktopMarquee ? desktopMarqueeShellClass : railShellClass} fullscreen:flex fullscreen:h-dvh fullscreen:w-dvw fullscreen:max-w-none fullscreen:items-center fullscreen:justify-center fullscreen:rounded-none fullscreen:bg-black`}
    >
      <div
        className={`relative h-full w-full overflow-hidden ${
          cinemaMode
            ? "aspect-[9/16] h-[100dvh] max-h-[100dvh] w-auto max-w-[100vw] rounded-none"
            : expanded
              ? "aspect-[9/16] h-full max-h-dvh w-auto max-w-[min(100vw,calc(100dvh*9/16))] rounded-none"
              : "h-full w-full rounded-2xl"
        } fullscreen:aspect-[9/16] fullscreen:h-full fullscreen:max-h-dvh fullscreen:w-auto fullscreen:max-w-[min(100vw,calc(100dvh*9/16))] fullscreen:rounded-none`}
        onMouseEnter={handlePointerMove}
        onMouseMove={handlePointerMove}
        onMouseLeave={handlePointerLeave}
        onTouchStart={isActive ? handleTouchStart : undefined}
        onTouchEnd={isActive ? handleTouchEnd : undefined}
      >
      {!expanded ? (
        <>
      <span className={`${corner} left-0 top-0 border-l-2 border-t-2 rounded-tl-lg opacity-60 group-hover:opacity-100`} />
      <span className={`${corner} right-0 top-0 border-r-2 border-t-2 rounded-tr-lg opacity-60 group-hover:opacity-100`} />
      <span className={`${corner} bottom-0 left-0 border-b-2 border-l-2 rounded-bl-lg opacity-60 group-hover:opacity-100`} />
      <span className={`${corner} bottom-0 right-0 border-b-2 border-r-2 rounded-br-lg opacity-60 group-hover:opacity-100`} />
        </>
      ) : null}

      {isActive ? (
        <>
          {videoMounted ? (
            <video
              ref={videoRef}
              src={fileUrl}
              poster={posterSrc || undefined}
              title={item.title || "Highlight video"}
              className="pointer-events-none absolute inset-0 z-0 h-full w-full object-cover"
              playsInline
              loop
              muted
              preload="metadata"
            />
          ) : sessionEmbedSrc ? (
            <iframe
              ref={iframeRef}
              key={sessionEmbedSrc}
              src={sessionEmbedSrc}
              title={item.title || "Highlight video"}
              className={
                /* Taller than the 9:16 frame: a vertical video still fills the frame exactly,
                   while YouTube's title / Share / "Watch on YouTube" overlays (which can't be
                   clicked here) land in the clipped margins. Our own buttons replace them. */
                youtubeId
                  ? "pointer-events-none absolute inset-x-0 -top-[72px] z-0 h-[calc(100%+144px)] w-full border-0"
                  : "pointer-events-none absolute inset-0 z-0 h-full w-full border-0"
              }
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              onLoad={() => {
                if (!playbackPausedRef.current) {
                  kickPlayback(iframeRef.current, mutedRef.current, provider ?? "youtube");
                }
              }}
            />
          ) : null}

          {playbackPaused ? (
            <div className="pointer-events-none absolute inset-0 z-10 bg-black/25" aria-hidden />
          ) : null}

          <div
            className={`pointer-events-none absolute inset-0 z-30 transition-opacity duration-300 ${controlsOpacityClass}`}
          >
            <button
              type="button"
              aria-label={centerShowsPlay ? "Play video" : "Pause video"}
              onClick={centerShowsPlay ? handleCenterPlay : handlePause}
              className={`absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 touch-manipulation items-center justify-center rounded-full bg-black/60 text-white shadow-lg backdrop-blur ${controlHitClass}`}
            >
              {centerShowsPlay ? (
                <Play className="h-6 w-6 translate-x-[2px]" fill="currentColor" />
              ) : (
                <Pause className="h-6 w-6" fill="currentColor" />
              )}
            </button>
          </div>

          <div className={`absolute right-2 top-2 z-40 flex gap-2 transition-opacity duration-300 ${topBarClass}`}>
            <button
              type="button"
              aria-label={muted ? "Unmute" : "Mute"}
              data-sound-toggle
              onClick={handleToggleMute}
              onPointerDown={(e) => e.stopPropagation()}
              className="flex h-9 w-9 touch-manipulation items-center justify-center rounded-full bg-black/75 text-white shadow-lg backdrop-blur"
            >
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              aria-label={expanded ? "Exit fullscreen" : "Enter fullscreen"}
              onClick={toggleFullscreen}
              onPointerDown={(e) => e.stopPropagation()}
              className="flex h-9 w-9 touch-manipulation items-center justify-center rounded-full bg-black/75 text-white shadow-lg backdrop-blur"
            >
              {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              aria-label="Close video"
              onClick={handleClose}
              onPointerDown={(e) => e.stopPropagation()}
              className="flex h-9 w-9 touch-manipulation items-center justify-center rounded-full bg-black/45 text-white/80 shadow-lg backdrop-blur transition-colors hover:bg-black/75 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {shareUrl ? (
            <div className={`absolute bottom-3 left-2 right-2 z-40 flex gap-1.5 transition-opacity duration-300 ${topBarClass}`}>
              <button
                type="button"
                aria-label="Share this video"
                onClick={handleShare}
                onPointerDown={(e) => e.stopPropagation()}
                className="flex h-8 shrink-0 touch-manipulation items-center gap-1.5 whitespace-nowrap rounded-full bg-black/75 px-2.5 text-[11px] font-semibold text-white shadow-lg backdrop-blur transition-colors hover:bg-black/90"
              >
                {linkCopied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Share2 className="h-3.5 w-3.5" />}
                {linkCopied ? "Link copied" : "Share"}
              </button>
              {watchUrl ? (
                <button
                  type="button"
                  aria-label={youtubeId ? "Watch on YouTube" : "Watch on Vimeo"}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!playbackPaused) pausePlayback();
                    window.open(watchUrl, "_blank", "noopener,noreferrer");
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  className="flex h-8 shrink-0 touch-manipulation items-center gap-1.5 whitespace-nowrap rounded-full bg-black/75 px-2.5 text-[11px] font-semibold text-white shadow-lg backdrop-blur transition-colors hover:bg-black/90"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {youtubeId ? "YouTube" : "Vimeo"}
                </button>
              ) : null}
            </div>
          ) : null}

          <div
            className={`pointer-events-none absolute inset-x-0 bottom-0 z-40 h-1 bg-white/15 transition-opacity duration-300 ${controlsOpacityClass}`}
          >
            <div
              className="h-full bg-white transition-[width] duration-200 ease-linear"
              style={{ width: `${progress}%` }}
            />
          </div>
        </>
      ) : (
        <div
          role={playable ? "button" : undefined}
          tabIndex={playable ? 0 : undefined}
          onClick={() => {
            if (dragGuardRef?.current) {
              dragGuardRef.current = false;
              return;
            }
            if (playable) onOpen();
          }}
          onKeyDown={(e) => {
            if (!playable) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onOpen();
            }
          }}
          className={`absolute inset-0 h-full w-full ${playable ? "cursor-pointer" : ""}`}
          aria-label={playable ? (item.title ? `Play ${item.title}` : "Play video") : undefined}
        >
          {posterSrc ? (
            <Image
              src={posterSrc}
              alt={item.title || "Highlight"}
              fill
              sizes="220px"
              unoptimized={
                item.thumbUnoptimized ||
                posterSrc.startsWith("/api/media/") ||
                posterSrc.startsWith("data:")
              }
              onError={() => {
                const id = youtubeVideoIdFromUrl(item.href ?? "");
                const fallback = id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : "";
                if (fallback && posterSrc !== fallback) setPosterSrc(fallback);
              }}
              className="object-cover transition-transform duration-[6000ms] ease-out group-hover:scale-110 group-focus-visible:scale-110"
            />
          ) : (
            <div className={`h-full w-full ${isDark ? "bg-white/10" : "bg-black/10"}`} />
          )}

          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/10 to-transparent" />

          {item.badge ? (
            <span className="absolute left-3 top-3 rounded-full bg-orange-500 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-white">
              {item.badge}
            </span>
          ) : null}

          {playable ? (
            <span className="absolute left-1/2 top-1/2 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center">
              {/* Ring that fills on hover — reads as a "tool" affordance,
                  not just a generic play icon. */}
              <svg viewBox="0 0 48 48" className="absolute inset-0 -rotate-90 text-white/70">
                <circle cx="24" cy="24" r="21" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.35" />
                <circle
                  cx="24"
                  cy="24"
                  r="21"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeDasharray={2 * Math.PI * 21}
                  strokeDashoffset={2 * Math.PI * 21}
                  className="transition-[stroke-dashoffset] duration-500 ease-out group-hover:[stroke-dashoffset:0]"
                />
              </svg>
              <span className="relative flex h-full w-full scale-90 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur transition-transform duration-300 group-hover:scale-100">
                <Play className="h-5 w-5 translate-x-[1px]" fill="currentColor" />
              </span>
            </span>
          ) : null}

          {(item.title || item.views || item.caption) && (
            <div className="absolute inset-x-0 bottom-0 p-3 text-left">
              {item.views ? (
                <p className="text-lg font-bold leading-none text-white">{item.views}</p>
              ) : null}
              {item.title ? (
                <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-white/90">
                  {item.title}
                </p>
              ) : null}
              {item.caption ? <p className="text-[11px] text-white/70">{item.caption}</p> : null}
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  );
}

function GalleryHeader({
  isDark,
  sectionTitleClass,
  onPrev,
  onNext,
}: {
  isDark: boolean;
  sectionTitleClass?: string;
  onPrev: () => void;
  onNext: () => void;
}) {
  const navBtnClass = `flex h-10 w-10 touch-manipulation items-center justify-center rounded-full border transition-colors ${
    isDark
      ? "border-white/15 bg-black/40 text-white hover:bg-white/10"
      : "border-black/15 bg-white/80 text-black hover:bg-black/5"
  }`;

  const inner = (
    <>
      <h3
        id="highlighted-edits-heading"
        className={sectionTitleClass ?? "text-xs font-semibold uppercase tracking-[0.22em] md:text-sm"}
      >
        Highlighted edits
      </h3>
      <div className="hidden gap-2 md:flex">
        <button
          type="button"
          aria-label="Show previous highlighted edits"
          onClick={(e) => {
            e.stopPropagation();
            onPrev();
          }}
          className={navBtnClass}
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label="Show next highlighted edits"
          onClick={(e) => {
            e.stopPropagation();
            onNext();
          }}
          className={navBtnClass}
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </>
  );

  return (
    <div className="relative z-30 mx-auto flex w-full max-w-6xl items-end justify-between gap-4 px-6 md:px-10">
      {inner}
    </div>
  );
}

const CARD_GAP = 16;
const DEFAULT_CARD_STEP = 220 + CARD_GAP;
const MARQUEE_SPEED_PX_PER_SEC = 72;
const MARQUEE_DRAG_THRESHOLD_PX = 6;
/* 3D reel: desktop cards ride a drum whose radius is a share of the container width. */
const REEL_RADIUS_SHARE = 0.62;
/** Radians from the front where cards finish fading out behind the drum. */
const REEL_MAX_ANGLE = 1.35;
const REEL_LIFT_PX = 70;

type StripId = "a" | "b";

function marqueeSlot(strip: StripId, index: number): string {
  return `${strip}-${index}`;
}

function parseMarqueeSlot(slot: string): { strip: StripId; index: number } | null {
  const match = slot.match(/^(a|b)-(\d+)$/);
  if (!match?.[1] || match[2] === undefined) return null;
  return { strip: match[1] as StripId, index: Number(match[2]) };
}

function HighlightRail({
  items,
  isDark,
  sectionTitleClass,
}: {
  items: HighlightEditItem[];
  isDark: boolean;
  sectionTitleClass?: string;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const expandedLockRef = useRef(false);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [muted, setMuted] = useState(true);
  /** Muted only because the browser required a click first (not the visitor's choice). */
  const [policyMuted, setPolicyMuted] = useState(false);
  useSoundUnlock(activeId !== null && policyMuted, () => {
    setPolicyMuted(false);
    setMuted(false);
  });
  const [playbackPaused, setPlaybackPaused] = useState(false);

  const close = useCallback(() => {
    setActiveId(null);
    setPlaybackPaused(false);
  }, []);

  const open = useCallback((index: number) => {
    if (index < 0 || index >= items.length) return;
    const withSound = canPlayWithSound();
    flushSync(() => {
      setMuted(!withSound);
      setPolicyMuted(!withSound);
      setPlaybackPaused(false);
      setActiveId(index);
    });
  }, [items.length]);

  const pausePlayback = useCallback(() => setPlaybackPaused(true), []);
  const resumePlayback = useCallback(() => setPlaybackPaused(false), []);

  const scrollByCards = useCallback(
    (dir: 1 | -1) => {
      close();
      const rail = railRef.current;
      if (!rail) return;
      requestAnimationFrame(() => {
        rail.scrollBy({ left: dir * DEFAULT_CARD_STEP, behavior: "smooth" });
      });
    },
    [close],
  );

  useEffect(() => {
    if (activeId !== null && activeId >= items.length) close();
  }, [activeId, items.length, close]);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail || activeId === null) return;

    let lastLeft = rail.scrollLeft;
    const onScroll = () => {
      if (expandedLockRef.current) return;
      if (playbackPaused) return;
      const moved = Math.abs(rail.scrollLeft - lastLeft);
      lastLeft = rail.scrollLeft;
      if (moved >= 16) close();
    };

    rail.addEventListener("scroll", onScroll, { passive: true });
    return () => rail.removeEventListener("scroll", onScroll);
  }, [activeId, playbackPaused, close]);

  useEffect(() => {
    if (activeId !== null) return;
    document.body.style.overflow = "";
  }, [activeId]);

  return (
    <div className="space-y-5">
      <GalleryHeader
        isDark={isDark}
        sectionTitleClass={sectionTitleClass}
        onPrev={() => scrollByCards(-1)}
        onNext={() => scrollByCards(1)}
      />
      <div
        ref={railRef}
        className="reel-rail flex snap-x snap-mandatory gap-4 overflow-x-auto overflow-y-hidden overscroll-x-contain pb-4 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {items.map((item, index) => (
          <div key={`${item.href ?? item.title}-${index}`} data-card className="reel-rail-card shrink-0">
            <HighlightCard
              item={item}
              index={index}
              isActive={activeId === index}
              isDark={isDark}
              muted={muted}
              playbackPaused={activeId === index && playbackPaused}
              touchUi
              onExpandedChange={(exp) => {
                expandedLockRef.current = exp;
              }}
              onOpen={() => open(index)}
              onClose={close}
              onPause={pausePlayback}
              onResume={resumePlayback}
              onToggleMute={() => {
                setPolicyMuted(false);
                setMuted((m) => !m);
              }}
              onAutoMuted={() => {
                setMuted(true);
                setPolicyMuted(true);
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function DesktopMarquee({
  items,
  isDark,
  sectionTitleClass,
}: {
  items: HighlightEditItem[];
  isDark: boolean;
  sectionTitleClass?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef(0);
  const cardStepRef = useRef(DEFAULT_CARD_STEP);
  const cycleLenRef = useRef(Math.max(items.length * DEFAULT_CARD_STEP, 1));
  const speedTargetRef = useRef(1);
  const speedRef = useRef(1);
  const hoveredRef = useRef(false);
  const dragGuardRef = useRef(false);
  const draggingRef = useRef(false);
  const dragStartXRef = useRef(0);
  const dragStartOffsetRef = useRef(0);
  const slotExpandedRef = useRef<Record<string, boolean>>({});
  const containerWidthRef = useRef(0);
  const cardWidthRef = useRef(DEFAULT_CARD_STEP - CARD_GAP);
  const cardsRef = useRef<HTMLElement[]>([]);
  const liftRef = useRef<number[]>([]);
  const hoveredCardRef = useRef(-1);
  const activeCardRef = useRef(-1);

  const [activeSlot, setActiveSlot] = useState<string | null>(null);
  const [muted, setMuted] = useState(true);
  /** Muted only because the browser required a click first (not the visitor's choice). */
  const [policyMuted, setPolicyMuted] = useState(false);
  useSoundUnlock(activeSlot !== null && policyMuted, () => {
    setPolicyMuted(false);
    setMuted(false);
  });
  const [playbackPaused, setPlaybackPaused] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const itemCount = items.length;

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    const measure = () => {
      cardsRef.current = Array.from(track.querySelectorAll<HTMLElement>("[data-marquee-card]"));
      containerWidthRef.current = containerRef.current?.clientWidth ?? 0;
      const first = cardsRef.current[0];
      if (!first) return;
      /* offsetWidth, not getBoundingClientRect: the reel's 3D transforms change the drawn size. */
      const width = first.offsetWidth;
      if (width > 0) {
        cardWidthRef.current = width;
        cardStepRef.current = width + CARD_GAP;
        cycleLenRef.current = Math.max(itemCount * cardStepRef.current, 1);
      }
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    if (containerRef.current) ro.observe(containerRef.current);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [itemCount]);

  useEffect(() => {
    cycleLenRef.current = Math.max(itemCount * cardStepRef.current, 1);
    if (activeSlot !== null) {
      const parsed = parseMarqueeSlot(activeSlot);
      if (!parsed || parsed.index >= itemCount) {
        setActiveSlot(null);
        setPlaybackPaused(false);
      }
    }
    const cycle = cycleLenRef.current;
    if (cycle > 0) {
      offsetRef.current = ((offsetRef.current % cycle) + cycle) % cycle;
    }
  }, [itemCount, activeSlot]);

  useEffect(() => {
    if (activeSlot !== null && !playbackPaused) {
      speedTargetRef.current = 0;
      return;
    }
    speedTargetRef.current = hoveredRef.current && activeSlot === null ? 0 : 1;
  }, [activeSlot, playbackPaused]);

  useEffect(() => {
    const parsed = activeSlot ? parseMarqueeSlot(activeSlot) : null;
    activeCardRef.current = parsed ? (parsed.strip === "b" ? itemCount : 0) + parsed.index : -1;
  }, [activeSlot, itemCount]);

  const syncAutoScrollTarget = useCallback(() => {
    if (activeSlot !== null && !playbackPaused) {
      speedTargetRef.current = 0;
      return;
    }
    speedTargetRef.current = hoveredRef.current && activeSlot === null ? 0 : 1;
  }, [activeSlot, playbackPaused]);

  const wrapOffset = useCallback((next: number) => {
    const cycle = cycleLenRef.current;
    if (cycle <= 0) return 0;
    return ((next % cycle) + cycle) % cycle;
  }, []);

  /** Only treat wheel as horizontal when deltaX clearly dominates (don't hijack vertical page scroll). */
  const horizontalWheelDelta = (e: WheelEvent): number => {
    const absX = Math.abs(e.deltaX);
    const absY = Math.abs(e.deltaY);
    if (absX > absY) return e.deltaX;
    if (e.shiftKey && absY > 0) return e.deltaY;
    return 0;
  };

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastOffset = offsetRef.current;
    let tilt = 0;
    let lean = 0;

    /* Places each card on the drum from the track offset alone — no layout reads per frame. */
    const placeReelCards = (ease: number) => {
      const containerWidth = containerWidthRef.current;
      if (containerWidth <= 0) return;
      const radius = containerWidth * REEL_RADIUS_SHARE;
      const step = cardStepRef.current;
      const half = cardWidthRef.current / 2;
      const lifts = liftRef.current;
      cardsRef.current.forEach((card, k) => {
        const x = k * step + half - offsetRef.current - containerWidth / 2;
        const theta = x / radius;
        const fade = Math.min(1, Math.max(0, (Math.abs(theta) - (REEL_MAX_ANGLE - 0.35)) / 0.35));
        if (fade >= 1) {
          if (card.style.visibility !== "hidden") card.style.visibility = "hidden";
          return;
        }
        if (card.style.visibility) card.style.visibility = "";
        const active = k === activeCardRef.current;
        const lift = (lifts[k] ?? 0) + ((active || k === hoveredCardRef.current ? 1 : 0) - (lifts[k] ?? 0)) * ease;
        lifts[k] = lift;
        const angle = active ? 0 : theta * (1 - 0.4 * lift);
        const dx = radius * Math.sin(theta) - x;
        const dz = radius * (Math.cos(theta) - 1) + REEL_LIFT_PX * lift;
        card.style.transform = `translate3d(${dx.toFixed(1)}px,0,${dz.toFixed(1)}px) rotateY(${angle.toFixed(4)}rad)`;
        card.style.opacity = (1 - fade).toFixed(3);
      });
    };

    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;

      const lerpRate = 1 - Math.pow(0.001, dt);
      speedRef.current += (speedTargetRef.current - speedRef.current) * lerpRate;

      if (!draggingRef.current && Math.abs(speedRef.current) > 0.001) {
        offsetRef.current = wrapOffset(
          offsetRef.current + MARQUEE_SPEED_PX_PER_SEC * speedRef.current * dt,
        );
      }

      // Momentum: the reel tilts with page-scroll speed and leans when it's flung sideways.
      const cycle = cycleLenRef.current;
      let moved = offsetRef.current - lastOffset;
      if (moved > cycle / 2) moved -= cycle;
      else if (moved < -cycle / 2) moved += cycle;
      lastOffset = offsetRef.current;
      const sideways = dt > 0 ? moved / dt - MARQUEE_SPEED_PX_PER_SEC * speedRef.current : 0;
      const ease = Math.min(1, dt * 8);
      tilt += (Math.max(-8, Math.min(8, scrollVelocity.get() * 0.12)) - tilt) * ease;
      lean += (Math.max(-6, Math.min(6, -sideways * 0.004)) - lean) * ease;

      if (trackRef.current) {
        trackRef.current.style.transform = `translate3d(${-offsetRef.current}px,0,0) rotateX(${tilt.toFixed(2)}deg) skewX(${lean.toFixed(2)}deg)`;
      }
      placeReelCards(Math.min(1, dt * 10));
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [wrapOffset]);

  const nudge = useCallback((dir: 1 | -1) => {
    setActiveSlot(null);
    setPlaybackPaused(false);
    offsetRef.current = wrapOffset(offsetRef.current + dir * cardStepRef.current);
  }, [wrapOffset]);

  const open = useCallback(
    (strip: StripId, index: number) => {
      if (index < 0 || index >= itemCount) return;
      const withSound = canPlayWithSound();
      flushSync(() => {
        setMuted(!withSound);
        setPolicyMuted(!withSound);
        setPlaybackPaused(false);
        setActiveSlot(marqueeSlot(strip, index));
      });
    },
    [itemCount],
  );

  const close = useCallback(() => {
    setActiveSlot(null);
    setPlaybackPaused(false);
  }, []);

  const pausePlayback = useCallback(() => setPlaybackPaused(true), []);
  const resumePlayback = useCallback(() => setPlaybackPaused(false), []);

  const marqueeDragBlocked = activeSlot !== null && !playbackPaused;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onWheel = (e: WheelEvent) => {
      if (marqueeDragBlocked) return;
      const delta = horizontalWheelDelta(e);
      if (delta === 0) return;
      e.preventDefault();
      speedTargetRef.current = 0;
      offsetRef.current = wrapOffset(offsetRef.current + delta);
    };

    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [marqueeDragBlocked, wrapOffset]);

  if (itemCount === 0) return null;

  const strip = (copyKey: StripId) =>
    items.map((item, i) => {
      const slot = marqueeSlot(copyKey, i);
      const reelIndex = (copyKey === "b" ? itemCount : 0) + i;
      return (
        <div
          key={`${copyKey}-${item.href ?? item.title}-${i}`}
          data-marquee-card
          className="pointer-events-auto shrink-0 will-change-transform"
          onPointerEnter={() => {
            hoveredCardRef.current = reelIndex;
          }}
          onPointerLeave={() => {
            if (hoveredCardRef.current === reelIndex) hoveredCardRef.current = -1;
          }}
        >
          <HighlightCard
            item={item}
            index={i}
            isActive={activeSlot === slot}
            isDark={isDark}
            muted={muted}
            playbackPaused={activeSlot === slot && playbackPaused}
            desktopMarquee
            dragGuardRef={dragGuardRef}
            onExpandedChange={(exp) => {
              slotExpandedRef.current[slot] = exp;
            }}
            onOpen={() => open(copyKey, i)}
            onClose={close}
            onPause={pausePlayback}
            onResume={resumePlayback}
            onToggleMute={() => {
              setPolicyMuted(false);
              setMuted((m) => !m);
            }}
            onAutoMuted={() => {
              setMuted(true);
              setPolicyMuted(true);
            }}
          />
        </div>
      );
    });

  return (
    <div className="w-full space-y-5">
      <GalleryHeader
        isDark={isDark}
        sectionTitleClass={sectionTitleClass}
        onPrev={() => nudge(-1)}
        onNext={() => nudge(1)}
      />

      <div
        ref={containerRef}
        /* Perspective root for the drum. */
        style={{ perspective: 1600 }}
        className={`relative w-full overflow-hidden pt-6 pb-14 select-none ${
          marqueeDragBlocked ? "" : isDragging ? "cursor-grabbing" : "cursor-grab"
        }`}
        onMouseEnter={() => {
          hoveredRef.current = true;
          syncAutoScrollTarget();
        }}
        onMouseLeave={() => {
          hoveredRef.current = false;
          draggingRef.current = false;
          setIsDragging(false);
          syncAutoScrollTarget();
        }}
        onPointerDownCapture={(e) => {
          if (marqueeDragBlocked) return;
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest("button")) return;

          draggingRef.current = false;
          setIsDragging(false);
          dragGuardRef.current = false;
          dragStartXRef.current = e.clientX;
          dragStartOffsetRef.current = offsetRef.current;
          speedTargetRef.current = 0;
        }}
        onPointerMove={(e) => {
          if (marqueeDragBlocked) return;
          if (e.buttons !== 1) return;

          const dx = e.clientX - dragStartXRef.current;
          if (!draggingRef.current && Math.abs(dx) >= MARQUEE_DRAG_THRESHOLD_PX) {
            draggingRef.current = true;
            dragGuardRef.current = true;
            setIsDragging(true);
            close();
          }
          if (draggingRef.current) {
            offsetRef.current = wrapOffset(dragStartOffsetRef.current - dx);
          }
        }}
        onPointerDown={(e) => {
          if (marqueeDragBlocked) return;
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest("button")) return;
          dragStartXRef.current = e.clientX;
          dragStartOffsetRef.current = offsetRef.current;
        }}
        onPointerUp={() => {
          draggingRef.current = false;
          setIsDragging(false);
          syncAutoScrollTarget();
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
          setIsDragging(false);
          syncAutoScrollTarget();
        }}
      >
        {/* Floor light pool that grounds the drum (static gradient, nothing per frame). */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-[10%] bottom-0 h-28 bg-[radial-gradient(ellipse_at_center,rgba(255,255,255,0.16),rgba(255,255,255,0.04)_45%,transparent_72%)]"
        />
        {/* The track is a flat plane in front of the tilted cards in 3D, so it must not catch
            clicks: they go straight to the card under the cursor (drag still works via the parent). */}
        <div
          ref={trackRef}
          className="pointer-events-none flex gap-4 will-change-transform"
          style={{ transformStyle: "preserve-3d" }}
        >
          {strip("a")}
          {strip("b")}
        </div>
      </div>
    </div>
  );
}

const DESKTOP_QUERY = "(min-width: 1024px)";

export function HighlightedEditsGallery({
  items,
  isDark,
  sectionTitleClass,
}: HighlightedEditsGalleryProps) {
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_QUERY);
    setIsDesktop(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const visible = items.filter(
    (it) =>
      youtubeVideoIdFromUrl(it.href ?? "") ||
      vimeoFromUrl(it.href ?? "") ||
      it.fileUrl?.trim() ||
      it.title?.trim() ||
      it.views?.trim(),
  );
  if (visible.length === 0) return null;

  return (
    <section
      id="highlighted-edits"
      className={
        isDesktop
          ? "relative z-10 w-full scroll-mt-28"
          : "scroll-mt-28"
      }
      aria-labelledby="highlighted-edits-heading"
    >
      {isDesktop ? (
        <DesktopMarquee items={visible} isDark={isDark} sectionTitleClass={sectionTitleClass} />
      ) : (
        <HighlightRail items={visible} isDark={isDark} sectionTitleClass={sectionTitleClass} />
      )}
    </section>
  );
}
