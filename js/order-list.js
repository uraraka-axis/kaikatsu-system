// ===== Role Detection (from API via userLoaded event) =====
var viewMode = 'store';
var currentUser = null;

// ===== Status Constants =====
// 全種別共通の5段階（番号は共通、ラベルは種別で異なる）
var STATUS = {
  REQUESTING: 0, // ①依頼中
  ORDERED: 1,    // ②発注済
  DELIVERING: 2, // ③配達中（備品・部品）/ 修理待ち（修理）
  DELIVERED: 3,  // ④納品済（備品・部品）/ 修理済（修理）
  COMPLETED: 4   // ⑤完了
};

// 種別ごとのステータスラベル
var STATUS_LABELS_BY_TYPE = {
  equipment:          { 0: '依頼中', 1: '発注済', 2: '配達中', 3: '納品済', 4: '完了' },
  'chair-equipment':  { 0: '依頼中', 1: '発注済', 2: '配達中', 3: '納品済', 4: '完了' },
  parts:              { 0: '依頼中', 1: '発注済', 2: '配達中', 3: '納品済', 4: '完了' },
  repair:             { 0: '依頼中', 1: '発注済', 2: '修理待ち', 3: '修理済', 4: '完了' },
  // シート交換は「発注＝業者への見積依頼」のため 1 を「見積依頼済」と呼ぶ（2026-12 変更）
  'seat-replacement': { 0: '依頼中', 1: '見積依頼済', 2: '修理待ち', 3: '修理済', 4: '完了' },
  'chair-repair':     { 0: '依頼中', 1: '発注済', 2: '修理待ち', 3: '修理済', 4: '完了' },
  'club-replacement': { 0: '依頼中', 1: '発注済', 2: '配達中', 3: '納品済', 4: '完了' },
  // 骨盤底筋チェア修理は 依頼中(0) → 修理手配済(1) → 完了(4) の3段階（フロムナウ様が更新）
  'pelvic-repair':    { 0: '依頼中', 1: '修理手配済', 4: '完了' }
};

// 種別ごとのCSSクラス
var STATUS_CLASSES_BY_TYPE = {
  equipment:          { 0: 'status-requesting', 1: 'status-ordered', 2: 'status-delivering', 3: 'status-delivered', 4: 'status-completed' },
  'chair-equipment':  { 0: 'status-requesting', 1: 'status-ordered', 2: 'status-delivering', 3: 'status-delivered', 4: 'status-completed' },
  parts:              { 0: 'status-requesting', 1: 'status-ordered', 2: 'status-delivering', 3: 'status-delivered', 4: 'status-completed' },
  repair:             { 0: 'status-requesting', 1: 'status-ordered', 2: 'status-waiting-repair', 3: 'status-repaired', 4: 'status-completed' },
  'seat-replacement': { 0: 'status-requesting', 1: 'status-ordered', 2: 'status-waiting-repair', 3: 'status-repaired', 4: 'status-completed' },
  'chair-repair':     { 0: 'status-requesting', 1: 'status-ordered', 2: 'status-waiting-repair', 3: 'status-repaired', 4: 'status-completed' },
  'club-replacement': { 0: 'status-requesting', 1: 'status-ordered', 2: 'status-delivering', 3: 'status-delivered', 4: 'status-completed' },
  'pelvic-repair':    { 0: 'status-requesting', 1: 'status-waiting-repair', 4: 'status-completed' }
};

// 修理パートナー（フロムナウ様=partner は更新可 / NTJ様など=partner_view は閲覧のみ）
function isPartnerRole(role) {
  return role === 'partner' || role === 'partner_view';
}

// 骨盤底筋チェア修理のフィルタ用ステータス（パートナー画面）
var PELVIC_FILTER_STATUS_OPTIONS = [
  { value: '0', label: '依頼中' },
  { value: '1', label: '修理手配済' },
  { value: '4', label: '完了' }
];

// 修理ライク種別（修理と同じステータスフロー / UI を持つ）の判定
function isRepairLikeType(type) {
  return type === 'repair' || type === 'seat-replacement' || type === 'chair-repair';
}

// 備品ライク種別（備品と同じ明細/ステータスフローを持つ）の判定
function isEquipmentLikeType(type) {
  return type === 'equipment' || type === 'chair-equipment';
}

// フィルタ用の共通ラベル（種別横断）
var FILTER_STATUS_OPTIONS = [
  { value: '0', label: '依頼中' },
  { value: '1', label: '発注済' },
  { value: '2', label: '配達中/修理待ち' },
  { value: '3', label: '納品済/修理済' },
  { value: '4', label: '完了' }
];

function getStatusLabel(status, type) {
  return (STATUS_LABELS_BY_TYPE[type] || STATUS_LABELS_BY_TYPE.equipment)[status] || '';
}

function getStatusClass(status, type) {
  return (STATUS_CLASSES_BY_TYPE[type] || STATUS_CLASSES_BY_TYPE.equipment)[status] || '';
}

// ===== Categories Master（締めルール参照用） =====
var categoriesMap = {}; // code -> { closing_type, closing_day }

// ===== Date Helpers =====
// 備品の納品予定日デフォルト値
// カテゴリの締めルールから「次の締め日 + 4日」を返す（配達に約4日かかる前提）。
// none の場合は空文字を返し、admin に手入力させる。
function getEquipmentDeliveryDate(order) {
  if (!order || !order.category_code) return '';
  var closing = categoriesMap[order.category_code];
  if (!closing) return '';
  var today = new Date();

  if (closing.closing_type === 'monthly') {
    var day = today.getDate();
    var year = today.getFullYear();
    var month = today.getMonth(); // 0-based
    if (day > closing.closing_day) month += 1;
    return formatDate(new Date(year, month, closing.closing_day + 4));
  }

  if (closing.closing_type === 'weekly') {
    var currentDow = today.getDay();
    var daysUntil = ((closing.closing_day - currentDow + 7) % 7) + 4;
    var d = new Date(today);
    d.setDate(today.getDate() + daysUntil);
    return formatDate(d);
  }

  return '';
}

function formatDate(d) {
  var y = d.getFullYear();
  var m = String(d.getMonth() + 1).padStart(2, '0');
  var day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

function todayStr() {
  var d = new Date();
  return d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
}

function nowStr() {
  var d = new Date();
  return todayStr() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function getCurrentUser() {
  return currentUser ? currentUser.name : '';
}

// ===== Zone / Area / Shop Master (populated from API) =====
var zones = [];
var areas = [];
var shops = [];

function getShopName(code) {
  var shop = shops.find(function(s) { return s.shop_code === code; });
  return shop ? shop.shop_name : code;
}

// ===== Order Data (populated from API) =====
var currentOrders = [];
var expandedIds = {};
var selectedIds = {}; // 一括ステータス変更用チェック状態（再描画で消えないよう保持）

// ===== Pagination state =====
var PAGE_SIZE_STORAGE_KEY = 'pagesize:order-list';
var defaultPageSize = 20;
var pageSize = defaultPageSize; // 1ページの表示件数（数値 or 'all'）
var displayLimit = defaultPageSize; // 現在表示している件数（次を表示で増加）

function loadPageSize() {
  try {
    var stored = sessionStorage.getItem(PAGE_SIZE_STORAGE_KEY);
    if (stored === null) return;
    if (stored === 'all') { pageSize = 'all'; return; }
    var n = parseInt(stored, 10);
    if (n > 0) pageSize = n;
  } catch (e) {}
}

function savePageSize() {
  try { sessionStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(pageSize)); } catch (e) {}
}

// ===== API Helpers =====
// セッション切れ（401）はログイン画面へ
function apiJson(r) {
  if (r.status === 401) { window.location.href = 'login.html'; }
  return r.json();
}

function apiGet(url) {
  return fetch(url, { credentials: 'same-origin' })
    .then(apiJson);
}

function apiPost(url, body) {
  return fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).then(apiJson);
}

// ===== Fetch Master Data =====
function fetchMasterData(callback) {
  if (viewMode !== 'admin') {
    callback();
    return;
  }
  var done = 0;
  var total = 4;

  function checkDone() {
    done++;
    if (done < total) return;
    // ロール別に zones/areas/shops を管轄スコープに絞り込む
    applyRoleScopeToMasters();
    // Populate zone select
    var zoneSelect = document.getElementById('filterZone');
    if (zoneSelect) {
      // zone/area ロールは管轄ゾーン 1 つだけ表示 + disabled
      if (currentUser && (currentUser.role === 'zone' || currentUser.role === 'area')) {
        zoneSelect.innerHTML = '';
        zones.forEach(function(z) {
          zoneSelect.innerHTML += '<option value="' + z.zone_code + '">' + z.zone_code + ':' + z.zone_name + '</option>';
        });
        zoneSelect.disabled = true;
        if (zones[0]) zoneSelect.value = zones[0].zone_code;
      } else {
        zoneSelect.innerHTML = '<option value="">すべて</option>';
        zones.forEach(function(z) {
          zoneSelect.innerHTML += '<option value="' + z.zone_code + '">' + z.zone_code + ':' + z.zone_name + '</option>';
        });
      }
    }
    // area/shop の初期化は initView の restoreFilters 内で行う（applyFiltersの二重発火防止）
    callback();
  }

  // ロール別の管轄スコープを zones/areas/shops に適用
  function applyRoleScopeToMasters() {
    if (!currentUser) return;
    if (currentUser.role === 'zone' && currentUser.zone_code) {
      zones = zones.filter(function(z) { return z.zone_code === currentUser.zone_code; });
      areas = areas.filter(function(a) { return a.zone_code === currentUser.zone_code; });
      var validAreaCodes = areas.map(function(a) { return a.area_code; });
      shops = shops.filter(function(s) { return validAreaCodes.indexOf(s.area_code) !== -1; });
    } else if (currentUser.role === 'area' && currentUser.area_code) {
      var myArea = null;
      for (var i = 0; i < areas.length; i++) {
        if (areas[i].area_code === currentUser.area_code) { myArea = areas[i]; break; }
      }
      var myZoneCode = myArea ? myArea.zone_code : null;
      zones = zones.filter(function(z) { return z.zone_code === myZoneCode; });
      areas = areas.filter(function(a) { return a.area_code === currentUser.area_code; });
      shops = shops.filter(function(s) { return s.area_code === currentUser.area_code; });
    }
  }

  apiGet('api/master/zones.php')
    .then(function(data) { zones = data.data || []; checkDone(); })
    .catch(function(e) { console.error('Failed to fetch zones:', e); zones = []; checkDone(); });

  apiGet('api/master/areas.php')
    .then(function(data) { areas = data.data || []; checkDone(); })
    .catch(function(e) { console.error('Failed to fetch areas:', e); areas = []; checkDone(); });

  apiGet('api/master/shops.php')
    .then(function(data) { shops = data.data || []; checkDone(); })
    .catch(function(e) { console.error('Failed to fetch shops:', e); shops = []; checkDone(); });

  apiGet('api/master/categories.php')
    .then(function(data) {
      var cats = data.data || [];
      cats.forEach(function(c) {
        categoriesMap[c.code] = { closing_type: c.closing_type, closing_day: c.closing_day, name: c.name };
      });
      // カテゴリプルダウンを動的構築（管理者/店舗どちらのフィルタも対応）
      ['adminFilterCategory', 'filterCategory'].forEach(function(id) {
        var sel = document.getElementById(id);
        if (!sel) return;
        // 「すべて」「カテゴリ」など先頭の option は維持
        while (sel.options.length > 1) sel.remove(1);
        cats.forEach(function(c) {
          var opt = document.createElement('option');
          opt.value = c.code;
          opt.textContent = c.name;
          sel.appendChild(opt);
        });
      });
      checkDone();
    })
    .catch(function(e) { console.error('Failed to fetch categories:', e); checkDone(); });
}

// ===== Fetch Orders =====
function fetchOrders(callback) {
  var params = [];

  if (viewMode === 'admin') {
    var catFilterAdmin = document.getElementById('adminFilterCategory').value;
    var typeFilter = document.getElementById('adminFilterType').value;
    var statusFilter = document.getElementById('adminFilterStatus').value;
    var shopFilter = document.getElementById('filterShop').value;
    var zoneFilter = document.getElementById('filterZone').value;
    var areaFilter = document.getElementById('filterArea').value;
    var dateFrom = document.getElementById('filterDateFrom').value;
    var dateTo = document.getElementById('filterDateTo').value;

    if (catFilterAdmin) params.push('category=' + encodeURIComponent(catFilterAdmin));
    if (typeFilter) params.push('type=' + encodeURIComponent(typeFilter));
    if (statusFilter !== '') params.push('status=' + encodeURIComponent(statusFilter));
    if (shopFilter) params.push('shop=' + encodeURIComponent(shopFilter));
    if (zoneFilter) params.push('zone=' + encodeURIComponent(zoneFilter));
    if (areaFilter) params.push('area=' + encodeURIComponent(areaFilter));
    if (dateFrom) params.push('date_from=' + encodeURIComponent(dateFrom));
    if (dateTo) params.push('date_to=' + encodeURIComponent(dateTo));
  } else {
    var catFilter = document.getElementById('filterCategory').value;
    var typeFilter2 = document.getElementById('filterType').value;
    var statusFilter2 = document.getElementById('filterStatus').value;
    var dateFromS = document.getElementById('storeFilterDateFrom').value;
    var dateToS = document.getElementById('storeFilterDateTo').value;

    if (catFilter) params.push('category=' + encodeURIComponent(catFilter));
    if (typeFilter2) params.push('type=' + encodeURIComponent(typeFilter2));
    if (statusFilter2 !== '') params.push('status=' + encodeURIComponent(statusFilter2));
    if (dateFromS) params.push('date_from=' + encodeURIComponent(dateFromS));
    if (dateToS) params.push('date_to=' + encodeURIComponent(dateToS));
  }

  var url = 'api/orders.php' + (params.length ? '?' + params.join('&') : '');

  if (typeof window.showLoading === 'function') window.showLoading('発注一覧を読み込み中…');
  apiGet(url)
    .then(function(data) {
      currentOrders = data.data || [];
      if (callback) callback();
    })
    .catch(function(e) {
      console.error('Failed to fetch orders:', e);
      currentOrders = [];
      if (callback) callback();
    })
    .finally(function() {
      if (typeof window.hideLoading === 'function') window.hideLoading();
    });
}

// ===== 検索条件の保存/復元（同タブ内のみ保持） =====
var FILTER_STORAGE_KEY = 'filters:order-list';
var FILTER_FIELDS_ADMIN = ['adminFilterCategory', 'adminFilterType', 'adminFilterStatus',
                            'filterShop', 'filterZone', 'filterArea', 'filterDateFrom', 'filterDateTo'];
var FILTER_FIELDS_STORE = ['filterCategory', 'filterType', 'filterStatus', 'storeFilterDateFrom', 'storeFilterDateTo'];
var isInitializing = true; // 初期化中は saveFilters を抑止（空値での上書きを防ぐ）

