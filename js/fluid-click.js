/**
 * AniList 点击流体效果（液态涟漪）
 * ------------------------------------------------------------
 * 点击页面内容时，从点击点向外荡开一圈「液态」反馈：
 *   ① 环境光晕 —— 柔和照亮点击处玻璃底下的区域
 *   ② 落点闪光 —— 水滴砸下瞬间的白色亮斑 + 横向拉长的水光
 *   ③ 主液环   —— 边缘起伏摆动的水膜 + 虹彩描边 + 贴着轮廓的高光弧
 *   ④ 两道细环 —— 错峰向外扩散，像水面余波
 *   ⑤ 飞溅液滴 —— 带黏滞阻尼的小水珠，拖着短短的水痕
 *
 * 配色读 CSS 变量：内容页（body.theme-blue）用 --holo-1..4 虹彩，
 * 门禁页没有这组变量时回落到 --accent-* 淡紫系，与 particles.js 的约定一致。
 *
 * 性能约定（同 particles.js）：
 *   · 画布 fixed 全屏、pointer-events:none，不拦任何点击；
 *   · 平时不跑 rAF：只有涟漪存在时才逐帧绘制，播完自动停；
 *   · 低配设备（触屏 / 窄屏）减少液滴与细环数量，DPR 封顶 2；
 *   · prefers-reduced-motion: reduce 时不生成任何效果。
 */
