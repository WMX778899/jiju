/**
 * AniList 点击流体效果（线框流体）
 * ------------------------------------------------------------
 * 点击内容时，流体沿着内容原本就有的圆角线框向外延伸：
 *   · 从离点击点最近的线框位置「滴落」，一分为二，沿边框顺、逆时针同时流动
 *   · 流头拖一条渐细的液态尾迹（白青 → 青 → 蓝 → 紫 → 粉），线带宽轻微起伏
 *   · 两股在对侧汇合时闪一下，随后整圈线框像水面一样起伏着泛光、淡出
 *   · 被点元素外若还有带线框的容器（弹窗 / 顶栏 / 统计项外框…），
 *     外圈会接着从点击位置再流一圈 —— 顺着原有布局的线框逐层延伸
 *
 * 路径直接取元素 getBoundingClientRect() + 计算后的 border-radius，不改任何布局；
 * 配色读 CSS 变量：内容页（body.theme-blue）用 --holo-1..4 虹彩，
 * 门禁页没有这组变量时回落到 --accent-* 淡紫系（与 particles.js 约定一致）。
 *
 * 性能约定（同 particles.js）：
 *   · 画布 fixed 全屏、pointer-events:none，不拦任何点击；
 *   · 平时不跑 rAF：只有流体存在时才逐帧绘制，播完自动停；
 *   · 低配设备（触屏 / 窄屏）减少分段数量、最多两层线框，DPR 封顶 2；
 *   · prefers-reduced-motion: reduce 时不生成任何效果。
 */