function saveFilters() {
  if (isInitializing) return;
  var fields = viewMode === 'admin' ? FILTER_FIELDS_ADMIN : FILTER_FIELDS_STORE;
  var state = {};
  fields.forEach(function(id) {
    var el = document.getElementById(id);
    if (el && !el.disabled) state[id] = el.value;
  });
  try { sessionStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
}

function restoreFilters() {
  var raw;
  try { raw = sessionStorage.getItem(FILTER_STORAGE_KEY); } catch (e) { /* fall through to init dropdowns */ }
  var state;
  try { state = raw ? JSON.parse(raw) : {}; } catch (e) { state = {}; }

  var isZone = currentUser && currentUser.role === 'zone';
  var isArea = currentUser && currentUser.role === 'area';

  // adminの場合、zone→area→shop の順に値を設定しながらカスケード初期化
  if (viewMode === 'admin') {
    var zoneEl = document.getElementById('filterZone');
    if (zoneEl) {
      // zone/area は管轄コードを強制（前回フィルタの値で上書きされないように）
      if (isZone || isArea) {
        zoneEl.value = currentUser.zone_code || (zoneEl.options[0] && zoneEl.options[0].value) || '';
      } else {
        zoneEl.value = state.filterZone || '';
      }
    }
    onZoneChange(); // area選択肢を再生成（applyFiltersはisInitializingで抑止）

    var areaEl = document.getElementById('filterArea');
    if (areaEl) {
      if (isArea) {
        // area ロールは管轄エリアを強制
        areaEl.value = currentUser.area_code || (areaEl.options[0] && areaEl.options[0].value) || '';
      } else {
        areaEl.value = state.filterArea || '';
      }
    }
    onAreaChange(); // shop選択肢を再生成

    var shopEl = document.getElementById('filterShop');
    if (shopEl && state.filterShop) shopEl.value = state.filterShop;
  }

  // その他のフィルタ（カスケード非依存）
  Object.keys(state).forEach(function(id) {
    if (id === 'filterZone' || id === 'filterArea' || id === 'filterShop') return;
    var el = document.getElementById(id);
    if (el && !el.disabled) el.value = state[id];
  });

  // 初回表示（保存フィルタが無いとき）は発注日Fromを直近3ヶ月前に既定設定し、
  // 取得件数を抑える（admin・店舗とも。過去分を見たいときはFromを空にする）。
  var dateFromId = viewMode === 'admin' ? 'filterDateFrom'
                 : (viewMode === 'store' ? 'storeFilterDateFrom' : null);
  if (dateFromId && !(dateFromId in state)) {
    var dfEl = document.getElementById(dateFromId);
    if (dfEl && !dfEl.value) {
      var d = new Date();
      d.setMonth(d.getMonth() - 3);
      var pad2 = function(n) { return (n < 10 ? '0' : '') + n; };
      dfEl.value = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }
  }
}

// ===== Init =====
function initView() {
  document.getElementById('storeFilterBar').style.display = viewMode === 'store' ? 'block' : 'none';
  document.getElementById('storeActionBar').style.display = viewMode === 'store' ? 'flex' : 'none';
  document.getElementById('adminFilterBar').style.display = viewMode === 'admin' ? 'block' : 'none';
  // 管理ビュー（admin/system/zone/area）ではアクションバーを表示。
  // ただし一括変更・メール下書きは admin/system のみ。Excel出力は zone/area も可（管轄スコープ）。
  document.getElementById('adminActionBar').style.display = (viewMode === 'admin') ? 'flex' : 'none';
  var operate = !!window.__canOperate;
  var btnBulk = document.getElementById('btnBulkStatus');
  var btnDraft = document.getElementById('btnDraftMails');
  if (btnBulk) btnBulk.style.display = operate ? '' : 'none';
  if (btnDraft) btnDraft.style.display = operate ? '' : 'none';
  // 修理パートナーは骨盤底筋チェア修理のみ（サーバ側で種別固定）。カテゴリ・種別の絞り込みは不要で、
  // ステータスは 依頼中／修理手配済／完了 の3つ
  if (currentUser && isPartnerRole(currentUser.role)) {
    ['adminFilterCategory', 'adminFilterType'].forEach(function(id) {
      var el = document.getElementById(id);
      var grp = el && el.closest('.filter-group');
      if (grp) grp.style.display = 'none';
    });
    var stSel = document.getElementById('adminFilterStatus');
    if (stSel) {
      stSel.innerHTML = '<option value="">すべて</option>' + PELVIC_FILTER_STATUS_OPTIONS.map(function(o) {
        return '<option value="' + o.value + '">' + o.label + '</option>';
      }).join('');
    }
  }
  renderTableHeader();
  loadPageSize();
  displayLimit = (pageSize === 'all') ? Number.MAX_SAFE_INTEGER : pageSize;
  restoreFilters();
  // 初期化完了：以降の applyFilters → saveFilters はユーザー操作によるもの
  isInitializing = false;
  fetchOrders(function() {
    renderOrders();
  });
}

// ===== Table Header =====
// 発注日を YYYY- / MM-DD の2行で表示（列幅節約・PC/iPad共通）。
// 日付はシステム生成（YYYY-MM-DD）なので <br> 挿入で XSS リスクなし。
function formatOrderDate(d) {
  var s = (d == null) ? '' : String(d);
  var m = s.match(/^(\d{4})-(\d{2}-\d{2})/);
  return m ? (m[1] + '-<br>' + m[2]) : escapeHtml(s);
}

function renderTableHeader() {
  var thead = document.getElementById('orderTableHead');
  // iPad時の min-width をロール別に切り替えるためのマーカー（adminのみ店舗列あり）
  thead.closest('table').classList.toggle('with-shop-col', viewMode === 'admin');
  if (viewMode === 'admin') {
    // table-layout:fixed のため各列に固定幅を指定（内容列のみ幅未指定で残余を吸収）
    // 発注日=nowrap1行ぶんの幅 / 発注番号=折返し前提で細め / 詳細=余裕を確保
    thead.innerHTML = '<tr>' +
      '<th style="width:40px"><input type="checkbox" id="selectAll" onchange="toggleAll(this)"></th>' +
      '<th style="width:76px">発注日</th><th style="width:96px">種別</th><th style="width:150px">発注番号</th><th style="width:116px">店舗</th><th class="col-category">カテゴリ</th><th class="col-content">内容</th>' +
      '<th class="col-count">発注数</th><th class="col-amount">金額</th><th class="col-status">ステータス</th>' +
      '<th style="width:64px">詳細</th></tr>';
  } else {
    thead.innerHTML = '<tr>' +
      '<th style="width:40px"><input type="checkbox" id="selectAll" onchange="toggleAll(this)"></th>' +
      '<th style="width:76px">発注日</th><th style="width:96px">種別</th><th style="width:150px">発注番号</th><th class="col-category">カテゴリ</th><th class="col-content">内容</th>' +
      '<th class="col-count">発注数</th><th class="col-amount">金額</th><th class="col-status">ステータス</th>' +
      '<th style="width:64px">詳細</th></tr>';
  }
}

// ===== Cascading Filters =====
function onZoneChange() {
  var zoneVal = document.getElementById('filterZone').value;
  var areaSelect = document.getElementById('filterArea');
  var filtered = zoneVal ? areas.filter(function(a) { return a.zone_code === zoneVal; }) : areas;
  var isArea = currentUser && currentUser.role === 'area';
  if (isArea) {
    // area ロールは管轄エリアのみ + disabled
    areaSelect.innerHTML = filtered.map(function(a) {
      return '<option value="' + a.area_code + '">' + a.area_code + ':' + escapeHtml(a.area_name) + '</option>';
    }).join('');
    areaSelect.disabled = true;
    if (filtered[0]) areaSelect.value = filtered[0].area_code;
  } else {
    areaSelect.innerHTML = '<option value="">すべて</option>' +
      filtered.map(function(a) { return '<option value="' + a.area_code + '">' + a.area_code + ':' + escapeHtml(a.area_name) + '</option>'; }).join('');
  }
  onAreaChange();
}

function onAreaChange() {
  var areaVal = document.getElementById('filterArea').value;
  var zoneVal = document.getElementById('filterZone').value;
  var shopSelect = document.getElementById('filterShop');
  var filtered = shops;
  if (areaVal) {
    filtered = shops.filter(function(s) { return s.area_code === areaVal; });
  } else if (zoneVal) {
    var areaCodes = areas.filter(function(a) { return a.zone_code === zoneVal; }).map(function(a) { return a.area_code; });
    filtered = shops.filter(function(s) { return areaCodes.indexOf(s.area_code) >= 0; });
  }
  shopSelect.innerHTML = '<option value="">すべて</option>' +
    filtered.map(function(s) { return '<option value="' + s.shop_code + '">' + s.shop_code + ':' + escapeHtml(s.shop_name) + '</option>'; }).join('');
  applyFilters();
}

// ===== Apply Filters (fetch from API and re-render) =====
function applyFilters() {
  if (isInitializing) return; // 初期化中の二重発火を防ぐ
  saveFilters();
  // フィルタ変更時は選択をクリア（「見えている行だけが対象」に揃える）。
  // 種別など条件を変えると非表示の選択が黙って残り、出力対象に混ざるのを防ぐ。
  // ページング（もっと見る）内の保持には影響しない（applyFilters は条件変更時のみ呼ばれる）。
  selectedIds = {};
  var selectAllReset = document.getElementById('selectAll');
  if (selectAllReset) selectAllReset.checked = false;
  // フィルタ変更時は表示件数をリセット
  displayLimit = (pageSize === 'all') ? Number.MAX_SAFE_INTEGER : pageSize;
  fetchOrders(function() {
    renderOrders();
  });
}

// ===== Format unavail_dates for display =====
function formatUnavailDate(ud) {
  var label = ud.date;
  if (ud.is_all_day) {
    label += '（終日）';
  } else {
    var parts = [];
    // 時刻は HH:MM 表示（DBは HH:MM:SS。秒は不要）
    if (ud.time_start) parts.push(String(ud.time_start).slice(0, 5));
    if (ud.time_end) parts.push(String(ud.time_end).slice(0, 5));
    if (parts.length) {
      label += '（' + parts.join('〜') + '）';
    }
  }
  return label;
}

function formatUnavailDates(arr) {
  if (!arr || !arr.length) return [];
  return arr.map(formatUnavailDate);
}

function formatUnavailDays(arr) {
  if (!arr || !arr.length) return [];
  var dayMap = { monday: '月曜日', tuesday: '火曜日', wednesday: '水曜日', thursday: '木曜日', friday: '金曜日', saturday: '土曜日', sunday: '日曜日' };
  return arr.filter(function(d) { return d; }).map(function(d) { return dayMap[d] || d; });
}

// ===== Render Orders =====
function renderOrders() {
  var filtered = currentOrders.slice();

  // APIの返却順（date DESC）を維持 — 再ソート不要

  // 表示件数のスライス
  var sliced;
  if (pageSize === 'all') {
    sliced = filtered;
    displayLimit = filtered.length;
  } else {
    displayLimit = Math.min(displayLimit, filtered.length);
    sliced = filtered.slice(0, displayLimit);
  }

  var colSpan = viewMode === 'admin' ? 11 : 10;
  var tbody = document.getElementById('orderTableBody');
  var html = '';

  sliced.forEach(function(o) {
    var typeClass = 'type-' + o.type;
    var typeLabel = o.type === 'repair' ? '修理'
                  : o.type === 'equipment' ? '備品'
                  : o.type === 'chair-equipment' ? 'チェア備品'
                  : o.type === 'parts' ? '部品'
                  : o.type === 'seat-replacement' ? '交換'
                  : o.type === 'club-replacement' ? '代替ゴルフ'
                  : o.type === 'chair-repair' ? 'チェア修理'
                  : o.type === 'pelvic-repair' ? '骨盤修理'  // 列幅に収まる4文字（内容列に「骨盤底筋チェア」と出る）
                  : o.type;
    var statusClass = getStatusClass(o.status, o.type);
    var statusLabel = getStatusLabel(o.status, o.type);
    var catLabel = (categoriesMap[o.category_code] && categoriesMap[o.category_code].name) || o.category_code;
    var displayAmount = getDisplayAmount(o);
    var isOpen = !!expandedIds[o.id];

    var orderCount = 1;
    var contentLabel = o.content_label || '';
    if (isEquipmentLikeType(o.type) && o.equip_items) {
      orderCount = o.equip_items.length;
    }

    var checkedAttr = selectedIds[o.id] ? ' checked' : '';
    html += '<tr class="order-row ' + o.type + '" onclick="onRowClick(event, \'' + o.id + '\')">' +
      '<td class="td-checkbox"><input type="checkbox" class="order-check" data-id="' + o.id + '" onchange="onCheckChange(this)"' + checkedAttr + '></td>' +
      '<td>' + formatOrderDate(o.date) + '</td>' +
      '<td><span class="type-badge ' + typeClass + '">' + typeLabel + '</span></td>' +
      '<td><strong>' + o.id + '</strong></td>';

    if (viewMode === 'admin') {
      html += '<td>' + escapeHtml(o.shop_name || o.shop_code) + '</td>';
    }

    html += '<td>' + escapeHtml(catLabel) + '</td>' +
      '<td class="td-content"><span class="content-text">' + escapeHtml(contentLabel) + '</span></td>' +
      '<td class="td-count">' + orderCount + '</td>' +
      '<td class="td-amount">' + displayAmount + '</td>' +
      '<td class="td-status"><span class="status-badge ' + statusClass + '">' + statusLabel + '</span></td>' +
      '<td><button class="btn-sm">' + (isOpen ? '−' : '+') + '</button></td>' +
    '</tr>';

    html += '<tr class="detail-panel' + (isOpen ? ' open' : '') + '" id="detail-' + o.id + '">' +
      '<td colspan="' + colSpan + '"><div class="detail-content">';
    html += renderDetailContent(o);
    html += '</div></td></tr>';
  });

  if (!filtered.length) {
    html = '<tr><td colspan="' + colSpan + '" style="text-align:center;padding:40px;color:#94a3b8;">該当する発注がありません</td></tr>';
  }

  tbody.innerHTML = html;
  renderPagination(filtered.length);
}

// ===== Pagination UI =====
function renderPagination(totalCount) {
  var info = document.getElementById('paginationInfo');
  var btn  = document.getElementById('showMoreBtn');
  var sel  = document.getElementById('pageSizeSelect');
  if (!info || !btn || !sel) return;

  // セレクトの初期値同期
  sel.value = pageSize === 'all' ? 'all' : String(pageSize);

  if (totalCount === 0) {
    info.textContent = '';
    btn.style.display = 'none';
    return;
  }

  var shown = pageSize === 'all' ? totalCount : Math.min(displayLimit, totalCount);
  info.textContent = '全 ' + totalCount + ' 件中 ' + shown + ' 件表示中';

  if (pageSize === 'all' || shown >= totalCount) {
    btn.style.display = 'none';
  } else {
    btn.style.display = '';
    var nextCount = Math.min(totalCount - shown, pageSize);
    btn.textContent = '次を表示（' + nextCount + '件）';
  }
}

function showMoreOrders() {
  if (pageSize === 'all') return;
  displayLimit += pageSize;
  renderOrders();
}

function onPageSizeChange() {
  var sel = document.getElementById('pageSizeSelect');
  if (!sel) return;
  if (sel.value === 'all') {
    pageSize = 'all';
  } else {
    pageSize = parseInt(sel.value, 10) || defaultPageSize;
    displayLimit = pageSize;
  }
  savePageSize();
  renderOrders();
}

// 0 を「値なし」と誤判定しないための存在判定（null / undefined / 空文字のみ「なし」）
function hasAmount(v) { return v !== null && v !== undefined && v !== ''; }
function yenOrDash(v) { return hasAmount(v) ? '¥' + Number(v).toLocaleString() : '—'; }

function getDisplayAmount(o) {
  if (hasAmount(o.final_amount)) return '¥' + Number(o.final_amount).toLocaleString();
  if (hasAmount(o.estimate_amount)) return '¥' + Number(o.estimate_amount).toLocaleString();
  return '—';
}

// ===== Detail Content =====
function renderDetailContent(o) {
  var html = '';

  html += '<div class="detail-two-col">';

  // Left: 依頼内容（読み取り専用）
  html += '<div>';
  html += '<div class="detail-section-title store-info">依頼内容</div>';

  if (o.type === 'pelvic-repair') {
    // 骨盤底筋チェア修理: 機材は骨盤底筋チェア固定。シリアルナンバー＋不具合内容＋対応不可日時/曜日＋シリアル写真
    html += '<div class="detail-grid">' +
      '<div><div class="detail-label">対象機材</div><div class="detail-value">骨盤底筋チェア</div></div>' +
      '<div><div class="detail-label">シリアルナンバー</div><div class="detail-value">' + escapeHtml(o.serial_no || '') + '</div></div>' +
      '<div style="grid-column:1/-1;"><div class="detail-label">不具合内容</div><div class="detail-value" style="white-space:pre-wrap;">' + escapeHtml(o.issue || '') + '</div></div>' +
    '</div>';
    var pUnavailDates = formatUnavailDates(o.unavail_dates);
    var pUnavailDays = formatUnavailDays(o.unavail_days);
    if (pUnavailDates.length || pUnavailDays.length) {
      html += '<div class="detail-grid">';
      if (pUnavailDates.length) {
        html += '<div><div class="detail-label">対応不可日時</div><div class="detail-value">' + pUnavailDates.join('<br>') + '</div></div>';
      }
      if (pUnavailDays.length) {
        html += '<div><div class="detail-label">対応不可曜日</div><div class="detail-value">' + pUnavailDays.join('、') + '</div></div>';
      }
      html += '</div>';
    }
    if (o.photos && o.photos.length > 0) {
      var pDamage = o.photos.filter(function(p) { return p.kind !== 'serial'; });
      var pSerial = o.photos.filter(function(p) { return p.kind === 'serial'; });
      if (pDamage.length > 0) html += renderPhotos(pDamage, '故障箇所の写真');
      if (pSerial.length > 0) html += renderPhotos(pSerial, 'シリアルナンバーの写真');
    }
  } else if (isRepairLikeType(o.type)) {
    var equipLabel = o.type === 'seat-replacement' ? 'マシン名・品番' : '故障機材';
    var issueLabel = o.type === 'seat-replacement' ? '依頼内容' : '不具合内容';
    var photoLabel = o.type === 'seat-replacement' ? 'マシン写真' : '故障箇所の写真';
    if (o.type === 'chair-repair') {
      // チェア修理: 機材はマッサージチェア固定のため、製造番号＋申請者＋不具合内容を表示（モック06）
      html += '<div class="detail-grid">' +
        '<div><div class="detail-label">製造番号</div><div class="detail-value">' + escapeHtml(o.serial_no || '') + '</div></div>' +
        '<div><div class="detail-label">申請者</div><div class="detail-value">' + escapeHtml(o.applicant || '') + '</div></div>' +
        '<div style="grid-column:1/-1;"><div class="detail-label">不具合内容</div><div class="detail-value" style="white-space:pre-wrap;">' + escapeHtml(o.issue || '') + '</div></div>' +
      '</div>';
    } else {
    html += '<div class="detail-grid">' +
      '<div><div class="detail-label">' + equipLabel + '</div><div class="detail-value">' + escapeHtml(o.equipment_name || '') + '</div></div>' +
      '<div><div class="detail-label">' + issueLabel + '</div><div class="detail-value">' + escapeHtml(o.issue || '') + '</div></div>' +
    '</div>';
    }
    if (o.type === 'repair' && o.comment) {
      html += '<div class="detail-grid" style="margin-top:8px;">' +
        '<div><div class="detail-label">コメント</div><div class="detail-value">' + escapeHtml(o.comment) + '</div></div>' +
      '</div>';
    }
    var unavailDates = formatUnavailDates(o.unavail_dates);
    var unavailDays = formatUnavailDays(o.unavail_days);
    if (unavailDates.length || unavailDays.length) {
      html += '<div class="detail-grid">';
      if (unavailDates.length) {
        html += '<div><div class="detail-label">対応不可日時</div><div class="detail-value">' + unavailDates.join('<br>') + '</div></div>';
      }
      if (unavailDays.length) {
        html += '<div><div class="detail-label">対応不可曜日</div><div class="detail-value">' + unavailDays.join('、') + '</div></div>';
      }
      html += '</div>';
    }
    if (o.photos && o.photos.length > 0) {
      // 写真種別ごとに分けて表示（serial=シリアルナンバー / それ以外=故障箇所）
      var damagePhotos = o.photos.filter(function(p) { return p.kind !== 'serial'; });
      var serialPhotos = o.photos.filter(function(p) { return p.kind === 'serial'; });
      if (damagePhotos.length > 0) {
        html += renderPhotos(damagePhotos, photoLabel);
      }
      if (serialPhotos.length > 0) {
        html += renderPhotos(serialPhotos, 'シリアルナンバーの写真');
      }
    }
  } else if (isEquipmentLikeType(o.type)) {
    if (o.equip_items && o.equip_items.length) {
      html += '<div class="equip-items-table"><table class="equip-table"><thead><tr><th>商品名</th><th>商品コード</th><th>仕入先</th><th>単価</th><th>数量</th><th>小計</th></tr></thead><tbody>';
      o.equip_items.forEach(function(d) {
        html += '<tr><td>' + escapeHtml(d.product_name) + '</td><td>' + escapeHtml(d.product_code) + '</td><td>' + escapeHtml(d.supplier || '') + '</td><td>¥' + Number(d.price).toLocaleString() + '</td><td>' + d.qty + '</td><td>¥' + (Number(d.price) * Number(d.qty)).toLocaleString() + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }
  } else if (o.type === 'club-replacement') {
    html += '<div class="detail-grid">' +
      '<div><div class="detail-label">破損クラブ</div><div class="detail-value">' + escapeHtml(o.club || '') + '</div></div>' +
      '<div><div class="detail-label">シャフト</div><div class="detail-value">' + escapeHtml(o.shaft || '') + '</div></div>' +
      '<div style="grid-column:1/-1;"><div class="detail-label">破損状況</div><div class="detail-value" style="white-space:pre-wrap;">' + escapeHtml(o.damage || '') + '</div></div>' +
    '</div>';
  } else {
    html += '<div class="detail-grid">' +
      '<div><div class="detail-label">部品名・品番</div><div class="detail-value">' + escapeHtml(o.parts_name || '') + '</div></div>' +
      '<div><div class="detail-label">対象機材</div><div class="detail-value">' + escapeHtml(o.target_equipment || '') + '</div></div>' +
      '<div><div class="detail-label">数量</div><div class="detail-value">' + (o.quantity || 1) + '</div></div>' +
      '<div><div class="detail-label">発注理由・備考</div><div class="detail-value">' + escapeHtml(o.reason || '') + '</div></div>' +
    '</div>';
    if (o.photos && o.photos.length > 0) {
      html += renderPhotos(o.photos, '写真');
    }
  }
  html += '</div>';

  // Right: 対応情報 + 履歴 + アクション
  html += '<div>';
  var canEdit = canEditResponseInfo(o);
  html += '<div class="detail-section-title response-info" style="justify-content:space-between;">' +
    '対応情報' +
    (canEdit ? '<button class="btn-edit-info" onclick="openEditInfoModal(\'' + o.id + '\')" title="対応情報を編集"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M11.5 1.5l3 3L5 14H2v-3L11.5 1.5z"/></svg></button>' : '') +
    '</div>';

  html += '<div class="response-info-card"><div class="detail-grid">';
  if (o.type === 'pelvic-repair') {
    // 金額なし。修理予定日（修理手配時）・修理完了日（完了時）をフロムナウ様が入力
    html += '<div><div class="detail-label">修理予定日</div><div class="detail-value">' + escapeHtml(o.repair_schedule_date || '—') + '</div></div>';
    html += '<div><div class="detail-label">修理完了日</div><div class="detail-value"' + (o.repair_completed_date ? ' style="font-weight:600;color:#065f46;"' : '') + '>' + escapeHtml(o.repair_completed_date || '—') + '</div></div>';
  } else if (isRepairLikeType(o.type)) {
    var scheduleLabel = o.type === 'seat-replacement' ? '作業予定日' : '修理予定日';
    var completedLabel = o.type === 'seat-replacement' ? '作業完了日' : '修理完了日';
    html += '<div><div class="detail-label">見積金額</div><div class="detail-value">' + (o.estimate_amount ? '¥' + Number(o.estimate_amount).toLocaleString() : '—') + '</div></div>';
    html += '<div><div class="detail-label">' + scheduleLabel + '</div><div class="detail-value">' + (o.repair_schedule_date || '—') + '</div></div>';
    html += '<div><div class="detail-label">最終金額</div><div class="detail-value"' + (hasAmount(o.final_amount) ? ' style="font-weight:600;color:#065f46;"' : '') + '>' + yenOrDash(o.final_amount) + '</div></div>';
    html += '<div><div class="detail-label">' + completedLabel + '</div><div class="detail-value">' + (o.repair_completed_date || '—') + '</div></div>';
  } else if (isEquipmentLikeType(o.type)) {
    var equipEstimate = o.estimate_amount ? '¥' + Number(o.estimate_amount).toLocaleString() : '—';
    html += '<div><div class="detail-label">見積金額</div><div class="detail-value">' + equipEstimate + '</div></div>';
    html += '<div><div class="detail-label">納品予定日</div><div class="detail-value">' + (o.delivery_date || '—') + '</div></div>';
    html += '<div><div class="detail-label">最終金額</div><div class="detail-value"' + (hasAmount(o.final_amount) ? ' style="font-weight:600;color:#065f46;"' : '') + '>' + yenOrDash(o.final_amount) + '</div></div>';
    html += '<div><div class="detail-label">納品日</div><div class="detail-value">' + (o.actual_delivery_date || '—') + '</div></div>';
  } else if (o.type === 'club-replacement') {
    // 代替ゴルフは金額の概念なし（納品予定日・納品日・返送日のみ）
    html += '<div><div class="detail-label">納品予定日</div><div class="detail-value">' + (o.delivery_date || '—') + '</div></div>';
    html += '<div><div class="detail-label">納品日</div><div class="detail-value">' + (o.actual_delivery_date || '—') + '</div></div>';
    html += '<div><div class="detail-label">返送日</div><div class="detail-value"' + (o.returned_date ? ' style="font-weight:600;color:#065f46;"' : '') + '>' + (o.returned_date || '—') + '</div></div>';
    html += '<div><div class="detail-label">報告書（店舗印刷）</div><div class="detail-value">' + (o.report_printed_at ? '印刷済み' : '未印刷') + '</div></div>';
  } else {
    html += '<div><div class="detail-label">見積金額</div><div class="detail-value">' + (o.estimate_amount ? '¥' + Number(o.estimate_amount).toLocaleString() : '—') + '</div></div>';
    html += '<div><div class="detail-label">納品予定日</div><div class="detail-value">' + (o.delivery_date || '—') + '</div></div>';
    html += '<div><div class="detail-label">最終金額</div><div class="detail-value"' + (hasAmount(o.final_amount) ? ' style="font-weight:600;color:#065f46;"' : '') + '>' + yenOrDash(o.final_amount) + '</div></div>';
    html += '<div><div class="detail-label">納品日</div><div class="detail-value">' + (o.actual_delivery_date || '—') + '</div></div>';
  }
  html += '</div></div>';

  html += renderStatusHistory(o);
  html += renderActionButton(o);

  html += '</div>';
  html += '</div>';
  return html;
}

function renderPhotos(photos, label) {
  var html = '<div class="photo-section"><div class="detail-label">' + label + '（' + photos.length + '枚）</div><div class="photo-grid">';
  photos.forEach(function(p, i) {
    // loading="lazy" + decoding="async" でビューポート外画像の遅延読込（C-26軽量化）
    // サムネイルAPI (size=thumb) で縮小版を取得 / クリック時のリンクは原寸版
    var thumbUrl = p.url + (p.url.indexOf('?') >= 0 ? '&' : '?') + 'size=thumb';
    html += '<div class="photo-thumb">' +
              '<a href="' + p.url + '" target="_blank">' +
                '<img src="' + thumbUrl + '" alt="' + escapeHtml(p.filename || ('写真' + (i + 1))) + '" loading="lazy" decoding="async">' +
              '</a></div>';
  });
  html += '</div></div>';
  return html;
}

// ===== Status History =====
function renderStatusHistory(o) {
  var html = '<div class="status-history"><div class="status-history-title">ステータス履歴</div>';
  html += '<div class="status-timeline">';
  var history = o.status_history || [];
  // 「← 現在」は修正記録を除いた最新のステータス行に付ける
  var currentIdx = history.length - 1;
  while (currentIdx > 0 && o.type === 'pelvic-repair' && isFixHistory(history[currentIdx])) currentIdx--;
  for (var i = history.length - 1; i >= 0; i--) {
    var h = history[i];
    var isFix = o.type === 'pelvic-repair' && isFixHistory(h);
    var isCurrent = (i === currentIdx);
    var label = isFix ? '対応情報を修正' : getStatusLabel(h.status, o.type);
    html += '<div class="timeline-item">';
    html += '<div class="timeline-dot ' + (isCurrent ? 'current' : 'past') + '"></div>';
    html += '<div class="timeline-status ' + (isCurrent ? 'current' : 'past') + '">' + label + (isCurrent ? ' ← 現在' : '') + '</div>';
    html += '<div class="timeline-meta">' + escapeHtml(h.changed_at) + ' — ' + escapeHtml(h.changed_by || '') + '</div>';
    if (h.memo) {
      html += '<div class="timeline-memo">' + escapeHtml(isFix ? h.memo.slice(PELVIC_FIX_PREFIX.length) : h.memo) + '</div>';
    }
    html += '</div>';
  }
  html += '</div></div>';
  return html;
}

// ===== Action Button =====
// PDF系リンクのURLを「ファイル名入り」で作る。
// URL末尾にファイル名セグメントを入れる（PATH_INFO・サーバ側では無視される）ことで、
// ブラウザのPDFビューアから保存したときのデフォルト名を適切にする（ランダム文字列対策）。
// seq: 同一店舗・同日の発注が複数あるときの連番（1以上で _1 のようにファイル名へ付与＋サーバにも伝える）
function pdfUrlWithName(endpoint, o, docLabel, seq) {
  var ymd = String(o.date || '').replace(/-/g, '');
  var suffix = seq ? '_' + seq : '';
  var fname = docLabel + '_' + o.shop_code + '_' + (o.shop_name || '') + '_' + ymd + suffix + '.pdf';
  var url = endpoint + '/' + encodeURIComponent(fname) + '?id=' + encodeURIComponent(o.id);
  if (seq) url += '&seq=' + seq;
  return url;
}

function renderActionButton(o) {
  var html = '<div class="detail-actions">';

  // 報告書を印刷: 代替ゴルフのみ（店舗=自店 / admin・どのステータスでも常設）
  // 店舗自身が印刷したときだけサーバ側で report_printed_at が記録されるため、少し待って一覧を再取得する
  if (o.type === 'club-replacement' && (viewMode === 'store' || (viewMode === 'admin' && window.__canOperate))) {
    // チェア備品の「発注書PDF」と同じく右寄せ（他のアクションの左隣）
    html += '<a class="btn-sm btn-sm-outline-teal" href="' + pdfUrlWithName('api/orders/club-report.php', o, '代替クラブ発送依頼書') + '" ' +
            'target="_blank" rel="noopener" onclick="onClubReportPrint()">' +
            '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>' +
            '報告書を印刷</a>';
  }

  // 発注書PDF: チェア備品発注のみ（admin/system・どのステータスでも常設）
  if (o.type === 'chair-equipment' && viewMode === 'admin' && window.__canOperate) {
    html += '<a class="btn-sm btn-sm-outline-cyan" href="' + pdfUrlWithName('api/orders/order-sheet.php', o, 'マッサージチェア備品発注書') + '" ' +
            'target="_blank" rel="noopener">' +
            '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>' +
            '発注書PDF</a>';
  }

  // 取消ボタン: admin/system のみ、status=0 (依頼中) のみ
  if (viewMode === 'admin' && window.__canOperate && o.status === STATUS.REQUESTING) {
    html += '<button class="btn-sm btn-sm-danger" onclick="openCancelOrderModal(\'' + o.id + '\')" ' +
            'style="background:#fff;color:#dc2626;border-color:#dc2626" ' +
            'onmouseover="this.style.background=\'#fef2f2\'" ' +
            'onmouseout="this.style.background=\'#fff\'">取消</button>';
  }

  var action = getAvailableAction(o);
  if (action) {
    html += '<button class="btn-sm ' + action.btnClass + '" onclick="openStatusModal(\'' + o.id + '\', \'' + action.key + '\')">' + action.label + '</button>';
  } else {
    html += '<span style="font-size:12px;color:#94a3b8;">' + getWaitingMessage(o) + '</span>';
  }

  html += '</div>';
  return html;
}

// ===== Cancel Order =====
window.openCancelOrderModal = function(orderId) {
  var order = findOrder(orderId);
  if (!order) return;
  if (order.status !== STATUS.REQUESTING) return;

  var modal = document.getElementById('modalOverlay');
  var title = document.getElementById('modalTitle');
  var body = document.getElementById('modalBody');
  var footer = document.getElementById('modalFooter');

  title.textContent = '発注を取消する';
  body.innerHTML =
    '<div class="modal-row"><span class="modal-label">発注番号</span>' +
      '<input class="modal-input readonly" value="' + escapeHtml(order.id) + '" readonly></div>' +
    '<hr class="modal-divider">' +
    '<div class="modal-info" style="background:#fef2f2;border:1px solid #fecaca;color:#991b1b;padding:10px;border-radius:6px;font-size:13px;margin-bottom:8px">' +
      '⚠ この発注を取消します。取消すると一覧から非表示になります。' +
    '</div>' +
    '<div class="modal-row"><span class="modal-label">取消理由 <span class="required">*</span></span>' +
      '<textarea class="modal-textarea" id="cancelReasonInput" placeholder="例: 誤発注のため / 店舗側で在庫確認したら不要だった 等"></textarea></div>';
  footer.innerHTML =
    '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
    '<button class="btn-modal" onclick="doCancelOrder(\'' + orderId + '\')" ' +
      'style="background:#dc2626;color:#fff;border:none">取消を実行</button>';
  modal.classList.add('open');
};

window.doCancelOrder = function(orderId) {
  var reasonInput = document.getElementById('cancelReasonInput');
  var reason = reasonInput ? reasonInput.value.trim() : '';
  if (reason === '') {
    alert('取消理由は必須です');
    return;
  }
  apiPost('api/orders/cancel.php', { order_id: orderId, cancel_reason: reason })
    .then(function(data) {
      if (!data.success) {
        alert(data.message || data.error || '取消に失敗しました');
        return;
      }
      closeModal();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doCancelOrder failed:', e);
      alert('通信エラーが発生しました');
    });
};

function getAvailableAction(o) {
  // 骨盤底筋チェア修理: フロムナウ様（partner）のみ 依頼中→修理手配済→完了 を更新する。
  // 商品部・店舗・NTJ様（partner_view）は閲覧のみ（API 側でも 403 で防御）
  if (o.type === 'pelvic-repair') {
    if (!currentUser || currentUser.role !== 'partner') return null;
    if (o.status === STATUS.REQUESTING) {
      return { key: 'arrange', label: '修理手配済にする', btnClass: 'btn-sm-primary' };
    }
    if (o.status === STATUS.ORDERED) {
      return { key: 'pelvic-complete', label: '完了にする', btnClass: 'btn-sm-success' };
    }
    return null;
  }
  // zone / area は閲覧専用なのでアクションボタン無し（API 側でも 403 で防御）
  if (viewMode === 'admin' && !window.__canOperate) {
    return null;
  }
  // ①依頼中 → ②発注済: 商品部（全種別）。シート交換は「発注＝業者への見積依頼」のため見積依頼済
  if (o.status === STATUS.REQUESTING && viewMode === 'admin') {
    return { key: 'order', label: o.type === 'seat-replacement' ? '見積依頼済にする' : '発注済にする', btnClass: 'btn-sm-primary' };
  }

  // ②発注済 → ③配達中/修理待ち: 全種別とも商品部が手動
  if (o.status === STATUS.ORDERED && viewMode === 'admin') {
    var label = isRepairLikeType(o.type) ? '修理待ちにする' : '配達中にする';
    return { key: 'to-delivering', label: label, btnClass: 'btn-sm-primary' };
  }

  // ③修理待ち → ④修理済: 店舗が手動 (修理 / シート交換)
  if (o.status === STATUS.DELIVERING && isRepairLikeType(o.type) && viewMode === 'store') {
    var btnLabel = o.type === 'seat-replacement' ? '作業完了報告' : '修理完了報告';
    return { key: 'repair-done', label: btnLabel, btnClass: 'btn-sm-pink' };
  }

  // ③配達中 → ④納品済: 店舗が手動 (備品 / 部品)
  if (o.status === STATUS.DELIVERING && !isRepairLikeType(o.type) && viewMode === 'store') {
    return { key: 'delivery-done', label: '納品済にする', btnClass: 'btn-sm-pink' };
  }

  // ④納品済 → ⑤完了（代替ゴルフ）: 店舗が破損クラブ返送の完了報告を行う
  if (o.status === STATUS.DELIVERED && o.type === 'club-replacement') {
    return viewMode === 'store'
      ? { key: 'club-complete', label: '完了報告', btnClass: 'btn-sm-success' }
      : null;
  }

  // ④納品済/修理済 → ⑤完了: 商品部が手動
  if (o.status === STATUS.DELIVERED && viewMode === 'admin') {
    return { key: 'complete', label: '完了にする', btnClass: 'btn-sm-success' };
  }

  return null;
}

function getWaitingMessage(o) {
  if (o.type === 'pelvic-repair') {
    if (o.status === STATUS.COMPLETED) return '修理完了';
    if (o.status === STATUS.REQUESTING) return 'フロムナウ様の修理手配待ち';
    if (o.status === STATUS.ORDERED) return 'フロムナウ様の修理完了待ち';
    return '—';
  }
  if (o.status === STATUS.COMPLETED) {
    if (o.type === 'seat-replacement') return '作業完了';
    if (o.type === 'club-replacement') return '返送完了';
    return o.type === 'repair' ? '修理完了' : '納品完了';
  }
  if (o.status === STATUS.REQUESTING && viewMode === 'store') {
    return '商品部対応待ち';
  }
  if (o.status === STATUS.ORDERED) {
    if (o.type === 'equipment') {
      return viewMode === 'store' ? '商品部対応待ち' : '—';
    }
    return viewMode === 'store' ? '商品部対応待ち' : '—';
  }
  if (o.status === STATUS.DELIVERING) {
    if (isRepairLikeType(o.type)) {
      var msg = o.type === 'seat-replacement' ? '店舗の作業完了報告待ち' : '店舗の修理完了報告待ち';
      return viewMode === 'admin' ? msg : '—';
    }
    return viewMode === 'admin' ? '店舗の納品確認待ち' : '—';
  }
  if (o.status === STATUS.DELIVERED) {
    if (o.type === 'club-replacement') {
      // 完了は店舗の返送報告（admin側は待ち表示）
      return viewMode === 'admin' ? '店舗の返送完了報告待ち' : '—';
    }
    return viewMode === 'store' ? '商品部の最終確認待ち' : '—';
  }
  return '—';
}

// ===== Find Order from current data =====
function findOrder(orderId) {
  return currentOrders.find(function(o) { return o.id === orderId; });
}

// ===== Modal Dialog =====
function openStatusModal(orderId, action) {
  var order = findOrder(orderId);
  if (!order) return;

  var modal = document.getElementById('modalOverlay');
  var title = document.getElementById('modalTitle');
  var body = document.getElementById('modalBody');
  var footer = document.getElementById('modalFooter');

  if (action === 'order') {
    // シート交換は「発注＝業者への見積依頼」。見積金額・作業予定日は「修理待ちにする」で入力する
    var isSeatOrder = order.type === 'seat-replacement';
    var orderActionLabel = isSeatOrder ? '見積依頼済にする' : '発注済にする';
    title.textContent = orderActionLabel;
    var isRepairLike = isRepairLikeType(order.type);
    var isEquipment = isEquipmentLikeType(order.type);
    var hasItems = isEquipment && order.equip_items && order.equip_items.length > 0;
    var dateLabel = order.type === 'seat-replacement' ? '作業予定日'
                  : isRepairLike ? '修理予定日'
                  : '納品予定日';

    var amountBlock;
    if (hasItems) {
      // 備品: 明細ごとに単価を編集できる（発注済後の編集と同じ粒度）。
      // 見積金額は Σ(単価 × 数量) で自動再計算。
      var rows = '';
      order.equip_items.forEach(function(it) {
        var subtotal = Number(it.price) * Number(it.qty);
        rows +=
          '<tr data-item-id="' + it.id + '" data-qty="' + it.qty + '">' +
          '<td style="padding:6px 10px;border:1px solid #e2e8f0">' + escapeHtml(it.product_name) + '</td>' +
          '<td style="padding:6px 10px;text-align:center;border:1px solid #e2e8f0">' + it.qty + '</td>' +
          '<td style="padding:4px 6px;border:1px solid #e2e8f0">' +
            '<input type="text" inputmode="numeric" maxlength="11" class="edit-item-price" data-item-id="' + it.id + '" value="' + it.price + '" ' +
            'style="width:100%;padding:4px 6px;border:1px solid #cbd5e1;border-radius:4px;text-align:right;font-size:13px;font-family:inherit" ' +
            'oninput="recalcEditItemsTotal()"></td>' +
          '<td class="edit-item-subtotal" data-item-id="' + it.id + '" style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;font-variant-numeric:tabular-nums">¥' + subtotal.toLocaleString() + '</td>' +
          '</tr>';
      });
      amountBlock =
        '<div class="modal-row" style="flex-direction:column;align-items:stretch;gap:8px">' +
        '<span class="modal-label" style="margin-bottom:4px">明細単価 <span class="required">*</span>' +
        '<span style="font-size:11px;color:#94a3b8;margin-left:8px">実際の発注単価に修正できます。見積金額は自動で再計算されます</span></span>' +
        '<table class="edit-items-table" style="width:100%;border-collapse:collapse;font-size:13px">' +
        '<thead><tr style="background:#f1f5f9">' +
        '<th style="padding:6px 10px;text-align:left;border:1px solid #e2e8f0">商品名</th>' +
        '<th style="padding:6px 10px;text-align:center;border:1px solid #e2e8f0;width:60px">数量</th>' +
        '<th style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;width:120px">単価</th>' +
        '<th style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;width:110px">小計</th>' +
        '</tr></thead><tbody>' + rows + '</tbody>' +
        '<tfoot><tr style="background:#f8fafc;font-weight:600">' +
        '<td colspan="3" style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0">見積金額（再計算）</td>' +
        '<td id="editItemsTotal" style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;font-variant-numeric:tabular-nums">¥0</td>' +
        '</tr></tfoot></table></div>';
    } else if (order.type === 'club-replacement' || isSeatOrder) {
      // 代替ゴルフクラブは金額の概念なし（レンタル代替品のため見積不要）
      // シート交換は見積依頼の段階なので金額なし（見積金額・作業予定日は「修理待ちにする」で入力）
      amountBlock = '';
    } else {
      amountBlock =
        '<div class="modal-row"><span class="modal-label">見積金額 <span class="required">*</span></span><input class="modal-input" id="modalAmount" type="text" inputmode="numeric" maxlength="11" placeholder="金額を入力"></div>';
    }

    body.innerHTML =
      '<div class="modal-row"><span class="modal-label">発注番号</span><input class="modal-input readonly" value="' + order.id + '" readonly></div>' +
      '<hr class="modal-divider">' +
      amountBlock +
      (isSeatOrder ? '' : '<div class="modal-row"><span class="modal-label">' + dateLabel + '</span><input class="modal-input" id="modalDate" type="date"></div>') +
      '<div class="modal-row"><span class="modal-label">メモ</span><textarea class="modal-textarea" id="modalMemo" placeholder="任意入力"></textarea></div>';
    footer.innerHTML =
      '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
      '<button class="btn-modal btn-modal-primary" onclick="doOrder(\'' + orderId + '\')">' + orderActionLabel + '</button>';

    if (isEquipment) {
      setTimeout(function() {
        if (hasItems) recalcEditItemsTotal();
        var d = document.getElementById('modalDate');
        if (d) d.value = getEquipmentDeliveryDate(order);
      }, 0);
    }

  } else if (action === 'to-delivering') {
    var isRepairLikeTD = isRepairLikeType(order.type);
    var nextLabel = isRepairLikeTD ? '修理待ち' : '配達中';
    title.textContent = nextLabel + 'にする';
    // 手動運用のため、全種別でこの時点でも予定日を編集できるようにする
    // 修理→修理予定日 / シート交換→作業予定日 / 備品・部品→納品予定日
    var schedLabelTD = order.type === 'seat-replacement' ? '作業予定日'
                     : isRepairLikeTD ? '修理予定日'
                     : '納品予定日';
    var schedValTD = isRepairLikeTD ? (order.repair_schedule_date || '') : (order.delivery_date || '');
    // シート交換は見積依頼済→修理待ちで、受け取った見積金額と作業予定日を入力する（どちらも必須）
    var isSeatTD = order.type === 'seat-replacement';
    var reqMarkTD = isSeatTD ? ' <span class="required">*</span>' : '';
    var schedRowTD = '<div class="modal-row"><span class="modal-label">' + schedLabelTD + reqMarkTD + '</span><input class="modal-input" id="modalSchedDate" type="date" value="' + escapeHtml(schedValTD) + '"></div>';
    var amountRowTD = isSeatTD
      ? '<div class="modal-row"><span class="modal-label">見積金額 <span class="required">*</span></span><input class="modal-input" id="modalAmount" type="text" inputmode="numeric" maxlength="11" placeholder="金額を入力" value="' + (hasAmount(order.estimate_amount) ? escapeHtml(String(order.estimate_amount)) : '') + '"></div>'
      : '';
    body.innerHTML =
      '<div class="modal-row"><span class="modal-label">発注番号</span><input class="modal-input readonly" value="' + order.id + '" readonly></div>' +
      '<div class="modal-row"><span class="modal-label">内容</span><input class="modal-input readonly" value="' + escapeHtml(order.content_label || '') + '" readonly></div>' +
      '<hr class="modal-divider">' +
      amountRowTD +
      schedRowTD +
      '<div class="modal-row"><span class="modal-label">メモ</span><textarea class="modal-textarea" id="modalMemo" placeholder="任意入力"></textarea></div>';
    footer.innerHTML =
      '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
      '<button class="btn-modal btn-modal-primary" onclick="doToDelivering(\'' + orderId + '\')">' + nextLabel + 'にする</button>';

  } else if (action === 'repair-done') {
    var isSeat = order.type === 'seat-replacement';
    var modalTitle = isSeat ? '作業完了報告' : '修理完了報告';
    var equipFieldLabel = isSeat ? 'マシン名' : '機材名';
    var infoText = isSeat
      ? 'シート交換が完了し、マシンが正常に使用できることを確認してから報告してください。'
      : '修理が完了し、機材が正常に稼働していることを確認してから報告してください。';
    var dateFieldLabel = isSeat ? '作業完了日' : '修理完了日';
    title.textContent = modalTitle;
    var todayStrRD = (new Date()).toISOString().slice(0, 10);  // 備品の納品実績日と同方式で本日をデフォルト
    body.innerHTML =
      '<div class="modal-row"><span class="modal-label">発注番号</span><input class="modal-input readonly" value="' + order.id + '" readonly></div>' +
      '<div class="modal-row"><span class="modal-label">' + equipFieldLabel + '</span><input class="modal-input readonly" value="' + escapeHtml(order.equipment_name || '') + '" readonly></div>' +
      '<hr class="modal-divider">' +
      '<div class="modal-info">' + infoText + '</div>' +
      '<div class="modal-row"><span class="modal-label">' + dateFieldLabel + ' <span class="required">*</span></span><input class="modal-input" id="modalRepairDate" type="date" value="' + todayStrRD + '"></div>' +
      '<div class="modal-row"><span class="modal-label">メモ</span><textarea class="modal-textarea" id="modalMemo" placeholder="稼働状況や備考"></textarea></div>';
    footer.innerHTML =
      '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
      '<button class="btn-modal btn-modal-pink" onclick="doRepairDone(\'' + orderId + '\')">修理完了報告</button>';

  } else if (action === 'delivery-done') {
    title.textContent = '納品済にする';
    var todayStr = (new Date()).toISOString().slice(0, 10);
    body.innerHTML =
      '<div class="modal-row"><span class="modal-label">発注番号</span><input class="modal-input readonly" value="' + order.id + '" readonly></div>' +
      '<div class="modal-row"><span class="modal-label">内容</span><input class="modal-input readonly" value="' + escapeHtml(order.content_label || '') + '" readonly></div>' +
      '<hr class="modal-divider">' +
      '<div class="modal-row"><span class="modal-label">納品実績日 <span class="required">*</span></span><input class="modal-input" id="modalActualDeliveryDate" type="date" value="' + todayStr + '"></div>' +
      '<div class="modal-row"><span class="modal-label">メモ</span><textarea class="modal-textarea" id="modalMemo" placeholder="任意入力"></textarea></div>';
    footer.innerHTML =
      '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
      '<button class="btn-modal btn-modal-pink" onclick="doDeliveryDone(\'' + orderId + '\')">納品済にする</button>';

  } else if (action === 'complete') {
    title.textContent = '完了にする';
    var estAmt = Number(order.estimate_amount) || 0;
    if (isEquipmentLikeType(order.type)) {
      // 備品: 明細単価を編集して最終金額(=Σ)を確定。未納品の商品は単価を0にする。
      var rowsHtml = '';
      (order.equip_items || []).forEach(function(it) {
        var sub = Number(it.price) * Number(it.qty);
        rowsHtml +=
          '<tr data-item-id="' + it.id + '" data-qty="' + it.qty + '">' +
          '<td style="padding:6px 10px;border:1px solid #e2e8f0">' + escapeHtml(it.product_name) + '</td>' +
          '<td style="padding:6px 10px;text-align:center;border:1px solid #e2e8f0">' + it.qty + '</td>' +
          '<td style="padding:4px 6px;border:1px solid #e2e8f0">' +
            '<input type="text" inputmode="numeric" maxlength="11" class="complete-item-price" data-item-id="' + it.id + '" value="' + it.price + '" ' +
            'style="width:100%;padding:4px 6px;border:1px solid #cbd5e1;border-radius:4px;text-align:right;font-size:13px;font-family:inherit" ' +
            'oninput="recalcCompleteItemsTotal(' + estAmt + ')"></td>' +
          '<td class="complete-item-subtotal" data-item-id="' + it.id + '" style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;font-variant-numeric:tabular-nums">¥' + sub.toLocaleString() + '</td>' +
          '</tr>';
      });
      body.innerHTML =
        '<div class="modal-row"><span class="modal-label">見積額</span><input class="modal-input readonly" value="¥' + estAmt.toLocaleString() + '" readonly></div>' +
        '<hr class="modal-divider">' +
        '<div class="modal-row" style="flex-direction:column;align-items:stretch;gap:8px">' +
          '<span class="modal-label" style="margin-bottom:4px">最終金額（明細単価）<span style="font-size:11px;color:#94a3b8;margin-left:8px">納品されなかった商品は単価を0に。最終金額は自動再計算されます</span></span>' +
          '<table class="edit-items-table" style="width:100%;border-collapse:collapse;font-size:13px">' +
          '<thead><tr style="background:#f1f5f9">' +
          '<th style="padding:6px 10px;text-align:left;border:1px solid #e2e8f0">商品名</th>' +
          '<th style="padding:6px 10px;text-align:center;border:1px solid #e2e8f0;width:60px">数量</th>' +
          '<th style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;width:120px">単価</th>' +
          '<th style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;width:110px">小計</th>' +
          '</tr></thead><tbody>' + rowsHtml + '</tbody>' +
          '<tfoot><tr style="background:#f8fafc;font-weight:600">' +
          '<td colspan="3" style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0">最終金額（再計算）</td>' +
          '<td id="completeItemsTotal" style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;font-variant-numeric:tabular-nums">¥0</td>' +
          '</tr></tfoot></table></div>' +
        '<div class="modal-diff" id="modalDiffRow" style="display:none;"><span class="modal-diff-label">差額</span><span class="modal-diff-value" id="modalDiffValue"></span></div>' +
        '<div class="modal-row"><span class="modal-label">納品日</span><input class="modal-input" id="modalActualDeliveryDate" type="date"><div style="font-size:11px;color:#94a3b8;margin-top:2px;">未入力なら納品済時の納品日</div></div>' +
        '<div class="modal-row"><span class="modal-label">メモ</span><textarea class="modal-textarea" id="modalMemo" placeholder="任意入力"></textarea></div>';
    } else {
      // 修理 / 部品 / シート交換: 単一の最終金額（必須・0円許容）
      body.innerHTML =
        '<div class="modal-row"><span class="modal-label">見積額</span><input class="modal-input readonly" value="¥' + estAmt.toLocaleString() + '" readonly></div>' +
        '<hr class="modal-divider">' +
        '<div class="modal-row"><span class="modal-label">最終金額 <span class="required">*</span></span><input class="modal-input" id="modalFinalAmount" type="text" inputmode="numeric" maxlength="11" placeholder="最終金額を入力（納品なしは0）" oninput="updateDiff(' + estAmt + ')"></div>' +
        '<div class="modal-diff" id="modalDiffRow" style="display:none;"><span class="modal-diff-label">差額</span><span class="modal-diff-value" id="modalDiffValue"></span></div>' +
        '<div class="modal-row"><span class="modal-label">メモ</span><textarea class="modal-textarea" id="modalMemo" placeholder="任意入力"></textarea></div>';
    }
    footer.innerHTML =
      '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
      '<button class="btn-modal btn-modal-success" onclick="doComplete(\'' + orderId + '\')">完了にする</button>';

  } else if (action === 'arrange' || action === 'pelvic-complete') {
    // 骨盤底筋チェア修理（フロムナウ様）: 修理手配済にする＝修理予定日 / 完了にする＝修理完了日（いずれも必須）
    var isArrange = action === 'arrange';
    var pelvicLabel = isArrange ? '修理手配済にする' : '完了にする';
    var pelvicDateLabel = isArrange ? '修理予定日' : '修理完了日';
    var pelvicDateVal = isArrange ? (order.repair_schedule_date || '') : (new Date()).toISOString().slice(0, 10);
    title.textContent = pelvicLabel;
    body.innerHTML =
      '<div class="modal-row"><span class="modal-label">発注番号</span><input class="modal-input readonly" value="' + escapeHtml(order.id) + '" readonly></div>' +
      '<div class="modal-row"><span class="modal-label">店舗</span><input class="modal-input readonly" value="' + escapeHtml(order.shop_name || order.shop_code || '') + '" readonly></div>' +
      '<div class="modal-row"><span class="modal-label">内容</span><input class="modal-input readonly" value="' + escapeHtml(order.content_label || '') + '" readonly></div>' +
      '<hr class="modal-divider">' +
      (isArrange ? '' : '<div class="modal-info">修理が完了し、骨盤底筋チェアが正常に使用できることを確認してから完了にしてください。</div>') +
      '<div class="modal-row"><span class="modal-label">' + pelvicDateLabel + ' <span class="required">*</span></span><input class="modal-input" id="modalPelvicDate" type="date" value="' + escapeHtml(pelvicDateVal) + '"></div>' +
      '<div class="modal-row"><span class="modal-label">メモ</span><textarea class="modal-textarea" id="modalMemo" placeholder="任意入力"></textarea></div>';
    footer.innerHTML =
      '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
      '<button class="btn-modal ' + (isArrange ? 'btn-modal-primary' : 'btn-modal-success') + '" onclick="doPelvicStatus(\'' + orderId + '\', \'' + action + '\')">' + pelvicLabel + '</button>';

  } else if (action === 'club-complete') {
    // 代替ゴルフ: 店舗の完了報告（返送日 + 返送チェック必須。報告書未印刷の間は完了不可=サーバ側でも検証）
    title.textContent = '完了報告（代替クラブの返送）';
    var todayStr2 = (new Date()).toISOString().slice(0, 10);
    var clubPrinted = !!order.report_printed_at;
    var printedWarn = clubPrinted ? '' :
      '<div style="display:flex;gap:8px;align-items:flex-start;background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:10px 12px;font-size:13px;color:#9a3412;margin-top:12px;">' +
        '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:1px;"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>' +
        '<div>この申請の報告書はまだ印刷されていないため、完了報告できません。「報告書を印刷」から印刷して同封してください（印刷後、この画面を開き直すと完了できます）。</div>' +
      '</div>';
    body.innerHTML =
      '<div style="font-size:13px;color:#475569;margin-bottom:14px;">' + escapeHtml(order.id) + '　' + escapeHtml(order.content_label || '') + '</div>' +
      '<div class="modal-row"><span class="modal-label">返送日 <span class="required">*</span></span><input class="modal-input" id="modalReturnedDate" type="date" value="' + todayStr2 + '"></div>' +
      '<div class="modal-row" style="flex-direction:column;align-items:stretch;">' +
        '<label style="display:flex;align-items:flex-start;gap:10px;font-size:14px;color:#1e293b;line-height:1.6;padding:12px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;cursor:pointer;">' +
          '<input type="checkbox" id="modalReturnConfirm" style="width:18px;height:18px;margin-top:3px;flex-shrink:0;" onchange="document.getElementById(\'clubCompleteBtn\').disabled = ' + (clubPrinted ? '!this.checked' : 'true') + '">' +
          '<span>破損したクラブ（ヘッドとシャフトセット）と、印刷した「ゴルフクラブ破損状況報告書 兼 代替クラブ発送依頼書」を同封して返送しました</span>' +
        '</label>' +
      '</div>' +
      printedWarn +
      '<div class="modal-row" style="margin-top:12px;"><span class="modal-label">メモ</span><textarea class="modal-textarea" id="modalMemo" placeholder="任意入力"></textarea></div>';
    footer.innerHTML =
      '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
      '<button class="btn-modal btn-modal-success" id="clubCompleteBtn" disabled' + (clubPrinted ? '' : ' title="報告書を印刷すると完了できるようになります"') + ' onclick="doClubComplete(\'' + orderId + '\')">完了にする</button>';
  }

  modal.classList.add('open');

  // 備品の完了モーダルは明細合計を初期表示
  if (document.getElementById('completeItemsTotal')) {
    recalcCompleteItemsTotal(Number(order.estimate_amount) || 0);
  }
}

function closeModal() {
  document.getElementById('modalOverlay').classList.remove('open');
}

function updateDiff(estimateAmount) {
  var input = document.getElementById('modalFinalAmount');
  var diffRow = document.getElementById('modalDiffRow');
  var diffValue = document.getElementById('modalDiffValue');
  var val = parseAmountInput(input.value).value;
  if (val === null) {
    // 未入力・数字以外・上限超過は差額を出さない（送信時にメッセージ表示）
    diffRow.style.display = 'none';
    return;
  }
  var diff = val - estimateAmount;
  diffRow.style.display = 'flex';
  if (diff <= 0) {
    diffValue.textContent = '¥' + diff.toLocaleString();
    diffValue.className = 'modal-diff-value minus';
  } else {
    diffValue.textContent = '+¥' + diff.toLocaleString();
    diffValue.className = 'modal-diff-value plus';
  }
}

// ===== Status Change Actions (via API) =====

// ①依頼中 → ②発注済
function doOrder(orderId) {
  var order = findOrder(orderId);
  if (!order) return;
  var dateInput = document.getElementById('modalDate');
  var memo = (document.getElementById('modalMemo') || {}).value || '';

  var body = {
    order_id: orderId,
    action: 'order',
    memo: memo
  };

  // 備品で明細単価テーブルがある場合は items を送る（見積金額はサーバ側で Σ(単価×数量) 再計算）。
  // それ以外は従来どおり見積金額（合計）を送る。
  var priceInputs = document.querySelectorAll('.edit-item-price');
  if (isEquipmentLikeType(order.type) && priceInputs.length > 0) {
    var items = [];
    var total = 0;
    for (var i = 0; i < priceInputs.length; i++) {
      var inp = priceInputs[i];
      var itemId = parseInt(inp.getAttribute('data-item-id'), 10);
      var pp = parseAmountInput(inp.value);
      var ppErr = amountErrorMessage('単価', pp, 0);
      if (ppErr) {
        alert(ppErr);
        return;
      }
      var price = pp.value;
      var qty = Number(inp.closest('tr').getAttribute('data-qty')) || 0;
      total += price * qty;
      items.push({ id: itemId, price: price });
    }
    if (total <= 0) {
      alert('見積金額（明細合計）が1以上になるよう単価を入力してください');
      return;
    }
    if (total > AMOUNT_MAX) {
      alert('見積金額（明細合計）は' + AMOUNT_MAX.toLocaleString() + '円以内になるよう単価を入力してください');
      return;
    }
    body.items = items;
  } else if (order.type === 'club-replacement' || order.type === 'seat-replacement') {
    // 代替ゴルフクラブは金額なし／シート交換は見積依頼の段階のため金額は入力しない
  } else {
    var pa = parseAmountInput(document.getElementById('modalAmount').value);
    var paErr = amountErrorMessage('見積金額', pa, 1);
    if (paErr) {
      alert(paErr);
      return;
    }
    body.estimate_amount = pa.value;
  }

  if (!dateInput) {
    // シート交換（見積依頼済）は予定日を入力しない
  } else if (isRepairLikeType(order.type)) {
    body.repair_schedule_date = dateInput.value || '';
  } else {
    body.delivery_date = dateInput.value || '';
  }

  apiPost('api/orders/status.php', body)
    .then(function(data) {
      if (!data.success) {
        alert(data.error || data.message || 'エラーが発生しました');
        return;
      }
      closeModal();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doOrder failed:', e);
      alert('通信エラーが発生しました');
    });
}

// ②発注済 → ③配達中/修理待ち
function doToDelivering(orderId) {
  var order = findOrder(orderId);
  var memo = (document.getElementById('modalMemo') || {}).value || '';
  var schedEl = document.getElementById('modalSchedDate');
  var payload = { order_id: orderId, action: 'to-delivering', memo: memo };
  if (order && order.type === 'seat-replacement') {
    var sa = parseAmountInput((document.getElementById('modalAmount') || {}).value || '');
    var saErr = amountErrorMessage('見積金額', sa, 1);
    if (saErr) {
      alert(saErr);
      return;
    }
    if (!schedEl || !schedEl.value) {
      alert('作業予定日を入力してください');
      return;
    }
    payload.estimate_amount = sa.value;
  }
  if (schedEl) {
    // 修理ライク→修理予定日 / それ以外(備品・部品)→納品予定日
    if (order && isRepairLikeType(order.type)) payload.repair_schedule_date = schedEl.value || '';
    else payload.delivery_date = schedEl.value || '';
  }

  apiPost('api/orders/status.php', payload)
    .then(function(data) {
      if (!data.success) {
        alert(data.error || data.message || 'エラーが発生しました');
        return;
      }
      closeModal();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doToDelivering failed:', e);
      alert('通信エラーが発生しました');
    });
}

// 骨盤底筋チェア修理（フロムナウ様）: 依頼中→修理手配済（修理予定日）／修理手配済→完了（修理完了日）
function doPelvicStatus(orderId, action) {
  var dateInput = document.getElementById('modalPelvicDate');
  var memo = (document.getElementById('modalMemo') || {}).value || '';
  var isArrange = action === 'arrange';
  if (!dateInput || !dateInput.value) {
    alert((isArrange ? '修理予定日' : '修理完了日') + 'を入力してください');
    return;
  }
  var payload = { order_id: orderId, action: action, memo: memo };
  if (isArrange) payload.repair_schedule_date = dateInput.value;
  else payload.repair_completed_date = dateInput.value;

  apiPost('api/orders/status.php', payload)
    .then(function(data) {
      if (!data.success) {
        alert(data.error || data.message || 'エラーが発生しました');
        return;
      }
      closeModal();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doPelvicStatus failed:', e);
      alert('通信エラーが発生しました');
    });
}

// ③修理待ち → ④修理済 (修理 / シート交換)
function doRepairDone(orderId) {
  var order = findOrder(orderId);
  var dateInput = document.getElementById('modalRepairDate');
  var memo = (document.getElementById('modalMemo') || {}).value || '';

  if (!dateInput.value) {
    var dateLabel = order && order.type === 'seat-replacement' ? '作業完了日' : '修理完了日';
    alert(dateLabel + 'を入力してください');
    return;
  }

  apiPost('api/orders/status.php', {
    order_id: orderId,
    action: 'repair-done',
    repair_completed_date: dateInput.value,
    memo: memo
  })
    .then(function(data) {
      if (!data.success) {
        alert(data.error || data.message || 'エラーが発生しました');
        return;
      }
      closeModal();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doRepairDone failed:', e);
      alert('通信エラーが発生しました');
    });
}

// ③配達中 → ④納品済
function doDeliveryDone(orderId) {
  var memo = (document.getElementById('modalMemo') || {}).value || '';
  var actualDateInput = document.getElementById('modalActualDeliveryDate');
  var actualDate = actualDateInput ? actualDateInput.value : '';
  if (!actualDate) {
    alert('納品実績日を入力してください');
    return;
  }

  apiPost('api/orders/status.php', {
    order_id: orderId,
    action: 'delivery-done',
    actual_delivery_date: actualDate,
    memo: memo
  })
    .then(function(data) {
      if (!data.success) {
        alert(data.error || data.message || 'エラーが発生しました');
        return;
      }
      closeModal();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doDeliveryDone failed:', e);
      alert('通信エラーが発生しました');
    });
}

// ④→⑤ 完了報告（代替ゴルフ・店舗）
function doClubComplete(orderId) {
  var memo = (document.getElementById('modalMemo') || {}).value || '';
  var returnedDate = (document.getElementById('modalReturnedDate') || {}).value || '';
  var confirmed = (document.getElementById('modalReturnConfirm') || {}).checked;
  if (!returnedDate) {
    alert('返送日を入力してください');
    return;
  }
  if (!confirmed) {
    alert('返送した旨のチェックを入れてください');
    return;
  }

  apiPost('api/orders/status.php', {
    order_id: orderId,
    action: 'complete',
    returned_date: returnedDate,
    return_confirmed: true,
    memo: memo
  })
    .then(function(data) {
      if (!data.success) {
        alert(data.error || data.message || 'エラーが発生しました');
        return;
      }
      closeModal();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doClubComplete failed:', e);
      alert('通信エラーが発生しました');
    });
}

// 代替ゴルフ: 報告書印刷リンククリック後、report_printed_at の反映を一覧に取り込む
function onClubReportPrint() {
  setTimeout(function() {
    fetchOrders(function() { renderOrders(); });
  }, 1500);
}

// ④→⑤ 完了
function doComplete(orderId) {
  var order = findOrder(orderId);
  if (!order) return;
  var memo = (document.getElementById('modalMemo') || {}).value || '';

  var body = {
    order_id: orderId,
    action: 'complete',
    memo: memo
  };

  if (isEquipmentLikeType(order.type)) {
    // 備品: 明細単価を編集して最終金額(=Σ)を確定。未納品の商品は単価0（合計0円も可）。
    var items = [];
    var badMsg = null;
    var completeTotal = 0;
    document.querySelectorAll('.complete-item-price').forEach(function(inp) {
      if (badMsg) return;
      var id = parseInt(inp.getAttribute('data-item-id'), 10);
      var pc = parseAmountInput(inp.value);
      badMsg = amountErrorMessage('単価', pc, 0);
      if (badMsg) return;
      completeTotal += pc.value * (Number(inp.closest('tr').getAttribute('data-qty')) || 0);
      items.push({ id: id, price: pc.value });
    });
    if (badMsg) {
      alert(badMsg);
      return;
    }
    if (completeTotal > AMOUNT_MAX) {
      alert('最終金額（明細合計）は' + AMOUNT_MAX.toLocaleString() + '円以内になるよう単価を入力してください');
      return;
    }
    if (items.length > 0) {
      body.items = items;
    }
    var actualDateInput = document.getElementById('modalActualDeliveryDate');
    if (actualDateInput && actualDateInput.value) {
      body.actual_delivery_date = actualDateInput.value;
    }
  } else {
    // 修理 / 部品 / シート交換: 単一の最終金額（必須・0円許容、マイナス不可）
    var pf = parseAmountInput(document.getElementById('modalFinalAmount').value);
    var pfErr = amountErrorMessage('最終金額', pf, 0);
    if (pfErr) {
      alert(pf.empty ? '最終金額を入力してください（納品なしは0）' : pfErr);
      return;
    }
    body.final_amount = pf.value;
  }

  apiPost('api/orders/status.php', body)
    .then(function(data) {
      if (!data.success) {
        alert(data.error || data.message || 'エラーが発生しました');
        return;
      }
      closeModal();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doComplete failed:', e);
      alert('通信エラーが発生しました');
    });
}

// ===== Edit Response Info =====
function canEditResponseInfo(o) {
  // 骨盤底筋チェア修理はフロムナウ様（partner）のみ、修理手配済・完了の日付とメモを編集できる
  if (o.type === 'pelvic-repair') {
    return !!currentUser && currentUser.role === 'partner'
      && (o.status === STATUS.ORDERED || o.status === STATUS.COMPLETED);
  }
  // 代替ゴルフは金額なし・日付はステータス変更時に設定するため対応情報の編集対象外
  if (o.type === 'club-replacement') return false;
  if (o.status === STATUS.REQUESTING) return false;
  if (viewMode === 'admin') {
    return o.status >= STATUS.ORDERED;
  }
  return isRepairLikeType(o.type) && o.status === STATUS.DELIVERED;
}

function getEditableFields(o) {
  var fields = [];
  if (o.type === 'pelvic-repair') {
    if (!canEditResponseInfo(o)) return fields;
    // 修理予定日は修理手配済の間のみ。完了後は修理完了日とメモだけ（2026-12-03）
    if (o.status === STATUS.ORDERED) {
      fields.push({ key: 'repair_schedule_date', label: '修理予定日', type: 'date', value: o.repair_schedule_date });
    }
    if (o.status === STATUS.COMPLETED) {
      fields.push({ key: 'repair_completed_date', label: '修理完了日', type: 'date', value: o.repair_completed_date });
    }
    fields.push({ key: 'memo', label: 'メモ', type: 'textarea', statusIndex: findHistoryIndex(o, o.status) });
    return fields;
  }
  if (viewMode === 'admin') {
    if (o.status >= STATUS.ORDERED && o.status < STATUS.COMPLETED) {
      if (isRepairLikeType(o.type)) {
        var schedLabel = o.type === 'seat-replacement' ? '作業予定日' : '修理予定日';
        // シート交換の見積依頼済(1)は見積前のため、見積金額・作業予定日とも編集しない（「修理待ちにする」で入力）。
        // 編集できるのはメモのみ（検証20261201 シート交換 No.1/No.2）
        if (!(o.type === 'seat-replacement' && o.status === STATUS.ORDERED)) {
          fields.push({ key: 'estimate_amount', label: '見積金額', type: 'number', value: o.estimate_amount });
          fields.push({ key: 'repair_schedule_date', label: schedLabel, type: 'date', value: o.repair_schedule_date });
        }
      } else if (isEquipmentLikeType(o.type)) {
        // 備品は明細ごとに単価編集。estimate_amount は自動再計算なので入力欄なし
        fields.push({ key: 'equip_items', label: '明細単価', type: 'items', value: o.equip_items || [] });
        fields.push({ key: 'delivery_date', label: '納品予定日', type: 'date', value: o.delivery_date });
      } else {
        fields.push({ key: 'estimate_amount', label: '見積金額', type: 'number', value: o.estimate_amount });
        fields.push({ key: 'delivery_date', label: '納品予定日', type: 'date', value: o.delivery_date });
      }
      // 修理系（修理／シート交換／チェア修理）の最終金額は「完了にする」で確定するため、完了前は編集しない
      // （検証20261201 シート交換 No.3/No.4）。備品・部品は従来どおり。
      if (!isRepairLikeType(o.type)) {
        fields.push({ key: 'final_amount', label: '最終金額', type: 'number', value: o.final_amount });
      }
      fields.push({ key: 'memo', label: 'メモ', type: 'textarea', statusIndex: findHistoryIndex(o, o.status) });
    } else if (o.status === STATUS.COMPLETED) {
      if (isEquipmentLikeType(o.type)) {
        // 完了後も明細単価で編集（最終金額＝明細合計を自動再計算）
        fields.push({ key: 'equip_items', label: '明細単価', type: 'items', value: o.equip_items || [] });
        fields.push({ key: 'actual_delivery_date', label: '納品日', type: 'date', value: o.actual_delivery_date });
      } else {
        fields.push({ key: 'final_amount', label: '最終金額', type: 'number', value: o.final_amount });
      }
      fields.push({ key: 'memo', label: 'メモ', type: 'textarea', statusIndex: findHistoryIndex(o, STATUS.COMPLETED) });
    }
  } else {
    if (isRepairLikeType(o.type) && o.status === STATUS.DELIVERED) {
      var compLabel = o.type === 'seat-replacement' ? '作業完了日' : '修理完了日';
      fields.push({ key: 'repair_completed_date', label: compLabel, type: 'date', value: o.repair_completed_date });
      fields.push({ key: 'memo', label: 'メモ', type: 'textarea', statusIndex: findHistoryIndex(o, STATUS.DELIVERED) });
    }
  }
  return fields;
}

function findHistoryIndex(o, status) {
  if (!o.status_history) return -1;
  for (var i = o.status_history.length - 1; i >= 0; i--) {
    if (o.type === 'pelvic-repair' && isFixHistory(o.status_history[i])) continue;  // 修正記録の行はメモ編集の対象外
    if (o.status_history[i].status === status) return i;
  }
  return -1;
}

// 骨盤底筋チェア修理の対応情報修正の記録行（api: PELVIC_FIX_MEMO_PREFIX と同一）
var PELVIC_FIX_PREFIX = '【修正】';
function isFixHistory(h) {
  return !!h && typeof h.memo === 'string' && h.memo.indexOf(PELVIC_FIX_PREFIX) === 0;
}

function openEditInfoModal(orderId) {
  var order = findOrder(orderId);
  if (!order) return;

  var fields = getEditableFields(order);
  if (fields.length === 0) return;

  var modal = document.getElementById('modalOverlay');
  var title = document.getElementById('modalTitle');
  var body = document.getElementById('modalBody');
  var footer = document.getElementById('modalFooter');

  title.textContent = '対応情報の編集';
  var html = '<div class="modal-row"><span class="modal-label">発注番号</span><input class="modal-input readonly" value="' + order.id + '" readonly></div>' +
    '<hr class="modal-divider">';

  fields.forEach(function(f) {
    if (f.type === 'number') {
      html += '<div class="modal-row"><span class="modal-label">' + f.label + '</span>' +
        '<input class="modal-input" id="editField_' + f.key + '" type="text" inputmode="numeric" maxlength="11" value="' + (hasAmount(f.value) ? f.value : '') + '"></div>';
    } else if (f.type === 'date') {
      html += '<div class="modal-row"><span class="modal-label">' + f.label + '</span>' +
        '<input class="modal-input" id="editField_' + f.key + '" type="date" value="' + (f.value || '') + '"></div>';
    } else if (f.type === 'textarea') {
      var memoVal = '';
      if (f.statusIndex >= 0 && order.status_history[f.statusIndex]) {
        memoVal = order.status_history[f.statusIndex].memo || '';
      }
      html += '<div class="modal-row"><span class="modal-label">' + f.label + '</span>' +
        '<textarea class="modal-textarea" id="editField_' + f.key + '">' + escapeHtml(memoVal) + '</textarea></div>';
    } else if (f.type === 'items') {
      // 備品明細の単価編集: items テーブルを表示し、各行に単価入力欄。
      // 完了(4)後は「最終金額」、それ以前は「見積金額」を再計算する。
      var amtTerm = (order.status === STATUS.COMPLETED) ? '最終金額' : '見積金額';
      html += '<div class="modal-row" style="flex-direction:column;align-items:stretch;gap:8px">' +
        '<span class="modal-label" style="margin-bottom:4px">' + f.label + '<span style="font-size:11px;color:#94a3b8;margin-left:8px">単価を変更すると' + amtTerm + 'が自動再計算されます</span></span>' +
        '<table class="edit-items-table" style="width:100%;border-collapse:collapse;font-size:13px">' +
        '<thead><tr style="background:#f1f5f9">' +
        '<th style="padding:6px 10px;text-align:left;border:1px solid #e2e8f0">商品名</th>' +
        '<th style="padding:6px 10px;text-align:center;border:1px solid #e2e8f0;width:60px">数量</th>' +
        '<th style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;width:120px">単価</th>' +
        '<th style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;width:110px">小計</th>' +
        '</tr></thead><tbody>';
      (f.value || []).forEach(function(it) {
        var subtotal = Number(it.price) * Number(it.qty);
        html +=
          '<tr data-item-id="' + it.id + '" data-qty="' + it.qty + '">' +
          '<td style="padding:6px 10px;border:1px solid #e2e8f0">' + escapeHtml(it.product_name) + '</td>' +
          '<td style="padding:6px 10px;text-align:center;border:1px solid #e2e8f0">' + it.qty + '</td>' +
          '<td style="padding:4px 6px;border:1px solid #e2e8f0">' +
            '<input type="text" inputmode="numeric" maxlength="11" class="edit-item-price" data-item-id="' + it.id + '" value="' + it.price + '" ' +
            'style="width:100%;padding:4px 6px;border:1px solid #cbd5e1;border-radius:4px;text-align:right;font-size:13px;font-family:inherit" ' +
            'oninput="recalcEditItemsTotal()"></td>' +
          '<td class="edit-item-subtotal" data-item-id="' + it.id + '" style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;font-variant-numeric:tabular-nums">¥' + subtotal.toLocaleString() + '</td>' +
          '</tr>';
      });
      html += '</tbody><tfoot><tr style="background:#f8fafc;font-weight:600">' +
        '<td colspan="3" style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0">' + amtTerm + '（再計算）</td>' +
        '<td id="editItemsTotal" style="padding:6px 10px;text-align:right;border:1px solid #e2e8f0;font-variant-numeric:tabular-nums">¥0</td>' +
        '</tr></tfoot></table></div>';
    }
  });

  body.innerHTML = html;
  footer.innerHTML =
    '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
    '<button class="btn-modal btn-modal-primary" onclick="doSaveEditInfo(\'' + orderId + '\')">保存</button>';
  modal.classList.add('open');

  // items 表示の場合は初期合計を計算
  if (document.getElementById('editItemsTotal')) {
    recalcEditItemsTotal();
  }
}

// 単価入力欄の変更時に、各行の小計と合計を再計算
window.recalcEditItemsTotal = function() {
  var total = 0;
  document.querySelectorAll('.edit-item-price').forEach(function(input) {
    var itemId = input.getAttribute('data-item-id');
    var row    = input.closest('tr');
    var qty    = Number(row.getAttribute('data-qty')) || 0;
    var price  = parseAmountInput(input.value).value || 0; // 不正値は0扱い（送信時に検証）
    var subtotal = price * qty;
    total += subtotal;
    var subCell = document.querySelector('.edit-item-subtotal[data-item-id="' + itemId + '"]');
    if (subCell) subCell.textContent = '¥' + subtotal.toLocaleString();
  });
  var totalCell = document.getElementById('editItemsTotal');
  if (totalCell) totalCell.textContent = '¥' + total.toLocaleString();
};

// 完了モーダル（備品）の明細単価変更時に、各行の小計・最終金額・差額を再計算
window.recalcCompleteItemsTotal = function(estAmt) {
  var total = 0;
  document.querySelectorAll('.complete-item-price').forEach(function(input) {
    var itemId = input.getAttribute('data-item-id');
    var row    = input.closest('tr');
    var qty    = Number(row.getAttribute('data-qty')) || 0;
    var price  = parseAmountInput(input.value).value || 0; // 不正値は0扱い（送信時に検証）
    var subtotal = price * qty;
    total += subtotal;
    var subCell = document.querySelector('.complete-item-subtotal[data-item-id="' + itemId + '"]');
    if (subCell) subCell.textContent = '¥' + subtotal.toLocaleString();
  });
  var totalCell = document.getElementById('completeItemsTotal');
  if (totalCell) totalCell.textContent = '¥' + total.toLocaleString();
  // 差額（最終金額 − 見積額）
  var diffRow = document.getElementById('modalDiffRow');
  var diffVal = document.getElementById('modalDiffValue');
  if (diffRow && diffVal) {
    var diff = total - (Number(estAmt) || 0);
    if (diff === 0) {
      diffRow.style.display = 'none';
    } else {
      diffRow.style.display = '';
      diffVal.textContent = (diff > 0 ? '+¥' : '−¥') + Math.abs(diff).toLocaleString();
      diffVal.style.color = diff > 0 ? '#dc2626' : '#059669';
    }
  }
};

function doSaveEditInfo(orderId) {
  var order = findOrder(orderId);
  if (!order) return;

  var fields = getEditableFields(order);
  var body = { order_id: orderId };
  var validationError = null;

  fields.forEach(function(f) {
    if (validationError) return;

    // items は別UI（テーブル）なので getElementById('editField_xxx') にはない
    if (f.type === 'items') {
      var items = [];
      var inputs = document.querySelectorAll('.edit-item-price');
      for (var i = 0; i < inputs.length; i++) {
        var inp     = inputs[i];
        var itemId  = parseInt(inp.getAttribute('data-item-id'), 10);
        var pe      = parseAmountInput(inp.value);
        validationError = amountErrorMessage('単価', pe, 0);
        if (validationError) return;
        items.push({ id: itemId, price: pe.value });
      }
      if (items.length > 0) {
        body.items = items;
      }
      return;
    }

    var el = document.getElementById('editField_' + f.key);
    if (!el) return;
    if (f.type === 'number') {
      var rawVal = el.value.trim();
      if (rawVal === '') {
        // 空欄はスキップ（変更しない）
        return;
      }
      // 最終金額は0円を許容（業者都合などで結局納品されなかった場合）。見積金額は1以上。
      var pn = parseAmountInput(rawVal);
      validationError = amountErrorMessage(f.label, pn, f.key === 'final_amount' ? 0 : 1);
      if (validationError) return;
      body[f.key] = pn.value;
    } else if (f.type === 'date') {
      body[f.key] = el.value || '';
    } else if (f.type === 'textarea') {
      // memo field - determine the status context for the memo
      body.memo = el.value || '';
      if (f.statusIndex >= 0 && order.status_history[f.statusIndex]) {
        body.memo_status = order.status_history[f.statusIndex].status;
      }
    }
  });

  if (validationError) {
    alert(validationError);
    return;
  }

  apiPost('api/orders/update-info.php', body)
    .then(function(data) {
      if (!data.success) {
        alert(data.error || data.message || 'エラーが発生しました');
        return;
      }
      closeModal();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doSaveEditInfo failed:', e);
      alert('通信エラーが発生しました');
    });
}

// ===== Other Actions =====
function onRowClick(e, id) {
  if (e.target.closest('.td-checkbox')) return;
  toggleDetail(id);
}

function toggleDetail(id) {
  expandedIds[id] = !expandedIds[id];
  renderOrders();
}

function toggleAll(checkbox) {
  document.querySelectorAll('.order-check').forEach(function(cb) {
    cb.checked = checkbox.checked;
    var id = cb.getAttribute('data-id');
    if (checkbox.checked) {
      selectedIds[id] = true;
    } else {
      delete selectedIds[id];
    }
  });
}

function onCheckChange(checkbox) {
  var id = checkbox.getAttribute('data-id');
  if (checkbox.checked) {
    selectedIds[id] = true;
  } else {
    delete selectedIds[id];
  }
}

function exportExcel() {
  var params = [];

  // チェックされた発注がある場合は ids パラメータで限定、それ以外はフィルタ条件で抽出
  var checkedIds = getCheckedOrderIds();
  if (checkedIds.length > 0) {
    params.push('ids=' + encodeURIComponent(checkedIds.join(',')));
  } else {
    // チェックなし → フィルタ条件で全件出力。誤操作防止に件数を確認。
    var exportTotal = (typeof currentOrders !== 'undefined' && currentOrders) ? currentOrders.length : 0;
    if (!window.confirm('出力対象がチェックされていません。\n表示中の全 ' + exportTotal + ' 件を出力します。よろしいですか？')) return;

    var dfId = viewMode === 'admin' ? 'filterDateFrom' : 'storeFilterDateFrom';
    var dtId = viewMode === 'admin' ? 'filterDateTo' : 'storeFilterDateTo';
    var dateFrom = document.getElementById(dfId);
    var dateTo = document.getElementById(dtId);
    if (dateFrom && dateFrom.value) params.push('date_from=' + encodeURIComponent(dateFrom.value));
    if (dateTo && dateTo.value) params.push('date_to=' + encodeURIComponent(dateTo.value));

    if (viewMode === 'admin') {
      var catA = document.getElementById('adminFilterCategory');
      var typeA = document.getElementById('adminFilterType');
      var statusA = document.getElementById('adminFilterStatus');
      var zone = document.getElementById('filterZone');
      var area = document.getElementById('filterArea');
      var shop = document.getElementById('filterShop');
      if (catA && catA.value) params.push('category=' + encodeURIComponent(catA.value));
      if (typeA && typeA.value) params.push('type=' + encodeURIComponent(typeA.value));
      if (statusA && statusA.value) params.push('status=' + encodeURIComponent(statusA.value));
      if (zone && zone.value) params.push('zone=' + encodeURIComponent(zone.value));
      if (area && area.value) params.push('area=' + encodeURIComponent(area.value));
      if (shop && shop.value) params.push('shop=' + encodeURIComponent(shop.value));
    } else {
      var cat = document.getElementById('filterCategory');
      var type = document.getElementById('filterType');
      var status = document.getElementById('filterStatus');
      if (cat && cat.value) params.push('category=' + encodeURIComponent(cat.value));
      if (type && type.value) params.push('type=' + encodeURIComponent(type.value));
      if (status && status.value) params.push('status=' + encodeURIComponent(status.value));
    }
  }

  window.location.href = 'api/export/orders.php' + (params.length ? '?' + params.join('&') : '');
}

// ===== Bulk Status Change =====
function getCheckedOrderIds() {
  return Object.keys(selectedIds);
}

function getCheckedOrders() {
  var ids = getCheckedOrderIds();
  return currentOrders.filter(function(o) { return ids.indexOf(o.id) >= 0; });
}

function clearSelection() {
  selectedIds = {};
}

function bulkStatusChange() {
  var checked = getCheckedOrders();
  if (checked.length === 0) {
    alert('対象の発注をチェックしてください。');
    return;
  }

  var modal = document.getElementById('modalOverlay');
  var title = document.getElementById('modalTitle');
  var body = document.getElementById('modalBody');
  var footer = document.getElementById('modalFooter');

  // チェックされた発注のステータス分布を集計
  var byStatus = {};
  checked.forEach(function(o) {
    // 骨盤底筋チェア修理はフロムナウ様が個別に更新するため一括変更の対象外（API 側でもスキップ）
    if (o.type === 'pelvic-repair') return;
    var key = o.status;
    if (!byStatus[key]) byStatus[key] = [];
    byStatus[key].push(o);
  });

  // 一括変更可能なアクションを提示
  var actions = [];
  if (byStatus[STATUS.REQUESTING] && viewMode === 'admin') {
    actions.push({ status: STATUS.REQUESTING, action: 'order', label: '依頼中 → 発注済/見積依頼済', count: byStatus[STATUS.REQUESTING].length });
  }
  if (byStatus[STATUS.ORDERED] && viewMode === 'admin') {
    // シート交換で見積金額が未入力のものは「修理待ちにする」で個別に入力する（API 側でスキップ）
    actions.push({ status: STATUS.ORDERED, action: 'to-delivering', label: '発注済/見積依頼済 → 配達中/修理待ち', count: byStatus[STATUS.ORDERED].length });
  }
  if (byStatus[STATUS.DELIVERED] && viewMode === 'admin') {
    actions.push({ status: STATUS.DELIVERED, action: 'complete', label: '納品済/修理済 → 完了', count: byStatus[STATUS.DELIVERED].length });
  }

  if (actions.length === 0) {
    alert('選択された発注に一括変更可能なものがありません。');
    return;
  }

  title.textContent = 'ステータス一括変更';

  var listHtml = '<div class="modal-info">チェックされた <strong>' + checked.length + '件</strong> から一括変更可能なアクションを選択してください。</div>';

  listHtml += '<div style="margin-bottom:12px;">';
  actions.forEach(function(a, idx) {
    listHtml += '<div style="padding:8px 12px;margin-bottom:6px;border:1px solid #e2e8f0;border-radius:6px;cursor:pointer;' +
      (idx === 0 ? 'background:#eff6ff;border-color:#3b82f6;' : '') + '" ' +
      'onclick="selectBulkAction(this, ' + idx + ')" class="bulk-action-option" data-index="' + idx + '">' +
      '<strong>' + a.label + '</strong> <span style="color:#64748b;font-size:12px;">（' + a.count + '件）</span></div>';
  });
  listHtml += '</div>';

  listHtml += '<input type="hidden" id="bulkActionIndex" value="0">';
  listHtml += '<hr class="modal-divider">';
  listHtml += '<div class="modal-row"><span class="modal-label">メモ</span><textarea class="modal-textarea" id="modalMemo" placeholder="任意入力（全件共通）"></textarea></div>';

  body.innerHTML = listHtml;
  window._bulkActions = actions;

  footer.innerHTML =
    '<button class="btn-modal btn-modal-cancel" onclick="closeModal()">キャンセル</button>' +
    '<button class="btn-modal btn-modal-primary" onclick="doBulkStatusChange()">一括変更</button>';
  modal.classList.add('open');
}

function selectBulkAction(el, idx) {
  document.querySelectorAll('.bulk-action-option').forEach(function(opt) {
    opt.style.background = '#fff';
    opt.style.borderColor = '#e2e8f0';
  });
  el.style.background = '#eff6ff';
  el.style.borderColor = '#3b82f6';
  document.getElementById('bulkActionIndex').value = idx;
}

function doBulkStatusChange() {
  var idx = parseInt(document.getElementById('bulkActionIndex').value);
  var actionDef = window._bulkActions[idx];
  if (!actionDef) return;

  var checked = getCheckedOrders();
  var targetIds = [];
  checked.forEach(function(o) {
    if (o.type === 'pelvic-repair') return;
    if (o.status !== actionDef.status) return;
    targetIds.push(o.id);
  });

  if (targetIds.length === 0) {
    alert('対象の発注がありません。');
    return;
  }

  var memo = (document.getElementById('modalMemo') || {}).value || '';

  apiPost('api/orders/bulk-status.php', {
    order_ids: targetIds,
    action: actionDef.action,
    memo: memo
  })
    .then(function(data) {
      if (!data.success) {
        alert(data.error || data.message || 'エラーが発生しました');
        return;
      }
      closeModal();
      var selectAll = document.getElementById('selectAll');
      if (selectAll) selectAll.checked = false;
      clearSelection();
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error('doBulkStatusChange failed:', e);
      alert('通信エラーが発生しました');
    });
}

// ===== Boot: wait for userLoaded event from common-nav.js =====
function bootOrderList(user) {
  if (currentUser) return; // 二重起動防止
  currentUser = user;
  // admin/system/zone/area は admin ビュー（複数店舗横断）。shop は store ビュー（自店のみ）
  // 修理パートナー（partner/partner_view）も全店横断の admin ビュー（骨盤底筋チェア修理のみ・サーバ側で固定）
  var managerRoles = ['admin', 'system', 'zone', 'area', 'partner', 'partner_view'];
  viewMode = managerRoles.indexOf(currentUser.role) !== -1 ? 'admin' : 'store';
  // ステータス操作・一括変更は admin/system のみ可能。zone/area は閲覧専用。
  window.__canOperate = (currentUser.role === 'admin' || currentUser.role === 'system');

  // 店舗ユーザーの場合、取扱カテゴリのみをドロップダウンに表示（プレースホルダは「すべてのカテゴリ」）
  if (viewMode === 'store' && Array.isArray(user.categories)) {
    var filterCategoryEl = document.getElementById('filterCategory');
    if (filterCategoryEl) {
      var opts = '<option value="">すべてのカテゴリ</option>';
      user.categories.forEach(function(c) {
        opts += '<option value="' + c.code + '">' + c.name + '</option>';
      });
      filterCategoryEl.innerHTML = opts;
      // categoriesMap を user.categories から構築（表セルの日本語ラベル表示用）
      user.categories.forEach(function(c) {
        categoriesMap[c.code] = { name: c.name };
      });
    }
  }

  fetchMasterData(function() {
    initView();
  });
}

window.addEventListener('userLoaded', function(e) {
  bootOrderList(e.detail);
});

// レース条件対策: common-nav.jsが先に完了していた場合
if (window.__currentUser) {
  bootOrderList(window.__currentUser);
}

// ===== Draft Mails (Phase 1 / 改修202609でチェア備品・代替ゴルフ対応) =====
// 「依頼中」の発注を集計し、本文コピー / 添付PDFのDL / 発注済化を提供する
//   備品・チェア備品 = 仕入先別1通（チェア備品は発注書PDFのDL付き）
//   代替ゴルフ       = 全店舗まとめて1通（宛先=ランシステム・依頼書PDFのDL付き）
//   修理             = 1発注1通（宛先は手入力）
var draftMailsState = {
  suppliers: [],
  ccEmail: '',
  activeIndex: 0
};

function openDraftMails() {
  if (viewMode !== 'admin') return;

  var params = [];
  // チェックがある場合はその発注のみ対象、なければ画面のフィルタを引き継ぐ
  var checkedIds = getCheckedOrderIds();
  if (checkedIds.length > 0) {
    params.push('ids=' + encodeURIComponent(checkedIds.join(',')));
  } else {
    var zone = document.getElementById('filterZone');
    var area = document.getElementById('filterArea');
    var shop = document.getElementById('filterShop');
    var cat  = document.getElementById('adminFilterCategory');
    var df   = document.getElementById('filterDateFrom');
    var dt   = document.getElementById('filterDateTo');
    if (zone && zone.value) params.push('zone=' + encodeURIComponent(zone.value));
    if (area && area.value) params.push('area=' + encodeURIComponent(area.value));
    if (shop && shop.value) params.push('shop=' + encodeURIComponent(shop.value));
    if (cat && cat.value)   params.push('category=' + encodeURIComponent(cat.value));
    if (df && df.value)     params.push('date_from=' + encodeURIComponent(df.value));
    if (dt && dt.value)     params.push('date_to=' + encodeURIComponent(dt.value));
  }

  var url = 'api/orders/draft-mails.php' + (params.length ? '?' + params.join('&') : '');

  if (typeof window.showLoading === 'function') window.showLoading('集計中…');

  apiGet(url)
    .then(function(res) {
      if (!res || !res.success) {
        alert('メール下書きの取得に失敗しました');
        return;
      }
      draftMailsState.suppliers = (res.data && res.data.suppliers) || [];
      draftMailsState.chairSuppliers = (res.data && res.data.chair_suppliers) || [];
      draftMailsState.club = (res.data && res.data.club) || null;
      draftMailsState.repairs = (res.data && res.data.repairs) || [];
      draftMailsState.parts = (res.data && res.data.parts) || [];
      draftMailsState.seats = (res.data && res.data.seats) || [];
      draftMailsState.signature = (res.data && res.data.signature) || '';
      draftMailsState.ccEmail = (res.data && res.data.cc_email) || '';
      draftMailsState.requester = (res.data && res.data.requester) || '';
      draftMailsState.mergeRepairs = {}; // shop_code -> まとめ有効（未設定はtrue=まとめる）
      draftMailsState.entries = buildDraftEntries();
      draftMailsState.activeIndex = 0;
      renderDraftMails();
      var ov = document.getElementById('draftMailsOverlay');
      if (ov) ov.classList.add('open');
      // 前回スクロールした位置が残らないよう、開くたびに先頭へ戻す
      var bodyEl = document.getElementById('draftMailsBody');
      if (bodyEl) bodyEl.scrollTop = 0;
    })
    .catch(function(e) {
      console.error(e);
      alert('通信エラーが発生しました');
    })
    .finally(function() {
      if (typeof window.hideLoading === 'function') window.hideLoading();
    });
}

function closeDraftMails() {
  var ov = document.getElementById('draftMailsOverlay');
  if (ov) ov.classList.remove('open');
}

function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatYen(n) {
  return '¥' + (Number(n) || 0).toLocaleString();
}

// 下書きエントリを1つのリストにまとめる
//   備品・チェア備品 = 仕入先別1通 / 代替ゴルフ = 全店舗まとめて1通
//   修理 = 1発注1通。ただし同一店舗に複数件ある場合は1通にまとめ可（mergeRepairs・既定ON）
//   チェア修理 = 1発注1通（まとめ対象外） / 部品 = 1発注1通 / シート交換 = 1発注1通
function buildDraftEntries() {
  var entries = [];
  (draftMailsState.suppliers || []).forEach(function(s) {
    entries.push({ kind: 'equipment', label: '備品｜' + s.supplier, title: s.supplier + '（' + (s.shops || []).join(' / ') + '）',
                   to: s.email || '', order_ids: s.order_ids || [], data: s });
  });
  (draftMailsState.chairSuppliers || []).forEach(function(s) {
    entries.push({ kind: 'chair-equipment', label: 'チェア備品｜' + s.supplier, title: s.supplier + '（' + (s.shops || []).join(' / ') + '）',
                   to: s.email || '', order_ids: s.order_ids || [], data: s });
  });
  if (draftMailsState.club) {
    var c = draftMailsState.club;
    entries.push({ kind: 'club', label: '代替ゴルフ', title: '代替クラブ発送依頼（' + (c.shops || []).join(' / ') + '）',
                   to: c.email || '', order_ids: c.order_ids || [], data: c });
  }

  // 修理: 同一店舗（type=repair のみ）でグループ化
  var repairsByShop = {};
  var shopOrder = [];
  (draftMailsState.repairs || []).forEach(function(r) {
    if (r.order_type === 'chair-repair') return; // チェア修理はまとめ対象外（下で個別追加）
    var sc = r.shop_code || r.shop_name || '';
    if (!repairsByShop[sc]) { repairsByShop[sc] = []; shopOrder.push(sc); }
    repairsByShop[sc].push(r);
  });
  shopOrder.forEach(function(sc) {
    var list = repairsByShop[sc];
    var merged = draftMailsState.mergeRepairs[sc] !== false; // 既定=まとめる
    if (list.length >= 2 && merged) {
      entries.push({
        kind: 'repair-merged',
        label: '修理｜' + (list[0].shop_name || '') + '（' + list.length + '件）',
        title: list.map(function(r) { return (r.equipment_name || '') + '（' + r.order_id + '）'; }).join(' / '),
        to: '', order_ids: list.map(function(r) { return r.order_id; }),
        data: { shop_code: sc, shop_name: list[0].shop_name || '', items: list },
        mergeable: true
      });
    } else {
      list.forEach(function(r) {
        entries.push({
          kind: 'repair',
          label: '修理｜' + (r.shop_name || ''),
          title: (r.equipment_name || '') + '（' + r.order_id + '）',
          to: '', order_ids: [r.order_id], data: r,
          mergeable: list.length >= 2
        });
      });
    }
  });

  // チェア修理（1発注1通・宛先=仕入先マスタの日本メディック補完）
  (draftMailsState.repairs || []).forEach(function(r) {
    if (r.order_type !== 'chair-repair') return;
    entries.push({ kind: 'repair', label: 'チェア修理｜' + (r.shop_name || ''), title: (r.equipment_name || '') + '（' + r.order_id + '）',
                   to: r.email || '', order_ids: [r.order_id], data: r });
  });

  // 部品（1発注1通・宛先は手入力＝メーカー宛）
  (draftMailsState.parts || []).forEach(function(p) {
    entries.push({ kind: 'parts', label: '部品｜' + (p.shop_name || ''), title: (p.parts_name || '') + '（' + p.order_id + '）',
                   to: '', order_ids: [p.order_id], data: p });
  });

  // シート交換（1発注1通・宛先=仕入先マスタのポップサイクル補完）
  (draftMailsState.seats || []).forEach(function(s) {
    entries.push({ kind: 'seat', label: 'シート交換｜' + (s.shop_name || ''), title: (s.equipment_name || '') + '（' + s.order_id + '）',
                   to: s.email || '', order_ids: [s.order_id], data: s });
  });

  // 同じタブ名（同じ種別・同じ店舗）が2つ以上あるときは ①② を付けて区別する（並びは発注番号順）
  var labelCount = {};
  entries.forEach(function(e) { labelCount[e.label] = (labelCount[e.label] || 0) + 1; });
  var labelSeq = {};
  entries.forEach(function(e) {
    if (labelCount[e.label] < 2) return;
    var n = labelSeq[e.label] = (labelSeq[e.label] || 0) + 1;
    e.label += ' ' + (n <= 20 ? String.fromCharCode(0x2460 + n - 1) : '(' + n + ')');
  });

  return entries;
}

// 修理まとめトグル（カード上部のチェックボックス）
function toggleRepairMerge(shopCode, checked) {
  draftMailsState.mergeRepairs[shopCode] = !!checked;
  var entries = buildDraftEntries();
  draftMailsState.entries = entries;
  // トグルした店舗の先頭カードをアクティブに（再描画で編集中テキストは初期化される）
  var idx = 0;
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    var sc = e.kind === 'repair-merged' ? e.data.shop_code : (e.data && e.data.shop_code);
    if ((e.kind === 'repair' || e.kind === 'repair-merged') && sc === shopCode) { idx = i; break; }
  }
  draftMailsState.activeIndex = idx;
  renderDraftMails();
}

function withSignature(body) {
  var sig = draftMailsState.signature || '';
  if (!sig) return body;
  var bar = '□□□□□□□□□□□□□□□□□□□□□□□□';
  return body + '\n\n' + bar + '\n\n' + sig + '\n\n' + bar;
}

function buildMailSubject(entry) {
  var today = new Date();
  var ymd = today.getFullYear() + ('0' + (today.getMonth() + 1)).slice(-2) + ('0' + today.getDate()).slice(-2);
  if (entry.kind === 'repair') {
    return '【修理・メンテナンスのご相談】' + ymd + '_' + (entry.data.equipment_name || '');
  }
  if (entry.kind === 'repair-merged') {
    return '【修理・メンテナンスのご相談】' + ymd + '_' + (entry.data.shop_name || '') + '（' + entry.order_ids.length + '件）';
  }
  if (entry.kind === 'parts') {
    return '【部品発注のご依頼】' + ymd + '_' + (entry.data.parts_name || '');
  }
  if (entry.kind === 'seat') {
    return '【マシンシート交換のご依頼】' + ymd + '_' + (entry.data.equipment_name || '');
  }
  if (entry.kind === 'club') {
    return '【代替クラブ発送依頼】の件';
  }
  return '【発注依頼】' + ymd + '_' + entry.data.supplier;
}

function buildMailBody(entry) {
  if (entry.kind === 'repair') return buildRepairBody(entry.data);
  if (entry.kind === 'repair-merged') return buildMergedRepairBody(entry.data);
  if (entry.kind === 'parts') return buildPartsBody(entry.data);
  if (entry.kind === 'seat') return buildSeatBody(entry.data);
  if (entry.kind === 'club') return buildClubBody(entry.data);
  return buildEquipmentBody(entry.data); // equipment / chair-equipment 共通
}

// 備品（仕入先別に集約。複数店舗のときは店舗ごとに区切って記載）
function buildEquipmentBody(sup) {
  var L = [];
  L.push(sup.supplier);
  L.push(sup.contact ? (sup.contact + ' 様') : 'ご担当者様');
  L.push('');
  L.push('いつもお世話になっております。');
  L.push('株式会社快活フロンティアの〇〇です。');
  L.push('');
  L.push('下記の商品を発注いたします。');
  L.push('');
  L.push('【ご注文内容】');
  var items = sup.items || [];
  var multiShop = (sup.shops || []).length >= 2;
  // 店舗ごとにまとめ、同一店舗で複数発注にまたがる同一商品は個数を合算する
  var shopGroups = [];
  var shopIndex = {};
  items.forEach(function(it) {
    var sk = it.shop_code || it.shop_name || '';
    if (!(sk in shopIndex)) {
      shopIndex[sk] = shopGroups.length;
      shopGroups.push({ shopName: it.shop_name || '', products: [], productIndex: {} });
    }
    var g = shopGroups[shopIndex[sk]];
    var pk = it.product_code || it.product_name;
    if (!(pk in g.productIndex)) {
      g.productIndex[pk] = g.products.length;
      g.products.push({ name: it.product_name, qty: 0 });
    }
    g.products[g.productIndex[pk]].qty += (parseInt(it.qty, 10) || 0);
  });
  shopGroups.forEach(function(g, gi) {
    if (multiShop) {
      if (gi > 0) L.push('');
      L.push('■' + g.shopName);
    }
    g.products.forEach(function(p) {
      L.push('・商品名：' + p.name);
      L.push('　個数：' + p.qty + '個');
    });
  });
  L.push('');
  L.push('つきましては、お見積書と注文書をご送付いただけますでしょうか。');
  L.push('');
  L.push('ご確認のほど、よろしくお願いいたします。');
  return withSignature(L.join('\n'));
}

// 修理（1発注1通・宛先は手入力。チェア修理は日本メディック宛で補完）
function buildRepairBody(r) {
  var L = [];
  if (r.order_type === 'chair-repair' && r.supplier) {
    L.push(r.supplier);
    L.push((r.contact ? r.contact : 'ご担当者') + ' 様');
  } else {
    L.push('〇〇〇〇');
    L.push('〇〇様');
  }
  L.push('');
  L.push('いつもお世話になっております。');
  L.push('株式会社快活フロンティアの〇〇です。');
  L.push('');
  L.push('弊社にて使用しております御社製品につきまして、');
  L.push('不具合が発生したため修理・メンテナンスのご相談をさせていただきたくご連絡いたしました。');
  L.push('対象の商品および症状は以下の通りです。');
  L.push('');
  L.push('【不具合の概要】');
  L.push('対象商品：' + (r.equipment_name || ''));
  L.push('設置場所：FiT24 ' + (r.shop_name || ''));
  L.push('発生症状：' + (r.issue || ''));
  L.push('');
  L.push('つきましては、修理に要する概算のお見積りと、今後のご対応の流れ（現地調査の有無など）についてご教示いただけますでしょうか。');
  L.push('');
  L.push('お手数をおかけしますが、ご確認のほどよろしくお願いいたします。');
  return withSignature(L.join('\n'));
}

// 修理まとめ（同一店舗の複数件を1通に。本文へ台ごとの明細を列挙＝モック04）
function buildMergedRepairBody(d) {
  var L = [];
  L.push('〇〇〇〇');
  L.push('〇〇様');
  L.push('');
  L.push('いつもお世話になっております。');
  L.push('株式会社快活フロンティアの〇〇です。');
  L.push('');
  L.push('FiT24 ' + (d.shop_name || '') + ' の下記機材の修理を依頼いたします。');
  L.push('詳細は添付の修理依頼書・写真をご確認ください。');
  L.push('');
  L.push('【修理依頼内容】');
  (d.items || []).forEach(function(r, i) {
    L.push((i + 1) + '. ' + (r.shop_name || '') + '　' + (r.equipment_name || '') + '（' + r.order_id + '）');
    L.push('   症状：' + (r.issue || ''));
  });
  L.push('');
  L.push('つきましては、修理に要する概算のお見積りと、今後のご対応の流れ（現地調査の有無など）についてご教示いただけますでしょうか。');
  L.push('');
  L.push('お手数をおかけしますが、ご確認のほどよろしくお願いいたします。');
  return withSignature(L.join('\n'));
}

// 部品発注（1発注1通・宛先は手入力＝メーカー宛）
function buildPartsBody(p) {
  var L = [];
  L.push('〇〇〇〇');
  L.push('〇〇様');
  L.push('');
  L.push('いつもお世話になっております。');
  L.push('株式会社快活フロンティアの〇〇です。');
  L.push('');
  L.push('弊社にて使用しております御社製品の部品を発注したくご連絡いたしました。');
  L.push('内容は以下の通りです。詳細は添付の部品発注依頼書・写真をご確認ください。');
  L.push('');
  L.push('【発注内容】');
  L.push('部品名：' + (p.parts_name || ''));
  L.push('数量：' + (p.quantity || 1) + '個');
  L.push('対象機材：' + (p.target_equipment || ''));
  L.push('設置場所：FiT24 ' + (p.shop_name || ''));
  L.push('発注理由：' + (p.reason || ''));
  L.push('');
  L.push('つきましては、お見積書と納期のご連絡をいただけますでしょうか。');
  L.push('');
  L.push('お手数をおかけしますが、ご確認のほどよろしくお願いいたします。');
  return withSignature(L.join('\n'));
}

// シート交換（1発注1通・宛先=仕入先マスタのポップサイクル補完）
function buildSeatBody(s) {
  var L = [];
  L.push(s.supplier || '〇〇〇〇');
  L.push((s.contact ? s.contact : 'ご担当者') + ' 様');
  L.push('');
  L.push('いつもお世話になっております。');
  L.push('株式会社快活フロンティアの〇〇です。');
  L.push('');
  L.push('FiT24 ' + (s.shop_name || '') + ' のマシンシート交換をお願いしたくご連絡いたしました。');
  L.push('対象のマシンは以下の通りです。詳細は添付のシート発注依頼書・写真をご確認ください。');
  L.push('');
  L.push('【対象マシン】');
  L.push('・' + (s.equipment_name || '') + '（' + (s.order_id || '') + '）');
  L.push('');
  L.push('つきましては、お見積書と納期のご連絡をいただけますでしょうか。');
  L.push('');
  L.push('お手数をおかけしますが、ご確認のほどよろしくお願いいたします。');
  return withSignature(L.join('\n'));
}

// 代替ゴルフ（複数店舗をまとめて1通・宛先=ランシステム・依頼書PDFはDLして添付）
function buildClubBody(c) {
  var L = [];
  L.push(c.supplier || '株式会社ランシステム');
  L.push((c.contact ? c.contact : 'ご担当者') + ' 様');
  L.push('');
  L.push('いつも大変お世話になっております。');
  L.push('快活フロンティアの' + (draftMailsState.requester || '〇〇') + 'です。');
  L.push('');
  L.push('下記対象店舗の代替クラブ発送依頼書を添付いたします。');
  L.push('');
  L.push('【対象店舗】');
  (c.shops || []).forEach(function(name) {
    L.push('・' + name);
  });
  L.push('');
  L.push('ご確認、ご手配の程よろしくお願いいたします。');
  return withSignature(L.join('\n'));
}

function renderDraftMails() {
  var body = document.getElementById('draftMailsBody');
  if (!body) return;

  var entries = draftMailsState.entries || [];

  if (entries.length === 0) {
    body.innerHTML = '<div class="draft-mails-empty">対象となる「依頼中」の発注（備品・チェア備品・代替クラブ・修理・チェア修理・部品・シート交換）がありません。<br>発注一覧のフィルタ条件をご確認ください。</div>';
    return;
  }

  // Tabs
  var tabsHtml = '<div class="draft-mails-tabs">';
  entries.forEach(function(e, i) {
    var active = (i === draftMailsState.activeIndex) ? ' active' : '';
    // 件数バッジは複数発注をまとめる種別のみ（1発注1通の種別はタブ名の先頭で種別が分かるため付けない）
    var badge = (e.kind === 'equipment' || e.kind === 'chair-equipment' || e.kind === 'club')
              ? '<span class="badge-count">' + e.order_ids.length + '</span>' : '';
    tabsHtml += '<button type="button" class="draft-mails-tab' + active + '" title="' + escapeHtml(e.title || e.label) + '" onclick="switchDraftTab(' + i + ')">' +
      '<span class="draft-mails-tab-label">' + escapeHtml(e.label) + '</span>' + badge +
    '</button>';
  });
  tabsHtml += '</div>';

  // Cards
  var cardsHtml = '';
  entries.forEach(function(e, i) {
    var active = (i === draftMailsState.activeIndex) ? ' active' : '';
    var subject = buildMailSubject(e);
    var bodyText = buildMailBody(e);
    cardsHtml += '<div class="draft-mail-card' + active + '" id="draftMailCard-' + i + '">';

    // 修理まとめトグル（同一店舗に複数件ある修理のみ・モック04）
    if ((e.kind === 'repair-merged' || e.kind === 'repair') && e.mergeable) {
      var mtShop = e.data.shop_code || '';
      var mtOn = e.kind === 'repair-merged';
      cardsHtml += '<label class="merge-toggle">' +
        '<input type="checkbox"' + (mtOn ? ' checked' : '') + ' onchange="toggleRepairMerge(\'' + escapeHtml(mtShop) + '\', this.checked)">' +
        '<div>同一店舗の修理依頼を1通にまとめる（' + escapeHtml(e.data.shop_name || '') + '）' +
        (mtOn ? '<div class="merge-list">' + e.order_ids.map(function(id) { return '<span class="merge-chip">' + escapeHtml(id) + '</span>'; }).join('') + '</div>' : '') +
        '</div></label>';
    }

    cardsHtml +=   '<div class="draft-mail-summary">';
    if (e.kind === 'equipment' || e.kind === 'chair-equipment') {
      var sup = e.data;
      cardsHtml += '<div><span class="draft-mail-summary-label">仕入先:</span><span class="draft-mail-summary-value">' + escapeHtml(sup.supplier) + (e.kind === 'chair-equipment' ? '（チェア備品）' : '') + '</span></div>';
      cardsHtml += '<div><span class="draft-mail-summary-label">対象発注数:</span><span class="draft-mail-summary-value">' + sup.order_ids.length + ' 件</span></div>';
      cardsHtml += '<div><span class="draft-mail-summary-label">合計数量:</span><span class="draft-mail-summary-value">' + sup.total_qty + ' 点</span></div>';
      cardsHtml += '<div><span class="draft-mail-summary-label">合計金額:</span><span class="draft-mail-summary-value">' + formatYen(sup.total_amount) + '</span></div>';
      cardsHtml += '<div style="grid-column:1/-1"><span class="draft-mail-summary-label">対象店舗:</span><span class="draft-mail-summary-value">' + escapeHtml((sup.shops || []).join(' / ')) + '</span></div>';
    } else if (e.kind === 'club') {
      var c = e.data;
      cardsHtml += '<div><span class="draft-mail-summary-label">区分:</span><span class="draft-mail-summary-value">代替ゴルフ（' + c.order_ids.length + ' 件）</span></div>';
      cardsHtml += '<div><span class="draft-mail-summary-label">宛先:</span><span class="draft-mail-summary-value">' + escapeHtml(c.supplier || '') + '</span></div>';
      cardsHtml += '<div style="grid-column:1/-1"><span class="draft-mail-summary-label">対象店舗:</span><span class="draft-mail-summary-value">' + escapeHtml((c.shops || []).join(' / ')) + '</span></div>';
    } else if (e.kind === 'repair-merged') {
      var md = e.data;
      cardsHtml += '<div><span class="draft-mail-summary-label">区分:</span><span class="draft-mail-summary-value">修理（' + e.order_ids.length + '件）</span></div>';
      cardsHtml += '<div><span class="draft-mail-summary-label">対象機材:</span><span class="draft-mail-summary-value">' + escapeHtml((md.items || []).map(function(r) { return r.equipment_name || ''; }).join('、')) + '</span></div>';
      cardsHtml += '<div style="grid-column:1/-1"><span class="draft-mail-summary-label">設置場所:</span><span class="draft-mail-summary-value">' + escapeHtml(md.shop_name || '') + '</span></div>';
    } else if (e.kind === 'parts') {
      var pd = e.data;
      cardsHtml += '<div><span class="draft-mail-summary-label">区分:</span><span class="draft-mail-summary-value">部品（1件）</span></div>';
      cardsHtml += '<div><span class="draft-mail-summary-label">部品名:</span><span class="draft-mail-summary-value">' + escapeHtml(pd.parts_name || '') + ' × ' + (pd.quantity || 1) + '</span></div>';
      cardsHtml += '<div><span class="draft-mail-summary-label">対象機材:</span><span class="draft-mail-summary-value">' + escapeHtml(pd.target_equipment || '') + '</span></div>';
      cardsHtml += '<div style="grid-column:1/-1"><span class="draft-mail-summary-label">設置場所:</span><span class="draft-mail-summary-value">' + escapeHtml(pd.shop_name || '') + '</span></div>';
    } else if (e.kind === 'seat') {
      var sd = e.data;
      cardsHtml += '<div><span class="draft-mail-summary-label">区分:</span><span class="draft-mail-summary-value">シート交換（1件）</span></div>';
      cardsHtml += '<div><span class="draft-mail-summary-label">対象マシン:</span><span class="draft-mail-summary-value">' + escapeHtml(sd.equipment_name || '') + '</span></div>';
      cardsHtml += '<div style="grid-column:1/-1"><span class="draft-mail-summary-label">設置場所:</span><span class="draft-mail-summary-value">' + escapeHtml(sd.shop_name || '') + '</span></div>';
    } else {
      var r = e.data;
      var kubun = (r.order_type === 'chair-repair') ? 'チェア修理（1件）' : '修理（1件）';
      cardsHtml += '<div><span class="draft-mail-summary-label">区分:</span><span class="draft-mail-summary-value">' + kubun + '</span></div>';
      cardsHtml += '<div><span class="draft-mail-summary-label">対象商品:</span><span class="draft-mail-summary-value">' + escapeHtml(r.equipment_name || '') + '</span></div>';
      cardsHtml += '<div style="grid-column:1/-1"><span class="draft-mail-summary-label">設置場所:</span><span class="draft-mail-summary-value">' + escapeHtml(r.shop_name || '') + '</span></div>';
    }
    cardsHtml +=   '</div>';

    // 添付ファイル（チェア備品=発注書PDF／代替ゴルフ=依頼書PDF。DLしてメールに手動添付する運用＝モック04）
    if (e.kind === 'chair-equipment' || e.kind === 'club') {
      var attachOrders = e.data.orders || [];
      var docLabel   = e.kind === 'club' ? '代替クラブ発送依頼書' : 'マッサージチェア備品発注書';
      var endpoint   = e.kind === 'club' ? 'api/orders/club-report.php' : 'api/orders/order-sheet.php';
      var groupLabel = e.kind === 'club' ? '代替クラブ発送依頼書（発注ごとに1枚）' : '発注書（店舗ごとに1枚）';
      cardsHtml += '<div class="attach-section">';
      cardsHtml +=   '<div class="attach-header"><div class="attach-title">添付ファイル<span class="attach-count">' + attachOrders.length + '件</span></div>';
      cardsHtml +=   '<span class="attach-note">※ DLしてメールに添付してください</span></div>';
      cardsHtml +=   '<div class="attach-list">';
      cardsHtml +=     '<div class="attach-group">' + escapeHtml(groupLabel) + '</div>';
      // 同一店舗・同日の発注が複数あると同名になるため、2件以上ある組には連番(_1,_2…)を付ける（一式zip側と同じ規則）
      var dupCount = {};
      attachOrders.forEach(function(od) {
        var k = od.shop_code + '_' + od.order_date;
        dupCount[k] = (dupCount[k] || 0) + 1;
      });
      var dupSeq = {};
      attachOrders.forEach(function(od) {
        var ymd = String(od.order_date || '').replace(/-/g, '');
        var k = od.shop_code + '_' + od.order_date;
        var seq = 0;
        if (dupCount[k] >= 2) {
          dupSeq[k] = (dupSeq[k] || 0) + 1;
          seq = dupSeq[k];
        }
        var fname = docLabel + '_' + od.shop_code + '_' + (od.shop_name || '') + '_' + ymd + (seq ? '_' + seq : '') + '.pdf';
        var url = pdfUrlWithName(endpoint, { id: od.order_id, shop_code: od.shop_code, shop_name: od.shop_name, date: od.order_date }, docLabel, seq) + '&dl=1';
        cardsHtml += '<div class="attach-item">' +
          '<span class="attach-icon pdf">PDF</span>' +
          '<span class="attach-name">' + escapeHtml(fname) + '</span>' +
          '<span class="attach-meta">' + escapeHtml(od.order_id) + '</span>' +
          '<a class="attach-dl" href="' + url + '">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>DL</a>' +
          '</div>';
      });
      cardsHtml +=   '</div>';
      // 複数枚あるときは一式zipも用意（まとめて1通に添付する運用のため）
      if (attachOrders.length >= 2) {
        var pzNow = new Date();
        var pzYmd = pzNow.getFullYear() + ('0' + (pzNow.getMonth() + 1)).slice(-2) + ('0' + pzNow.getDate()).slice(-2);
        var pzShops = [];
        attachOrders.forEach(function(od) {
          if (od.shop_name && pzShops.indexOf(od.shop_name) === -1) pzShops.push(od.shop_name);
        });
        var pzShopPart = pzShops.length === 1 ? pzShops[0] : pzShops.length + '店舗';
        var pzFname = '添付一式_' + (e.kind === 'club' ? '代替ゴルフ' : 'チェア備品') + '_' + pzYmd + '_' + pzShopPart + '.zip';
        var pzUrl = 'api/orders/pdf-sheet-zip.php/' + encodeURIComponent(pzFname) + '?ids=' +
          encodeURIComponent(attachOrders.map(function(od) { return od.order_id; }).join(','));
        cardsHtml += '<div class="attach-all">' +
          '<a class="btn-action btn-primary" style="padding:8px 16px;font-size:13px;text-decoration:none;" href="' + pzUrl + '">添付ファイルを一式ダウンロード（zip）</a>' +
          '</div>';
      }
      cardsHtml += '</div>';
    }

    // 添付ファイル（修理・修理まとめ・チェア修理・部品・シート交換: 依頼書Excel＋写真＋一式zip）
    // 依頼書はテンプレ差し込み生成（チェア修理は修理依頼書を宛名なしで流用）。ファイル名は自動付与
    if (e.kind === 'repair' || e.kind === 'repair-merged' || e.kind === 'parts' || e.kind === 'seat') {
      var atdNow = new Date();
      var atdYmd = atdNow.getFullYear() + ('0' + (atdNow.getMonth() + 1)).slice(-2) + ('0' + atdNow.getDate()).slice(-2);
      var atItems = e.kind === 'repair-merged' ? (e.data.items || []) : [e.data];
      var isChairRepair = (e.kind === 'repair' && e.data.order_type === 'chair-repair');
      var atShopName = e.data.shop_name || '';
      var idsParam = encodeURIComponent(e.order_ids.join(','));
      var dlIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';

      var itemsHtml = '';
      var attachCount = 0;

      // 依頼書Excel（修理=修理依頼書 / チェア修理=マッサージチェア修理依頼書（宛名なし） / シート交換=シート発注依頼書）
      // 1発注=1ファイル。修理まとめは発注ごとに分割（複数シート方式は別シートの見逃しが起きやすいため）
      var sheetLabel = e.kind === 'seat' ? 'シート発注依頼書'
                     : e.kind === 'parts' ? '部品発注依頼書'
                     : isChairRepair ? 'マッサージチェア修理依頼書'
                     : '修理依頼書';
      itemsHtml += '<div class="attach-group">依頼書' + (e.kind === 'repair-merged' ? '（発注ごとに1枚）' : '') + '</div>';
      if (e.kind === 'repair-merged') {
        atItems.forEach(function(it) {
          var mFname = sheetLabel + '_' + atdYmd + '_' + atShopName + '_' + it.order_id + '.xlsx';
          var mUrl = 'api/orders/request-sheet.php/' + encodeURIComponent(mFname) + '?ids=' + encodeURIComponent(it.order_id) + '&with_id=1';
          itemsHtml += '<div class="attach-item">' +
            '<span class="attach-icon xlsx">XLS</span>' +
            '<span class="attach-name">' + escapeHtml(mFname) + '</span>' +
            '<span class="attach-meta">' + escapeHtml(it.order_id) + '</span>' +
            '<a class="attach-dl" href="' + mUrl + '">' + dlIcon + 'DL</a>' +
            '</div>';
          attachCount++;
        });
      } else {
        var sheetFname = sheetLabel + '_' + atdYmd + '_' + atShopName + '.xlsx';
        var sheetUrl = 'api/orders/request-sheet.php/' + encodeURIComponent(sheetFname) + '?ids=' + idsParam;
        itemsHtml += '<div class="attach-item">' +
          '<span class="attach-icon xlsx">XLS</span>' +
          '<span class="attach-name">' + escapeHtml(sheetFname) + '</span>' +
          '<span class="attach-meta">1件分</span>' +
          '<a class="attach-dl" href="' + sheetUrl + '">' + dlIcon + 'DL</a>' +
          '</div>';
        attachCount++;
      }

      // 写真（発注番号・写真種別によるファイル名の自動付与）
      atItems.forEach(function(it) {
        var photos = it.photos || [];
        if (photos.length === 0) return;
        itemsHtml += '<div class="attach-group">写真：' + escapeHtml(it.order_id) + '（' + escapeHtml(it.shop_name || '') + '）</div>';
        photos.forEach(function(p) {
          itemsHtml += '<div class="attach-item">' +
            '<span class="attach-icon img">IMG</span>' +
            '<span class="attach-name">' + escapeHtml(p.dl_name || '') + '</span>' +
            '<span class="attach-meta">' + (p.kind === 'serial' ? 'シリアル' : '故障箇所') + '</span>' +
            '<a class="attach-dl" href="api/photo.php?id=' + p.id + '&dl=1">' + dlIcon + 'DL</a>' +
            '</div>';
          attachCount++;
        });
      });

      if (attachCount > 0) {
        var zipTypeLabel = e.kind === 'seat' ? 'シート交換'
                         : e.kind === 'parts' ? '部品'
                         : isChairRepair ? 'チェア修理'
                         : '修理';
        var zipFname = '添付一式_' + zipTypeLabel + '_' + atdYmd + '_' + atShopName + '.zip';
        var zipUrl = 'api/orders/draft-mail-zip.php/' + encodeURIComponent(zipFname) + '?ids=' + idsParam;
        cardsHtml += '<div class="attach-section">';
        cardsHtml +=   '<div class="attach-header"><div class="attach-title">添付ファイル<span class="attach-count">' + attachCount + '件</span></div>';
        cardsHtml +=   '<span class="attach-note">※ DLしてメールに添付してください</span></div>';
        cardsHtml +=   '<div class="attach-list">' + itemsHtml + '</div>';
        cardsHtml +=   '<div class="attach-all">' +
          '<a class="btn-action btn-primary" style="padding:8px 16px;font-size:13px;text-decoration:none;" href="' + zipUrl + '">添付ファイルを一式ダウンロード（zip）</a>' +
          '</div>';
        cardsHtml += '</div>';
      }
    }

    var toPlaceholder = (e.kind === 'repair' || e.kind === 'repair-merged' || e.kind === 'parts') ? '例: maker@example.co.jp（メーカー）' : '例: contact@supplier.co.jp';
    cardsHtml +=   '<div class="draft-mail-field">';
    cardsHtml +=     '<label>To（送信先メールアドレス）</label>';
    cardsHtml +=     '<input type="text" class="draft-mail-input" id="draftMailTo-' + i + '" value="' + escapeHtml(e.to || '') + '" placeholder="' + toPlaceholder + '">';
    cardsHtml +=   '</div>';

    cardsHtml +=   '<div class="draft-mail-field">';
    cardsHtml +=     '<label>CC（商品部）</label>';
    cardsHtml +=     '<input type="text" class="draft-mail-input" id="draftMailCc-' + i + '" value="' + escapeHtml(draftMailsState.ccEmail || '') + '" placeholder="例: shohinbu@example.com">';
    cardsHtml +=   '</div>';

    cardsHtml +=   '<div class="draft-mail-field">';
    cardsHtml +=     '<label>件名</label>';
    cardsHtml +=     '<input type="text" class="draft-mail-input" id="draftMailSubject-' + i + '" value="' + escapeHtml(subject) + '">';
    cardsHtml +=   '</div>';

    cardsHtml +=   '<div class="draft-mail-field">';
    cardsHtml +=     '<label>本文（編集可）</label>';
    cardsHtml +=     '<textarea class="draft-mail-textarea" id="draftMailBody-' + i + '">' + escapeHtml(bodyText) + '</textarea>';
    cardsHtml +=   '</div>';

    cardsHtml +=   '<div class="draft-mail-actions">';
    cardsHtml +=     '<button type="button" class="btn-action btn-secondary" onclick="copyDraftSubject(' + i + ')">';
    cardsHtml +=       '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
    cardsHtml +=       '件名コピー</button>';
    cardsHtml +=     '<button type="button" class="btn-action btn-secondary" onclick="copyDraftBody(' + i + ')">';
    cardsHtml +=       '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
    cardsHtml +=       '本文コピー</button>';
    cardsHtml +=     '<span class="copy-feedback" id="copyFeedback-' + i + '">コピーしました</span>';
    cardsHtml +=     '<div class="spacer"></div>';
    cardsHtml +=     '<button type="button" class="btn-action btn-primary" onclick="markSupplierOrdered(' + i + ')">';
    // 備品・チェア備品: 1発注に複数仕入先の商品が混在しうるが、ステータスは発注単位のため
    // 「仕入先分のみ」の発注済化はできない。実態どおり「対象の発注（N件）」と表記する
    cardsHtml +=       (e.kind === 'repair' ? 'この修理を発注済にする'
                         : e.kind === 'repair-merged' ? 'この修理（' + e.order_ids.length + '件）を発注済にする'
                         : e.kind === 'parts' ? 'この部品発注を発注済にする'
                         : e.kind === 'seat' ? 'このシート交換を見積依頼済にする'
                         : e.kind === 'club' ? 'この依頼分を発注済にする'
                         : '対象の発注（' + e.order_ids.length + '件）を発注済にする') + '</button>';
    cardsHtml +=   '</div>';
    cardsHtml += '</div>';
  });

  body.innerHTML = tabsHtml + cardsHtml;
}

function switchDraftTab(i) {
  draftMailsState.activeIndex = i;
  // クラス切り替えのみ（再描画すると編集中のテキストが消えるため）
  document.querySelectorAll('.draft-mails-tab').forEach(function(el, idx) {
    if (idx === i) el.classList.add('active'); else el.classList.remove('active');
  });
  document.querySelectorAll('.draft-mail-card').forEach(function(el, idx) {
    if (idx === i) el.classList.add('active'); else el.classList.remove('active');
  });
}

// 件名/本文をクリップボードにコピー（共通処理）
function copyDraftText(i, elId) {
  var el = document.getElementById(elId);
  if (!el) return;
  var text = el.value || '';
  var fb = document.getElementById('copyFeedback-' + i);

  function showFeedback() {
    if (!fb) return;
    fb.classList.add('show');
    setTimeout(function() { fb.classList.remove('show'); }, 1500);
  }

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(showFeedback).catch(function() {
      legacyCopy(text);   // フォールバック
      showFeedback();
    });
  } else {
    legacyCopy(text);
    showFeedback();
  }
}

function copyDraftSubject(i) { copyDraftText(i, 'draftMailSubject-' + i); }
function copyDraftBody(i)    { copyDraftText(i, 'draftMailBody-' + i); }

function legacyCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (e) {}
  document.body.removeChild(ta);
}

