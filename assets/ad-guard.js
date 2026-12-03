/*!
 * 산곡역 자이힐스테이트 하늘채 · 광고 유입 감지·방어 가드
 * 파일: /assets/ad-guard.js  ·  최초 배포 2026-12-02  ·  v2 2026-12-04
 *
 * 하는 일
 *  1) 네이버 파워링크 유입 파라미터 전량 수집
 *     n_media · n_query · n_ad · n_keyword · n_keyword_id · n_rank · n_campaign_type
 *     n_match · n_ad_group_type · n_contract · NaPm (+ n_campaign·n_ad_group·n_ad_type·n_network·n_click_id·utm_*)
 *  2) 방문 1회마다 체류시간·스크롤 깊이·클릭 수·1시간/24시간 반복 유입 횟수를 기록
 *  3) 같은 브라우저가 1시간 안에 광고 파라미터로 3회 이상 들어와 매번 5초 미만으로 나가거나,
 *     5분 안에 5회 이상 반복 유입하면 suspect(의심) 로 기록
 *  4) 봇/헤드리스 징후(navigator.webdriver, HeadlessChrome UA, UA-CH 불일치, 언어 없음)를 표시
 *  5) 폼 도배(중복 제출 쿨다운·같은 번호 10분 중복·기기당 하루 5회)와
 *     tel: 연속 클릭 스팸(8초에 3회 초과)·자동입력 봇(허니팟)을 막음
 *  6) 기록은 (a) 이 브라우저의 localStorage, (b) 비공개 구글폼 '광고 유입 로그',
 *     (c) COLLECTOR_URL 이 설정된 경우 Cloudflare Worker 수집기로 전송
 *     → 실제 고객에게는 아무 화면도 띄우지 않음(중복·도배로 판정될 때만 짧은 안내)
 *
 * 2단계 수집기 연결 방법
 *  - /workspace/cf-adguard-worker 를 배포한 뒤 index.html 의
 *    window.SGXI_COLLECTOR_URL = "https://<worker>.workers.dev/log"; 한 줄만 채우면 켜집니다.
 *    (index.html 에서 먼저 선언한 값이 이 파일의 기본값보다 우선합니다)
 *  - 비어 있으면 이 파일은 예전과 똑같이 동작하고 외부로 아무 요청도 보내지 않습니다.
 *  - 수집 이벤트: pageview / click / tel / lead / suspect
 *
 * 개인정보
 *  - 이름·연락처·위치를 수집하지 않음. 브라우저마다 임의로 만든 세션값(7일마다 새로 발급)과
 *    기기 지문 해시(화면·언어·타임존 조합, 개인 식별 불가)만 씀.
 *  - IP·통신사(ASN)·국가는 브라우저 JS로 알 수 없어, Worker 배포 시 수집기에서만 붙습니다.
 *  - 개인정보처리방침 9항(자동 수집 정보) 범위 안에서 동작함.
 */
