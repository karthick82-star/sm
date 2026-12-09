export const PAGE_SIZE = 10;

export const tsMs = (ts) => (ts?.seconds ? ts.seconds * 1000 : 0);

export const dkey = (ts) => (ts?.seconds ? new Date(ts.seconds * 1000).toLocaleDateString("en-CA") : null);

export const fmtDate = (ts) => (ts?.seconds ? new Date(ts.seconds * 1000).toLocaleString() : "—");

export function inRange(ts, range) {
  if (range === "all") return true;
  const ms = tsMs(ts);
  if (!ms) return false;
  const days = range === "7d" ? 7 : range === "30d" ? 30 : 90;
  return ms >= Date.now() - days * 86400000;
}

export function growthPct(items, getVal = () => 1, days = 30) {
  const now = Date.now();
  const curStart = now - days * 86400000;
  const prevStart = now - days * 2 * 86400000;
  let cur = 0;
  let prev = 0;
  items.forEach((x) => {
    const ms = tsMs(x.createdAt);
    if (ms >= curStart) cur += getVal(x);
    else if (ms >= prevStart) prev += getVal(x);
  });
  if (!prev) return cur > 0 ? 100 : 0;
  return Math.round(((cur - prev) / prev) * 100);
}

export function downloadCsv(rows, name) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const esc = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const text = [keys.join(","), ...rows.map((r) => keys.map((k) => esc(r[k])).join(","))].join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = name;
  a.click();
}
