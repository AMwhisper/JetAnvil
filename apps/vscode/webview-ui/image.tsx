import type { DetectionBox } from "@jetanvil/controller";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { ImageView, VideoView, ViewMessage } from "../src/protocol.ts";

// Zero-based COCO model channels, not the sparse annotation category IDs.
// https://docs.ultralytics.com/datasets/detect/coco/
const classes = [
  "person",
  "bicycle",
  "car",
  "motorcycle",
  "airplane",
  "bus",
  "train",
  "truck",
  "boat",
  "traffic light",
  "fire hydrant",
  "stop sign",
  "parking meter",
  "bench",
  "bird",
  "cat",
  "dog",
  "horse",
  "sheep",
  "cow",
  "elephant",
  "bear",
  "zebra",
  "giraffe",
  "backpack",
  "umbrella",
  "handbag",
  "tie",
  "suitcase",
  "frisbee",
  "skis",
  "snowboard",
  "sports ball",
  "kite",
  "baseball bat",
  "baseball glove",
  "skateboard",
  "surfboard",
  "tennis racket",
  "bottle",
  "wine glass",
  "cup",
  "fork",
  "knife",
  "spoon",
  "bowl",
  "banana",
  "apple",
  "sandwich",
  "orange",
  "broccoli",
  "carrot",
  "hot dog",
  "pizza",
  "donut",
  "cake",
  "chair",
  "couch",
  "potted plant",
  "bed",
  "dining table",
  "toilet",
  "tv",
  "laptop",
  "mouse",
  "remote",
  "keyboard",
  "cell phone",
  "microwave",
  "oven",
  "toaster",
  "sink",
  "refrigerator",
  "book",
  "clock",
  "vase",
  "scissors",
  "teddy bear",
  "hair drier",
  "toothbrush",
];

type PickerProps = {
  host: string;
  busy: boolean;
  image?: ImageView;
  video?: VideoView;
  send: (message: ViewMessage) => void;
};

export function MediaInput({ host, image, video, busy, send }: PickerProps) {
  const media = video?.preview ?? image;
  const live = video?.live;
  return (
    <div className="media-input">
      <div className="row">
        <div className="controls">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <rect x="1.5" y="2" width="13" height="12" rx="1.5" />
            {video ? (
              <path d="M6 5v6l5-3Z" />
            ) : (
              <>
                <circle cx="5.5" cy="5.5" r="1" />
                <path d="m2 12 3.5-3 2 2 3.5-4 3 3" />
              </>
            )}
          </svg>
          <strong>{live?.label ?? video?.name ?? image?.name ?? "Synthetic frame"}</strong>
          {media && !live && (
            <span className="muted">
              {media.width} × {media.height} px
              {video?.sourceFps != null && " · " + Number(video.sourceFps.toFixed(2)) + " FPS source"}
            </span>
          )}
          {media && (
            <button
              className="link"
              disabled={busy}
              title="Return to a synthetic frame"
              onClick={() =>
                send({ type: live ? "liveInput" : video ? "videoInput" : "imageInput", action: "clear" })
              }
            >
              Clear
            </button>
          )}
        </div>
        <div className="media-actions">
          <button
            className="secondary"
            disabled={busy}
            onClick={() => send({ type: "imageInput", action: "choose" })}
          >
            Choose image
          </button>
          <button
            className="link"
            disabled={busy}
            title="Use sample image"
            onClick={() => send({ type: "imageInput", action: "sample" })}
          >
            Use sample
          </button>
          <button
            className="secondary"
            disabled={busy}
            onClick={() => send({ type: "videoInput", action: "choose" })}
          >
            Choose video
          </button>
          <button
            className="link"
            disabled={busy}
            onClick={() => send({ type: "videoInput", action: "sample" })}
          >
            Sample video
          </button>
          <button
            className="secondary"
            disabled={busy}
            title="Choose a USB camera, CSI camera or RTSP stream on the SSH host"
            onClick={() => send({ type: "liveInput", action: "choose" })}
          >
            Camera or RTSP
          </button>
          <button
            className="link"
            disabled={busy}
            title="Use a generated test pattern on the SSH host"
            onClick={() => send({ type: "liveInput", action: "sample" })}
          >
            Sample stream
          </button>
        </div>
      </div>
      {live ? (
        <div className="muted">
          Start stream opens the {live.kind === "sample" ? "test pattern" : "source"} on <code>{host}</code>.
          Preview frames return to VS Code over SSH.
        </div>
      ) : video ? (
        <div className="muted">
          Run video sends 640 × 640 RGB frames and the source digest to <code>{host}</code>. Audio stays
          local.
        </div>
      ) : (
        image && (
          <div className="muted">
            Run inference sends a 640 × 640 RGB frame to <code>{host}</code>.
          </div>
        )
      )}
    </div>
  );
}

