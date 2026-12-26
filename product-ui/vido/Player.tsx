// Vido 2.0.2 adapted for React. See SOURCE.md and LICENSE.
import {
  useRef,
  useState,
  useEffect,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  type VideoHTMLAttributes,
  type KeyboardEvent,
} from "react";
import {
  formatTime,
  progress,
  seek,
  playRecording,
  fullscreenState,
  enterPageScreen,
  exitPageScreen,
  toggleFullscreen,
  toggleCaptions,
  setSpeed,
} from "./playback";
import "./Player.css";

type Labels = Record<
  | "play"
  | "pause"
  | "resume"
  | "seek"
  | "speed"
  | "captions"
  | "fullscreen"
  | "exitFullscreen"
  | "unavailable"
  | "error"
  | "slow"
  | "retry"
  | "open"
  | "loading",
  string
>;
type Props = Pick<
  VideoHTMLAttributes<HTMLVideoElement>,
  "height" | "width" | "autoPlay" | "loop" | "muted" | "preload" | "onTimeUpdate" | "poster"
> & {
  videoRef: RefObject<HTMLVideoElement | null>;
  src: string;
  duration: number;
  className?: string;
  labelledBy: string;
  describedBy?: string;
  children?: ReactNode;
  /** Site-specific tools stay in keyboard order inside the fullscreen shell. */
  extraControls?: ReactNode;
  labels: Labels;
  /** Pass true when the first child is a source and src is the MP4 recovery link. */
  multipleSources?: boolean;
};
type State = "paused" | "playing" | "waiting" | "slow" | "failed";
const icons = {
  play: "m7 4 13 8-13 8Z",
  pause: "M7 5v14M17 5v14",
  fullscreen: "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5",
  exitFullscreen: "M3 8h5V3m8 0v5h5M8 21v-5H3m13 5v-5h5",
  captions: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM10 10h-3v4h3m7-4h-3v4h3",
  retry: "M3 10a9 9 0 1 1 2 8M3 4v6h6",
};
function SymbolIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill={name === "play" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={name === "pause" ? 4 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

export default function Vido({
  videoRef,
  src,
  duration,
  className = "",
  labelledBy,
  describedBy,
  labels,
  children,
  extraControls,
  multipleSources = false,
  preload = "none",
  ...videoProps
}: Props) {
  const shell = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<State | null>(null);
  const [position, setPosition] = useState({ duration, time: 0, buffered: 0 });
  const [rate, setRate] = useState(1);
  const [cc, setCC] = useState<boolean | null>(null);
  const [screen, setScreen] = useState({ active: false });
  const [warning, setWarning] = useState(false);
  const recovering = status === "failed" || status === "slow";
  const playing = status === "playing" || status === "waiting";
  const clock = formatTime(position.time) + " / " + formatTime(position.duration);

  useEffect(() => {
    const video = videoRef.current!;
    const target = shell.current!;
    const cleanup: (() => void)[] = [];
    function listen(node: EventTarget | undefined | null, events: string[], fn: () => void) {
      for (const name of events) {
        node?.addEventListener(name, fn);
        cleanup.push(() => node?.removeEventListener(name, fn));
      }
    }
    const failed = () => setStatus("failed");
    const state = () => {
      if (video.error || video.networkState === video.NETWORK_NO_SOURCE) failed();
      else if (video.paused || video.ended) setStatus("paused");
      else setStatus(video.readyState < video.HAVE_FUTURE_DATA ? "waiting" : "playing");
    };
    const update = () => setPosition(progress(video, duration));
    const speed = () => setRate(video.playbackRate || 1);
    const captions = () => {
      const track = video.textTracks?.[0];
      setCC(track ? track.mode === "showing" : null);
    };
    const full = () => setScreen(fullscreenState(target, video));
    listen(video, ["play", "playing", "pause", "waiting", "ended", "seeked", "canplay"], state);
    listen(
      video,
      ["timeupdate", "progress", "durationchange", "loadedmetadata", "seeked", "pause", "ended"],
      update,
    );
    listen(video, ["ratechange"], speed);
    listen(video, ["error", "vido-play-failed"], failed);
    // An MP4 failure can still fall back to WebM. Only the final source is terminal.
    listen(video.querySelector("source:last-of-type"), ["error"], failed);
    listen(video.textTracks, ["change", "addtrack", "removetrack"], captions);
    listen(video, ["loadedmetadata"], captions);
    listen(video, ["webkitbeginfullscreen", "webkitendfullscreen"], full);
    listen(target.ownerDocument, ["fullscreenchange", "webkitfullscreenchange"], full);
    listen(target, ["vido-fullscreenchange"], full);
    // Older WebKit can report a failure via an event without a rejected promise.
    listen(target, ["fullscreenerror", "webkitfullscreenerror"], () => enterPageScreen(target));
    cleanup.push(() => exitPageScreen(target));
    state();
    update();
    speed();
    captions();
    full();
    return () => cleanup.forEach((remove) => remove());
  }, [videoRef, duration, src]);

  useEffect(() => {
    if (status !== "waiting") return;
    const timer = setTimeout(() => setStatus("slow"), 8000);
    return () => clearTimeout(timer);
  }, [status]);
  useEffect(() => {
    if (!warning) return;
    const timer = setTimeout(() => setWarning(false), 2400);
    return () => clearTimeout(timer);
  }, [warning]);
  useEffect(() => {
    if (!screen.active) return;
    // Swapping the toolbar for recovery actions can remove the focused button.
    const target = shell.current!;
    const doc = target.ownerDocument;
    if (doc.activeElement === doc.body)
      target.querySelector<HTMLButtonElement>('[data-vido-control="fullscreen"]')?.focus({
        preventScroll: true,
      });
  }, [recovering, screen.active]);

  function toggle() {
    const video = videoRef.current!;
    if (!video.paused && !video.ended && !recovering) video.pause();
    else {
      if (recovering) setStatus("waiting");
      playRecording(video, recovering);
    }
  }
  function jump(time: number) {
    const video = videoRef.current!;
    seek(video, time, duration);
    setPosition(progress(video, duration));
  }
  function toggleCC() {
    setCC(toggleCaptions(videoRef.current!));
  }
  function fullscreen() {
    void toggleFullscreen(shell.current!, videoRef.current!).catch(() => setWarning(true));
  }
  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing
    )
      return;
    const key = event.key.toLowerCase();
    const tag = (event.target as Element).tagName;
    if (tag === "SELECT") return;
    if (key === "f" && (!recovering || screen.active)) {
      event.preventDefault();
      if (!event.repeat) fullscreen();
      return;
    }
    if (recovering) return;
    if (key === "arrowleft" || key === "arrowright")
      jump(videoRef.current!.currentTime + (key === "arrowleft" ? -5 : 5));
    else if (key === "k" || (key === " " && tag !== "BUTTON")) toggle();
    else if (key === "c" && cc !== null) toggleCC();
    else return;
    event.preventDefault();
  }
  const resume = position.time > 0 && position.time < position.duration;
  const playLabel = playing ? labels.pause : resume ? labels.resume : labels.play;
  const fullLabel = screen.active ? labels.exitFullscreen : labels.fullscreen;
  const fullscreenButton = (
    <button
      type="button"
      data-vido-control="fullscreen"
      title={fullLabel}
      aria-label={fullLabel}
      aria-keyshortcuts="F"
      aria-pressed={screen.active}
      onClick={fullscreen}
    >
      <SymbolIcon name={screen.active ? "exitFullscreen" : "fullscreen"} />
    </button>
  );
  return (
    <div
      ref={shell}
      className={className + " vido"}
      data-vido-control="player"
      data-vido-state={status}
      data-native-scroll=""
      onKeyDown={keydown}
    >
      <div className="vido-surface">
        <video
          ref={videoRef}
          controls={status === null}
          playsInline
          preload={preload}
          tabIndex={status === null ? undefined : 0}
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          src={multipleSources ? undefined : src}
          {...videoProps}
          onClick={status && !recovering ? toggle : undefined}
        >
          {children}
        </video>
        {status === "paused" && !resume && (
          <span aria-hidden="true" className="vido-cover">
            <SymbolIcon name="play" />
          </span>
        )}
        {(status === "waiting" || warning) && (
          <span className="vido-wait" role="status">
            {warning ? labels.unavailable : labels.loading}
          </span>
        )}
      </div>
      {recovering ? (
        <div className="film-recovery">
          <p role="status">{status === "failed" ? labels.error : labels.slow}</p>
          <div>
            <button type="button" data-vido-control="retry" onClick={toggle}>
              <SymbolIcon name="retry" />
              {labels.retry}
            </button>
            <a href={src} target="_blank" rel="noopener noreferrer">
              {labels.open}
            </a>
            {screen.active && fullscreenButton}
          </div>
        </div>
      ) : (
        status && (
          <div className="vido-controls" role="group" aria-labelledby={labelledBy}>
            <div
              className="vido-rail"
              style={
                {
                  "--played": (100 * position.time) / position.duration + "%",
                  "--buffer": (100 * position.buffered) / position.duration + "%",
                } as CSSProperties
              }
            >
              <input
                type="range"
                data-vido-control="seek"
                aria-label={labels.seek}
                aria-valuetext={clock}
                min={0}
                max={position.duration}
                step="any"
                value={position.time}
                onInput={(event) => jump(Number(event.currentTarget.value))}
              />
            </div>
            <div className="vido-row">
              <button
                type="button"
                data-vido-control="play"
                className={!playing ? "film-play" : undefined}
                title={playLabel}
                aria-label={playLabel}
                aria-keyshortcuts="Space K"
                onClick={toggle}
              >
                <SymbolIcon name={playing ? "pause" : "play"} />
              </button>
              <span className="vido-time">{clock}</span>
              <label className="vido-rate" title={labels.speed}>
                {rate}×
                <select
                  aria-label={labels.speed}
                  data-vido-control="speed"
                  value={rate}
                  onChange={(event) => {
                    setSpeed(videoRef.current!, Number(event.currentTarget.value));
                  }}
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => (
                    <option key={n} value={n}>
                      {n}×
                    </option>
                  ))}
                </select>
              </label>
              {cc !== null && (
                <button
                  type="button"
                  data-vido-control="captions"
                  title={labels.captions}
                  aria-label={labels.captions}
                  aria-keyshortcuts="C"
                  aria-pressed={cc}
                  onClick={toggleCC}
                >
                  <SymbolIcon name="captions" />
                </button>
              )}
              {extraControls}
              {fullscreenButton}
            </div>
          </div>
        )
      )}
    </div>
  );
}
