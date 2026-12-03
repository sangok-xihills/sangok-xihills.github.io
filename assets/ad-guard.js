/*!
 * 산곡역 자이힐스테이트 하늘채 · 광고 유입 감지·방어 가드
 * 파일: /assets/ad-guard.js  ·  최초 배포 2026-12-02
 *
 * 하는 일
 *  1) 네이버 광고 유입 파라미터(n_media·n_query·n_keyword·n_ad·n_campaign 등)를 읽어
 *     방문 1회마다 체류시간·스크롤 깊이·클릭 수·1시간/24시간 반복 유입 횟수를 기록
 *  2) 같은 브라우저가 1시간 안에 광고 파라미터로 3회 이상 들어와
 *     매번 5초 미만으로 나가면 suspect_fraud_click 으로 기록
 *  3) 폼 도배(중복 제출 쿨다운·같은 번호 10분 중복·기기당 하루 5회)와
 *     tel: 연속 클릭 스팸(8초에 3회 초과)·자동입력 봇(허니팟)을 막음
 *  4) 기록은 (a) 이 브라우저의 localStorage, (b) 비공개 구글폼 '광고 유입 로그'로 전송
 *     → 실제 고객에게는 아무 화면도 띄우지 않음(중복·도배로 판정될 때만 짧은 안내)
 *
 * 개인정보
 *  - 이름·연락처·위치를 수집하지 않음. 브라우저마다 임의로 만든 세션값(7일마다 새로 발급)만 씀.
 *  - 개인정보처리방침 9항(자동 수집 정보) 범위 안에서 동작함.
 *  - IP 주소 단위의 수집·자동 차단은 이 파일이 아니라 스마트로그(SmartLog, ㈜스퀘어스)가 담당함.
 *    이 파일은 행동 패턴(체류·반복 유입)과 폼 도배만 막고, 화면에 경고창을 띄우지 않음.
 */
