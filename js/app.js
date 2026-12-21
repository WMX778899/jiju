/**
 * AniList 主应用逻辑
 * 处理 UI 渲染、事件绑定、交互
 */

// ============================================================
// 工具函数
// ============================================================

const TYPE_ICONS = { anime: 'tv', drama: 'clapperboard', movie: 'film' };
const TYPE_LABELS = { anime: '动漫', drama: '剧集', movie: '电影' };
const STATUS_LABELS = {
  watching: '<i class="fa-solid fa-play"></i> 在看',
  want_to_watch: '<i class="fa-regular fa-clock"></i> 想看',
  completed: '<i class="fa-solid fa-check"></i> 看完',
};

const STATUS_CLASSES = {
  watching: 'status-watching',
  want_to_watch: 'status-want_to_watch',
  completed: 'status-completed',
};

/** 读取主题色（CSS 变量里的 RGB 分量），装饰光效跟随换肤 */
function themeColor(varName, fallback) {
  const raw = (getComputedStyle(document.body).getPropertyValue(varName) || '').trim();
  return `rgb(${raw || fallback})`;
}

/** 格式化日期 */
function formatDate(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  const now = new Date();
  const diffMs = now - d;
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays < 1) return '今天';
  if (diffDays === 1) return '昨天';
  if (diffDays < 7) return `${diffDays}天前`;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 排序函数。
 * options.insertionOrder：时间并列时按导入顺序决胜（后导入的算「更新」）。
 * 仅「看完」模块启用——该模块多为批量导入，创建时间常常完全相同，
 * 只按时间排会保持数组原序，看起来就像没排序。
 */
function sortEntries(entries, sortBy, { insertionOrder = false } = {}) {
  const sorted = [...entries];
  // 用对象引用记录原始下标：升序时小的在前，降序时大的在前
  const seq = insertionOrder ? new Map(sorted.map((entry, i) => [entry, i])) : null;
  const tieDesc = (a, b) => (seq.get(b) ?? 0) - (seq.get(a) ?? 0);
  const byTimeAsc = (a, b) => (new Date(a.createdAt) - new Date(b.createdAt)) || (seq ? -tieDesc(a, b) : 0);
  const byTimeDesc = (a, b) => (new Date(b.createdAt) - new Date(a.createdAt)) || (seq ? tieDesc(a, b) : 0);

  switch (sortBy) {
    case 'oldest':
      sorted.sort(byTimeAsc);
      break;
    case 'title':
      sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
      break;
    case 'title-desc':
      sorted.sort((a, b) => b.title.localeCompare(a.title, 'zh-CN'));
      break;
    case 'newest':
    default:
      sorted.sort(byTimeDesc);
      break;
  }
  return sorted;
}

/**
 * 各模块的最终排序方式。
 * 「默认排序」按模块取默认：「看完」新的在前（配合导入顺序决胜），
 * 「想看」旧的在前（先想看的先看），「在看」「全部状态」新的在前。
 * 用户显式选择的升 / 降序在所有模块同样生效。
 */
function resolveSortBy(sortBy, status) {
  if (sortBy !== 'default') return sortBy;
  return status === 'want_to_watch' ? 'oldest' : 'newest';
}

/** 显示 Toast 消息 */
function showToast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

/** 撤销 Toast 定时器管理 */
const _undoTimers = new Map();

/**
 * 显示带撤销按钮的 Toast
 * @param {string} entryId - 被删除条目的 ID
 * @param {Function} onUndo - 点击撤销时的回调
 * @param {Function} onExpire - 超时未撤销时的清理回调
 */
function showUndoToast(entryId, onUndo, onExpire) {
  // 清除之前的同名定时器
  if (_undoTimers.has(entryId)) {
    clearTimeout(_undoTimers.get(entryId));
    _undoTimers.delete(entryId);
  }

  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = 'toast undo-toast';

  const msg = document.createElement('span');
  msg.textContent = '已删除（5分钟内可撤销）';
  msg.className = 'undo-msg';

  const btn = document.createElement('button');
  btn.className = 'undo-btn';
  btn.textContent = '撤销';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onUndo(entryId);
    removeUndoToast(toast, entryId);
  });

  toast.appendChild(msg);
  toast.appendChild(btn);
  container.appendChild(toast);

  // 5分钟后自动消失（撤销窗口期）
  const timer = setTimeout(() => {
    removeUndoToast(toast, entryId);
    if (onExpire) onExpire(entryId);
  }, 300000);
  _undoTimers.set(entryId, timer);
}

function removeUndoToast(toast, entryId) {
  if (_undoTimers.has(entryId)) {
    clearTimeout(_undoTimers.get(entryId));
    _undoTimers.delete(entryId);
  }
  if (toast.parentNode) {
    toast.classList.add('toast-out');
    setTimeout(() => toast.remove(), 250);
  }
}

