// Fallback v6: typed-array Myers, exact oracle tie-break, int line ids.
// Used only when the WebAssembly module declines a case, so it runs
// rarely; it still has to be exactly makefun-diff's answer on every
// input, including the adversarial ones the module refuses.
const KEEP = 0, DEL = 1, INS = 2;

function splitLines(text, table) {
  const pieces = text.split('\n');
  let total = pieces.length;
  if (total > 0 && pieces[total - 1] === '') total--;
  const ids = new Int32Array(total);
  const lastNL = text.length > 0 && text.charCodeAt(text.length - 1) === 10;
  for (let i = 0; i < total; i++) {
    let base = table.get(pieces[i]);
    if (base === undefined) { base = table.size; table.set(pieces[i], base); }
    ids[i] = base * 2 + ((i < total - 1 || lastNL) ? 1 : 0);
  }
  return { pieces, ids, total, lastNL };
}

// Myers forward with full V history; returns runs [{kind,count}] for
// the middle region a[0..n), b[0..m) (ids). kind: 0 keep, 1 del, 2 ins.
function myersRuns(a, b, n, m) {
  if (n === 0) return m === 0 ? [] : [{ kind: INS, count: m }];
  if (m === 0) return [{ kind: DEL, count: n }];
  // V rows: row d starts at off(d)=d*(d+1)/2, has d+1 entries, k=-d..d step 2.
  let V = new Int32Array(1 << 20);
  const off = (d) => (d * (d + 1)) >> 1;
  const grow = (d) => {
    const need = off(d) + d + 1;
    if (need <= V.length) return;
    let size = V.length;
    while (size < need) size *= 2;
    const bigger = new Int32Array(size);
    bigger.set(V);
    V = bigger;
  };
  // d = 0 snake
  let x = -1, y = -1;
  while (x + 1 < n && y + 1 < m && a[x + 1] === b[y + 1]) { x++; y++; }
  V[0] = x;
  let D = -1;
  if (x + 1 >= n && y + 1 >= m) {
    D = 0;
  } else {
    outer:
    for (let d = 1; ; d++) {
      grow(d);
      const row = off(d), prev = off(d - 1);
      for (let k = -d; k <= d; k += 2) {
        const at = row + ((k + d) >> 1);
        let fromDel = -2, fromIns = -2;
        if (k > -d) fromDel = V[prev + ((k + d - 2) >> 1)];
        if (k < d) fromIns = V[prev + ((k + d) >> 1)];
        const okDel = fromDel !== -2 && fromDel + 1 < n;
        const okIns = fromIns !== -2 && fromIns - k < m;
        if (!okDel && !okIns) { V[at] = -2; continue; }
        const viaDel = okDel ? fromDel + 1 : -2;
        const viaIns = okIns ? fromIns : -2;
        if (viaDel >= viaIns) { x = fromDel + 1; y = x - k; }
        else { x = fromIns; y = x - k; }
        while (x + 1 < n && y + 1 < m && a[x + 1] === b[y + 1]) { x++; y++; }
        V[at] = x;
        if (x + 1 >= n && y + 1 >= m) { D = d; break outer; }
      }
    }
  }
  // Backtrack into reversed segments, merging same-kind neighbours.
  const segs = [];
  const emit = (kind, count) => {
    if (count <= 0) return;
    const tail = segs[segs.length - 1];
    if (tail && tail.kind === kind) tail.count += count;
    else segs.push({ kind, count });
  };
  x = n - 1; y = m - 1;
  let d = D, k = n - m;
  while (d > 0) {
    const prev = off(d - 1);
    let fromDel = -2, fromIns = -2;
    if (k > -d) fromDel = V[prev + ((k + d - 2) >> 1)];
    if (k < d) fromIns = V[prev + ((k + d) >> 1)];
    const okDel = fromDel !== -2 && fromDel + 1 < n;
    const okIns = fromIns !== -2 && fromIns - k < m;
    const viaDel = okDel ? fromDel + 1 : -2;
    const viaIns = okIns ? fromIns : -2;
    let xEdit, yEdit, kind;
    if (viaDel >= viaIns) { xEdit = fromDel + 1; yEdit = xEdit - k; kind = DEL; }
    else { xEdit = fromIns; yEdit = xEdit - k; kind = INS; }
    emit(KEEP, x - xEdit);
    emit(kind, 1);
    if (kind === DEL) { x = fromDel; y = yEdit; k = k - 1; }
    else { x = fromIns; y = yEdit - 1; k = k + 1; }
    d--;
  }
  emit(KEEP, x + 1);
  segs.reverse();
  return segs;
}

function writeLine(out, op, pieces, i, lastNL, total) {
  out.push(op, pieces[i]);
  if (i < total - 1 || lastNL) out.push('\n');
  else out.push('\n%\n');
}

export function run(input) {
  const table = new Map();
  const A = splitLines(input.old, table);
  const B = splitLines(input.new, table);
  const a = A.ids, b = B.ids, n = A.total, m = B.total;
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const mid = myersRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix), n - prefix - suffix, m - prefix - suffix);
  for (const r of mid) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });
  // Changes + hunks (oracle structure).
  const changes = [];
  let o = 0, p = 0, deleted = 0, inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) { c = { o, p, dels: 0, ins: 0 }; changes.push(c); }
    if (r.kind === DEL) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0], last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) writeLine(out, '=', A.pieces, at, A.lastNL, n);
      for (let i = 0; i < c.dels; i++) writeLine(out, '-', A.pieces, c.o + i, A.lastNL, n);
      for (let i = 0; i < c.ins; i++) writeLine(out, '+', B.pieces, c.p + i, B.lastNL, m);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) writeLine(out, '=', A.pieces, at, A.lastNL, n);
  }
  return out.join('');
}
