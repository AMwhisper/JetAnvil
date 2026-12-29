type Props = {
  value: number | string;
  format?: "full" | "clock" | "milliseconds";
  className?: string;
  prefix?: string;
};

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

// Use the desktop webview's zone at the time of the event, including any DST offset.
export function LocalTime({ value, format = "full", className, prefix }: Props) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return <span className={className}>Date unknown</span>;

  const iso = date.toISOString();
  const day = `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const local = day + " " + clock;
  const offset = -date.getTimezoneOffset();
  const minutes = Math.abs(offset);
  const zone = `UTC${offset < 0 ? "-" : "+"}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  return (
    <time className={className} dateTime={iso} title={`${local} ${zone} · ${iso}`}>
      {prefix}
      {format === "full" ? local : clock}
      {format === "milliseconds" && "." + pad(date.getMilliseconds(), 3)}
    </time>
  );
}