// ============================================================
// body 滚动锁（iOS Safari 兼容）
// overflow:hidden 在 iOS 上挡不住背景滚动，
// 需要把 body 钉在当前位置（position:fixed）才能真正锁住
// ============================================================

let _scrollLockY = 0;
let _scrollLockCount = 0;

function lockBodyScroll() {
  if (_scrollLockCount++ > 0) return;
  _scrollLockY = window.scrollY;
  document.body.style.overflow = 'hidden';
  document.body.style.position = 'fixed';
  document.body.style.top = -_scrollLockY + 'px';
  document.body.style.left = '0';
  document.body.style.right = '0';
  document.body.style.width = '100%';
}

function unlockBodyScroll() {
  if (_scrollLockCount === 0) return;
  if (--_scrollLockCount > 0) return;
  document.body.style.overflow = '';
  document.body.style.position = '';
  document.body.style.top = '';
  document.body.style.left = '';
  document.body.style.right = '';
  document.body.style.width = '';
  window.scrollTo(0, _scrollLockY);
}

// ============================================================
// 移动端底部弹窗：按住标题栏（抓手）下拉关闭
// 从标题栏起拖，避免与表单内容的滚动冲突
// ============================================================

function enableSheetDismiss(modal, onClose) {
  const sheet = modal.querySelector('.modal-content');
  const zone = modal.querySelector('.modal-header');
  if (!sheet || !zone) return;

  let dragging = false;
  let startY = 0, startT = 0, lastY = 0, lastT = 0;
  let dismissTimer = null;

  const reset = () => {
    dragging = false;
    sheet.classList.remove('sheet-dragging');
    sheet.style.transition = '';
    sheet.style.transform = '';
  };

  zone.addEventListener('touchstart', (e) => {
    // 仅小屏（底部弹窗形态）启用，桌面居中弹窗不适用
    if (window.innerWidth > 599 || e.touches.length !== 1 || dismissTimer) return;
    dragging = true;
    startY = lastY = e.touches[0].clientY;
    startT = lastT = performance.now();
    sheet.classList.add('sheet-dragging');
    // 展开""从点击处生长"可能还挂着内联过渡，拖拽必须零延迟跟手
    sheet.style.transition = 'none';
  }, { passive: true });

  zone.addEventListener('touchmove', (e) => {
    if (!dragging) return;
    const y = e.touches[0].clientY;
    const dy = y - startY;
    if (dy > 0) {
      sheet.style.transform = 'translateY(' + dy + 'px)';
      if (e.cancelable) e.preventDefault();
    }
    lastY = y;
    lastT = performance.now();
  }, { passive: false });

  const end = () => {
    if (!dragging) return;
    const dy = lastY - startY;
    const dt = Math.max(lastT - startT, 1);
    const velocity = dy / dt;   // px/ms
    if (dy > 120 || (dy > 48 && velocity > 0.55)) {
      // 先清掉拖拽期的内联 transition:none，恢复样式表过渡再甩到底部关闭；遮罩同步淡出
      sheet.style.transition = '';
      sheet.classList.remove('sheet-dragging');
      sheet.style.transform = 'translateY(100%)';
      modal.classList.add('closing');
      dismissTimer = setTimeout(() => {
        dismissTimer = null;
        onClose();
        modal.classList.remove('closing');
        reset();
      }, 280);
    } else {
      reset();
    }
  };
  zone.addEventListener('touchend', end);
  zone.addEventListener('touchcancel', () => { if (dragging) reset(); });
}

// ============================================================
// 弹窗「从点击处生长」入场：把面板首帧映射到触发元素的矩形，
// 再过渡回自然位置——点哪张卡片，内容就从哪张卡片放大展开。
// 调用时机：modal 加上 .open（display 生效）之后、首帧绘制之前。
// ============================================================
let expandToken = 0;