(function (w, d) {
  if (w.SGXIGuard) return;

  var CFG = {
    /* 로그 적재용 비공개 구글폼 (수정·조회 권한은 대표 계정만) */
    FORM: "https://docs.google.com/forms/d/e/1FAIpQLSeXmFNqKqKtPvVHWfvr27QSh6HmI_gX8FtRRse-bDeYGunE3Q/formResponse",
    ENTRY: {
      kind: "entry.204211794",
      page: "entry.244205068",
      media: "entry.1113182812",
      campaign: "entry.724112742",
      adgroup: "entry.1995128044",
      query: "entry.1891867371",
      keyword: "entry.1589046022",
      clickid: "entry.1575163542",
      dwell: "entry.734407577",
      scroll: "entry.638689202",
      freq: "entry.2074457151",
      reason: "entry.2141234874",
      sid: "entry.1050662537",
      dev: "entry.1162707480"
    },
    MIN_DWELL: 5,              /* 초단기 이탈 기준(초) */
    SUSPECT_BOUNCES_1H: 3,     /* 1시간 내 5초 미만 이탈 3회 → 의심 */
    SUSPECT_COOLDOWN: 3600e3,  /* 같은 브라우저 의심 기록 간격 */
    FORM_COOLDOWN: 40e3,       /* 폼 재제출 최소 간격 */
    DUP_PHONE_WINDOW: 600e3,   /* 같은 번호 중복 차단 시간 */
    SUBMIT_PER_DAY: 5,         /* 기기당 하루 접수 허용 횟수 */
    TEL_BURST_MAX: 3,          /* tel: 클릭 허용 횟수 */
    TEL_BURST_WINDOW: 8000,    /* 위 시간(ms) 안에서 */
    VISIT_KEEP: 7 * 86400e3,   /* 방문 기록 보관 */
    LOG_MAX: 80
  };

  var K = {
    sid: "sgxi_sid", sidAt: "sgxi_sid_at",
    visits: "sgxi_visits", log: "sgxi_log",
    leads: "sgxi_leads", suspectAt: "sgxi_suspect_at"
  };

  /* ---------- 저장소 ---------- */
  function read(k, def) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; }
  }
  function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  /* ---------- 세션값(개인 식별 아님, 7일마다 교체) ---------- */
  var sid = (function () {
    var v = read(K.sid, null), at = read(K.sidAt, 0), now = Date.now();
    if (!v || typeof v !== "string" || now - at > 7 * 86400e3) {
      v = "s" + now.toString(36) + Math.random().toString(36).slice(2, 7);
      write(K.sid, v); write(K.sidAt, now);
    }
    return v;
  })();

  /* ---------- 유입 파라미터 ---------- */
  var AD_KEYS = ["n_media", "n_query", "n_keyword", "n_keyword_id", "n_ad", "n_campaign",
                 "n_ad_group", "n_ad_type", "n_rank", "n_click_id", "NaPm"];
  var UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

  function clean(v) {
    return String(v == null ? "" : v).trim().slice(0, 120)
      .replace(/[^0-9A-Za-z\uAC00-\uD7A3._\-]/g, "");
  }

  var AD = {}, IS_AD = false;
  try {
    var q = new URLSearchParams(location.search);
    AD_KEYS.forEach(function (k) {
      var v = clean(q.get(k));
      if (v) { AD[k] = v; IS_AD = true; }
    });
    UTM_KEYS.forEach(function (k) {
      var v = clean(q.get(k));
      if (v) AD[k] = v;
    });
  } catch (e) {}

  /* ---------- 방문 기록(반복 유입 횟수) ---------- */
  var visits = read(K.visits, []);
  var now0 = Date.now();
  visits = visits.filter(function (v) { return v && v.t > now0 - CFG.VISIT_KEEP; });
  var myVisit = null;

  /* 여러 탭이 동시에 열려 있어도 서로의 기록을 지우지 않도록
     저장된 목록과 합쳐서 씁니다(시각 기준 중복 제거). */
  function saveVisits() {
    var map = {};
    read(K.visits, []).forEach(function (v) { if (v && v.t) map[v.t] = v; });
    visits.forEach(function (v) { if (v && v.t) map[v.t] = v; });
    var arr = Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) { return a.t - b.t; });
    if (arr.length > 300) arr = arr.slice(-300);
    visits = arr;
    write(K.visits, arr);
  }

  if (IS_AD) {
    myVisit = { t: now0, b: 0, l: 0 };
    visits.push(myVisit);
    saveVisits();
  }
  function freq() {
    var now = Date.now(), h = 0, dd = 0;
    visits.forEach(function (v) { var g = now - v.t; if (g <= 3600e3) h++; if (g <= 86400e3) dd++; });
    return { h: h, d: dd };
  }

  /* ---------- 행동 측정 ---------- */
  var tStart = Date.now(), visMs = 0, lastVis = Date.now(), maxScroll = 0, clicks = 0;
  function onVis() {
    var now = Date.now();
    if (d.visibilityState === "hidden") { visMs += now - lastVis; }
    else { lastVis = now; }
  }
  if (d.addEventListener) {
    d.addEventListener("visibilitychange", onVis);
    w.addEventListener("scroll", function () {
      var el = d.documentElement;
      var p = Math.round(((el.scrollTop + w.innerHeight) / Math.max(1, el.scrollHeight)) * 100);
      if (p > maxScroll) maxScroll = Math.min(100, p);
    }, { passive: true });
    d.addEventListener("click", function () { clicks++; }, true);
  }
  function dwellSec() {
    var extra = d.visibilityState === "hidden" ? 0 : (Date.now() - lastVis);
    return Math.max(0, Math.round((visMs + extra) / 1000));
  }

  /* ---------- 기기 요약 ---------- */
  function device() {
    var ua = navigator.userAgent || "";
    var m = /Mobi|Android|iPhone|iPad/i.test(ua) ? "M" : "PC";
    var b = /KAKAOTALK/i.test(ua) ? "KakaoTalk"
      : /NAVER\(/i.test(ua) ? "Naver"
      : /SamsungBrowser/i.test(ua) ? "Samsung"
      : /Whale/i.test(ua) ? "Whale"
      : /Edg\//i.test(ua) ? "Edge"
      : /Chrome\//i.test(ua) ? "Chrome"
      : /Safari\//i.test(ua) ? "Safari" : "etc";
    var sw = (w.screen && w.screen.width) || 0;
    return m + "-" + b + "-" + sw;
  }

  /* ---------- 로그 전송 ---------- */
  function path() { return location.pathname; }

  function post(data) {
    /* fetch(keepalive)를 먼저 씀: 페이지를 떠나는 순간에도 전송이 유지되고,
       구글폼이 돌려주는 리디렉션도 따라간다. sendBeacon은 마지막 대비책. */
    var ok = false;
    try {
      if (w.fetch) {
        fetch(CFG.FORM, {
          method: "POST", mode: "no-cors", keepalive: true, credentials: "omit",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: data
        });
        ok = true;
      }
    } catch (e) { ok = false; }
    if (!ok) {
      try {
        if (navigator.sendBeacon) {
          navigator.sendBeacon(CFG.FORM, new Blob([data], { type: "application/x-www-form-urlencoded;charset=UTF-8" }));
        }
      } catch (e) {}
    }
  }

  function log(kind, reason, extra) {
    var f = freq();
    var row = {
      kind: kind,
      page: path(),
      media: AD.n_media || "",
      campaign: AD.n_campaign || AD.n_ad || AD.utm_campaign || "",
      adgroup: AD.n_ad_group || "",
      query: AD.n_query || "",
      keyword: AD.n_keyword || "",
      clickid: AD.n_click_id || AD.NaPm || "",
      dwell: extra && extra.dwell != null ? extra.dwell : dwellSec(),
      scroll: maxScroll,
      freq: f.h + "/" + f.d,
      reason: reason || "",
      sid: sid,
      dev: device()
    };
    var parts = [];
    for (var k in CFG.ENTRY) {
      if (row[k] == null) continue;
      parts.push(encodeURIComponent(CFG.ENTRY[k]) + "=" + encodeURIComponent(String(row[k]).slice(0, 300)));
    }
    post(parts.join("&"));

    var lg = read(K.log, []);
    lg.push({ t: Date.now(), k: kind, r: reason || "", dw: row.dwell, sc: row.scroll, f: row.freq });
    if (lg.length > CFG.LOG_MAX) lg = lg.slice(-CFG.LOG_MAX);
    write(K.log, lg);
    return row;
  }

  /* ---------- 의심 패턴 판정 ---------- */
  function markBounce() {
    if (!myVisit) return;
    myVisit.b = (dwellSec() < CFG.MIN_DWELL && maxScroll < 20 && clicks === 0) ? 1 : 0;
    saveVisits();
  }

  function suspectReason() {
    var now = Date.now(), b = 0, n = 0;
    visits.forEach(function (v) {
      var g = now - v.t;
      if (g > 3600e3) return;
      n++;
      if (v.b === 1 && !v.l) b++;
    });
    var r = [];
    if (b >= CFG.SUSPECT_BOUNCES_1H) r.push("bounce" + b + "h");
    if (n >= CFG.SUSPECT_BOUNCES_1H) r.push("visit" + n + "h");
    if (navigator.webdriver) r.push("webdriver");
    if (r.length && navigator.webdriver) return r.join("+");
    return b >= CFG.SUSPECT_BOUNCES_1H ? r.join("+") : (navigator.webdriver ? "webdriver" : "");
  }

  var finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    if (!IS_AD) return;

    var dw = dwellSec();
    markBounce();

    var rs = suspectReason();
    var last = read(K.suspectAt, 0);
    if (rs && Date.now() - last > CFG.SUSPECT_COOLDOWN) {
      write(K.suspectAt, Date.now());
      log("suspect_fraud_click", rs);
    } else {
      log("view", "", { dwell: dw });
    }
  }
  w.addEventListener("pagehide", finish);
  w.addEventListener("beforeunload", finish);

  /* ---------- 폼 방어 ---------- */
  function hashPhone(v) {
    var s = String(v || "").replace(/\D/g, ""), h = 0;
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }
    return "p" + Math.abs(h).toString(36);
  }

  function ensureHoneypot() {
    ["visitForm", "adForm"].forEach(function (id) {
      var f = d.getElementById(id);
      if (!f || f.querySelector('[name="sgxi_hp"]')) return;
      var box = d.createElement("div");
      box.setAttribute("aria-hidden", "true");
      box.style.cssText = "position:absolute;left:-9999px;top:0;width:1px;height:1px;overflow:hidden";
      box.innerHTML = '<label>회사명<input type="text" name="sgxi_hp" tabindex="-1" autocomplete="off"></label>';
      f.appendChild(box);
    });
  }
  if (d.readyState === "loading") d.addEventListener("DOMContentLoaded", ensureHoneypot);
  else ensureHoneypot();

  function gate(phone) {
    var now = Date.now();
    var hp = d.querySelector('[name="sgxi_hp"]');
    if (hp && String(hp.value || "").length) {
      log("form_block", "honeypot");
      return { ok: false, msg: "" };
    }
    var leads = read(K.leads, []);
    leads = leads.filter(function (l) { return l && l.t > now - 7 * 86400e3; });

    for (var i = 0; i < leads.length; i++) {
      if (now - leads[i].t < CFG.FORM_COOLDOWN) {
        return { ok: false, msg: "방금 접수하신 내용을 처리하고 있습니다. 잠시 후 다시 시도하시거나 1800-8919로 연락 주세요." };
      }
    }
    var ph = hashPhone(phone);
    for (var j = 0; j < leads.length; j++) {
      if (leads[j].h === ph && now - leads[j].t < CFG.DUP_PHONE_WINDOW) {
        log("form_block", "dup_phone");
        return { ok: false, msg: "이미 접수된 연락처입니다. 중복 접수를 막기 위해 잠시 후 다시 시도해 주세요. 급하시면 1800-8919로 연락 주세요." };
      }
    }
    var today = leads.filter(function (l) { return now - l.t < 86400e3; }).length;
    if (today >= CFG.SUBMIT_PER_DAY) {
      log("form_block", "daily_limit");
      return { ok: false, msg: "같은 기기에서 접수가 여러 번 확인되었습니다. 1800-8919로 연락 주시면 바로 도와드리겠습니다." };
    }
    return { ok: true };
  }

  function lead(phone) {
    var now = Date.now();
    var leads = read(K.leads, []).filter(function (l) { return l && l.t > now - 7 * 86400e3; });
    leads.push({ t: now, h: hashPhone(phone) });
    if (leads.length > 100) leads = leads.slice(-100);
    write(K.leads, leads);

    if (myVisit) { myVisit.l = 1; myVisit.b = 0; saveVisits(); }
    log("lead", "form", { dwell: dwellSec() });
  }

  /* ---------- tel: 연타 방지 ---------- */
  var telHits = [], telBlocked = 0;
  d.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href^="tel:"]') : null;
    if (!a) return;
    var now = Date.now();
    telHits = telHits.filter(function (t) { return now - t < CFG.TEL_BURST_WINDOW; });
    telHits.push(now);
    if (telHits.length > CFG.TEL_BURST_MAX) {
      e.preventDefault();
      e.stopPropagation();
      if (telBlocked < 3) { telBlocked++; log("tel_spam", "burst" + telHits.length); }
    }
  }, true);

  /* ---------- 조회용 ---------- */
  function stats() {
    var f = freq(), now = Date.now(), b = 0, n = 0;
    visits.forEach(function (v) {
      var g = now - v.t;
      if (g > 3600e3) return;
      n++;
      if (v.b === 1 && !v.l) b++;
    });
    return {
      sid: sid,
      isAd: IS_AD,
      params: AD,
      visits1h: f.h,
      visits24h: f.d,
      bounces1h: b,
      suspect: !!(read(K.suspectAt, 0) && now - read(K.suspectAt, 0) < CFG.SUSPECT_COOLDOWN),
      suspectAt: read(K.suspectAt, 0),
      log: read(K.log, []).slice(-20).reverse(),
      player: { dwell: dwellSec(), scroll: maxScroll, clicks: clicks }
    };
  }

  w.SGXIGuard = {
    version: "2026-12-02.1",
    active: IS_AD,
    isAd: IS_AD,
    sid: sid,
    gate: gate,
    lead: lead,
    stats: stats,
    hashPhone: hashPhone
  };
})(window, document);