function markSupplierOrdered(i) {
  var entry = (draftMailsState.entries || [])[i];
  if (!entry) return;

  var name = entry.kind === 'repair' ? (entry.data.equipment_name || 'この修理') : entry.label;
  // シート交換は「発注＝業者への見積依頼」のため見積依頼済と呼ぶ
  var doneLabel = entry.kind === 'seat' ? '見積依頼済' : '発注済';
  var msg = '【' + name + '】に紐付く ' + entry.order_ids.length + ' 件の発注を「' + doneLabel + '」に変更します。\n' +
            'よろしいですか？';
  // 備品は1発注に複数仕入先の商品が混在しうる（ステータスは発注単位）。
  // 他の仕入先カードと発注を共有している場合は、そちらも対象から外れる旨を注意する
  var hasOverlap = (draftMailsState.entries || []).some(function(e2, j) {
    if (j === i) return false;
    return (e2.order_ids || []).some(function(oid) { return entry.order_ids.indexOf(oid) !== -1; });
  });
  if (hasOverlap) {
    msg += '\n\n※ 対象の発注には他の仕入先の商品も含まれています。\n' +
           '発注済にすると他の仕入先カードの対象からも外れるため、\n' +
           '各仕入先のメールを先に作成してから実行してください。';
  }
  if (!confirm(msg)) return;

  if (typeof window.showLoading === 'function') window.showLoading(doneLabel + 'に更新中…');

  apiPost('api/orders/bulk-status.php', {
    order_ids: entry.order_ids,
    action: 'order',
    memo: 'メール下書きから発注: ' + name
  })
    .then(function(res) {
      if (!res || !res.success) {
        alert('一括ステータス変更に失敗しました');
        return;
      }
      var processed = (res.processed || []).length;
      var skipped   = (res.skipped || []).length;
      alert(doneLabel + 'に更新しました（' + processed + ' 件 / スキップ: ' + skipped + ' 件）');

      // このタブを閉じてリストから除外
      (draftMailsState.entries || []).splice(i, 1);
      if (draftMailsState.entries.length === 0) {
        // 全件処理済み。「対象がありません」の空メッセージ（未処理ゼロで開いたとき用）を
        // 出すのは紛らわしいため、モーダルごと閉じる
        closeDraftMails();
      } else {
        if (draftMailsState.activeIndex >= draftMailsState.entries.length) {
          draftMailsState.activeIndex = Math.max(0, draftMailsState.entries.length - 1);
        }
        renderDraftMails();
      }

      // 発注一覧側も再読込
      fetchOrders(function() { renderOrders(); });
    })
    .catch(function(e) {
      console.error(e);
      alert('通信エラーが発生しました');
    })
    .finally(function() {
      if (typeof window.hideLoading === 'function') window.hideLoading();
    });
}