// mode: 'origin' —— 面板首帧映射到触发元素矩形再生长回去（编辑卡片/删除/云同步）
//       'center' —— 原位轻微缩放凝聚（添加番剧：来源只是角落里的小按钮，映射过去没有意义）
// 两种模式都不改变面板或字段的透明度，内容全程可见。
function expandFrom(modal, origin, mode) {
  mode = mode || 'origin';
  const content = modal.querySelector('.modal-content');
  if (!content) return;
  if (mode !== 'center' && !origin) return;
  // 减少动态：直接显示，不播展开
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const c = content.getBoundingClientRect();
  if (!c.width || !c.height) return;

  // 首帧前就位：关掉过渡（防移动端样式表里的 transform 过渡抢先），锁住起始态
  content.style.transition = 'none';
  if (mode === 'center') {
    content.style.transform = 'scale(0.96)';
  } else {
    const o = origin.getBoundingClientRect();
    if (!o.width || !o.height) return;
    // 面板首帧恰好覆盖触发元素；origin 太小（FAB 等控件）时收敛缩放比，避免过度压扁
    const sx = Math.max(o.width / c.width, 0.35);
    const sy = Math.max(o.height / c.height, 0.35);
    const dx = (o.left + o.width / 2) - (c.left + c.width / 2);
    const dy = (o.top + o.height / 2) - (c.top + c.height / 2);
    // 触发处绽开光晕与星尘（插在面板之下、遮罩之上，随面板长大被渐渐覆盖）
    spawnBloomSparks(modal, o);
    content.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
  }
  // 面板从首帧起保持完全不透明：位移动画不再夹带透明度变化，
  // 避免点击后先出现一块空白，让流体看起来像把内容盖掉了。
  content.style.opacity = '1';
  void content.offsetWidth;

  // 释放到自然位置；origin 模式用过冲曲线（长出时略越终态再柔收），
  // center 模式用干净缓出（凝聚到位，与「生长」区分开）
  content.style.transition = mode === 'center'
    ? 'transform 0.32s cubic-bezier(0.22, 1, 0.36, 1)'
    : 'transform 0.38s cubic-bezier(0.22, 1, 0.36, 1)';
  content.style.transform = '';

  // 内容只做极轻微上浮，不做透明渐显：标题、字段、按钮全程可读
  modal.classList.add('bloom');
  const parts = content.querySelectorAll(
    '.modal-header, .anime-form > .form-group, .anime-form > .form-row, ' +
    '.anime-form > .form-actions, .anime-form > .github-actions, .anime-form > .github-status, .delete-body'
  );
  parts.forEach((el) => { el.style.animationDelay = '0s'; });

  // 结束后清掉内联过渡与错落态，交还样式表；token 防止快速开关时旧定时器清掉新动画
  const token = ++expandToken;
  setTimeout(() => {
    if (token !== expandToken) return;
    content.style.transition = '';
    modal.classList.remove('bloom');
    parts.forEach((el) => { el.style.animationDelay = ''; });
  }, 950);
}

// 触发处绽开的光晕 + 数粒星尘向外飞散（颜色取自主题色）
function spawnBloomSparks(modal, o) {
  const host = document.createElement('div');
  host.className = 'bloom-sparks';
  host.style.left = (o.left + o.width / 2) + 'px';
  host.style.top = (o.top + o.height / 2) + 'px';

  const glow = document.createElement('div');
  glow.className = 'bloom-glow';
  host.appendChild(glow);

  const COLORS = [
    themeColor('--accent-base-rgb', '59, 130, 246'),
    themeColor('--accent-base-soft-rgb', '96, 165, 250'),
    themeColor('--accent-base-pink-rgb', '34, 211, 238'),
    themeColor('--accent-soft-rgb', '191, 219, 254'),
  ];
  for (let i = 0; i < 10; i++) {
    const dot = document.createElement('div');
    dot.className = 'bloom-dot';
    const ang = (Math.PI * 2 * i) / 10 + Math.random() * 0.6;
    const dist = 44 + Math.random() * 60;
    const color = COLORS[i % COLORS.length];
    dot.style.setProperty('--bx', (Math.cos(ang) * dist).toFixed(1) + 'px');
    dot.style.setProperty('--by', (Math.sin(ang) * dist).toFixed(1) + 'px');
    dot.style.background = color;
    dot.style.boxShadow = `0 0 9px 1px ${color}`;
    dot.style.animationDelay = (Math.random() * 0.1).toFixed(2) + 's';
    host.appendChild(dot);
  }

  // 排在面板前面 = 绘制在面板之下，光效从被点元素周围透出
  if (modal.firstChild) modal.insertBefore(host, modal.firstChild);
  else modal.appendChild(host);
  setTimeout(() => host.remove(), 1000);
}

// ============================================================
// 鼠标光晕跟随
// ============================================================

function createGlowCursor() {
  // 触屏设备没有鼠标跟随：跳过创建，避免 tap 后 300px 光晕停在屏幕上
  if (!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches)) return;
  const el = document.createElement('div');
  el.id = 'glowCursor';
  document.body.appendChild(el);
  let raf = null;
  let mx = -999, my = -999;

  document.addEventListener('mousemove', (e) => {
    mx = e.clientX;
    my = e.clientY;
    if (!raf) {
      raf = requestAnimationFrame(() => {
        el.style.left = mx + 'px';
        el.style.top = my + 'px';
        raf = null;
      });
    }
  });
}

// ============================================================
// 彩纸庆祝效果
// ============================================================

