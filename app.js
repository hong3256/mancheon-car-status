/* =========================================================================
   만천초등학교 직원 차량 현황 — 웹앱 로직
   -------------------------------------------------------------------------
   · 교직원 명단은 이 저장소에 없다. 학교 구글 시트에만 있고,
     Apps Script 웹앱(비밀번호 확인)을 통해서만 읽고 쓴다.
   · Apps Script 주소와 비밀번호는 이 기기 브라우저(localStorage)에만 저장한다.
   ========================================================================= */
(function () {
  'use strict';

  /* 기본 Apps Script 주소 — 평소에는 이 주소로 바로 연결하므로 사용자는 비밀번호만 넣으면 된다.
     (Apps Script 서버가 비밀번호 없이는 어떤 명단도 돌려주지 않으므로 주소가 공개되어도 개인정보는 안전하다.) */
  var DEFAULT_URL = 'https://script.google.com/macros/s/AKfycby_QhPX6_a3bOYV5wquMSFPn3LS6g_mDbkvHj8oFWNwKaV51UXkhgcseBg3LtsV7Cy43g/exec';

  var CFG_KEY = 'mancheon_car_cfg_v2';     /* 연결 주소 + 비밀번호 */
  var CFG_KEY_V1 = 'mancheon_car_cfg_v1';  /* 예전 판 — 비밀번호만 이어받는다 */
  var UI_KEY  = 'mancheon_car_ui_v1';      /* 화면 설정(입력 폼 펼침) */
  var TIMEOUT = 20000;

  /* ------------------------------------------------ 상태 ------------------------------------------------ */
  var state = {
    cfg: null,
    rows: [],
    role: '',          /* '' 모름 / 'viewer' 조회용(삭제 불가) / 'admin' 관리자 */
    loading: false,
    loaded: false,
    loadedAt: '',
    error: '',
    q: '',
    addOpen: false,
    highlight: '',
    edit: null,        /* 수정 중인 사람 { row, token } */
    editRow: null,     /* 관리자 비밀번호를 확인 중인 사람 */
    printing: false,
    busy: false
  };

  /* ------------------------------------------------ 작은 도구들 ------------------------------------------------ */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function str(v) { return v == null ? '' : String(v).trim(); }
  function digits(v) { return String(v == null ? '' : v).replace(/[^0-9]/g, ''); }
  function extNum(v) {
    var d = digits(v);
    if (!d) return null;
    var n = parseInt(d, 10);
    return isNaN(n) ? null : n;
  }
  function isMobile() { return window.matchMedia && window.matchMedia('(max-width: 700px)').matches; }

  /* ------------------------------------------------ 저장(localStorage) ------------------------------------------------ */
  function loadCfg() {
    var o = null;
    try { o = JSON.parse(localStorage.getItem(CFG_KEY) || 'null'); } catch (e) { }
    if (!o || typeof o !== 'object') {
      /* 예전 판(v1)에 저장해 둔 주소·비밀번호는 그대로 이어받는다(다시 넣을 필요 없음). */
      try {
        var old = JSON.parse(localStorage.getItem(CFG_KEY_V1) || 'null');
        if (old && typeof old === 'object') o = old;
      } catch (e) { }
    }
    o = (o && typeof o === 'object') ? o : {};
    return { url: str(o.url) || DEFAULT_URL, token: str(o.token) };
  }
  function saveCfg() {
    try { localStorage.setItem(CFG_KEY, JSON.stringify(state.cfg)); } catch (e) { }
  }
  /* 주소 칸이 비어 있으면 기본 주소를 쓴다. */
  function normUrl(v) { return str(v) || DEFAULT_URL; }
  function isDefaultUrl(v) { return str(v).replace(/\/+$/, '') === DEFAULT_URL.replace(/\/+$/, ''); }
  function loadUi() {
    try {
      var o = JSON.parse(localStorage.getItem(UI_KEY) || 'null');
      if (o && typeof o === 'object') state.addOpen = !!o.addOpen;
    } catch (e) { }
  }
  function saveUi() {
    try { localStorage.setItem(UI_KEY, JSON.stringify({ addOpen: !!state.addOpen })); } catch (e) { }
  }
  function isConnected() { return !!(state.cfg && normUrl(state.cfg.url) && state.cfg.token); }

  /* ------------------------------------------------ 정렬: 사무실 내선번호 오름차순 ------------------------------------------------ */
  /* 숫자 내선번호가 앞(오름차순), 내선번호가 없는 사람은 뒤. 같으면 연번 순. */
  function compareRows(a, b) {
    var ea = extNum(a.ext), eb = extNum(b.ext);
    if (ea === null && eb !== null) return 1;
    if (ea !== null && eb === null) return -1;
    if (ea !== null && eb !== null && ea !== eb) return ea - eb;
    var na = parseInt(a.no, 10), nb = parseInt(b.no, 10);
    if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
    var c = str(a.name).localeCompare(str(b.name), 'ko');
    if (c) return c;
    return str(a.plate).localeCompare(str(b.plate), 'ko');
  }
  function sortRows(list) { return list.slice().sort(compareRows); }

  /* ------------------------------------------------ 찾기 ------------------------------------------------ */
  /* 숫자만 넣으면 차량번호로(뒤 4자리 우선), 글자가 섞이면 이름·직급·차종·차량번호로 찾는다. */
  function matchRow(row, q) {
    var t = str(q);
    if (!t) return null;
    var compact = t.replace(/[\s\-]/g, '');
    if (/^[0-9]+$/.test(compact)) {
      var pd = digits(row.plate);
      if (!pd) return null;
      if (pd.slice(-compact.length) === compact) return 0; /* 뒤에서 일치 */
      if (pd.indexOf(compact) >= 0) return 1;              /* 가운데 일치 */
      return null;
    }
    var hay = [row.name, row.rank, row.car, row.plate].join(' ');
    return hay.indexOf(t) >= 0 ? 2 : null;
  }
  function searchRows(rows, q) {
    var t = str(q);
    if (!t) return [];
    var out = [];
    rows.forEach(function (r, i) {
      var m = matchRow(r, t);
      if (m === null) return;
      out.push({ row: r, rank: m, i: i });
    });
    out.sort(function (a, b) { return a.rank - b.rank || a.i - b.i; });
    return out.map(function (x) { return x.row; });
  }
  function visibleRows() {
    if (state.printing) return state.rows;
    if (!state.q) return state.rows;
    return searchRows(state.rows, state.q);
  }
  /* 차량번호에서 입력한 숫자 부분만 표시(<mark>) */
  function markDigits(text, q) {
    var s = str(text);
    var compact = str(q).replace(/[\s\-]/g, '');
    if (!s || !/^[0-9]+$/.test(compact)) return esc(s);
    var idx = [];
    for (var i = 0; i < s.length; i++) if (/[0-9]/.test(s.charAt(i))) idx.push(i);
    var dstr = idx.map(function (i) { return s.charAt(i); }).join('');
    var pos = dstr.lastIndexOf(compact);
    if (pos < 0) return esc(s);
    var a = idx[pos], b = idx[pos + compact.length - 1];
    return esc(s.slice(0, a)) + '<mark>' + esc(s.slice(a, b + 1)) + '</mark>' + esc(s.slice(b + 1));
  }

  /* ------------------------------------------------ 표시 형식 ------------------------------------------------ */
  function fmtPhone(v) {
    var d = digits(v);
    if (!d) return str(v);
    if (d.length === 11) return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7);
    if (d.length === 10) return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
    if (d.length === 8) return d.slice(0, 4) + '-' + d.slice(4);
    return str(v) || d;
  }
  function telHref(v) { var d = digits(v); return d ? 'tel:' + d : ''; }
  /* 핸드폰번호 가림 — 앞 3자리만 남기고 나머지는 * (예: 010-****-****) */
  function maskPhone(v) {
    var d = digits(v);
    if (!d) return str(v) ? '가림' : '';
    var f = fmtPhone(v);
    var keep = d.length >= 9 ? 3 : Math.max(2, d.length - 4);
    var seen = 0;
    return String(f).replace(/[0-9]/g, function (c) {
      seen++;
      return seen <= keep ? c : '*';
    });
  }
  /* 차량번호 조회인가 — 숫자만 4자리 이상(예: 8119)일 때만. 이름·직급으로 찾을 때는 아니다. */
  function isPlateQuery(q) {
    return /^[0-9]{4,}$/.test(str(q).replace(/[\s\-]/g, ''));
  }
  /* 삭제 버튼을 보여 줄 사람인가 — 조회용 비밀번호로 들어왔으면 숨긴다(서버에서도 막는다). */
  function canDelete() { return state.role !== 'viewer'; }
  function rowKey(r) { return [r.no, r.name, r.plate, r.ext].join('|'); }

  /* ------------------------------------------------ 시트(Apps Script) 통신 ------------------------------------------------ */
  function apiBase() {
    var u = normUrl(state.cfg && state.cfg.url);
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }
  function requestText(url, opts) {
    return new Promise(function (resolve, reject) {
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = null;
      if (ctrl) {
        opts.signal = ctrl.signal;
        timer = setTimeout(function () { try { ctrl.abort(); } catch (e) { } }, TIMEOUT);
      }
      opts.redirect = 'follow';
      opts.cache = 'no-store';
      fetch(url, opts).then(function (res) {
        return res.text().then(function (txt) {
          if (timer) clearTimeout(timer);
          if (!res.ok) { reject(new Error('시트 서버가 ' + res.status + ' 오류를 돌려줬습니다.')); return; }
          resolve(txt);
        });
      })['catch'](function (e) {
        if (timer) clearTimeout(timer);
        if (e && e.name === 'AbortError') reject(new Error('응답이 없습니다(20초). 인터넷 연결을 확인해 주세요.'));
        else reject(new Error('시트에 연결하지 못했습니다. 인터넷과 연결 주소를 확인해 주세요.'));
      });
    });
  }
  function parseJson(txt) {
    var j;
    try { j = JSON.parse(String(txt || '').trim()); }
    catch (e) {
      throw new Error('시트 응답을 읽지 못했습니다. 잠시 뒤 다시 시도하거나 ⚙ 연결 설정에서 비밀번호를 확인해 주세요.');
    }
    if (!j || j.ok !== true) throw new Error((j && j.error) || '시트가 요청을 거부했습니다.');
    return j;
  }
  function apiGet(action, token) {
    var base = apiBase();
    if (!base) return Promise.reject(new Error('먼저 ⚙ 연결 설정에서 비밀번호를 넣어 주세요.'));
    var t = str(token || (state.cfg && state.cfg.token));
    if (!t) return Promise.reject(new Error('비밀번호가 없습니다. ⚙ 연결 설정에서 넣어 주세요.'));
    var url = base + (base.indexOf('?') >= 0 ? '&' : '?') +
      'action=' + encodeURIComponent(action || 'list') +
      '&token=' + encodeURIComponent(t) + '&_=' + Date.now();
    return requestText(url, { method: 'GET' }).then(parseJson);
  }
  function apiPost(payload) {
    var base = apiBase();
    if (!base) return Promise.reject(new Error('먼저 ⚙ 연결 설정에서 비밀번호를 넣어 주세요.'));
    return requestText(base, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    }).then(parseJson);
  }

  /* ------------------------------------------------ 자료 다루기 ------------------------------------------------ */
  function normalizeRows(list) {
    if (!Array.isArray(list)) return [];
    return list.map(function (r, i) {
      r = r || {};
      return {
        no: r.no != null ? r.no : (i + 1),
        name: str(r.name),
        rank: str(r.rank),
        car: str(r.car),
        plate: str(r.plate),
        phone: str(r.phone),
        ext: cleanExt(r.ext)
      };
    }).filter(function (r) { return r.name || r.plate; });
  }
  /* 내선번호 표시 정리: "3,120" → "3120" (숫자로만 된 값일 때만) */
  function cleanExt(v) {
    var s = str(v);
    if (s && /^[0-9][0-9,\s]*$/.test(s)) return s.replace(/[,\s]/g, '');
    return s;
  }
  function applyRows(list) {
    state.rows = sortRows(normalizeRows(list));
    state.loaded = true;
    state.loadedAt = new Date().toISOString();
    state.error = '';
  }
  function load() {
    if (!isConnected()) { state.loaded = false; renderAll(); return Promise.resolve(); }
    state.loading = true;
    state.error = '';
    renderStatus(); renderList();
    return apiGet('list').then(function (j) {
      state.role = str(j.role);
      applyRows(j.rows);
      state.loading = false;
      renderAll();
    })['catch'](function (e) {
      state.loading = false;
      state.error = (e && e.message) || String(e);
      renderAll();
    });
  }

  /* ------------------------------------------------ 화면 뼈대 ------------------------------------------------ */
  var ICON_CAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11l1.6-4.1A3 3 0 0 1 9.4 5h5.2a3 3 0 0 1 2.8 1.9L19 11h.5a2 2 0 0 1 2 2v3a1 1 0 0 1-1 1H20v.5a1.5 1.5 0 0 1-3 0V17H7v.5a1.5 1.5 0 0 1-3 0V17H2.5a1 1 0 0 1-1-1v-3a2 2 0 0 1 2-2H5zm2.2-.4h9.6L15.6 7H8.4l-1.2 3.6z"/></svg>';

  function shellHTML() {
    return '' +
      '<div class="top">' +
      '  <div class="brand">' +
      '    <div class="logo">' + ICON_CAR + '</div>' +
      '    <div class="titles">' +
      '      <h1>만천초등학교 직원 차량 현황</h1>' +
      '      <div class="sub" id="connState">시트 연결 전</div>' +
      '    </div>' +
      '  </div>' +
      '  <div class="tools">' +
      '    <button type="button" class="btn" data-act="reload" title="구글 시트에서 다시 불러오기">🔄 새로고침</button>' +
      '    <button type="button" class="btn" data-act="print" title="A4 세로로 인쇄">🖨 인쇄</button>' +
      '    <button type="button" class="btn" data-act="settings" title="Apps Script 주소·비밀번호">⚙ 연결 설정</button>' +
      '  </div>' +
      '</div>' +
      '<main>' +
      '  <section class="card setup" id="setupCard" hidden></section>' +

      '  <section class="card find" id="findCard">' +
      '    <div class="find-h">' +
      '      <label for="q">차량번호 뒤 4자리</label>' +
      '      <span class="hint">숫자 4자리를 넣으면 담당자와 핸드폰번호가 나옵니다</span>' +
      '      <span class="spacer"></span>' +
      '      <button type="button" class="btn sm ghost" data-act="q-clear" id="qClear" hidden>지우기</button>' +
      '    </div>' +
      '    <div class="find-in">' +
      '      <input id="q" type="search" inputmode="numeric" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="20" placeholder="예) 8119">' +
      '      <span class="find-badge">4자리</span>' +
      '    </div>' +
      '    <div id="qOut" class="q-out"></div>' +
      '  </section>' +

      '  <section class="card add" id="addCard">' +
      '    <button type="button" class="add-h" data-act="add-toggle" id="addToggle" aria-expanded="false" aria-controls="addBody">' +
      '      <span class="add-t">➕ 신규 차량 입력</span>' +
      '      <span class="add-s">추가하면 사무실 내선번호 순으로 자동 정렬됩니다</span>' +
      '      <span class="chev" aria-hidden="true">▾</span>' +
      '    </button>' +
      '    <div class="add-b" id="addBody" hidden>' +
      '      <form id="addForm" autocomplete="off" novalidate>' +
      '        <div class="grid">' +
      '          <label>이름 <em>*</em><input name="name" maxlength="20" placeholder="예) 홍길동"></label>' +
      '          <label>직급<input name="rank" maxlength="20" placeholder="예) 교무부장"></label>' +
      '          <label>차종<input name="car" maxlength="30" placeholder="예) 그랜저"></label>' +
      '          <label>차량번호<input name="plate" maxlength="20" placeholder="예) 123가4567"></label>' +
      '          <label>핸드폰번호<input name="phone" inputmode="tel" maxlength="20" placeholder="010-0000-0000"></label>' +
      '          <label>사무실 내선번호<input name="ext" inputmode="numeric" maxlength="10" placeholder="예) 3102"></label>' +
      '        </div>' +
      '        <div class="add-ft">' +
      '          <span class="st" id="addSt"></span>' +
      '          <span class="spacer"></span>' +
      '          <button type="reset" class="btn ghost" id="addReset">지우기</button>' +
      '          <button type="submit" class="btn primary" id="addBtn">추가</button>' +
      '        </div>' +
      '      </form>' +
      '    </div>' +
      '  </section>' +

      '  <section class="card list" id="listCard">' +
      '    <div class="list-h">' +
      '      <h2>전체 목록</h2>' +
      '      <span class="sub" id="listSub">사무실 내선번호 순</span>' +
      '    </div>' +
      '    <div class="print-only print-head" id="printHead"></div>' +
      '    <div id="listBody" class="list-b"></div>' +
      '  </section>' +
      '</main>' +
      '<div class="mask" id="mask" hidden><div class="modal" id="modal" role="dialog" aria-modal="true"></div></div>' +
      '<div id="toast" role="status" aria-live="polite"></div>';
  }

  /* ------------------------------------------------ 연결 설정 ------------------------------------------------ */
  function setupHTML() {
    return '' +
      '<div class="setup-body">' +
      '  <h2>🔑 비밀번호만 넣어 주세요</h2>' +
      '  <p class="lead">교직원 명단은 <b>학교 구글 시트</b>에만 있습니다. 아래에 <b>비밀번호</b>를 넣고 <b>불러오기</b>를 누르면 명단이 나옵니다. ' +
      '      비밀번호는 <b>이 기기의 브라우저에만</b> 저장되고, 인터넷에 공개되지 않습니다. ' +
      '      목록 조회와 신규 추가는 <b>조회용 비밀번호</b>로도 할 수 있고, <b>사람을 눌러 고치는 수정</b>과 삭제는 <b>관리자 비밀번호</b>가 있어야 됩니다.</p>' +
      '  <div class="setup-grid">' +
      '    <label>비밀번호' +
      '      <input id="cfgPw" type="password" inputmode="numeric" autocomplete="off" placeholder="조회용·관리자 비밀번호" value="' + esc(state.cfg.token) + '">' +
      '    </label>' +
      '  </div>' +
      '  <div class="st' + (state.error ? ' err' : '') + '" id="setupSt">' + esc(state.error) + '</div>' +
      '  <div class="setup-ft">' +
      '    <button type="button" class="btn primary" data-act="cfg-save">불러오기</button>' +
      '  </div>' +
      '  <details class="adv" id="cfgAdv">' +
      '    <summary>고급 설정 — 주소 바꾸기</summary>' +
      '    <label for="cfgUrl">Apps Script 웹앱 주소 (/exec)</label>' +
      '    <input id="cfgUrl" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="비워 두면 기본 주소를 씁니다" value="' + esc(isDefaultUrl(state.cfg.url) ? '' : state.cfg.url) + '">' +
      '    <p class="adv-note">평소에는 비워 두세요. 시트를 다른 곳으로 옮겨 웹앱을 다시 배포했을 때만 새 주소를 넣습니다.</p>' +
      '    <button type="button" class="btn sm ghost" data-act="cfg-help">처음 배포하는 방법 보기</button>' +
      '  </details>' +
      '</div>';
  }
  function renderSetup() {
    var card = $('#setupCard');
    if (!card) return;
    /* 비밀번호가 없거나, 비밀번호가 틀려 불러오지 못했으면 다시 물어본다. */
    var show = !isConnected() || (!!state.error && !state.loaded);
    card.hidden = !show;
    if (!show) { if (card.innerHTML) card.innerHTML = ''; return; }
    card.innerHTML = setupHTML();
  }

  /* ------------------------------------------------ 상태 표시 ------------------------------------------------ */
  /* 신규 입력 폼은 저장된 화면 설정을 따른다(처음에는 접힘). */
  function renderStatus() {
    var el = $('#connState');
    if (!el) return;
    var t = '시트 연결 전 — 비밀번호를 넣어 주세요';
    var cls = '';
    if (state.error) { t = '불러오기 실패 — 아래 안내를 확인해 주세요'; cls = 'err'; }
    else if (state.loading) { t = '구글 시트에서 불러오는 중…'; cls = 'busy'; }
    else if (isConnected() && state.loaded) {
      t = '구글 시트 연결됨' + (state.role === 'viewer' ? ' (조회용)' : '') + ' · ' + state.rows.length + '명 · ' + timeLabel(state.loadedAt) + ' 기준';
      cls = 'ok';
    } else if (isConnected()) { t = '연결 정보 있음 — 새로고침을 눌러 주세요'; }
    el.textContent = t;
    el.className = 'sub ' + cls;
  }
  function timeLabel(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* ------------------------------------------------ 찾기 결과 ------------------------------------------------ */
  function renderSearch() {
    var out = $('#qOut');
    if (!out) return;
    var q = state.q;
    var clearBtn = $('#qClear');
    if (clearBtn) clearBtn.hidden = !q;

    if (!q) { out.innerHTML = ''; out.className = 'q-out'; return; }
    if (!isConnected()) {
      out.className = 'q-out';
      out.innerHTML = '<p class="q-note">먼저 비밀번호를 넣어 명단을 불러와 주세요.</p>';
      return;
    }
    if (!state.rows.length) {
      out.className = 'q-out';
      out.innerHTML = '<p class="q-note">' + (state.loading ? '명단을 불러오는 중입니다…' : '명단이 없습니다. 새로고침을 눌러 주세요.') + '</p>';
      return;
    }
    var hits = searchRows(state.rows, q);
    if (!hits.length) {
      out.className = 'q-out empty';
      out.innerHTML = '<div class="q-empty"><b>일치하는 차량이 없습니다.</b>' +
        '<span>' + esc(q) + ' 로 찾지 못했습니다. 차량번호 뒤 4자리를 다시 확인해 주세요.</span></div>';
      return;
    }
    out.className = 'q-out';
    var head = hits.length > 1
      ? '<div class="q-count">' + hits.length + '명 찾았습니다 — 이름을 눌러 확인하세요</div>'
      : '<div class="q-count">1명 찾았습니다</div>';
    out.innerHTML = head + hits.map(hitHTML).join('');
  }
  function hitHTML(r) {
    var q = state.q;
    var ph = str(r.phone);
    var byPlate = isPlateQuery(q);   /* 차량번호 4자리로 찾았을 때만 핸드폰번호를 보여 준다 */
    var phoneBox;
    if (!ph || !telHref(ph)) {
      phoneBox = '<b class="none">—</b>';
    } else if (byPlate) {
      phoneBox = '<a href="' + esc(telHref(ph)) + '">' + esc(fmtPhone(ph)) + '</a>';
    } else {
      phoneBox = '<b class="masked">' + esc(maskPhone(ph)) + '</b>' +
        '<span class="ph-hint">차량번호 4자리로 조회하면 표시됩니다</span>';
    }
    return '' +
      '<div class="hit ptr" data-act="edit" data-key="' + esc(rowKey(r)) + '" tabindex="0" title="눌러서 수정">' +
      '  <div class="hit-top">' +
      '    <span class="hit-name">' + esc(r.name || '(이름 없음)') + '</span>' +
      '    <span class="hit-rank">' + esc(r.rank || '직급 없음') + '</span>' +
      '    <span class="hit-edit">✏️ 수정</span>' +
      '  </div>' +
      '  <div class="hit-big">' +
      '    <div class="big ext">' +
      '      <span class="lbl">사무실 내선</span>' +
      '      <b>' + esc(r.ext || '—') + '</b>' +
      (r.ext ? '<button type="button" class="btn sm copy" data-act="copy" data-copy="' + esc(digits(r.ext) || r.ext) + '">복사</button>' : '') +
      '    </div>' +
      '    <div class="big ph">' +
      '      <span class="lbl">핸드폰</span>' +
      phoneBox +
      '    </div>' +
      '  </div>' +
      '  <div class="hit-meta">' +
      '    <span>차종 <b>' + esc(r.car || '—') + '</b></span>' +
      '    <span>차량번호 <b class="plate">' + markDigits(r.plate || '—', q) + '</b></span>' +
      '  </div>' +
      '</div>';
  }

  /* ------------------------------------------------ 목록 ------------------------------------------------ */
  function renderList() {
    var body = $('#listBody');
    if (!body) return;
    var sub = $('#listSub');
    if (sub) sub.textContent = (state.q ? '검색 결과' : '사무실 내선번호 순') + ' · 핸드폰번호 가림 · 사람을 누르면 수정';

    if (!isConnected()) {
      body.innerHTML = '<div class="empty"><h3>아직 시트에 연결하지 않았습니다</h3>' +
        '<p>위의 <b>비밀번호</b> 칸에 비밀번호를 넣고 <b>불러오기</b>를 누르면 명단이 여기에 나옵니다.</p></div>';
      return;
    }
    if (state.loading && !state.rows.length) {
      body.innerHTML = '<div class="empty"><h3>불러오는 중…</h3><p>구글 시트에서 명단을 가져오고 있습니다.</p></div>';
      return;
    }
    if (state.error) {
      body.innerHTML = '<div class="empty err"><h3>명단을 불러오지 못했습니다</h3>' +
        '<p>' + esc(state.error) + '</p>' +
        '<div class="act"><button type="button" class="btn primary" data-act="reload">다시 시도</button>' +
        '<button type="button" class="btn" data-act="settings">연결 설정</button></div></div>';
      return;
    }
    var rows = visibleRows();
    if (!rows.length) {
      body.innerHTML = state.q
        ? '<div class="empty"><h3>조건에 맞는 사람이 없습니다</h3><p>다른 차량번호(뒤 4자리)나 이름으로 찾아보세요.</p></div>'
        : '<div class="empty"><h3>명단이 비어 있습니다</h3><p>위의 <b>신규 차량 입력</b>으로 첫 사람을 추가해 보세요.</p></div>';
      return;
    }
    body.innerHTML = tableHTML(rows) + cardsHTML(rows);
    var head = $('#printHead');
    if (head) {
      head.innerHTML = '<div class="ph-org">만천초등학교</div>' +
        '<h2>직원 차량 현황</h2>' +
        '<div class="ph-meta">사무실 내선번호 순 · ' + state.rows.length + '명 · 핸드폰번호 가림 · ' + printDateLabel() + '</div>';
    }
  }
  function printDateLabel() {
    var d = new Date();
    return d.getFullYear() + '. ' + (d.getMonth() + 1) + '. ' + d.getDate() + '. 인쇄';
  }
  function tableHTML(rows) {
    var q = state.q;
    var del = canDelete();
    return '<div class="scroll"><table class="tbl">' +
      '<thead><tr>' +
      '<th class="c-no">연번</th><th class="c-nm">이름</th><th class="c-rk">직급</th><th class="c-car">차종</th>' +
      '<th class="c-plate">차량번호</th><th class="c-ph">핸드폰번호</th><th class="c-ext">사무실 내선</th>' + (del ? '<th class="c-del no-print">관리</th>' : '') +
      '</tr></thead><tbody>' +
      rows.map(function (r, i) {
        var ph = str(r.phone);
        var hl = state.highlight && state.highlight === rowKey(r) ? ' hl' : '';
        return '<tr class="ptr' + (hl ? ' hl' : '') + '" data-act="edit" data-key="' + esc(rowKey(r)) + '" tabindex="0" title="눌러서 수정">' +
          '<td class="c-no">' + (i + 1) + '</td>' +
          '<td class="c-nm"><b>' + esc(r.name) + '</b></td>' +
          '<td class="c-rk">' + esc(r.rank) + '</td>' +
          '<td class="c-car">' + esc(r.car) + '</td>' +
          '<td class="c-plate">' + markDigits(r.plate, q) + '</td>' +
          '<td class="c-ph">' + (ph ? '<span class="masked">' + esc(maskPhone(ph)) + '</span>' : '') + '</td>' +
          '<td class="c-ext"><b>' + esc(r.ext) + '</b></td>' +
          (del ? '<td class="c-del no-print"><button type="button" class="x" data-act="del" data-key="' + esc(rowKey(r)) + '" title="관리자만 삭제할 수 있습니다">🗑</button></td>' : '') +
          '</tr>';
      }).join('') +
      '</tbody></table></div>';
  }
  function cardsHTML(rows) {
    var q = state.q;
    var del = canDelete();
    return '<div class="cards">' + rows.map(function (r, i) {
      var ph = str(r.phone);
      var hl = state.highlight && state.highlight === rowKey(r) ? ' hl' : '';
      return '<div class="mcard ptr' + hl + '" data-act="edit" data-key="' + esc(rowKey(r)) + '" tabindex="0" title="눌러서 수정">' +
        '<div class="m1">' +
        '<span class="m-no">' + (i + 1) + '</span>' +
        '<b class="m-nm">' + esc(r.name) + '</b>' +
        '<span class="m-rk">' + esc(r.rank) + '</span>' +
        '<span class="spacer"></span>' +
        '<span class="m-ext"><span>내선</span><b>' + esc(r.ext || '—') + '</b></span>' +
        '<span class="m-edit" aria-hidden="true">✏️</span>' +
        '</div>' +
        '<div class="m2">' +
        '<span class="m-car">' + esc(r.car || '차종 —') + '</span>' +
        '<span class="m-plate">' + markDigits(r.plate || '차량번호 —', q) + '</span>' +
        '</div>' +
        '<div class="m3">' +
        (ph
          ? '<span class="tel masked">' + esc(maskPhone(ph)) + '</span>'
          : '<span class="tel none">핸드폰번호 없음</span>') +
        '<span class="spacer"></span>' +
        (del ? '<button type="button" class="x" data-act="del" data-key="' + esc(rowKey(r)) + '">🗑</button>' : '') +
        '</div>' +
        '</div>';
    }).join('') + '</div>';
  }
  function renderAdd() {
    var body = $('#addBody'), btn = $('#addToggle');
    if (!body || !btn) return;
    body.hidden = !state.addOpen;
    btn.setAttribute('aria-expanded', state.addOpen ? 'true' : 'false');
    btn.classList.toggle('on', !!state.addOpen);
  }
  function renderAll() {
    renderSetup(); renderStatus(); renderSearch(); renderList(); renderAdd();
  }

  /* ------------------------------------------------ 모달·토스트 ------------------------------------------------ */
  function openModal(html) {
    var mask = $('#mask'), modal = $('#modal');
    if (!mask || !modal) return;
    modal.innerHTML = html;
    mask.hidden = false;
    document.body.classList.add('modal-on');
    var f = modal.querySelector('input, button.primary');
    if (f) setTimeout(function () { try { f.focus(); if (f.select && !f.hasAttribute('data-noselect')) f.select(); } catch (e) { } }, 30);
  }
  function closeModal() {
    var mask = $('#mask');
    if (!mask) return;
    mask.hidden = true;
    $('#modal').innerHTML = '';
    state.pendingDelete = null;
    state.edit = null;
    state.editRow = null;
    document.body.classList.remove('modal-on');
  }
  function setSt(id, msg, ok) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg || '';
    el.className = 'st ' + (ok ? 'ok' : 'err');
  }
  var toastTimer = null;
  function toast(msg, actLabel, actFn) {
    var el = $('#toast');
    if (!el) return;
    el.innerHTML = '<span></span>';
    el.firstChild.textContent = msg;
    if (actLabel) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = actLabel;
      b.onclick = function () { el.classList.remove('on'); if (actFn) actFn(); };
      el.appendChild(b);
    }
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('on'); }, 3600);
  }

  /* ------------------------------------------------ 설정 모달 ------------------------------------------------ */
  function openSettings() {
    openModal('' +
      '<h3>⚙ 연결 설정</h3>' +
      '<div class="bd">' +
      '  <p>명단은 <b>만천초등학교 차량 현황</b> 구글 시트에 있고, Apps Script를 통해 <b>비밀번호</b>로만 열립니다. ' +
      '      비밀번호는 <b>이 기기의 브라우저에만</b> 저장됩니다.</p>' +
      '  <label for="mPw">비밀번호</label>' +
      '  <input id="mPw" type="password" inputmode="numeric" autocomplete="off" placeholder="조회용·관리자 비밀번호" value="' + esc(state.cfg.token) + '">' +
      '  <details class="adv">' +
      '    <summary>고급 설정 — 주소 바꾸기</summary>' +
      '    <label for="mUrl">Apps Script 웹앱 주소 (/exec)</label>' +
      '    <input id="mUrl" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="비워 두면 기본 주소를 씁니다" value="' + esc(isDefaultUrl(state.cfg.url) ? '' : state.cfg.url) + '">' +
      '    <p class="adv-note">평소에는 비워 두세요. 웹앱을 다시 배포해 주소가 바뀌었을 때만 새 주소를 넣습니다.</p>' +
      '  </details>' +
      '  <div class="st" id="mSt"></div>' +
      '</div>' +
      '<div class="ft">' +
      '  <button type="button" class="btn ghost" data-act="modal-close">닫기</button>' +
      '  <button type="button" class="btn" data-act="cfg-forget">연결 해제</button>' +
      '  <button type="button" class="btn" data-act="cfg-test">연결 확인</button>' +
      '  <button type="button" class="btn primary" data-act="cfg-apply">저장 후 불러오기</button>' +
      '</div>');
  }
  function readSettingsModal() {
    var url = normUrl($('#mUrl') ? $('#mUrl').value : '');
    var pw = str($('#mPw') ? $('#mPw').value : '');
    return { url: url, token: pw };
  }
  function openHelp() {
    openModal('' +
      '<h3>📘 설정 방법</h3>' +
      '<div class="bd help">' +
      '  <ol>' +
      '    <li>구글 시트 <b>만천초등학교 차량 현황</b>을 엽니다.</li>' +
      '    <li>메뉴 <b>확장 프로그램 → Apps Script</b>를 누릅니다.</li>' +
      '    <li>기존 코드를 지우고 <b>car-status-apps-script.txt</b> 내용을 그대로 붙여넣고 저장합니다.</li>' +
      '    <li>오른쪽 위 <b>배포 → 새 배포</b> → 유형 <b>웹 앱</b>을 고릅니다.' +
      '      <div class="sub2">· 설명: 차량현황 웹앱 · 다음 사용자로 실행: <b>나</b> · 액세스 권한: <b>모든 사용자</b></div></li>' +
      '    <li><b>배포</b>를 누르고 권한을 허용한 뒤 나오는 <b>웹 앱 주소</b>(/exec로 끝남)를 복사합니다.</li>' +
      '    <li>이 화면의 <b>연결 설정</b>에 주소와 비밀번호를 넣고 <b>저장 후 불러오기</b>를 누릅니다.</li>' +
      '  </ol>' +
      '  <p class="note">같은 기기·브라우저에서는 한 번만 설정하면 됩니다. 다른 기기에서는 그 기기에서 한 번 더 넣어야 합니다.</p>' +
      '</div>' +
      '<div class="ft"><button type="button" class="btn primary" data-act="modal-close">알겠습니다</button></div>');
  }

  /* ------------------------------------------------ 삭제 모달 ------------------------------------------------ */
  function openDelete(row) {
    state.pendingDelete = row;
    openModal('' +
      '<h3>🗑 명단에서 삭제</h3>' +
      '<div class="bd">' +
      '  <p class="del-who"><b>' + esc(row.name) + '</b> ' +
      '    <span>' + esc([row.rank, row.car, row.plate].filter(Boolean).join(' · ')) + '</span>' +
      '    <span class="del-ext">내선 ' + esc(row.ext || '—') + '</span></p>' +
      '  <p>구글 시트에서 이 줄을 지우고 <b>내선번호 순으로 다시 정렬</b>합니다. 되돌릴 수 없습니다.</p>' +
      '  <label for="delPw">관리자 비밀번호</label>' +
      '  <input id="delPw" type="password" inputmode="numeric" autocomplete="off" placeholder="관리자 비밀번호">' +
      '  <div class="st" id="delSt"></div>' +
      '</div>' +
      '<div class="ft">' +
      '  <button type="button" class="btn ghost" data-act="modal-close">취소</button>' +
      '  <button type="button" class="btn danger" data-act="del-ok">삭제</button>' +
      '</div>');
    var el = $('#delPw');
    if (el) el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doDelete(row); }
    });
  }
  function findRowByKey(key) {
    for (var i = 0; i < state.rows.length; i++) if (rowKey(state.rows[i]) === key) return state.rows[i];
    return null;
  }
  function doDelete(row) {
    var pw = str($('#delPw') ? $('#delPw').value : '');
    if (!pw) { setSt('delSt', '관리자 비밀번호를 넣어 주세요.', false); return; }
    if (state.busy) return;
    state.busy = true;
    setSt('delSt', '삭제하는 중…', true);
    apiPost({
      action: 'delete',
      token: pw,
      no: row.no,
      name: row.name,
      plate: row.plate,
      ext: row.ext
    }).then(function (j) {
      applyRows(j.rows);
      state.busy = false;
      closeModal();
      renderAll();
      toast('삭제했습니다 · ' + row.name + (row.ext ? ' (내선 ' + row.ext + ')' : ''));
    })['catch'](function (e) {
      state.busy = false;
      setSt('delSt', (e && e.message) || '삭제하지 못했습니다.', false);
    });
  }

  /* ------------------------------------------------ 수정 ------------------------------------------------ */
  /* 사람을 누르면: 관리자로 들어와 있으면 바로 수정 창, 조회용이면 먼저 관리자 비밀번호를 확인한다.
     비밀번호 값은 코드에 없다 — 서버(ping)가 관리자인지 알려 주고, 저장할 때도 서버가 한 번 더 막는다. */
  function startEdit(row) {
    if (!row || state.busy) return;
    if (state.role === 'admin') { openEdit(row, state.cfg.token); return; }
    openEditAuth(row);
  }
  function whoHTML(row) {
    return '<p class="del-who"><b>' + esc(row.name) + '</b> ' +
      '<span>' + esc([row.rank, row.car, row.plate].filter(Boolean).join(' · ')) + '</span>' +
      '<span class="del-ext">내선 ' + esc(row.ext || '—') + '</span></p>';
  }
  function openEditAuth(row) {
    state.edit = null;
    state.editRow = row;
    openModal('' +
      '<h3>🔐 관리자 확인</h3>' +
      '<div class="bd">' +
      whoHTML(row) +
      '  <p>차량 정보 수정은 <b>관리자 비밀번호</b>가 있을 때만 됩니다. 조회용 비밀번호로는 수정할 수 없습니다.</p>' +
      '  <label for="editPw">관리자 비밀번호</label>' +
      '  <input id="editPw" type="password" inputmode="numeric" autocomplete="off" placeholder="관리자 비밀번호">' +
      '  <div class="st" id="editAuthSt"></div>' +
      '</div>' +
      '<div class="ft">' +
      '  <button type="button" class="btn ghost" data-act="modal-close">취소</button>' +
      '  <button type="button" class="btn primary" data-act="edit-auth-ok">확인</button>' +
      '</div>');
    var el = $('#editPw');
    if (el) el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doEditAuth(row); }
    });
  }
  function doEditAuth(row) {
    var pw = str($('#editPw') ? $('#editPw').value : '');
    if (!pw) { setSt('editAuthSt', '관리자 비밀번호를 넣어 주세요.', false); return; }
    if (state.busy) return;
    state.busy = true;
    setSt('editAuthSt', '확인하는 중…', true);
    apiGet('ping', pw).then(function (j) {
      state.busy = false;
      if (str(j.role) !== 'admin') {
        setSt('editAuthSt', '관리자 비밀번호가 아닙니다. 조회용 비밀번호로는 수정할 수 없습니다.', false);
        return;
      }
      openEdit(row, pw);
    })['catch'](function (e) {
      state.busy = false;
      setSt('editAuthSt', (e && e.message) || '확인하지 못했습니다.', false);
    });
  }
  function openEdit(row, token) {
    state.edit = { row: row, token: token };
    state.editRow = row;
    var fld = function (id, name, label, val, attrs) {
      return '<label>' + label + '<input id="' + id + '" name="' + name + '" ' + (attrs || '') +
        ' value="' + esc(val) + '"></label>';
    };
    openModal('' +
      '<h3>✏️ 차량 정보 수정</h3>' +
      '<form id="editForm" autocomplete="off" novalidate>' +
      '<div class="bd">' +
      whoHTML(row) +
      '  <p class="hint">고칠 값을 넣고 <b>저장</b>을 누르면 구글 시트에 반영되고 <b>사무실 내선번호 순</b>으로 다시 정렬됩니다.</p>' +
      '  <div class="grid">' +
      fld('ed_name', 'name', '이름 <em>*</em>', row.name, 'maxlength="20" placeholder="예) 홍길동" data-noselect') +
      fld('ed_rank', 'rank', '직급', row.rank, 'maxlength="20" placeholder="예) 교무부장"') +
      fld('ed_car', 'car', '차종', row.car, 'maxlength="30" placeholder="예) 그랜저"') +
      fld('ed_plate', 'plate', '차량번호', row.plate, 'maxlength="20" placeholder="예) 123가4567"') +
      fld('ed_phone', 'phone', '핸드폰번호', row.phone, 'inputmode="tel" maxlength="20" placeholder="010-0000-0000"') +
      fld('ed_ext', 'ext', '사무실 내선번호', row.ext, 'inputmode="numeric" maxlength="10" placeholder="예) 3102"') +
      '  </div>' +
      '  <div class="st" id="editSt"></div>' +
      '</div>' +
      '<div class="ft">' +
      '  <button type="button" class="btn ghost" data-act="modal-close">취소</button>' +
      '  <button type="submit" class="btn primary" id="editSaveBtn">저장</button>' +
      '</div>' +
      '</form>');
  }
  function submitEdit(form) {
    var cur = state.edit;
    if (!cur) return;
    var get = function (n) { var el = form.querySelector('[name="' + n + '"]'); return el ? str(el.value) : ''; };
    var d = { name: get('name'), rank: get('rank'), car: get('car'), plate: get('plate'), phone: get('phone'), ext: get('ext') };
    if (!d.name) {
      setSt('editSt', '이름을 넣어 주세요.', false);
      var n = form.querySelector('[name="name"]'); if (n) n.focus();
      return;
    }
    if (state.busy) return;
    state.busy = true;
    var btn = $('#editSaveBtn'); if (btn) btn.disabled = true;
    setSt('editSt', '시트에 저장하는 중…', true);
    var payload = {
      action: 'update', token: cur.token,
      origNo: cur.row.no, origName: cur.row.name, origPlate: cur.row.plate, origExt: cur.row.ext
    };
    Object.keys(d).forEach(function (k) { payload[k] = d[k]; });
    apiPost(payload).then(function (j) {
      state.busy = false;
      applyRows(j.rows);
      var upd = j.updated || null;
      closeModal();
      if (upd) flashRow(rowKey(upd)); else renderAll();
      toast('수정했습니다 · ' + (upd ? upd.name : d.name) +
        ' (내선 ' + ((upd ? upd.ext : cleanExt(d.ext)) || '—') + ')');
    })['catch'](function (e) {
      state.busy = false;
      if (btn) btn.disabled = false;
      setSt('editSt', (e && e.message) || '수정하지 못했습니다.', false);
    });
  }
  /* 저장·추가한 줄을 잠시 노랗게 표시하고 화면 안으로 데려온다. */
  function flashRow(key) {
    state.highlight = key || '';
    renderAll();
    if (!state.highlight) return;
    var k = state.highlight;
    setTimeout(function () {
      if (state.highlight === k) { state.highlight = ''; renderList(); }
    }, 6000);
    var first = document.querySelector('.tbl tr.hl, .mcard.hl');
    if (first && first.scrollIntoView) { try { first.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { } }
  }

  /* ------------------------------------------------ 신규 추가 ------------------------------------------------ */
  function submitAdd(form) {
    var get = function (n) { var el = form.querySelector('[name="' + n + '"]'); return el ? str(el.value) : ''; };
    var data = {
      name: get('name'),
      rank: get('rank'),
      car: get('car'),
      plate: get('plate'),
      phone: get('phone'),
      ext: get('ext')
    };
    if (!data.name) {
      setSt('addSt', '이름을 넣어 주세요.', false);
      var n = form.querySelector('[name="name"]'); if (n) n.focus();
      return;
    }
    if (state.busy) return;
    state.busy = true;
    setSt('addSt', '시트에 추가하는 중…', true);
    var btn = $('#addBtn'); if (btn) btn.disabled = true;
    var payload = { action: 'add', token: state.cfg.token };
    Object.keys(data).forEach(function (k) { payload[k] = data[k]; });
    apiPost(payload).then(function (j) {
      state.busy = false;
      if (btn) btn.disabled = false;
      applyRows(j.rows);
      var key = '';
      for (var i = 0; i < state.rows.length; i++) {
        if (state.rows[i].name === data.name && state.rows[i].plate === data.plate && state.rows[i].ext === cleanExt(data.ext)) {
          key = rowKey(state.rows[i]);
          break;
        }
      }
      form.reset();
      setSt('addSt', '', true);
      flashRow(key);
      toast(data.name + ' 님을 추가했습니다 · 내선번호 순으로 정렬');
    })['catch'](function (e) {
      state.busy = false;
      if (btn) btn.disabled = false;
      setSt('addSt', (e && e.message) || '추가하지 못했습니다.', false);
    });
  }

  /* ------------------------------------------------ 인쇄 ------------------------------------------------ */
  function doPrint() {
    if (!state.rows.length) { toast('인쇄할 명단이 없습니다. 먼저 시트에서 불러와 주세요.'); return; }
    window.print();
  }
  function onBeforePrint() {
    state.printing = true;
    var head = $('#printHead');
    if (head && !head.innerHTML) {
      head.innerHTML = '<div class="ph-org">만천초등학교</div><h2>직원 차량 현황</h2>' +
        '<div class="ph-meta">사무실 내선번호 순 · ' + state.rows.length + '명 · 핸드폰번호 가림 · ' + printDateLabel() + '</div>';
    }
    renderList();
  }
  function onAfterPrint() { state.printing = false; renderList(); }

  /* ------------------------------------------------ 이벤트 ------------------------------------------------ */
  function copyText(text) {
    var t = str(text);
    if (!t) return;
    var done = function () { toast(t + ' 을(를) 복사했습니다'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(done)['catch'](fallback);
    } else fallback();
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = t; ta.setAttribute('readonly', '');
        ta.style.position = 'fixed'; ta.style.left = '-9999px';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy');
        document.body.removeChild(ta); done();
      } catch (e) { toast('복사하지 못했습니다. 길게 눌러 복사해 주세요.'); }
    }
  }

  function onClick(e) {
    var mask = e.target.closest ? e.target.closest('#mask') : null;
    if (mask && e.target === mask) { closeModal(); return; }
    var btn = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!btn) return;
    var act = btn.getAttribute('data-act');
    switch (act) {
      case 'reload':
        if (!isConnected()) { openSettings(); return; }
        load().then(function () { if (!state.error) toast('새로 불러왔습니다 · ' + state.rows.length + '명'); });
        break;
      case 'print': doPrint(); break;
      case 'settings': openSettings(); break;
      case 'cfg-help': openHelp(); break;
      case 'modal-close': closeModal(); break;
      case 'add-toggle':
        state.addOpen = !state.addOpen; saveUi(); renderAdd();
        if (state.addOpen) {
          var n = document.querySelector('#addForm [name="name"]'); if (n) n.focus();
        }
        break;
      case 'q-clear':
        state.q = ''; var qi = $('#q'); if (qi) { qi.value = ''; qi.focus(); }
        renderAll();
        break;
      case 'copy': copyText(btn.getAttribute('data-copy')); break;
      case 'edit': {
        /* 사람 줄·카드를 누르면 수정. tel: 링크·복사·삭제 버튼은 원래 동작 그대로 둔다. */
        var link = e.target.closest ? e.target.closest('a') : null;
        if (link) break;
        startEdit(findRowByKey(btn.getAttribute('data-key')));
        break;
      }
      case 'edit-auth-ok': {
        if (state.editRow) doEditAuth(state.editRow);
        break;
      }
      case 'del': {
        var key = btn.getAttribute('data-key');
        var row = findRowByKey(key);
        if (row) openDelete(row);
        break;
      }
      case 'del-ok': {
        if (state.pendingDelete) doDelete(state.pendingDelete);
        break;
      }
      case 'cfg-save': {
        var p = str($('#cfgPw') ? $('#cfgPw').value : '');
        var u = normUrl($('#cfgUrl') ? $('#cfgUrl').value : '');
        if (!p) { setSt('setupSt', '비밀번호를 넣어 주세요.', false); return; }
        state.cfg = { url: u, token: p }; saveCfg();
        setSt('setupSt', '비밀번호를 저장했습니다. 불러오는 중…', true);
        load().then(function () {
          if (state.error) { toast('비밀번호를 확인해 주세요'); }
          else toast('연결되었습니다 · ' + state.rows.length + '명');
        });
        break;
      }
      case 'cfg-test': {
        var s = readSettingsModal();
        if (!s.token) { setSt('mSt', '비밀번호를 넣어 주세요.', false); return; }
        setSt('mSt', '확인 중…', true);
        var keep = state.cfg;
        state.cfg = { url: s.url, token: s.token };
        apiGet('ping').then(function (j) {
          var who = j.role === 'viewer' ? ' · 조회용(삭제 불가)' : (j.role === 'admin' ? ' · 관리자' : '');
          setSt('mSt', '연결되었습니다' + who + ' · 명단 ' + (j.count != null ? j.count + '명' : '확인됨'), true);
          state.cfg = keep;
        })['catch'](function (e) {
          state.cfg = keep;
          setSt('mSt', (e && e.message) || '연결하지 못했습니다.', false);
        });
        break;
      }
      case 'cfg-apply': {
        var s2 = readSettingsModal();
        if (!s2.token) { setSt('mSt', '비밀번호를 넣어 주세요.', false); return; }
        state.cfg = { url: s2.url, token: s2.token }; saveCfg();
        setSt('mSt', '저장했습니다. 불러오는 중…', true);
        closeModal();
        renderAll();
        load().then(function () {
          if (state.error) toast('불러오지 못했습니다. 비밀번호를 확인해 주세요.');
          else toast('연결되었습니다 · ' + state.rows.length + '명');
        });
        break;
      }
      case 'cfg-forget': {
        state.cfg = { url: DEFAULT_URL, token: '' }; saveCfg();
        state.rows = []; state.loaded = false; state.error = ''; state.q = ''; state.role = '';
        var q3 = $('#q'); if (q3) q3.value = '';
        closeModal(); renderAll();
        toast('연결 정보를 지웠습니다');
        break;
      }
    }
  }

  function onInput(e) {
    if (e.target && e.target.id === 'q') {
      state.q = str(e.target.value);
      clearTimeout(onInput._t);
      onInput._t = setTimeout(function () { renderSearch(); renderList(); }, 90);
    }
  }
  function onFocusOut(e) {
    var el = e.target;
    if (!el || !el.name) return;
    if (el.name === 'phone') {
      var d = digits(el.value);
      if (d.length === 11 || d.length === 10) el.value = fmtPhone(d);
    }
  }
  function onSubmit(e) {
    if (!e.target) return;
    if (e.target.id === 'addForm') {
      e.preventDefault();
      submitAdd(e.target);
    } else if (e.target.id === 'editForm') {
      e.preventDefault();
      submitEdit(e.target);
    }
  }

  /* ------------------------------------------------ 시작 ------------------------------------------------ */
  function mount() {
    var app = document.getElementById('app');
    if (!app) return;
    /* 테스트용: 창에 가짜 명단을 넣으면 그 자료로 화면을 그린다(저장소에는 실제 명단이 없다). */
    if (window.MCS_TEST_ROWS) {
      state.cfg = { url: 'https://test.invalid/exec', token: 'test' };
      applyRows(window.MCS_TEST_ROWS);
    }
    state.cfg = state.cfg || loadCfg();
    if (window.MCS_TEST_ROLE) state.role = String(window.MCS_TEST_ROLE);   /* 테스트용 */
    loadUi();
    app.innerHTML = shellHTML();

    app.addEventListener('click', onClick);
    app.addEventListener('input', onInput);
    app.addEventListener('submit', onSubmit);
    app.addEventListener('focusout', onFocusOut);
    document.addEventListener('beforeprint', onBeforePrint);
    document.addEventListener('afterprint', onAfterPrint);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeModal();
      /* 키보드로도 사람을 눌러 수정할 수 있게 (줄·카드에 초점을 두고 Enter) */
      if (e.key === 'Enter' && e.target && e.target.closest && e.target.getAttribute &&
          e.target.getAttribute('data-act') === 'edit') {
        e.preventDefault();
        startEdit(findRowByKey(e.target.getAttribute('data-key')));
      }
    });

    renderAll();
    if (window.MCS_TEST_ROWS) return;
    if (isConnected()) load();
    else if (!isMobile()) {
      var u = $('#cfgPw'); if (u) setTimeout(function () { try { u.focus(); } catch (e) { } }, 120);
    }
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js')['catch'](function () { });
      });
    }
  }

  /* 테스트에서 쓰도록 일부 함수를 밖으로 내보낸다(개인정보와 무관). */
  window.MCS = {
    state: state,
    extNum: extNum,
    sortRows: sortRows,
    compareRows: compareRows,
    searchRows: searchRows,
    matchRow: matchRow,
    fmtPhone: fmtPhone,
    maskPhone: maskPhone,
    isPlateQuery: isPlateQuery,
    canDelete: canDelete,
    digits: digits,
    markDigits: markDigits,
    normalizeRows: normalizeRows,
    applyRows: applyRows,
    renderAll: renderAll,
    load: load,
    rowKey: rowKey,
    cleanExt: cleanExt,
    loadCfg: loadCfg,
    DEFAULT_URL: DEFAULT_URL,
    normUrl: normUrl,
    isDefaultUrl: isDefaultUrl,
    openSettings: openSettings
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