(function () {
  'use strict';

  if (window.__fluidClick) return;

  var TAU = Math.PI * 2;
  var reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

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

  // ============================================================
  // 缓动 / 几何
  // ============================================================

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function easeOutCubic(p) { var u = 1 - p; return 1 - u * u * u; }
  function easeOutQuart(p) { var u = 1 - p; return 1 - u * u * u * u; }

  /**
   * 液态轮廓半径：圆上叠三个不同频率的摆动，环不是标准圆而是微微起伏；
   * wob 随进度衰减，最后收成圆。
   */
  function blobRadius(th, R, wob, phase, seed) {
    return R * (1 + wob * (
      0.62 * Math.sin(3 * th + phase + seed) +
      0.38 * Math.sin(5 * th - phase * 1.3 + seed * 1.7) +
      0.26 * Math.sin(2 * th + phase * 0.6 + seed * 0.4)
    ));
  }

  function traceBlob(ctx, x, y, R, wob, phase, seed, segments) {
    ctx.beginPath();
    for (var i = 0; i <= segments; i++) {
      var th = (i / segments) * TAU;
      var r = blobRadius(th, R, wob, phase, seed);
      var px = x + Math.cos(th) * r;
      var py = y + Math.sin(th) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  // 两道错峰余波的参数（delay 毫秒 / dur 时长 / k 相对主环的半径比 / alpha 强度 / lw 线宽 / wob 摆动）
  var RING_DEFS = [
    { delay: 70, dur: 790, k: 0.84, alpha: 0.42, lw: 1.9, wob: 0.07, drift: 5.8, seedK: 1.9 },
    { delay: 215, dur: 700, k: 0.62, alpha: 0.30, lw: 1.5, wob: 0.055, drift: 4.2, seedK: 3.1 },
  ];

  // ============================================================
  // 点击流体效果
  // ============================================================

  function FluidClickEffect() {
    this.items = [];       // 正在播放的涟漪
    this.raf = 0;
    this.dpr = 1;
    this.w = 0;
    this.h = 0;
    this.palette = null;
    this.seg = 44;         // 液态轮廓采样点数

    // 低配设备：触屏 / 窄屏（与 ParticleBackground.isLowPowerDevice 同一判据）
    var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    this.lowPower = !!coarse || window.innerWidth < 768;
    this.ringCount = this.lowPower ? 1 : RING_DEFS.length;
    if (this.lowPower) this.seg = 32;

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
    // 改尺寸会清空画布位图，旧涟漪坐标也对不上了，直接作废
    this.items.length = 0;
  };

  /**
   * 涟漪半径：被点元素越大铺得越开（卡片大、按钮小），
   * 夹在 84 ~ 236 之间——不会大到铺满屏，也不会小到看不见。
   */
  FluidClickEffect.prototype.measureRadius = function (target) {
    var base = 110;
    if (target && target.closest) {
      var el = target.closest('.card, .stat-item, .btn, .fab, .header-btn, .gate-btn, .fd-option');
      if (el) {
        var rect = el.getBoundingClientRect();
        if (rect.width && rect.height) base = Math.hypot(rect.width, rect.height) / 2;
      }
    }
    return Math.max(84, Math.min(236, base * 1.14));
  };

  FluidClickEffect.prototype.handlePointerDown = function (e) {
    if (reducedMotion && reducedMotion.matches) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;   // 只响应左键，右键 / 中键不出效果
    if (typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return;
    if (e.clientX < 0 || e.clientY < 0 || e.clientX > this.w || e.clientY > this.h) return;
    this.spawn(e.clientX, e.clientY, this.measureRadius(e.target));
  };

  // 生成一圈液滴的参数（独立出来，方便验收脚本按固定种子重放单帧）
  FluidClickEffect.prototype.buildDrops = function (maxR) {
    var pal = this.palette;
    var drops = [];
    var count = this.lowPower ? 5 : 9;
    var spread = 0.72 + 0.5 * (maxR / 190);
    for (var i = 0; i < count; i++) {
      var ang = (TAU * i) / count + (Math.random() - 0.5) * 0.9;
      drops.push({
        cx: Math.cos(ang),
        cy: Math.sin(ang),
        v: (0.13 + Math.random() * 0.2) * spread,   // 初速度 px/ms
        tau: 170 + Math.random() * 95,              // 黏滞阻尼时间常数：越大飞得越远
        startR: 5 + Math.random() * 9,
        r: 1.15 + Math.random() * 2.1,
        delay: 16 + Math.random() * 90,
        life: 520 + Math.random() * 360,
        c: i % pal.length,
      });
    }
    return drops;
  };

  FluidClickEffect.prototype.spawn = function (x, y, maxR) {
    if (!this.palette) this.palette = readPalette();
    var limit = this.lowPower ? 3 : 6;
    if (this.items.length >= limit) this.items.shift();
    this.items.push({
      x: x,
      y: y,
      born: performance.now(),
      life: 1080,
      maxR: maxR,
      seed: Math.random() * TAU,
      drops: this.buildDrops(maxR),
    });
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
    // 还有涟漪才继续要下一帧；没有就停，空闲时零开销
    if (this.items.length) {
      var self = this;
      this.raf = requestAnimationFrame(function (n) { self.frame(n); });
    }
  };

  // 沿液态轮廓画一段高光弧（跟着环的起伏走，不会和环错开）
  FluidClickEffect.prototype.strokeArc = function (ctx, x, y, R, wob, phase, seed, a0, a1, style, lineWidth, steps, scale) {
    ctx.beginPath();
    for (var i = 0; i <= steps; i++) {
      var th = a0 + (a1 - a0) * (i / steps);
      var r = blobRadius(th, R, wob, phase, seed) * scale;
      var px = x + Math.cos(th) * r;
      var py = y + Math.sin(th) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = style;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  };

  // 画一帧涟漪：now 是 performance.now() 时间轴上的当前时刻
  FluidClickEffect.prototype.draw = function (it, now) {
    var ctx = this.ctx;
    var age = now - it.born;
    if (age < 0) age = 0;
    var x = it.x, y = it.y, maxR = it.maxR, pal = this.palette, seed = it.seed;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // ① 环境光晕：慢慢铺开、慢慢熄灭
    var q = clamp01(age / 960);
    if (q < 1) {
      var br = maxR * (0.5 + 0.8 * easeOutCubic(q));
      var ba = 0.15 * Math.pow(1 - q, 1.6);
      var bg = ctx.createRadialGradient(x, y, 0, x, y, br);
      bg.addColorStop(0, rgba(pal[1], ba));
      bg.addColorStop(0.55, rgba(pal[2], ba * 0.55));
      bg.addColorStop(1, rgba(pal[3], 0));
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(x, y, br, 0, TAU);
      ctx.fill();
    }

    // ② 落点闪光：白芯 + 一片横向拉长的水光
    var fq = clamp01(age / 300);
    if (fq < 1) {
      var ff = (1 - fq) * (1 - fq);
      var fr = 8 + 40 * easeOutCubic(fq);
      var fg = ctx.createRadialGradient(x, y, 0, x, y, fr);
      fg.addColorStop(0, 'rgba(255,255,255,' + (0.9 * ff).toFixed(3) + ')');
      fg.addColorStop(0.32, rgba(whiteMix(pal[0], 0.45), 0.6 * ff));
      fg.addColorStop(1, rgba(pal[1], 0));
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(x, y, fr, 0, TAU);
      ctx.fill();

      ctx.save();
      ctx.translate(x, y);
      ctx.scale(2.1, 0.62);
      var hg = ctx.createRadialGradient(0, 0, 0, 0, 0, fr * 0.62);
      hg.addColorStop(0, 'rgba(255,255,255,' + (0.42 * ff).toFixed(3) + ')');
      hg.addColorStop(0.5, rgba(pal[0], 0.26 * ff));
      hg.addColorStop(1, rgba(pal[0], 0));
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(0, 0, fr * 0.62, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // ③ 主液环：水膜 + 虹彩描边 + 高光弧
    var p = clamp01(age / 860);
    if (p < 1) {
      var fade = 1 - p;
      var R = 12 + (maxR - 12) * easeOutCubic(p);
      var wob = 0.115 * Math.pow(fade, 1.5);
      var phase = seed + p * 4.6;

      traceBlob(ctx, x, y, R, wob, phase, seed, this.seg);

      // 水膜：中间透、靠外缘亮，像绷紧的液面
      var film = ctx.createRadialGradient(x, y, R * 0.3, x, y, R * 1.12);
      film.addColorStop(0, rgba(pal[1], 0));
      film.addColorStop(0.66, rgba(pal[1], 0.05 * fade));
      film.addColorStop(0.9, rgba(pal[2], 0.2 * fade));
      film.addColorStop(1, rgba(pal[0], 0));
      ctx.fillStyle = film;
      ctx.fill();

      // 描边：左上青 → 蓝 → 紫 → 右下粉
      var edge = ctx.createLinearGradient(x - R, y - R, x + R, y + R);
      edge.addColorStop(0, rgba(whiteMix(pal[0], 0.18), 0.9 * fade));
      edge.addColorStop(0.36, rgba(pal[1], 0.8 * fade));
      edge.addColorStop(0.68, rgba(pal[2], 0.72 * fade));
      edge.addColorStop(1, rgba(pal[3], 0.85 * fade));
      ctx.strokeStyle = edge;
      ctx.lineWidth = 0.5 + 2.5 * Math.pow(fade, 1.25);
      ctx.lineJoin = 'round';
      ctx.stroke();

      // 高光弧：左上主高光 + 右下一点粉色反光
      var sa = Math.pow(fade, 1.7);
      if (sa > 0.02) {
        this.strokeArc(ctx, x, y, R, wob, phase, seed,
          -2.5 + p * 0.55, -1.62 + p * 0.55,
          'rgba(255,255,255,' + (0.85 * sa).toFixed(3) + ')', 1.2 + 1.5 * fade, 10, 0.955);
        this.strokeArc(ctx, x, y, R, wob, phase, seed,
          0.42 - p * 0.32, 0.98 - p * 0.32,
          rgba(whiteMix(pal[3], 0.3), 0.55 * sa), 0.9 + 1.0 * fade, 8, 0.95);
      }
    }

    // ④ 两道错峰细环：水面余波
    for (var ri = 0; ri < this.ringCount; ri++) {
      var rd = RING_DEFS[ri];
      var rq = (age - rd.delay) / rd.dur;
      if (rq <= 0 || rq >= 1) continue;
      var rFade = 1 - rq;
      var rr = 12 + (maxR * rd.k - 12) * easeOutQuart(rq);
      var ra = rd.alpha * Math.pow(rFade, 1.7);
      var rg = ctx.createLinearGradient(x - rr, y - rr * 0.6, x + rr, y + rr * 0.6);
      rg.addColorStop(0, rgba(pal[0], ra));
      rg.addColorStop(0.5, rgba(pal[1], ra * 0.85));
      rg.addColorStop(1, rgba(pal[3], ra));
      traceBlob(ctx, x, y, rr, rd.wob * (1 - rq), seed * rd.seedK + rq * rd.drift, seed * 1.3 + ri, this.seg);
      ctx.strokeStyle = rg;
      ctx.lineWidth = 0.4 + rd.lw * Math.pow(rFade, 1.2);
      ctx.stroke();
    }

    // ⑤ 飞溅液滴：黏滞介质里的抛射，越飞越慢
    for (var di = 0; di < it.drops.length; di++) {
      var d = it.drops[di];
      var dt = age - d.delay;
      if (dt <= 0 || dt >= d.life) continue;
      var dq = dt / d.life;
      var travel = d.v * d.tau * (1 - Math.exp(-dt / d.tau));
      var dist = d.startR + travel;
      var px = x + d.cx * dist;
      var py = y + d.cy * dist;
      var grow = Math.min(1, dq / 0.12);
      var dr = d.r * (0.5 + 0.5 * grow) * (0.55 + 0.45 * Math.pow(1 - dq, 1.25));
      var da = grow * Math.pow(1 - dq, 1.3);
      var base = pal[d.c];
      var light = whiteMix(base, 0.55);

      // 水痕：沿来路拖一小段越来越淡的尾巴（速度越快尾巴越长）
      var tailLen = d.v * d.tau * Math.exp(-dt / d.tau) * 0.11;
      if (tailLen > 0.5) {
        var tx = px - d.cx * (tailLen + dr * 2);
        var ty = py - d.cy * (tailLen + dr * 2);
        var tg = ctx.createLinearGradient(tx, ty, px, py);
        tg.addColorStop(0, rgba(base, 0));
        tg.addColorStop(1, rgba(base, da * 0.5));
        ctx.strokeStyle = tg;
        ctx.lineWidth = dr * 1.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(px - d.cx * dr, py - d.cy * dr);
        ctx.stroke();
      }

      // 水珠本体：白芯 → 彩色 → 透明，叠加模式下自带发光感
      var dg = ctx.createRadialGradient(px, py, 0, px, py, dr * 2.3);
      dg.addColorStop(0, rgba(light, da * 0.95));
      dg.addColorStop(0.42, rgba(base, da * 0.62));
      dg.addColorStop(1, rgba(base, 0));
      ctx.fillStyle = dg;
      ctx.beginPath();
      ctx.arc(px, py, dr * 2.3, 0, TAU);
      ctx.fill();
    }

    ctx.restore();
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