function fireConfetti() {
  const container = document.createElement('div');
  container.className = 'confetti-container';
  document.body.appendChild(container);

  const colors = [
    themeColor('--accent-rgb', '147, 197, 253'),
    themeColor('--accent-deep-rgb', '96, 165, 250'),
    themeColor('--accent-soft-rgb', '191, 219, 254'),
    themeColor('--accent-base-soft-rgb', '96, 165, 250'),
    themeColor('--accent-base-rgb', '59, 130, 246'),
    themeColor('--accent-line-rgb', '199, 219, 245'),
  ];
  const shapes = ['■', '●', '▲', '★', '♦'];

  for (let i = 0; i < 50; i++) {
    const piece = document.createElement('div');
    piece.className = 'confetti-piece';
    const color = colors[Math.floor(Math.random() * colors.length)];
    const shape = shapes[Math.floor(Math.random() * shapes.length)];
    const size = Math.random() * 8 + 6;
    const left = Math.random() * 100;
    const delay = Math.random() * 1.2;
    const duration = Math.random() * 1.5 + 2;

    piece.textContent = shape;
    piece.style.cssText = `
      left: ${left}%;
      font-size: ${size}px;
      color: ${color};
      animation-delay: ${delay}s;
      animation-duration: ${duration}s;
      text-shadow: 0 0 6px ${color}44;
    `;
    container.appendChild(piece);
  }

  setTimeout(() => container.remove(), 4500);
}

// 粒子背景 + 动漫剪影已移至 js/particles.js

// ============================================================
// 主应用
// ============================================================

class AniListApp {
  constructor() {
    // 当前状态
    this.editingId = null;
    this.deletingId = null;
    this.currentType = 'all';
    this.currentStatus = 'want_to_watch';
    this.currentSort = 'default';
    this.searchQuery = '';
    this.prevStats = { all: 0, watching: 0, want_to_watch: 0, completed: 0 };
    this.hasRendered = false;
    /** 待撤销的删除记录 { id -> entryData } */
    this.pendingDeletes = {};

    this.initParticleBg();
    this.initAnimeBg();
    this.initGlowCursor();
    this.cacheDom();
    this.statusFilter.value = this.currentStatus;
    this.bindEvents();
    // 云端推送失败回滚时，自动刷新界面，保证与服务器一致
    AnimeDB.onChange(() => this.render());
    this.render();
    // 首屏入场编排交给 CSS：延迟写在样式表里，移动端断点可统一覆盖
    markAppReady();
    // 暴露给全局，用于远程同步时自动刷新
    window.__anilistApp = this;
  }

  initParticleBg() {
    const canvas = document.getElementById('particleCanvas');
    if (canvas) new ParticleBackground(canvas);
  }

  initGlowCursor() {
    createGlowCursor();
  }

  initAnimeBg() {
    createAnimeSilhouettes();
  }

  cacheDom() {
    this.$ = (id) => document.getElementById(id);

    this.listContainer = this.$('listContainer');
    this.emptyState = this.$('emptyState');
    this.emptyText = this.$('emptyText');

    // 搜索
    this.searchInput = this.$('globalSearch');

    // 筛选
    this.typeFilter = this.$('typeFilter');
    this.statusFilter = this.$('statusFilter');
    this.sortSelect = this.$('sortSelect');

    // 统计
    this.statsBar = this.$('statsBar');

    // 浮动按钮
    this.fabAdd = this.$('fabAdd');

    // 表单模态框
    this.formModal = this.$('formModal');
    this.modalTitle = this.$('modalTitle');
    this.modalClose = this.$('modalClose');
    this.formCancel = this.$('formCancel');
    this.animeForm = this.$('animeForm');
    this.formId = this.$('formId');
    this.formTitle = this.$('formTitle');
    this.formType = this.$('formType');
    this.formStatus = this.$('formStatus');
    this.formSubmit = this.$('formSubmit');

    // 删除模态框
    this.deleteModal = this.$('deleteModal');
    this.deleteTitle = this.$('deleteTitle');
    this.deleteConfirm = this.$('deleteConfirm');
    this.deleteCancel = this.$('deleteCancel');
    this.deleteClose = this.$('deleteClose');

  }

  bindEvents() {
    // 全局搜索（按当前模块过滤）。
    // 移动端拼音/手写输入每个键都触发 input，而 render() 会全量重建
    // 列表并重放所有卡片入场动画——打字时必然掉帧，这里做 180ms 防抖
    let searchTimer = null;
    this.searchInput.addEventListener('input', (e) => {
      this.searchQuery = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => this.render(), 180);
    });