type Region = {
  index: number;
  label: string;
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

function regions(image: ImageView, boxes: DetectionBox[]) {
  const { left, top, scaledWidth, scaledHeight } = image;
  return boxes.flatMap(({ x1, y1, x2, y2, classId, score }, index) => {
    const x = Math.max(left, x1),
      y = Math.max(top, y1);
    const width = Math.min(left + scaledWidth, x2) - x,
      height = Math.min(top + scaledHeight, y2) - y;
    if (width <= 0 || height <= 0) return [];
    return [{ index, x, y, width, height, score, label: classes[classId] ?? "Unknown" }];
  });
}

const percent = (value: number) => Math.round(value * 1000) / 10 + "%";
const color = (index: number) => "detection-color-" + (index % 6);
type Selection = {
  active?: number;
  hover: (index?: number) => void;
  select: (index: number) => void;
};

function Overlay({ image, items, selection }: { image: ImageView; items: Region[]; selection?: Selection }) {
  const { left, top, scaledWidth, scaledHeight } = image;
  const ref = useRef<SVGSVGElement>(null);
  const [scale, setScale] = useState(1);
  // A new data URL can take longer to decode than the React update. Retain only the
  // previous bitmap while waiting, then expose the new image and its boxes together.
  const [painted, setPainted] = useState<ImageView>();
  const ready = painted?.sha256 === image.sha256;
  const layers = !ready && painted ? [painted, image] : [image];
  // Keep labels readable at any viewport width. The boxes themselves stay in model coordinates.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width && height) setScale(Math.max(scaledWidth / width, scaledHeight / height));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [scaledWidth, scaledHeight]);

  return (
    <svg
      ref={ref}
      className="detection-frame"
      role="img"
      aria-label={"Preview of " + image.name}
      viewBox={[left, top, scaledWidth, scaledHeight].join(" ")}
    >
      {layers.map((layer) => (
        <image
          key={layer.sha256}
          href={layer.preview}
          onLoad={layer === image ? () => setPainted(layer) : undefined}
          visibility={layer.sha256 === painted?.sha256 ? "visible" : "hidden"}
          x={left}
          y={top}
          width={scaledWidth}
          height={scaledHeight}
          preserveAspectRatio="none"
        />
      ))}
      {items.map(({ index, x, y, width, height, label, score }) => {
        const active = selection?.active === index;
        const dimmed = selection?.active !== undefined && !active;
        const caption = label + " " + percent(score);
        const full = (caption.length * 7.3 + 14) * scale;
        const compact = (items.length > 8 && !active) || full > scaledWidth;
        const text = compact ? String(index + 1) : caption;
        const w = compact ? (text.length * 7.3 + 13) * scale : full;
        const h = 20 * scale;
        const tx = Math.min(x, left + scaledWidth - w);
        const ty = y - h >= top ? y - h : Math.min(y, top + scaledHeight - h);
        return (
          <g
            key={index}
            visibility={ready ? "visible" : "hidden"}
            className={"detection-box " + color(index) + (active ? " active" : dimmed ? " dimmed" : "")}
            onPointerEnter={() => selection?.hover(index)}
            onPointerLeave={() => selection?.hover()}
            onClick={() => selection?.select(index)}
          >
            <title>{caption}</title>
            <rect
              className="object-outline"
              x={x}
              y={y}
              width={width}
              height={height}
              vectorEffect="non-scaling-stroke"
            />
            {w <= scaledWidth && h <= scaledHeight && (
              <g className="box-tag">
                <rect x={tx} y={ty} width={w} height={h} rx={2 * scale} />
                <text
                  x={tx + w / 2}
                  y={ty + h / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={12 * scale}
                >
                  {text}
                </text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function ImagePreview({ image }: { image: ImageView }) {
  return (
    <div className="image-preview">
      <Overlay key={image.sha256} image={image} items={[]} />
    </div>
  );
}

const milliseconds = (n: number) => (n < 0.01 && n > 0 ? "<0.01" : n.toFixed(2));

function Timings({ timings }: { timings: number[] }) {
  const sorted = [...timings].sort((a, b) => a - b);
  const mean = timings.reduce((sum, n) => sum + n, 0) / timings.length;
  // Nearest-rank P95 is the largest of five measured samples.
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]!;
  return (
    <>
      <div className="latency-series">
        <div className="row">
          <strong>Latency (ms)</strong>
          <span className="muted">5 samples after 1 warm-up</span>
        </div>
        <ol aria-label="Latency samples in milliseconds">
          {timings.map((n, i) => (
            <li key={i}>
              <svg aria-hidden="true" viewBox="0 0 32 64" preserveAspectRatio="none">
                <rect x="1" y={64 * (1 - n / p95)} width="30" height={(64 * n) / p95} rx="2" />
              </svg>
              {milliseconds(n)}
            </li>
          ))}
        </ol>
      </div>
      <dl className="device-facts image-metrics">
        <div>
          <dt>Mean latency</dt>
          <dd>{milliseconds(mean)} ms</dd>
        </div>
        <div title="Nearest-rank 95th percentile">
          <dt>P95 latency</dt>
          <dd>{milliseconds(p95)} ms</dd>
        </div>
        <div>
          <dt>Min latency</dt>
          <dd>{milliseconds(sorted[0]!)} ms</dd>
        </div>
        <div title="1,000 / mean latency in milliseconds">
          <dt>Estimated FPS</dt>
          <dd>{mean > 0 ? (1000 / mean).toFixed(1) : "—"}</dd>
        </div>
      </dl>
    </>
  );
}

export function ImageResults({
  image,
  boxes,
  timings,
}: {
  image: ImageView;
  boxes: DetectionBox[];
  timings: number[];
}) {
  return (
    <DetectionView image={image} boxes={boxes}>
      <Timings timings={timings} />
    </DetectionView>
  );
}

export function DetectionView({
  image,
  boxes,
  children,
  live = false,
}: {
  image: ImageView;
  boxes: DetectionBox[];
  children: ReactNode;
  live?: boolean;
}) {
  const [threshold, setThreshold] = useState(25);
  const [selected, setSelected] = useState<number>();
  const [hovered, setHovered] = useState<number>();
  const visible = regions(image, boxes);
  const items = visible.filter((box) => box.score >= threshold / 100);
  const focused = hovered ?? selected;
  const selection: Selection = {
    active: items.some((box) => box.index === focused) ? focused : undefined,
    hover: setHovered,
    select: (index) => setSelected(selected === index ? undefined : index),
  };
  return (
    <div
      className="image-grid"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setSelected(undefined);
          setHovered(undefined);
        }
      }}
    >
      <Overlay image={image} items={items} selection={selection} />
      <div className="detection-list">
        <div className="row">
          <strong>Detections</strong>
          <span role={live ? undefined : "status"} className="muted">
            {items.length} of {boxes.length} shown
          </span>
        </div>
        <label className="confidence-filter" title="Filter visible boxes without running inference again">
          <span>Minimum confidence</span>
          <output>{threshold}%</output>
          <input
            type="range"
            min={25}
            max={100}
            value={threshold}
            step={1}
            aria-label="Minimum display confidence"
            aria-valuetext={threshold + "%"}
            onChange={(e) => {
              setThreshold(e.currentTarget.valueAsNumber);
              setSelected(undefined);
              setHovered(undefined);
            }}
          />
        </label>
        <ol aria-label="Visible detections">
          {items.map(({ index, label, score }) => (
            <li key={index}>
              <button
                aria-pressed={selected === index}
                className={color(index) + (selection.active === index ? " active" : "")}
                onPointerEnter={() => setHovered(index)}
                onPointerLeave={() => setHovered(undefined)}
                onFocus={() => setHovered(index)}
                onBlur={() => setHovered(undefined)}
                onClick={() => selection.select(index)}
              >
                <span>{index + 1}</span>
                <strong>{label}</strong>
                <span>{percent(score)}</span>
              </button>
            </li>
          ))}
        </ol>
        {!items.length && (
          <p className="muted">
            {!boxes.length
              ? "No objects detected."
              : visible.length
                ? "No detections meet this confidence."
                : "No boxes overlap the image."}
          </p>
        )}
        {visible.length !== boxes.length && !!visible.length && (
          <div className="muted">Boxes entirely in padding are hidden.</div>
        )}
      </div>
      {children}
    </div>
  );
}