(function () {
  'use strict';

  if (window.__fluidClick) return;

  var TAU = Math.PI * 2;
  var reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  // 参与「线框流体」的布局元件：从点击目标向上就近匹配，内层流完接着流外层
  var FRAME_SELECTOR = [
    '.card', '.card-delete-btn', '.stat-item', '.fd-trigger', '.stat-search',
    '.header-btn', '.sync-status', '.header-content', '.form-input', '.btn',
    '.modal-content', '.undo-btn', '.toast', '.fab', '.gate-input', '.gate-btn',
    '.gate-box', '.empty-icon'
  ].join(', ');

  // ============================================================
  // 颜色工具
  // ============================================================

  // 支持 #rgb / #rrggbb / rgb(r,g,b) / rgba(...)，统一解析成 [r,g,b]
  function parseColor(str) {
    if (!str) return null;
    str = String(str).trim();
    if (!str) return null;
    if (str.charAt(0) === '#') {
      var hex = str.slice(1);
      if (hex.length === 3) {
        hex = hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
      }
      if (hex.length < 6) return null;
      var n = parseInt(hex.slice(0, 6), 16);
      if (isNaN(n)) return null;
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    var m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (m) return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])];
    return null;
  }

  // 读取「r, g, b」分量变量（如 --accent-rgb: 168, 85, 247）
  function parseTriplet(str) {
    if (!str) return null;
    var parts = String(str).split(',').map(function (s) { return parseFloat(s); });
    if (parts.length >= 3 && parts.slice(0, 3).every(function (v) { return isFinite(v); })) {
      return [Math.round(parts[0]), Math.round(parts[1]), Math.round(parts[2])];
    }
    return null;
  }

  function rgba(color, alpha) {
    var a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
    return 'rgba(' + color[0] + ',' + color[1] + ',' + color[2] + ',' + a.toFixed(3) + ')';
  }

  function mixColor(a, b, t) {
    return [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
      Math.round(a[2] + (b[2] - a[2]) * t),
    ];
  }

  function whiteMix(c, t) { return mixColor(c, [255, 255, 255], t); }

  // 四色盘：优先虹彩 --holo-1..4；取不到（门禁页）用淡紫系兜底
  function readPalette() {
    var cs = getComputedStyle(document.body);
    var holo = ['--holo-1', '--holo-2', '--holo-3', '--holo-4'].map(function (name) {
      return parseColor(cs.getPropertyValue(name));
    });
    if (holo.every(Boolean)) return holo;

    return [
      parseTriplet(cs.getPropertyValue('--accent-soft-rgb')) || [221, 214, 254],
      parseTriplet(cs.getPropertyValue('--accent-deep-rgb')) || [167, 139, 250],
      parseTriplet(cs.getPropertyValue('--accent-base-soft-rgb')) || [192, 132, 252],
      parseTriplet(cs.getPropertyValue('--accent-base-pink-rgb')) || [232, 121, 249],
    ];
  }

  // 沿一条颜色序列做线性插值：f = 0 是流头，f = 1 是尾梢
  function sampleStops(stops, f) {
    f = clamp01(f) * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(f));
    return mixColor(stops[i], stops[i + 1], f - i);
  }

  // ============================================================
  // 缓动 / 几何
  // ============================================================

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function easeOutCubic(p) { var u = 1 - p; return 1 - u * u * u; }

  // 读取一个圆角（可能带 %，百分比按短边折算）
  function readCornerRadius(cs, prop, w, h) {
    var raw = cs[prop] || '0px';
    var first = String(raw).trim().split(/\s+/)[0] || '0px';
    var val = parseFloat(first) || 0;
    if (first.indexOf('%') !== -1) val = (val / 100) * Math.min(w, h);
    return val;
  }

  /**
   * 把元素的圆角矩形线框采样成一条顺时针闭合折线（步长约 4px）。
   * 返回 { pts: [x0,y0,x1,y1,...], lens: 累计弧长, count, total }；取不到返回 null。
   */
  function buildFramePath(el) {
    var rect = el.getBoundingClientRect();
    var w = rect.width, h = rect.height;
    if (w < 20 || h < 20) return null;
    var cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return null;

    // 描边落在 CSS 边框的中心线：整体内缩 0.5px
    var inset = 0.5;
    var x = rect.left + inset, y = rect.top + inset;
    var ww = w - inset * 2, hh = h - inset * 2;
    if (ww < 12 || hh < 12) return null;

    var lim = Math.min(ww, hh) / 2;
    var r = [
      Math.max(0, Math.min(lim, readCornerRadius(cs, 'borderTopLeftRadius', w, h))),
      Math.max(0, Math.min(lim, readCornerRadius(cs, 'borderTopRightRadius', w, h))),
      Math.max(0, Math.min(lim, readCornerRadius(cs, 'borderBottomRightRadius', w, h))),
      Math.max(0, Math.min(lim, readCornerRadius(cs, 'borderBottomLeftRadius', w, h))),
    ];

    var STEP = 4;
    var pts = [];
    function add(px, py) {
      var n = pts.length;
      if (n >= 2 && Math.abs(pts[n - 2] - px) < 0.01 && Math.abs(pts[n - 1] - py) < 0.01) return;
      pts.push(px, py);
    }
    function line(x0, y0, x1, y1) {
      var len = Math.hypot(x1 - x0, y1 - y0);
      var n = Math.max(1, Math.ceil(len / STEP));
      for (var k = 1; k <= n; k++) add(x0 + (x1 - x0) * (k / n), y0 + (y1 - y0) * (k / n));
    }
    function arc(cx, cy, rr, a0, a1) {
      if (rr <= 0.01) return;
      var n = Math.max(2, Math.ceil((rr * Math.abs(a1 - a0)) / STEP));
      for (var k = 1; k <= n; k++) {
        var a = a0 + (a1 - a0) * (k / n);
        add(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      }
    }

    add(x + r[0], y);                                          // 起点：顶边靠左
    line(x + r[0], y, x + ww - r[1], y);                       // 顶边 →
    arc(x + ww - r[1], y + r[1], r[1], -Math.PI / 2, 0);       // 右上角
    line(x + ww, y + r[1], x + ww, y + hh - r[2]);             // 右边 ↓
    arc(x + ww - r[2], y + hh - r[2], r[2], 0, Math.PI / 2);   // 右下角
    line(x + ww - r[2], y + hh, x + r[3], y + hh);             // 底边 ←
    arc(x + r[3], y + hh - r[3], r[3], Math.PI / 2, Math.PI);  // 左下角
    line(x, y + hh - r[3], x, y + r[0]);                       // 左边 ↑
    arc(x + r[0], y + r[0], r[0], Math.PI, Math.PI * 1.5);     // 左上角（末端回到起点）

    var count = pts.length / 2;
    if (count < 8) return null;
    var lens = new Float32Array(count + 1);
    for (var i = 1; i <= count; i++) {
      var a = i - 1, b = i % count;
      lens[i] = lens[i - 1] + Math.hypot(pts[b * 2] - pts[a * 2], pts[b * 2 + 1] - pts[a * 2 + 1]);
    }
    var total = lens[count];
    if (total < 80) return null;
    return { pts: pts, lens: lens, count: count, total: total };
  }

  // 弧长 s → 线框上的坐标 [x, y]（自动绕环）
  function pointAt(path, s) {
    var total = path.total;
    s = s % total;
    if (s < 0) s += total;
    var lens = path.lens;
    var lo = 0, hi = path.count;
    while (lo + 1 < hi) {
      var mid = (lo + hi) >> 1;
      if (lens[mid] <= s) lo = mid;
      else hi = mid;
    }
    var seg = lens[lo + 1] - lens[lo];
    var f = seg > 0 ? (s - lens[lo]) / seg : 0;
    var a = lo, b = (lo + 1) % path.count;
    var pts = path.pts;
    return [
      pts[a * 2] + (pts[b * 2] - pts[a * 2]) * f,
      pts[a * 2 + 1] + (pts[b * 2 + 1] - pts[a * 2 + 1]) * f,
    ];
  }

  // 点击点在线上框上的最近位置（弧长 s）：先找最近采样点，再在相邻两段上做投影细化
  function nearestS(path, cx, cy) {
    var pts = path.pts, count = path.count;
    var best = 0, bestD = Infinity;
    for (var i = 0; i < count; i++) {
      var dx = pts[i * 2] - cx, dy = pts[i * 2 + 1] - cy;
      var d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    }
    var s = path.lens[best];
    for (var k = -1; k <= 0; k++) {
      var a = ((best + k) % count + count) % count;
      var b = (a + 1) % count;
      var ax = pts[a * 2], ay = pts[a * 2 + 1];
      var vx = pts[b * 2] - ax, vy = pts[b * 2 + 1] - ay;
      var len2 = vx * vx + vy * vy;
      if (len2 < 0.0001) continue;
      var t = ((cx - ax) * vx + (cy - ay) * vy) / len2;
      if (t < 0 || t > 1) continue;
      var px = ax + vx * t, py = ay + vy * t;
      var dd = (px - cx) * (px - cx) + (py - cy) * (py - cy);
      if (dd < bestD) {
        bestD = dd;
        s = path.lens[a] + (path.lens[a + 1] - path.lens[a]) * t;
      }
    }
    return s;
  }

  // 沿折线画一段路径（sA → sB，按 step 加密采样，拐角自动贴合圆弧）
  function tracePath(ctx, path, sA, sB, step) {
    var n = Math.max(1, Math.ceil(Math.abs(sB - sA) / step));
    ctx.beginPath();
    for (var k = 0; k <= n; k++) {
      var p = pointAt(path, sA + (sB - sA) * (k / n));
      if (k === 0) ctx.moveTo(p[0], p[1]);
      else ctx.lineTo(p[0], p[1]);
    }
  }

  // 从点击目标向上收集带线框的容器（内层 → 外层），最多 limit 层
  function collectFrames(target, limit) {
    var frames = [];
    if (!target || !target.closest) return frames;
    var el = target.closest(FRAME_SELECTOR);
    while (el && frames.length < limit) {
      var path = buildFramePath(el);
      if (path) frames.push({ el: el, path: path });
      var parent = el.parentElement;
      el = parent ? parent.closest(FRAME_SELECTOR) : null;
    }
    return frames;
  }

  // ============================================================
  // 点击线框流体
  // ============================================================

  function FluidClickEffect() {
    this.items = [];       // 正在播放的点击（每次点击可带 1~3 圈逐层延伸的线框）
    this.raf = 0;
    this.dpr = 1;
    this.w = 0;
    this.h = 0;
    this.palette = null;
    this.stops = null;      // 流尾取色：白青 → 青 → 蓝 → 紫 → 粉
    this.loopStops = null;  // 汇合后整圈取色：首尾相接

    // 低配设备：触屏 / 窄屏（与 ParticleBackground.isLowPowerDevice 同一判据）
    var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    this.lowPower = !!coarse || window.innerWidth < 768;
    this.chunks = this.lowPower ? 10 : 16;       // 流尾分段数
    this.loopChunks = this.lowPower ? 16 : 24;   // 汇合后整圈分段数

    var canvas = document.createElement('canvas');
    canvas.id = 'fluidCanvas';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.resize();

    var self = this;
    window.addEventListener('resize', function () { self.resize(); });
    // 捕获阶段监听：卡片、按钮、弹窗里的字段……点哪儿都先经过这里
    if (window.PointerEvent) {
      window.addEventListener('pointerdown', function (e) { self.handlePointerDown(e); }, { capture: true, passive: true });
    } else {
      // 老浏览器兜底：没有 Pointer Events 时退回 mouse / touch
      window.addEventListener('mousedown', function (e) {
        if (e.button === 0) self.handlePointerDown(e);
      }, true);
      window.addEventListener('touchstart', function (e) {
        var t = e.touches && e.touches[0];
        if (t) self.handlePointerDown({ pointerType: 'touch', button: 0, clientX: t.clientX, clientY: t.clientY, target: e.target });
      }, { capture: true, passive: true });
    }
  }

  FluidClickEffect.prototype.resize = function () {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.max(1, Math.floor(this.w * this.dpr));
    this.canvas.height = Math.max(1, Math.floor(this.h * this.dpr));
    // 改尺寸会清空画布位图，旧流体的线框坐标也对不上了，直接作废
    this.items.length = 0;
  };

  FluidClickEffect.prototype.handlePointerDown = function (e) {
    if (reducedMotion && reducedMotion.matches) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;   // 只响应左键，右键 / 中键不出效果
    if (typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return;
    if (e.clientX < 0 || e.clientY < 0 || e.clientX > this.w || e.clientY > this.h) return;
    this.spawn(e.clientX, e.clientY, e.target);
  };

  /**
   * 生成一次点击的线框流体。
   * 每一层线框：流头从 s0（点击点在框上的最近位置）出发，顺、逆时针各走半圈，
   * tMeet 毫秒后在对侧汇合；内层汇合后隔 140ms，外层线框接着流。
   */
  FluidClickEffect.prototype.spawn = function (x, y, target) {
    var frames = collectFrames(target, this.lowPower ? 2 : 3);
    if (!frames.length) return;

    if (!this.palette) {
      this.palette = readPalette();
      var pal = this.palette;
      this.stops = [whiteMix(pal[0], 0.6), pal[0], pal[1], pal[2], pal[3]];
      this.loopStops = [pal[0], pal[1], pal[2], pal[3], pal[0]];
    }

    var now = performance.now();
    var flows = [];
    var delay = 0;
    for (var i = 0; i < frames.length; i++) {
      var path = frames[i].path;
      var L = path.total;
      // 无论线框大小，走完半圈约 0.4~0.8 秒：小的利落，大的从容
      var tMeet = Math.max(360, Math.min(780, L / 1.55));
      var tail = Math.min(Math.max(70, L * 0.28), 250, L * 0.45);
      flows.push({
        path: path,
        s0: nearestS(path, x, y),
        tMeet: tMeet,
        tail: tail,
        v: (L / 2) / tMeet,
        delay: delay,
      });
      delay += tMeet + 140;
    }

    var limit = this.lowPower ? 2 : 4;
    if (this.items.length >= limit) this.items.shift();
    this.items.push({ x: x, y: y, born: now, life: delay + 420, flows: flows });
    this.start();
  };

  FluidClickEffect.prototype.start = function () {
    if (this.raf) return;
    var self = this;
    this.raf = requestAnimationFrame(function (now) { self.frame(now); });
  };

  FluidClickEffect.prototype.frame = function (now) {
    this.raf = 0;
    var ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    for (var i = this.items.length - 1; i >= 0; i--) {
      var it = this.items[i];
      if (now - it.born >= it.life) {
        this.items.splice(i, 1);
        continue;
      }
      this.draw(it, now);
    }
    // 还有流体才继续要下一帧；没有就停，空闲时零开销
    if (this.items.length) {
      var self = this;
      this.raf = requestAnimationFrame(function (n) { self.frame(n); });
    }
  };

  // 画一次点击（可能包含多层逐层延伸的线框）
  FluidClickEffect.prototype.draw = function (it, now) {
    var ctx = this.ctx;
    var age = now - it.born;
    if (age < 0) age = 0;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < it.flows.length; i++) this.drawFlow(ctx, it.flows[i], age);
    ctx.restore();
  };

  // 单层线框：前段（两股流头绕框而行）→ 后段（汇合闪点 + 整圈波动泛光）
  FluidClickEffect.prototype.drawFlow = function (ctx, flow, age) {
    var t = age - flow.delay;
    if (t < 0) return;
    var FADE = 560;
    if (t >= flow.tMeet + FADE) return;

    var pal = this.palette;
    var path = flow.path;
    var L = path.total;
    var s0 = flow.s0;

    if (t < flow.tMeet) {
      var travel = flow.v * t;
      // 尾迹由短到长（像液滴刚落在线框上，尾巴还没被拉出来）
      var tailLen = Math.max(10, flow.tail * (1 - Math.exp(-t / 150)));
      for (var d = 0; d < 2; d++) {
        var dir = d === 0 ? 1 : -1;
        this.drawStreamer(ctx, path, s0 + dir * travel, dir, tailLen, t);
      }
      // 滴落点起光：刚点击的 200ms 内，起点处亮一下
      if (t < 200) {
        var q0 = t / 200;
        var f0 = 1 - q0;
        var p0 = pointAt(path, s0);
        var rr0 = 10 + 24 * easeOutCubic(q0);
        var gg = ctx.createRadialGradient(p0[0], p0[1], 0, p0[0], p0[1], rr0);
        gg.addColorStop(0, 'rgba(255,255,255,' + (0.85 * f0 * f0).toFixed(3) + ')');
        gg.addColorStop(0.4, rgba(pal[0], 0.5 * f0 * f0));
        gg.addColorStop(1, rgba(pal[0], 0));
        ctx.fillStyle = gg;
        ctx.beginPath();
        ctx.arc(p0[0], p0[1], rr0, 0, TAU);
        ctx.fill();
      }
      return;
    }

    // —— 两股在对侧汇合之后 ——
    var q = (t - flow.tMeet) / FADE;
    var fade = Math.pow(1 - q, 1.35);
    this.drawLoop(ctx, path, t - flow.tMeet, fade);
    // 「延伸」：两股合成一股，接着沿整圈线框再绕行大半圈，边流边淡出
    var sSweep = s0 + L / 2 + L * 0.82 * q;
    this.drawStreamer(ctx, path, sSweep, 1, flow.tail * (1 - 0.35 * q), t, fade);

    // 汇合点闪光
    if (q < 0.45) {
      var mq = q / 0.45;
      var mf = 1 - mq;
      var mp = pointAt(path, s0 + L / 2);
      var mr = 12 + 28 * easeOutCubic(mq);
      var mg = ctx.createRadialGradient(mp[0], mp[1], 0, mp[0], mp[1], mr);
      mg.addColorStop(0, 'rgba(255,255,255,' + (0.9 * mf * mf).toFixed(3) + ')');
      mg.addColorStop(0.45, rgba(pal[3], 0.45 * mf * mf));
      mg.addColorStop(1, rgba(pal[3], 0));
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.arc(mp[0], mp[1], mr, 0, TAU);
      ctx.fill();
    }
  };

  // 一股流头 + 渐细流尾：沿路径按段描边（宽度、颜色、透明度随 f 渐变）
  // 段与段用平头首尾相接（butt），叠加模式下不会在接头处亮成一串圆点
  FluidClickEffect.prototype.drawStreamer = function (ctx, path, sHead, dir, tailLen, t, alphaMul) {
    alphaMul = alphaMul === undefined ? 1 : alphaMul;
    var stops = this.stops;
    var K = this.chunks;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';

    for (var k = 0; k < K; k++) {
      var fa = k / K;
      var fb = (k + 1) / K;
      var fm = (fa + fb) / 2;
      var sA = sHead - dir * tailLen * fa;
      var sB = sHead - dir * tailLen * fb;
      // 线宽：流头最粗，向尾梢收细；再叠一点随流动前进的鼓胀，像液体在管里走
      var width = 3.0 * Math.pow(1 - fm, 1.15) + 0.35;
      width *= 1 + 0.2 * Math.sin(fm * 16 - t * 0.016 + sHead * 0.012);
      var alpha = Math.pow(1 - fm, 0.8) * alphaMul;
      ctx.strokeStyle = rgba(sampleStops(stops, fm), alpha);
      ctx.lineWidth = Math.max(0.35, width);
      tracePath(ctx, path, sA, sB, 7);
      ctx.stroke();
    }

    // 淡出到尾段就不再画亮斑和水珠
    if (alphaMul < 0.1) return;

    // 流头亮斑：白芯 + 青色外晕
    var pal = this.palette;
    var hp = pointAt(path, sHead);
    var hg = ctx.createRadialGradient(hp[0], hp[1], 0, hp[0], hp[1], 11);
    hg.addColorStop(0, 'rgba(255,255,255,' + (0.95 * alphaMul).toFixed(3) + ')');
    hg.addColorStop(0.35, rgba(whiteMix(pal[0], 0.3), 0.62 * alphaMul));
    hg.addColorStop(1, rgba(pal[0], 0));
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.arc(hp[0], hp[1], 11, 0, TAU);
    ctx.fill();

    // 尾迹上跟着两颗小水珠，在线框两侧微微错开
    var beads = [
      { f: 0.34, side: 1, r: 2.1 },
      { f: 0.6, side: -1, r: 1.6 },
    ];
    for (var b = 0; b < beads.length; b++) {
      var bd = beads[b];
      var sb = sHead - dir * tailLen * bd.f;
      var bp = pointAt(path, sb);
      var ap = pointAt(path, sb + 1.5);          // 取相邻点求切向
      var tx = ap[0] - bp[0], ty = ap[1] - bp[1];
      var tl = Math.hypot(tx, ty) || 1;
      var off = bd.side * (1.2 + 0.9 * Math.sin(bd.f * 20 + t * 0.02));
      var bx = bp[0] + (-ty / tl) * off;
      var by = bp[1] + (tx / tl) * off;
      var br = bd.r * 3 * (1 - bd.f * 0.5);
      var col = sampleStops(stops, bd.f);
      var bAlpha = 0.7 * (1 - bd.f) * alphaMul;
      var bg = ctx.createRadialGradient(bx, by, 0, bx, by, br);
      bg.addColorStop(0, 'rgba(255,255,255,' + bAlpha.toFixed(3) + ')');
      bg.addColorStop(0.45, rgba(col, bAlpha * 0.72));
      bg.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, TAU);
      ctx.fill();
    }
  };

  // 汇合之后：整圈线框泛光，线宽与明暗像水面一样绕着框流动，逐渐淡出
  FluidClickEffect.prototype.drawLoop = function (ctx, path, tPhase, fade) {
    var stops = this.loopStops;
    var K = this.loopChunks;
    var L = path.total;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';

    for (var k = 0; k < K; k++) {
      var fa = k / K;
      var fb = (k + 1) / K;
      var wave = 0.5 + 0.5 * Math.sin(fa * TAU * 3 - tPhase * 0.011);
      var shimmer = 0.66 + 0.34 * Math.sin(fa * TAU * 2 - tPhase * 0.008);
      var width = 1.2 + 2.2 * fade * (0.5 + 0.5 * wave);
      var alpha = 0.8 * fade * shimmer;
      ctx.strokeStyle = rgba(sampleStops(stops, fa), alpha);
      ctx.lineWidth = Math.max(0.4, width);
      tracePath(ctx, path, fa * L, fb * L, 10);
      ctx.stroke();
    }
  };

  function init() {
    if (!document.body || window.__fluidClick) return;
    window.__fluidClick = new FluidClickEffect();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();