    // 筛选
    this.typeFilter.addEventListener('change', (e) => {
      this.currentType = e.target.value;
      this.render();
    });
    this.statusFilter.addEventListener('change', (e) => {
      this.currentStatus = e.target.value;
      this.render();
    });
    this.sortSelect.addEventListener('change', (e) => {
      this.currentSort = e.target.value;
      this.render();
    });

    // 统计栏点击筛选（点击搜索框时不切换）
    this.statsBar.addEventListener('click', (e) => {
      if (e.target.closest('.stat-search')) return;
      const statItem = e.target.closest('.stat-item');
      if (!statItem) return;
      this.statusFilter.value = statItem.dataset.status;
      this.currentStatus = this.statusFilter.value;
      this.render();
    });

    // 浮动按钮 → 打开添加表单
    this.fabAdd.addEventListener('click', () => this.openForm(null, this.fabAdd));

    // 悬停：随机向左或向右放大旋转 180°，移出时复位。
    // 仅在支持悬停的指针设备绑定——触屏 tap 也会触发 mouseenter
    // 但永不触发 mouseleave，按钮会卡在旋转态
    if (window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      this.fabAdd.addEventListener('mouseenter', () => {
        this.fabAdd.classList.remove('spin-left', 'spin-right');
        void this.fabAdd.offsetWidth;   // 重置动画，确保每次悬停都重新播放
        this.fabAdd.classList.add(Math.random() < 0.5 ? 'spin-left' : 'spin-right');
      });
      this.fabAdd.addEventListener('mouseleave', () => {
        this.fabAdd.classList.remove('spin-left', 'spin-right');
      });
    }

    // 移动端：表单弹窗支持从标题栏下拉关闭
    enableSheetDismiss(this.formModal, () => this.closeModal(this.formModal));

