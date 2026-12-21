// TA motion: exports. Every file is rendered frame by frame from the engine (never screen-recorded), so it is clean and repeatable.
//   TAExport.run(ta, kind, {bg, onProgress}) -> Promise<{blob, ext}>     kind: 'video' | 'gif' | 'webm'
// 'video' = MP4 (H.264) on the chosen background, exact timing. Falls back to WebM where the browser cannot encode MP4.
// 'webm'  = transparent WebM (Chrome and Edge only).   'gif' = looping GIF on the chosen background.
window.TAExport = (function () {
  'use strict';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const even = n => Math.max(2, n & ~1);

  // Steps the engine through one export and hands each finished frame to `each`.
  async function walk(ta, fps, seconds, each, onProgress) {
    const was = ta.playing; ta.play(false);
    try {
      if (ta.prep) ta.prep(fps);
      const n = Math.max(1, Math.round(seconds * fps));
      for (let i = 0; i < n; i++) { ta.frame(i / fps); await each(ta.canvas, i, n); if (onProgress) onProgress((i + 1) / n); if (i % 4 === 3) await sleep(0); }
    } finally { ta.play(was); }
  }
  const paint = (g, src, W, H, bg) => { g.clearRect(0, 0, W, H); if (bg) { g.fillStyle = bg; g.fillRect(0, 0, W, H); } g.drawImage(src, 0, 0, W, H); };
  const length = ta => { const l = ta.loop || 6; return l < 4 ? l * Math.ceil(4 / l) : l; };   // short loops repeat to about 4 s

  // ---------- MP4 through WebCodecs: exact frame times
  async function mp4(ta, o) {
    const W = even(ta.canvas.width), H = even(ta.canvas.height), fps = ta.fps || 24;
    const cfg = { codec: 'avc1.640028', width: W, height: H, bitrate: 12e6, framerate: fps };
    if (!window.VideoEncoder || !window.Mp4Muxer || !(await VideoEncoder.isConfigSupported(cfg)).supported) return null;
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    const muxer = new Mp4Muxer.Muxer({ target: new Mp4Muxer.ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H }, fastStart: 'in-memory' });
    let fail = null; const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: e => { fail = e; } });
    enc.configure(cfg);
    await walk(ta, fps, length(ta), async (src, i) => {
      if (fail) throw fail; paint(g, src, W, H, o.bg || '#ffffff');
      const f = new VideoFrame(c, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) }); enc.encode(f, { keyFrame: i % (fps * 2) === 0 }); f.close();
      while (enc.encodeQueueSize > 6) await sleep(8);
    }, o.onProgress);
    await enc.flush(); if (fail) throw fail; muxer.finalize();
    return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), ext: 'mp4' };
  }

  // ---------- WebM through the browser's recorder (keeps transparency in Chrome and Edge)
  function webmType(alpha) { if (!window.MediaRecorder) return null; return ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)) || null; }
  async function webm(ta, o, alpha) {
    const type = webmType(alpha); if (!type) throw new Error('This browser cannot make WebM files. Use Chrome or Edge.');
    const W = even(ta.canvas.width), H = even(ta.canvas.height); let fps = ta.fps || 24;
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    const stream = c.captureStream(0), track = stream.getVideoTracks()[0], rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 14e6 }), parts = [];
    rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
    const done = new Promise(r => { rec.onstop = r; });
    // The recorder stamps frames with the real clock, so frames have to reach it on time. Time a few frames first:
    // if the engine is slower than real time, render every frame up front and then play them into the recorder.
    const was = ta.playing; ta.play(false); let t0 = performance.now(); for (let i = 0; i < 4; i++) { ta.frame(i / fps); g.drawImage(ta.canvas, 0, 0, W, H); g.getImageData(0, 0, 1, 1); } const cost = (performance.now() - t0) / 4; ta.play(was);
    const slow = cost > 600 / fps; if (slow) fps = Math.min(fps, 18);
    const push = async (src, due) => { paint(g, src, W, H, alpha ? null : (o.bg || '#ffffff')); track.requestFrame ? track.requestFrame() : stream.requestFrame && stream.requestFrame(); const wait = due - performance.now(); if (wait > 0) await sleep(wait); };
    if (slow) {
      const held = [];
      await walk(ta, fps, length(ta), async src => { held.push(await createImageBitmap(src)); }, p => o.onProgress && o.onProgress(p * .7));
      rec.start(); paint(g, held[0], W, H, alpha ? null : (o.bg || '#ffffff')); await sleep(60); t0 = performance.now();
      for (let i = 0; i < held.length; i++) { await push(held[i], t0 + (i + 1) * 1000 / fps); held[i].close(); if (o.onProgress) o.onProgress(.7 + .3 * (i + 1) / held.length); }
    } else {
      rec.start(); await sleep(60); t0 = performance.now();
      await walk(ta, fps, length(ta), (src, i) => push(src, t0 + (i + 1) * 1000 / fps), o.onProgress);
    }
    await sleep(120); rec.stop(); await done; stream.getTracks().forEach(t => t.stop());
    return { blob: new Blob(parts, { type: 'video/webm' }), ext: 'webm' };
  }

  // ---------- Transparent WebM with exact frame times: colour and transparency are encoded as two VP9 streams through WebCodecs
  // and written into one WebM file by the small muxer below (the same layout ffmpeg produces: AlphaMode 1, alpha in BlockAdditions).
  const VP9 = 'vp09.00.40.08';
  const cat = list => { let n = 0; for (const a of list) n += a.length; const o = new Uint8Array(n); let p = 0; for (const a of list) { o.set(a, p); p += a.length; } return o; };
  const esize = n => n < 127 ? [0x80 | n] : n < 16383 ? [0x40 | n >> 8, n & 255] : n < 2097151 ? [0x20 | n >> 16, n >> 8 & 255, n & 255] : n < 268435455 ? [0x10 | n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255] : [0x01, 0, 0, 0, n >>> 24 & 255, n >> 16 & 255, n >> 8 & 255, n & 255];
  const E = (id, body) => { const b = body instanceof Uint8Array ? body : cat(body); return cat([Uint8Array.from(id), Uint8Array.from(esize(b.length)), b]); };
  const U = n => { const o = []; do { o.unshift(n % 256); n = Math.floor(n / 256); } while (n > 0); return Uint8Array.from(o); };
  const S = t => Uint8Array.from(t, c => c.charCodeAt(0));
  const F64 = v => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, v); return new Uint8Array(b.buffer); };
  function muxAlphaWebm(W, H, fps, colour, alpha) {
    const ms = i => Math.round(i * 1000 / fps), clusters = []; let cur = null, base = 0;
    for (let i = 0; i < colour.length; i++) {
      if (colour[i].key || ms(i) - base > 30000) { if (cur) clusters.push(E([0x1F, 0x43, 0xB6, 0x75], cur)); base = ms(i); cur = [E([0xE7], U(base))]; }
      const rel = ms(i) - base, head = Uint8Array.from([0x81, rel >> 8 & 255, rel & 255, 0]), kids = [E([0xA1], cat([head, colour[i].data])), E([0x75, 0xA1], [E([0xA6], [E([0xEE], U(1)), E([0xA5], alpha[i].data)])])];
      if (!colour[i].key) { const d = ms(i - 1) - ms(i) + 65536; kids.push(E([0xFB], Uint8Array.from([d >> 8 & 255, d & 255]))); }
      cur.push(E([0xA0], kids));
    }
    if (cur) clusters.push(E([0x1F, 0x43, 0xB6, 0x75], cur));
    const head = E([0x1A, 0x45, 0xDF, 0xA3], [E([0x42, 0x86], U(1)), E([0x42, 0xF7], U(1)), E([0x42, 0xF2], U(4)), E([0x42, 0xF3], U(8)), E([0x42, 0x82], S('webm')), E([0x42, 0x87], U(4)), E([0x42, 0x85], U(2))]);
    const info = E([0x15, 0x49, 0xA9, 0x66], [E([0x2A, 0xD7, 0xB1], U(1000000)), E([0x4D, 0x80], S('TA motion')), E([0x57, 0x41], S('TA motion')), E([0x44, 0x89], F64(colour.length * 1000 / fps))]);
    const tracks = E([0x16, 0x54, 0xAE, 0x6B], [E([0xAE], [E([0xD7], U(1)), E([0x73, 0xC5], U(1)), E([0x83], U(1)), E([0x9C], U(0)), E([0x86], S('V_VP9')), E([0x23, 0xE3, 0x83], U(Math.round(1e9 / fps))), E([0x55, 0xEE], U(1)),
      E([0xE0], [E([0xB0], U(W)), E([0xBA], U(H)), E([0x53, 0xC0], U(1))])])]);
    return new Blob([head, E([0x18, 0x53, 0x80, 0x67], [info, tracks, ...clusters])], { type: 'video/webm' });
  }
  async function alphaWebm(ta, o) {
    const W = even(ta.canvas.width), H = even(ta.canvas.height), fps = ta.fps || 24;
    const cfg = b => ({ codec: VP9, width: W, height: H, bitrate: b, framerate: fps });
    if (!window.VideoEncoder || !(await VideoEncoder.isConfigSupported(cfg(8e6))).supported) return null;
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true });
    const mk = () => { const x = document.createElement('canvas'); x.width = W; x.height = H; return x; }, cc = mk(), ac = mk(), cg = cc.getContext('2d'), ag = ac.getContext('2d');
    const colour = [], alpha = []; let fail = null;
    const enc = (list, bitrate) => { const e = new VideoEncoder({ output: ch => { const d = new Uint8Array(ch.byteLength); ch.copyTo(d); list.push({ data: d, key: ch.type === 'key' }); }, error: err => { fail = err; } }); e.configure(cfg(bitrate)); return e; };
    const ce = enc(colour, 9e6), ae = enc(alpha, 3e6);
    await walk(ta, fps, length(ta), async (src, i) => {
      if (fail) throw fail; paint(g, src, W, H, null);
      // split the frame into plain colour (not darkened by its own transparency) and a grey picture of the transparency
      const im = g.getImageData(0, 0, W, H), d = im.data, am = new ImageData(W, H), a = am.data;
      for (let p = 0; p < d.length; p += 4) { const v = d[p + 3]; a[p] = a[p + 1] = a[p + 2] = v; a[p + 3] = 255; if (v) d[p + 3] = 255; else { d[p] = d[p + 1] = d[p + 2] = 0; d[p + 3] = 255; } }
      cg.putImageData(im, 0, 0); ag.putImageData(am, 0, 0);
      const t = { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) }, key = { keyFrame: i % (fps * 2) === 0 };
      const f1 = new VideoFrame(cc, t), f2 = new VideoFrame(ac, t); ce.encode(f1, key); ae.encode(f2, key); f1.close(); f2.close();
      while (ce.encodeQueueSize > 4 || ae.encodeQueueSize > 4) await sleep(8);
    }, o.onProgress);
    await Promise.all([ce.flush(), ae.flush()]); if (fail) throw fail;
    if (colour.length !== alpha.length || !colour.length) throw new Error('The encoder returned an incomplete file.');
    for (let i = 0; i < colour.length; i++) if (colour[i].key && !alpha[i].key) return null;   // streams out of step: use the recorder instead
    return { blob: muxAlphaWebm(W, H, fps, colour, alpha), ext: 'webm' };
  }

  // ---------- GIF: one shared 256-colour palette, LZW, loops forever
  class Bytes { constructor() { this.b = new Uint8Array(1 << 20); this.n = 0; } need(k) { if (this.n + k > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); nb.set(this.b); this.b = nb; } }
    byte(v) { this.need(1); this.b[this.n++] = v; } u16(v) { this.byte(v & 255); this.byte(v >> 8 & 255); } str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); } put(a, k) { this.need(k); this.b.set(a.subarray(0, k), this.n); this.n += k; } }
  function lzw(pix, out) {
    const CLEAR = 256, EOI = 257; out.byte(8);
    let size = 9, next = 258, dict = new Map(), cur = 0, bits = 0, bn = 0; const blk = new Uint8Array(255);
    const emit = c => { cur |= c << bits; bits += size; while (bits >= 8) { blk[bn++] = cur & 255; cur >>>= 8; bits -= 8; if (bn === 255) { out.byte(255); out.put(blk, 255); bn = 0; } } };
    emit(CLEAR); let p = pix[0];
    for (let i = 1; i < pix.length; i++) {
      const k = pix[i], key = p << 8 | k, v = dict.get(key);
      if (v !== undefined) p = v;
      else { emit(p); if (next === 4096) { emit(CLEAR); dict = new Map(); size = 9; next = 258; } else { if (next >= (1 << size)) size++; dict.set(key, next++); } p = k; }
    }
    emit(p); emit(EOI); if (bits > 0) { blk[bn++] = cur & 255; if (bn === 255) { out.byte(255); out.put(blk, 255); bn = 0; } }
    if (bn) { out.byte(bn); out.put(blk, bn); } out.byte(0);
  }
  // median cut over a 15-bit colour histogram
  function palette(hist, max) {
    const cells = []; for (let i = 0; i < 32768; i++) if (hist[i]) cells.push(i);
    const ch = [c => c >> 10 & 31, c => c >> 5 & 31, c => c & 31];
    const box = list => { const lo = [31, 31, 31], hi = [0, 0, 0]; let w = 0; for (const c of list) { w += hist[c]; for (let k = 0; k < 3; k++) { const v = ch[k](c); if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } } const r = hi.map((h, k) => h - lo[k]); return { list, w, axis: r.indexOf(Math.max(...r)), range: Math.max(...r) }; };
    let boxes = [box(cells)];
    while (boxes.length < max) {
      let bi = -1, best = 0; boxes.forEach((b, i) => { const s = b.list.length > 1 ? b.w * (b.range + 1) : 0; if (s > best) { best = s; bi = i; } }); if (bi < 0) break;
      const b = boxes[bi], f = ch[b.axis]; b.list.sort((x, y) => f(x) - f(y)); let acc = 0, cut = 1; for (let i = 0; i < b.list.length - 1; i++) { acc += hist[b.list[i]]; if (acc >= b.w / 2) { cut = i + 1; break; } cut = i + 1; }
      boxes.splice(bi, 1, box(b.list.slice(0, cut)), box(b.list.slice(cut)));
    }
    const pal = new Uint8Array(768); boxes.forEach((b, i) => { let r = 0, g = 0, bl = 0; for (const c of b.list) { const w = hist[c]; r += ch[0](c) * w; g += ch[1](c) * w; bl += ch[2](c) * w; } const w = b.w || 1; pal[i * 3] = Math.round(r / w * 255 / 31); pal[i * 3 + 1] = Math.round(g / w * 255 / 31); pal[i * 3 + 2] = Math.round(bl / w * 255 / 31); });
    return { pal, count: boxes.length };
  }
  async function gif(ta, o) {
    const fps = 12.5, sc = Math.min(1, 640 / ta.canvas.width), W = Math.round(ta.canvas.width * sc), H = Math.round(ta.canvas.height * sc);
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true });
    const frames = [], hist = new Uint32Array(32768), clear = !o.bg;   // no background: see-through pixels use palette slot 255
    await walk(ta, fps, ta.loop || 6, async (src, i) => {
      paint(g, src, W, H, clear ? null : o.bg); const d = g.getImageData(0, 0, W, H).data, q = new Uint16Array(W * H);
      for (let p = 0, j = 0; p < q.length; p++, j += 4) { if (clear && d[j + 3] < 128) { q[p] = 32768; continue; } const v = (d[j] >> 3) << 10 | (d[j + 1] >> 3) << 5 | d[j + 2] >> 3; q[p] = v; if ((p + i) % 3 === 0) hist[v]++; }
      frames.push(q);
    }, p => o.onProgress && o.onProgress(p * .6));
    const { pal, count } = palette(hist, clear ? 255 : 256), lut = new Int16Array(32769).fill(-1); lut[32768] = 255;
    const near = v => { const r = (v >> 10 & 31) * 255 / 31, gg = (v >> 5 & 31) * 255 / 31, b = (v & 31) * 255 / 31; let bi = 0, bd = 1e9; for (let i = 0; i < count; i++) { const dr = pal[i * 3] - r, dg = pal[i * 3 + 1] - gg, db = pal[i * 3 + 2] - b, dd = dr * dr * 2 + dg * dg * 4 + db * db * 3; if (dd < bd) { bd = dd; bi = i; } } return bi; };
    const out = new Bytes(); out.str('GIF89a'); out.u16(W); out.u16(H); out.byte(0xF7); out.byte(0); out.byte(0); out.put(pal, 768);
    out.byte(0x21); out.byte(0xFF); out.byte(11); out.str('NETSCAPE2.0'); out.byte(3); out.byte(1); out.u16(0); out.byte(0);
    const idx = new Uint8Array(W * H);
    for (let f = 0; f < frames.length; f++) {
      const q = frames[f]; for (let p = 0; p < q.length; p++) { let k = lut[q[p]]; if (k < 0) k = lut[q[p]] = near(q[p]); idx[p] = k; }
      out.byte(0x21); out.byte(0xF9); out.byte(4); out.byte(clear ? 0x09 : 0); out.u16(Math.round(100 / fps)); out.byte(clear ? 255 : 0); out.byte(0);
      out.byte(0x2C); out.u16(0); out.u16(0); out.u16(W); out.u16(H); out.byte(0); lzw(idx, out);
      if (o.onProgress) o.onProgress(.6 + .4 * (f + 1) / frames.length); if (f % 3 === 2) await sleep(0);
    }
    out.byte(0x3B);
    return { blob: new Blob([out.b.subarray(0, out.n)], { type: 'image/gif' }), ext: 'gif' };
  }

  // ---------- a plain ZIP (no compression) so an edited export can travel with its settings file
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = u => { let c = 0xFFFFFFFF; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  async function zip(files) {   // files: [{name, data: Blob | string}]
    const enc = new TextEncoder(), parts = [], central = []; let off = 0;
    const le = (n, v) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = v / Math.pow(256, i) & 255; return b; };
    for (const f of files) {
      const u = typeof f.data === 'string' ? enc.encode(f.data) : new Uint8Array(await f.data.arrayBuffer()), name = enc.encode(f.name), crc = crc32(u);
      const head = cat([le(4, 0x04034b50), le(2, 20), le(2, 0x0800), le(2, 0), le(2, 0), le(2, 0x21), le(4, crc), le(4, u.length), le(4, u.length), le(2, name.length), le(2, 0), name]);
      central.push(cat([le(4, 0x02014b50), le(2, 20), le(2, 20), le(2, 0x0800), le(2, 0), le(2, 0), le(2, 0x21), le(4, crc), le(4, u.length), le(4, u.length), le(2, name.length), le(2, 0), le(2, 0), le(2, 0), le(2, 0), le(4, 0), le(4, off), name]));
      parts.push(head, u); off += head.length + u.length;
    }
    const cd = cat(central); parts.push(cd, cat([le(4, 0x06054b50), le(2, 0), le(2, 0), le(2, files.length), le(2, files.length), le(4, cd.length), le(4, off), le(2, 0)]));
    return new Blob(parts, { type: 'application/zip' });
  }

  async function run(ta, kind, o) {
    o = o || {};
    if (kind === 'gif') return gif(ta, o);
    if (kind === 'webm') return (await alphaWebm(ta, o)) || webm(ta, o, true);
    return (await mp4(ta, o)) || webm(ta, o, false);
  }
  const chromium = () => !!window.chrome || /Chrome|Chromium|Edg\//.test(navigator.userAgent);
  return { run, zip, canAlpha: async () => { try { if (window.VideoEncoder && (await VideoEncoder.isConfigSupported({ codec: VP9, width: 1280, height: 720, bitrate: 8e6, framerate: 24 })).supported) return true; } catch (e) {} return chromium() && !!webmType(true); } };
})();