(function (w, d) {
  if (w.SGXIGuard) return;

  var CFG = {
    /* ── 2단계 Cloudflare Worker 수집기 주소 ──────────────────────────
       비어 있으면 수집 기능이 꺼진 채로 기존 동작만 합니다.
       index.html 에서 window.SGXI_COLLECTOR_URL 을 먼저 선언하면 그 값이 우선합니다. */
    COLLECTOR_URL: "",
    COLLECTOR_ON: true,        /* false 로 두면 주소가 있어도 전송하지 않음(디버깅용) */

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
    SUSPECT_VISITS_5M: 5,      /* 5분 내 광고 유입 5회 → 의심(단시간 반복) */
    SUSPECT_COOLDOWN: 3600e3,  /* 같은 브라우저 의심 기록 간격 */
    TEL_BURST_PAUSE: 60e3,     /* tel 연타 차단 후 자동 해제 시간 */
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
    leads: "sgxi_leads", suspectAt: "sgxi_suspect_at", telAt: "sgxi_tel_at"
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

  /* 이 페이지 로드 1회를 가리키는 값(수집기에서 한 행 = 한 페이지뷰) */
  var tStart = Date.now();
  var rid = sid + "." + tStart.toString(36) + Math.random().toString(36).slice(2, 5);

  /* ---------- 유입 파라미터 ---------- */
  /* 네이버 파워링크 자동 추적 파라미터(2023.09 기준 10종 + 계약/네트워크 확장분)
     + 쇼핑·기타 캠페인용 NaPm. 값이 없으면 빈값. */
  var AD_KEYS = ["n_media", "n_query", "n_ad", "n_keyword", "n_keyword_id", "n_rank",
                 "n_campaign_type", "n_match", "n_ad_group_type", "n_contract",
                 "n_campaign", "n_ad_group", "n_ad_type", "n_network", "n_click_id", "NaPm"];
  var UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

  /* 파라미터 값은 검색어·키워드처럼 공백과 기호가 의미를 가집니다.
     HTML 에 그대로 넣지 않고 JSON 본문·URL 인코딩으로만 보내므로,
     제어문자와 태그 문자만 지우고 나머지는 보존합니다(네이버 리포트와 대조 가능하게). */
  function clean(v) {
    return String(v == null ? "" : v).trim().slice(0, 120)
      .replace(/[\u0000-\u001f\u007f<>"]/g, " ")
      .replace(/\s+/g, " ");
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
    /* n_media 없이 네이버 검색 리퍼러로만 들어온 경우도 광고 유입 후보로 봄 */
    if (!IS_AD && /(^|\.)naver\.com$/i.test(refHost()) &&
        /search\.naver|m\.search\.naver|ader\.naver/i.test(d.referrer || "")) {
      IS_AD = true;
    }
  } catch (e) {}

  function refHost() {
    try { return new URL(d.referrer).hostname; } catch (e) { return ""; }
  }

  /* ---------- 봇·헤드리스 징후 ---------- */
  function botFlags() {
    var f = 0, ua = navigator.userAgent || "";
    if (navigator.webdriver) f |= 1;                                     /* 자동화 도구 */
    if (/headlesschrome|phantomjs|puppeteer|playwright|selenium|bot\b|crawler/i.test(ua)) f |= 2;
    if (!navigator.languages || !navigator.languages.length) f |= 4;     /* 헤드리스 기본값 */
    try {
      var uad = navigator.userAgentData;
      if (uad && uad.brands && uad.brands.length) {
        var brands = uad.brands.map(function (b) { return b.brand; }).join(" ");
        if (/Chrom/i.test(brands) && !/Chrom(e|ium)\//i.test(ua)) f |= 8; /* UA-CH 불일치 */
      }
    } catch (e) {}
    return f;
  }
  var BOT = botFlags();

  /* ---------- 기기 지문(개인 식별 불가 · 화면/언어 조합 해시) ---------- */
  function fingerprint() {
    var s = [
      (w.screen && w.screen.width) || 0, (w.screen && w.screen.height) || 0,
      (w.screen && w.screen.colorDepth) || 0, w.devicePixelRatio || 1,
      navigator.language || "", (navigator.languages || []).join(","),
      (navigator.hardwareConcurrency || 0), navigator.deviceMemory || 0,
      navigator.platform || "",
      (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; } })()
    ].join("|");
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return "f" + (h >>> 0).toString(36);
  }
  var FP = fingerprint();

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
    var now = Date.now(), h = 0, dd = 0, m5 = 0;
    visits.forEach(function (v) {
      var g = now - v.t;
      if (g <= 3600e3) h++;
      if (g <= 300e3) m5++;
      if (g <= 86400e3) dd++;
    });
    return { h: h, d: dd, m: m5 };
  }

  /* ---------- 행동 측정 ---------- */
  var visMs = 0, lastVis = Date.now(), maxScroll = 0, clicks = 0;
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

  /* ---------- 로그 전송 (구글폼) ---------- */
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

  /* ---------- 2단계 수집기(Cloudflare Worker) 전송 ---------- */
  function collectorUrl() {
    if (!CFG.COLLECTOR_ON) return "";
    var u = "";
    try { u = w.SGXI_COLLECTOR_URL || ""; } catch (e) {}
    if (!u) u = CFG.COLLECTOR_URL || "";
    return /^https:\/\//i.test(u) ? u : "";
  }

  function collectorOn() { return !!collectorUrl(); }

  /* 유입 파라미터 중 수집기로 보낼 값만 추림(개인정보 없음) */
  function adParams() {
    var o = {};
    for (var k in AD) {
      if (!AD.hasOwnProperty(k)) continue;
      if (!AD[k]) continue;
      o[k] = String(AD[k]).slice(0, 120);
    }
    return o;
  }

  function send(payload) {
    var url = collectorUrl();
    if (!url) return false;
    var body;
    try { body = JSON.stringify(payload); } catch (e) { return false; }
    if (body.length > 4000) body = body.slice(0, 4000); /* 수집기 본문 상한과 맞춤 */
    try {
      if (navigator.sendBeacon) {
        var blob = null;
        try { blob = new Blob([body], { type: "text/plain;charset=UTF-8" }); } catch (e) {}
        if (blob && navigator.sendBeacon(url, blob)) return true;
        if (navigator.sendBeacon(url, body)) return true;
      }
    } catch (e) {}
    try {
      fetch(url, {
        method: "POST", body: body, keepalive: true, mode: "cors", credentials: "omit",
        headers: { "Content-Type": "text/plain;charset=UTF-8" }
      });
      return true;
    } catch (e) {}
    return false;
  }

  var seq = 0;
  function track(type, extra) {
    if (!collectorOn()) return;
    var f = freq();
    var p = {
      v: 2,
      e: type,
      rid: type === "pageview" ? rid : rid + "-" + type.charAt(0) + (++seq),
      br: rid,
      sid: sid,
      ct: Date.now(),
      path: path(),
      ref: (d.referrer || "").slice(0, 300),
      params: adParams(),
      dwell: typeof extra !== "undefined" && extra && extra.dwell != null ? extra.dwell : dwellSec(),
      scroll: maxScroll,
      clicks: clicks,
      freq: f.h + "/" + f.d,
      dev: device(),
      fp: FP,
      screen: ((w.screen && w.screen.width) || 0) + "x" + ((w.screen && w.screen.height) || 0),
      lang: (navigator.language || "").slice(0, 20),
      tz: (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; } })(),
      bot: BOT,
      reason: (extra && extra.reason) || ""
    };
    send(p);
  }

  /* ---------- 구글폼 로그(기존 방식 유지) ---------- */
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
    var now = Date.now(), b = 0, n = 0, m = 0;
    visits.forEach(function (v) {
      var g = now - v.t;
      if (g > 86400e3) return;
      if (g <= 300e3) m++;
      if (g > 3600e3) return;
      n++;
      if (v.b === 1 && !v.l) b++;
    });
    var r = [];
    if (b >= CFG.SUSPECT_BOUNCES_1H) r.push("bounce" + b + "h");
    if (n >= CFG.SUSPECT_BOUNCES_1H) r.push("visit" + n + "h");
    if (m >= CFG.SUSPECT_VISITS_5M) r.push("rapid" + m + "m5");
    if (BOT & 1) r.push("webdriver");
    if (BOT & 2) r.push("headless");
    if (BOT & 8) r.push("uach");
    return r.join("+");
  }

  /* 페이지뷰 1건을 즉시 보내고(닫기 전이라도 IP가 잡히도록),
     pagehide 에서 같은 rid 로 체류·스크롤을 덮어씀 → 수집기에서 UPSERT */
  if (IS_AD) track("pageview");

  var finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    if (!IS_AD) return;

    var dw = dwellSec();
    markBounce();
    track("pageview", { dwell: dw });

    var rs = suspectReason();
    var last = read(K.suspectAt, 0);
    if (rs && Date.now() - last > CFG.SUSPECT_COOLDOWN) {
      write(K.suspectAt, Date.now());
      log("suspect_fraud_click", rs);
      track("suspect", { reason: rs, dwell: dw });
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
      track("suspect", { reason: "honeypot" });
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
      track("suspect", { reason: "form_daily_limit" });
      return { ok: false, msg: "같은 기기에서 접수가 여러 번 확인되었습니다. 1800-8919로 연락 주시면 바로 도와드리겠습니다." };
    }
    return { ok: true };
  }

  /* 네이버 프리미엄 로그분석 전환(lead) — 키가 없으면 아무 일도 하지 않음 */
  function wcsTrans(type) {
    try {
      if (w.wcs && typeof w.wcs.trans === "function") w.wcs.trans({ type: type });
    } catch (e) {}
  }

  function lead(phone) {
    var now = Date.now();
    var leads = read(K.leads, []).filter(function (l) { return l && l.t > now - 7 * 86400e3; });
    leads.push({ t: now, h: hashPhone(phone) });
    if (leads.length > 100) leads = leads.slice(-100);
    write(K.leads, leads);

    if (myVisit) { myVisit.l = 1; myVisit.b = 0; saveVisits(); }
    log("lead", "form", { dwell: dwellSec() });
    track("lead", { dwell: dwellSec() });
    wcsTrans("lead");
  }

  /* ---------- tel: 연타 방지 + 전화 클릭 기록 ---------- */
  var telHits = [], telBlocked = 0;
  d.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href^="tel:"]') : null;
    if (!a) return;
    var now = Date.now();

    /* 한 번 연타로 판정되면 1분간 전화 버튼을 잠시 막아 실제 상담원 연결을 보호 */
    var pausedAt = read(K.telAt, 0);
    if (pausedAt && now - pausedAt < CFG.TEL_BURST_PAUSE) {
      e.preventDefault(); e.stopPropagation();
      return;
    }

    telHits = telHits.filter(function (t) { return now - t < CFG.TEL_BURST_WINDOW; });
    telHits.push(now);
    if (telHits.length > CFG.TEL_BURST_MAX) {
      e.preventDefault();
      e.stopPropagation();
      write(K.telAt, now);
      if (telBlocked < 3) {
        telBlocked++;
        log("tel_spam", "burst" + telHits.length);
        track("suspect", { reason: "tel_burst" + telHits.length });
      }
      return;
    }
    track("tel", { dwell: dwellSec() });
  }, true);

  /* ---------- 관심 CTA 클릭 기록(전환 퍼널) ---------- */
  d.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    var href = a.getAttribute("href") || "";
    if (/^tel:/i.test(href)) return;                    /* 위에서 이미 기록 */
    if (!/(^#visit|open\.kakao\.com|\/link|forms\.gle|docs\.google\.com\/forms)/i.test(href)) return;
    track("click", { dwell: dwellSec() });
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
      rid: rid,
      isAd: IS_AD,
      params: AD,
      visits1h: f.h,
      visits5m: f.m,
      visits24h: f.d,
      bounces1h: b,
      bot: BOT,
      fp: FP,
      collector: collectorOn(),
      suspect: !!(read(K.suspectAt, 0) && now - read(K.suspectAt, 0) < CFG.SUSPECT_COOLDOWN),
      suspectAt: read(K.suspectAt, 0),
      log: read(K.log, []).slice(-20).reverse(),
      player: { dwell: dwellSec(), scroll: maxScroll, clicks: clicks }
    };
  }

  w.SGXIGuard = {
    version: "2026-12-04.2",
    active: IS_AD,
    isAd: IS_AD,
    sid: sid,
    rid: rid,
    collector: collectorOn,
    gate: gate,
    lead: lead,
    stats: stats,
    hashPhone: hashPhone,
    track: track
  };
})(window, document);