    // 表单提交
    this.animeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      this.handleFormSubmit();
    });

    // 关闭表单
    const closeForm = () => this.closeModal(this.formModal);
    this.modalClose.addEventListener('click', closeForm);
    this.formCancel.addEventListener('click', closeForm);

    // 关闭删除弹窗
    const closeDelete = () => this.closeModal(this.deleteModal);
    this.deleteClose.addEventListener('click', closeDelete);
    this.deleteCancel.addEventListener('click', closeDelete);
    this.deleteConfirm.addEventListener('click', () => this.handleDelete());
    this.deleteModal.addEventListener('click', (e) => {
      if (e.target === this.deleteModal) closeDelete();
    });

    // 点击模态框外部关闭
    this.formModal.addEventListener('click', (e) => {
      if (e.target === this.formModal) this.closeModal(this.formModal);
    });

    // Escape 键
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.formModal.classList.contains('open')) this.closeModal(this.formModal);
        if (this.deleteModal.classList.contains('open')) this.closeModal(this.deleteModal);
      }
    });
  }

  // ===== 打开表单 =====
  openForm(entry = null, origin = null) {
    this.formModal.classList.add('open');
    this.formModal.classList.toggle('is-editing', Boolean(entry));
    lockBodyScroll();

    if (entry) {
      // 编辑模式
      this.editingId = entry.id;
      this.modalTitle.textContent = '编辑番剧';
      this.formSubmit.innerHTML = '<i class="fas fa-check"></i> 保存修改';
      this.formId.value = entry.id;
      this.formTitle.value = entry.title;
      this.formType.value = entry.type;
      this.formStatus.value = entry.status;
    } else {
      // 添加模式
      this.editingId = null;
      this.modalTitle.textContent = '添加番剧';
      this.formSubmit.innerHTML = '<i class="fas fa-check"></i> 保存';
      this.animeForm.reset();
      this.formId.value = '';
    }

    // 编辑：从被点卡片「生长」；添加：原位「凝聚」淡入（另一种入场），随后聚焦名称输入
    expandFrom(this.formModal, origin, entry ? 'origin' : 'center');
    setTimeout(() => this.formTitle.focus(), 100);
  }

  // ===== 关闭模态框 =====
  closeModal(el) {
    const closingEditor = el === this.formModal && el.classList.contains('is-editing');
    el.classList.remove('open');
    if (el === this.formModal) el.classList.remove('is-editing');
    // 编辑面板关闭后不保留任何残余流光；其它面板与点击效果不变。
    if (closingEditor && window.__fluidClick) window.__fluidClick.clear();
    unlockBodyScroll();
  }

  // ===== 表单提交 =====
  handleFormSubmit() {
    const title = this.formTitle.value.trim();
    if (!title) {
      showToast('请输入名称', 'error');
      this.formTitle.focus();
      return;
    }

    const data = {
      title,
      type: this.formType.value,
      status: this.formStatus.value,
    };

    try {
      if (this.editingId) {
        AnimeDB.update(this.editingId, data);
        showToast('已更新 ✨');
      } else {
        AnimeDB.add(data);
        showToast('已添加 🎉');
        // 添加时放彩纸庆祝
        setTimeout(fireConfetti, 200);
      }
    } catch (error) {
      if (error && error.code === 'DUPLICATE_TITLE') {
        showToast('任意模块中已存在相同类型的剧名', 'error');
        this.formTitle.focus();
        return;
      }
      showToast('保存失败：' + (error && error.message ? error.message : '未知错误'), 'error');
      return;
    }

    this.closeModal(this.formModal);
    this.render();
  }

  // ===== 删除确认 =====
  confirmDelete(id, origin = null) {
    const entry = AnimeDB.getById(id);
    if (!entry) return;
    this.deletingId = id;
    this.deleteTitle.textContent = `「${entry.title}」`;
    this.deleteModal.classList.add('open');
    lockBodyScroll();
    expandFrom(this.deleteModal, origin);
  }

  handleDelete() {
    const id = this.deletingId;
    if (!id) return;

    const entry = AnimeDB.getById(id);
    if (!entry) {
      this.deletingId = null;
      this.closeModal(this.deleteModal);
      return;
    }

    // 保存完整数据用于可能的撤销
    this.pendingDeletes[id] = { ...entry };

    const card = this.listContainer.querySelector(`.card[data-id="${id}"]`);
    if (!card) {
      this.finishDelete(id);
      return;
    }

    // 卡片淡出动画结束后再真正删除；用 animationend + 兜底定时器，避免固定延时竞态
    card.classList.add('removing');
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      card.removeEventListener('animationend', finish);
      this.finishDelete(id);
    };
    card.addEventListener('animationend', finish);
    // 兜底：动画未触发（如 reduced-motion 被拦截）也能完成删除
    setTimeout(finish, 400);
  }

  finishDelete(id) {
    if (this.deletingId !== id) return;
    this.deletingId = null;
    AnimeDB.delete(id);
    this.closeModal(this.deleteModal);
    // 显示带撤销的 Toast
    showUndoToast(
      id,
      (undoId) => this.handleUndoDelete(undoId),
      (expiredId) => { delete this.pendingDeletes[expiredId]; }
    );
    this.render();
  }

  /** 撤销删除 */
  handleUndoDelete(id) {
    const data = this.pendingDeletes[id];
    if (!data) {
      showToast('已无法撤销', 'error');
      return;
    }
    delete this.pendingDeletes[id];
    // 用原始 ID 重新添加
    AnimeDB.undoAdd(data);
    showToast('已恢复 ↩️');
    this.render();
  }

  // ===== 渲染 =====
  render() {

    // 首次加载保留入场动画；后续由点击/筛选/同步触发的重绘直接显示，
    // 不让整批卡片再次从 opacity:0 开始，避免内容在流体出现时短暂消失。
    this.listContainer.classList.toggle('is-rendered', this.hasRendered === true);
    this.hasRendered = true;

    // 获取并筛选数据（搜索词应用于当前模块）
    const query = this.searchQuery;
    let entries = AnimeDB.search({
      query,
      type: this.currentType,
      status: this.currentStatus,
    });

    // 排序（「看完」模块时间常并列，按导入顺序决胜）
    const insertionOrder = this.currentStatus === 'completed';
    entries = sortEntries(entries, resolveSortBy(this.currentSort, this.currentStatus), { insertionOrder });

    // 渲染统计
    this.renderStats();

    // 空状态
    const allEmpty = AnimeDB.getAll().length === 0;
    if (entries.length === 0) {
      this.listContainer.innerHTML = '';
      this.emptyState.classList.add('visible');
      if (query || this.currentType !== 'all' || this.currentStatus !== 'all') {
        this.emptyText.innerHTML = '<i class="fa-solid fa-search" style="opacity:0.4;margin-right:4px"></i> 没有符合条件的结果';
      } else {
        this.emptyText.innerHTML = '<i class="fa-solid fa-pen" style="opacity:0.4;margin-right:4px"></i> 还没有记录，点 + 添加吧';
      }
      return;
    }

    this.emptyState.classList.remove('visible');

    // 渲染卡片
    this.listContainer.innerHTML = entries.map((entry, i) => this.createCard(entry, i)).join('');


    // 绑定卡片事件（委托）
    this.listContainer.querySelectorAll('.card').forEach((card) => {
      // 点击卡片编辑
      card.addEventListener('click', (e) => {
        // 如果点击的是子元素的按钮等，不触发编辑
        if (e.target.closest('.card-delete-btn')) return;
        const id = card.dataset.id;
        const entry = AnimeDB.getById(id);
        if (entry) this.openForm(entry, card);
      });

      // 删除按钮
      const deleteBtn = card.querySelector('.card-delete-btn');
      if (deleteBtn) {
        deleteBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.confirmDelete(card.dataset.id, card);
        });
      }
    });
  }

  renderStats() {
    const stats = AnimeDB.getStats();
    const statMap = { watching: 'statWatching', want_to_watch: 'statWant', completed: 'statCompleted' };

    for (const [key, id] of Object.entries(statMap)) {
      const el = this.$(id);
      const newVal = stats[key];
      if (el.textContent !== String(newVal)) {
        el.textContent = newVal;
        el.classList.remove('pop');
        // 触发重排以重新播放动画
        void el.offsetWidth;
        el.classList.add('pop');
      }
    }

    // 高亮当前筛选
    this.statsBar.querySelectorAll('.stat-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.status === this.currentStatus);
    });
  }

  createCard(entry, index) {
    const typeIcon = TYPE_ICONS[entry.type] || 'film';
    // 错落入场序号交给 CSS 变量，延迟统一写在样式表里（移动端断点可整体覆盖）。
    // 上限 12：长列表后面的卡片不再越等越久
    const stagger = Math.min(index || 0, 12);

    return `
      <div class="card" data-id="${entry.id}" style="--ci: ${stagger}">
        <div class="card-header">
          <div class="card-type-badge" data-type="${entry.type}">
            <i class="fa-solid fa-${typeIcon}"></i>
            <span class="card-type-badge-text">${TYPE_LABELS[entry.type] || entry.type}</span>
          </div>
          <div class="card-title">${this.escapeHtml(entry.title)}</div>
          <button class="card-delete-btn header-btn" title="删除">
            <i class="fa-regular fa-trash-can"></i>
          </button>
        </div>
        <div>
          <span class="card-status ${STATUS_CLASSES[entry.status] || ''}">
            ${STATUS_LABELS[entry.status] || entry.status}
          </span>
        </div>
        <div class="card-footer">
          <span class="card-date"><i class="fa-regular fa-calendar"></i> ${formatDate(entry.createdAt)}</span>
        </div>
      </div>
    `;
  }

  escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }
}

