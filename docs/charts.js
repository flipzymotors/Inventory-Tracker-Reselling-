const NS = "http://www.w3.org/2000/svg";

// Groups dated events into days (short periods) or months (long ones).
export function bucketize(events, range) {
  const iso = (d) => new Date((d - 25569) * 86400000).toISOString();
  const days = range[0] !== null && range[1] !== null && range[1] - range[0] <= 62;
  const key = (d) => (days ? iso(d).slice(5, 10) : iso(d).slice(0, 7));
  if (!events.length) return { labels: [], key };
  const dates = events.map((e) => e.date);
  const lo = range[0] ?? Math.min(...dates), hi = range[1] ?? Math.max(...dates);
  let labels = [];
  if (days) for (let d = lo; d <= hi; d++) labels.push(key(d));
  else {
    const month = (d) => Number(iso(d).slice(0, 4)) * 12 + Number(iso(d).slice(5, 7)) - 1;
    for (let m = month(lo); m <= month(hi); m++) labels.push(`${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}`);
    labels = labels.slice(-36);
  }
  return { labels, key };
}

export function bars(doc, title, labels, series) {
  const W = 640, H = 250, L = 56, R = 8, T = 12, B = 40;
  const all = series.flatMap((s) => s.values);
  const max = Math.max(0, ...all), min = Math.min(0, ...all), span = max - min || 1;
  const y = (v) => T + ((max - v) / span) * (H - T - B);
  const make = (tag, attrs, text) => {
    const e = doc.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const svg = make("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": title, width: "100%" });
  const group = (W - L - R) / Math.max(1, labels.length), bar = (group * 0.8) / series.length, step = Math.ceil(labels.length / 8);
  const text = (x, yy, s, anchor = "start") => make("text", { x, y: yy, fill: "currentColor", "font-size": 11, "text-anchor": anchor }, s);
  svg.append(make("line", { x1: L, x2: W - R, y1: y(0), y2: y(0), stroke: "currentColor", opacity: 0.4 }),
    text(4, T + 8, `$${Math.round(max / 100)}`), text(4, H - B, `$${Math.round(min / 100)}`));
  labels.forEach((label, n) => {
    series.forEach((s, k) => {
      const v = s.values[n];
      const r = make("rect", { x: L + n * group + group * 0.1 + k * bar, y: y(Math.max(v, 0)), width: Math.max(1, bar - 1), height: Math.max(0.5, Math.abs(y(v) - y(0))), fill: s.color });
      r.append(make("title", {}, `${label}: ${s.name} $${(v / 100).toFixed(2)}`));
      svg.append(r);
    });
    if (n % step === 0) svg.append(text(L + n * group + group / 2, H - 22, label, "middle"));
  });
  series.forEach((s, k) => svg.append(make("rect", { x: L + k * 130, y: H - 12, width: 9, height: 9, fill: s.color }), text(L + k * 130 + 13, H - 4, s.name)));
  return svg;
}