// ============================================================
// 首屏状态：数据到位、首帧渲染完成后收起加载条与骨架屏
// ============================================================

function markAppReady() {
  const html = document.documentElement;
  if (!html || html.classList.contains('app-ready')) return;
  const apply = () => html.classList.add('app-ready');
  // 双 rAF：保证 .app-ready 晚于卡片首帧动画的起始态，收起时不闪
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(apply));
  } else {
    setTimeout(apply, 16);
  }
}

// ============================================================
// 同步状态指示器
// ============================================================

function updateSyncUI(status, msg) {
  const el = document.getElementById('syncStatus');
  const text = document.getElementById('syncText');
  if (!el || !text) return;
  el.className = 'sync-status sync-' + status;
  const icon = el.querySelector('i');
  const icons = {
    local: 'fa-solid fa-cloud-slash',
    syncing: 'fa-solid fa-cloud-arrow-up',
    connected: 'fa-solid fa-cloud-check',
    error: 'fa-solid fa-cloud-exclamation',
  };
  if (icons[status]) icon.className = icons[status];
  text.textContent = msg || { local: '本地', syncing: '同步中…', connected: '已同步', error: '同步失败' }[status] || '本地';
}

function showGitHubStatus(msg, isError) {
  const el = document.getElementById('githubStatus');
  if (el) {
    el.textContent = msg;
    el.style.color = isError ? 'var(--danger)' : 'var(--success)';
  }
}

// ============================================================
// 启动
// ============================================================

document.addEventListener('DOMContentLoaded', async () => {
  // 从 GitHub CDN 拉取数据（不再从 localStorage）
  const defaultRepo = typeof GITHUB_DEFAULT_REPO !== 'undefined' ? GITHUB_DEFAULT_REPO : '';

  // URL 参数 token（跨设备首次配置）
  const urlParams = new URLSearchParams(window.location.search);
  const urlToken = urlParams.get('token');
  let cfg = AnimeDB.getGitHubConfig();

  if (urlToken) {
    AnimeDB.saveGitHubConfig({ token: urlToken, repo: cfg ? cfg.repo : defaultRepo });
    cfg = AnimeDB.getGitHubConfig();
    window.history.replaceState({}, '', window.location.pathname + window.location.hash);
  }

  // 从云端加载数据
  updateSyncUI('syncing');
  try {
    await AnimeDB.init(defaultRepo);
  } catch { updateSyncUI('error', '加载失败'); }

  // 启动应用
  new AniListApp();

  // ===== GitHub 同步弹窗事件 =====
  const githubBtn = document.getElementById('githubBtn');
  const githubModal = document.getElementById('githubModal');
  const githubClose = document.getElementById('githubClose');
  const githubCancel = document.getElementById('githubCancel');
  const githubPushBtn = document.getElementById('githubPushBtn');
  const githubPullBtn = document.getElementById('githubPullBtn');

  if (githubBtn && githubModal) {
    const openGithubModal = () => {
      const c = AnimeDB.getGitHubConfig();
      document.getElementById('githubToken').value = c ? (c.token || '') : '';
      document.getElementById('githubRepo').value = c ? (c.repo || '') : (defaultRepo || '');
      document.getElementById('githubToken').type = 'password';
      githubModal.classList.add('open');
      lockBodyScroll();
      expandFrom(githubModal, githubBtn);
      // 重置 Token 密码门禁状态
      var rGate = document.getElementById('tokenRevealGate');
      var rBtn = document.getElementById('tokenRevealBtn');
      var rPwd = document.getElementById('tokenRevealPwd');
      if (rGate) rGate.style.display = 'none';
      if (rBtn) rBtn.style.display = '';
      if (rPwd) rPwd.value = '';
      var rErr = document.getElementById('tokenRevealErr');
      if (rErr) rErr.classList.remove('show');
    };
    const closeGithubModal = () => {
      // 关闭时记录 session 标记，避免本会话反复弹引导
      sessionStorage.setItem('anilist_gh_dismissed', '1');
      // 恢复标题（如果是首次配置引导弹窗）
      const titleEl = githubModal.querySelector('.modal-title');
      if (titleEl && titleEl.dataset.origTitle) {
        titleEl.innerHTML = titleEl.dataset.origTitle;
      }
      githubModal.classList.remove('open');
      unlockBodyScroll();
    };

    githubBtn.addEventListener('click', openGithubModal);
    githubClose.addEventListener('click', closeGithubModal);
    githubCancel.addEventListener('click', closeGithubModal);
    githubModal.addEventListener('click', (e) => {
      if (e.target === githubModal) closeGithubModal();
    });

    // 移动端：GitHub 配置弹窗支持从标题栏下拉关闭
    enableSheetDismiss(githubModal, closeGithubModal);

    // 上传到云端
    githubPushBtn.addEventListener('click', async () => {
      const token = document.getElementById('githubToken').value.trim();
      const repo = document.getElementById('githubRepo').value.trim();
      if (!token || !repo) {
        showGitHubStatus('请填写 Token 和仓库名', true);
        return;
      }
      AnimeDB.saveGitHubConfig({ token, repo });
      showGitHubStatus('正在上传…');
      updateSyncUI('syncing');
      try {
        await AnimeDB.push();
        showGitHubStatus('✅ 上传成功！');
        updateSyncUI('connected', '云端');
      } catch (e) {
        showGitHubStatus('❌ ' + e.message, true);
        updateSyncUI('error');
      }
    });

    // 从云端下载
    githubPullBtn.addEventListener('click', async () => {
      const token = document.getElementById('githubToken').value.trim();
      const repo = document.getElementById('githubRepo').value.trim();
      if (!repo) {
        showGitHubStatus('请填写仓库名', true);
        return;
      }
      AnimeDB.saveGitHubConfig({ token, repo });
      showGitHubStatus('正在下载…');
      updateSyncUI('syncing');
      try {
        // force：必须真的从云端下载，不能被首屏缓存顶替
        await AnimeDB.init(repo, { force: true });
        const count = AnimeDB.getAll().length;
        showGitHubStatus(`✅ 已加载 ${count} 条云端数据`);
        updateSyncUI('connected', '云端');
        const app = window.__anilistApp;
        if (app) app.render();
      } catch (e) {
        showGitHubStatus('❌ ' + e.message, true);
        updateSyncUI('error');
      }
    });

    // ===== 新设备引导：未配 token 时自动弹出配置窗口 =====
    (function autoPromptGitHub() {
      const cfg = AnimeDB.getGitHubConfig();
      const hasToken = cfg && cfg.token;
      const dismissed = sessionStorage.getItem('anilist_gh_dismissed');
      if (hasToken || dismissed) return;

      setTimeout(() => {
        const titleEl = githubModal.querySelector('.modal-title');
        if (titleEl) {
          titleEl.dataset.origTitle = titleEl.innerHTML;
          titleEl.innerHTML = '<i class="fa-brands fa-github"></i> 首次配置 · 云同步';
        }
        showGitHubStatus('🔑 首次使用请填写 GitHub Personal Access Token，仅需配置一次', false);
        openGithubModal();
      }, 1200);
    })();
  }

  // Escape 键关闭
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const modals = document.querySelectorAll('.modal-overlay.open');
      modals.forEach(m => m.classList.remove('open'));
      unlockBodyScroll();
    }
  });
});
