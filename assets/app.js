(function () {
  "use strict";
  // ---------- mobile header search drawer toggle (#q-toggle)
  (function () {
    var btn = document.getElementById("q-toggle");
    var hdr = document.querySelector("header.top");
    var inp = document.getElementById("q");
    if (!btn || !hdr) return;
    btn.addEventListener("click", function () {
      var open = hdr.classList.toggle("search-open");
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      if (open && inp) inp.focus();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && hdr.classList.contains("search-open")) {
        hdr.classList.remove("search-open");
        btn.setAttribute("aria-expanded", "false");
        btn.focus();
      }
    });
  })();

  // ---------- theme
  var tb = document.getElementById("theme");
  if (tb) tb.addEventListener("click", function () {
    var cur = document.documentElement.dataset.theme ||
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    var next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch (e) {}
  });

  // ---------- model query parser & multi-surface matcher (shared by #q/#q2, /models/, /leaderboard/)
  // ---------- unified search (relays + models) & inline homepage station analyzer
  var MODEL_ALIASES = {
    ds: ["deepseek"],
    zhipu: ["glm", "zhipu", "chatglm"],
    "智谱": ["glm", "zhipu", "chatglm"],
    "通义": ["qwen", "qwq"],
    "千问": ["qwen", "qwq"],
    "通义千问": ["qwen", "qwq"],
    "豆包": ["doubao", "seedance", "seedream"],
    "月之暗面": ["kimi", "moonshot"],
    kimi: ["kimi", "moonshot"],
    moonshot: ["moonshot", "kimi"],
    "海螺": ["minimax", "hailuo"],
    "即梦": ["jimeng", "seedance", "seedream"],
    "可灵": ["kling"],
    "香蕉": ["nano-banana"],
    "纳米香蕉": ["nano-banana"],
    nanobanana: ["nano-banana"],
    oai: ["gpt", "o1", "o3", "o4", "openai"],
    openai: ["openai", "gpt", "o1", "o3", "o4"],
    "文心": ["ernie"],
    "混元": ["hunyuan"]
  };
  var MODEL_PREFIX_NUM_RE = /^(ds|deepseek|gpt|claude|sonnet|opus|haiku|fable|gemini|glm|qwen|qwq|kimi|grok|doubao|minimax|codex|ernie|hunyuan|kling|seedance|seedream|flux|veo|sora|imagen)(v?\d[\d.]*[a-z]*)$/i;
  var MODEL_O_SERIES_RE = /^(o[134])([a-z]+)$/i;
  function norm(s) { return String(s || "").toLowerCase().replace(/[\s_]+/g, "-"); }
  function sepNorm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-").replace(/^-+|-+$/g, ""); }
  function compactNorm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ""); }
  function stripVDigit(s) { return String(s || "").replace(/(^|-)v(?=\d)/g, "$1"); }
  function hasSeg(s, tok) {
    if (!tok) return false;
    var pos = 0, n = tok.length;
    while ((pos = s.indexOf(tok, pos)) >= 0) {
      var leftOk = pos === 0 || s.charCodeAt(pos - 1) === 45;
      var rightPos = pos + n;
      var rightOk = rightPos === s.length || s.charCodeAt(rightPos) === 45;
      if (leftOk && rightOk) return true;
      pos += 1;
    }
    return false;
  }
  function isShortNumTrail(tok) { return /(?:^|-)v?\d{1,2}$/.test(tok); }
  function findClean(s, tok) {
    if (!tok) return -1;
    var shortNum = isShortNumTrail(tok), pos = 0, n = tok.length;
    while ((pos = s.indexOf(tok, pos)) >= 0) {
      if (!shortNum) return pos;
      var nextCode = pos + n < s.length ? s.charCodeAt(pos + n) : 0;
      if (nextCode < 48 || nextCode > 57) return pos;
      pos += 1;
    }
    return -1;
  }
  function pushUniqCand(list, seen, text, compact, boundary) {
    if (!text || seen[text]) return;
    seen[text] = 1;
    list.push({ text: text, compact: compact || "", boundary: Boolean(boundary) });
  }
  function splitRawTokens(raw) {
    var base = String(raw || "").toLowerCase().trim().split(/[\s_/,:，;|\\-]+/).filter(Boolean);
    var out = [];
    for (var i = 0; i < base.length; i++) {
      var t = base[i];
      var m1 = MODEL_PREFIX_NUM_RE.exec(t);
      if (m1) { out.push(m1[1], m1[2]); continue; }
      var m2 = MODEL_O_SERIES_RE.exec(t);
      if (m2) { out.push(m2[1], m2[2]); continue; }
      out.push(t);
    }
    return out;
  }
  function prepareModelQuery(raw) {
    var s = String(raw || "").trim();
    var rawNorm = norm(s);
    var sep = sepNorm(s);
    var compact = compactNorm(s);
    var rawTokens = splitRawTokens(s);
    var tokenGroups = [], expHeads = [];
    for (var i = 0; i < rawTokens.length; i++) {
      var tk = rawTokens[i], tSep = sepNorm(tk), tCmp = compactNorm(tk);
      if (!tSep) continue;
      var grp = [], seen = {};
      var isShortAscii = tSep.length <= 2 && /^[a-z0-9]+$/.test(tSep);
      var tCompact = (tSep === tCmp && tCmp.length >= 3) ? tCmp : "";
      pushUniqCand(grp, seen, tSep, tCompact, isShortAscii);
      var aliases = MODEL_ALIASES[tk] || MODEL_ALIASES[tSep];
      if (aliases) {
        for (var a = 0; a < aliases.length; a++) {
          var aSep = sepNorm(aliases[a]);
          pushUniqCand(grp, seen, aSep, compactNorm(aSep), false);
        }
        expHeads.push(sepNorm(aliases[0]));
      } else {
        expHeads.push(tSep);
      }
      if (/^v\d/.test(tSep)) {
        var noV = tSep.slice(1);
        pushUniqCand(grp, seen, noV, "", noV.length <= 2);
      }
      if (/^\d+(?:-\d+)+$/.test(tSep)) {
        pushUniqCand(grp, seen, "v" + tSep, "", false);
      }
      var md = /^v?(\d)(\d)$/.exec(tSep);
      if (md && (rawTokens.length > 1 || tSep.charCodeAt(0) === 118)) {
        pushUniqCand(grp, seen, md[1] + "-" + md[2], "", false);
        pushUniqCand(grp, seen, "v" + md[1] + "-" + md[2], "", false);
      }
      tokenGroups.push(grp);
    }
    var expandedSep = expHeads.join("-");
    if (expandedSep === sep) expandedSep = "";
    var expandedSepNoV = expandedSep ? stripVDigit(expandedSep) : "";
    return {
      rawNorm: rawNorm,
      sep: sep,
      compact: compact,
      tokenGroups: tokenGroups,
      expandedSep: expandedSep,
      expandedSepNoV: expandedSepNoV,
      singleShort: rawTokens.length <= 1 && sep.length <= 2 && /^[a-z0-9]+$/.test(sep)
    };
  }
  function prepModelTarget(canon, vars) {
    var m = String(canon || "").toLowerCase();
    var ms = sepNorm(m);
    var mv = stripVDigit(ms);
    var mc = compactNorm(m);
    var vList = Array.isArray(vars) ? vars : [];
    var vn = [], vs = [], vv = [], vc = [];
    for (var i = 0; i < vList.length; i++) {
      var x = String(vList[i] || "").toLowerCase();
      var xs = sepNorm(x);
      vn.push(norm(x));
      vs.push(xs);
      vv.push(stripVDigit(xs));
      vc.push(compactNorm(x));
    }
    return { m: m, ms: ms, mv: mv, mc: mc, vn: vn, vs: vs, vv: vv, vc: vc };
  }
  function matchCandInForm(cand, s, v, c) {
    if (cand.boundary) return hasSeg(s, cand.text) || (v && hasSeg(v, cand.text));
    if (findClean(s, cand.text) >= 0) return true;
    if (v && findClean(v, cand.text) >= 0) return true;
    if (cand.compact && c && findClean(c, cand.compact) >= 0) return true;
    return false;
  }
  function matchTokenGroups(groups, t) {
    var allCanon = true, allCombined = true, headMatch = false, lastPos = -1, inOrder = true;
    for (var g = 0; g < groups.length; g++) {
      var cands = groups[g], hitCanon = false, hitVar = false;
      for (var c = 0; c < cands.length; c++) {
        var cand = cands[c];
        if (matchCandInForm(cand, t.ms, t.mv, t.mc)) {
          hitCanon = true;
          var pos = findClean(t.ms, cand.text);
          if (pos < 0) pos = findClean(t.mv, cand.text);
          if (g === 0 && pos === 0) headMatch = true;
          if (pos >= 0) {
            if (pos < lastPos) inOrder = false;
            lastPos = pos;
          }
          break;
        }
      }
      if (!hitCanon) {
        allCanon = false;
        for (var k = 0; k < t.vs.length; k++) {
          for (var c2 = 0; c2 < cands.length; c2++) {
            if (matchCandInForm(cands[c2], t.vs[k], t.vv[k], t.vc[k])) {
              hitVar = true;
              break;
            }
          }
          if (hitVar) break;
        }
        if (!hitVar) { allCombined = false; break; }
      }
    }
    return { allCanon: allCanon, allCombined: allCombined, headMatch: headMatch, inOrder: inOrder };
  }
  function scoreModelTarget(t, pq, pop) {
    var n = Number(pop) || 0;
    if (!pq || !pq.sep) return -1;
    if (t.m === pq.rawNorm || (pq.sep.length >= 2 && t.ms === pq.sep)) return 1200 + n;
    if (pq.compact.length >= 3 && t.mc === pq.compact) return 1100 + n;
    if (pq.expandedSep && (t.ms === pq.expandedSep || t.mv === pq.expandedSepNoV)) return 1050 + n;
    if (!pq.singleShort && (findClean(t.m, pq.rawNorm) === 0 || findClean(t.ms, pq.sep) === 0)) return 750 + n;
    if (pq.expandedSep && (findClean(t.ms, pq.expandedSep) === 0 || (pq.expandedSepNoV && findClean(t.mv, pq.expandedSepNoV) === 0))) return 700 + n;
    if (pq.singleShort && hasSeg(t.ms, pq.sep)) return 620 + n;
    if (!pq.singleShort && (findClean(t.m, pq.rawNorm) > 0 || findClean(t.ms, pq.sep) > 0)) return 520 + n;
    if (pq.tokenGroups.length) {
      var tg = matchTokenGroups(pq.tokenGroups, t);
      if (tg.allCanon) {
        var bonus = (tg.headMatch ? 120 : 0) + (tg.inOrder ? 40 : 0) + Math.max(0, 80 - t.ms.length);
        return 300 + bonus + n;
      }
    }
    for (var k = 0; k < t.vs.length; k++) {
      if (t.vn[k] === pq.rawNorm || (pq.sep.length >= 2 && t.vs[k] === pq.sep)) return 420 + n;
      if (pq.compact.length >= 3 && t.vc[k] === pq.compact) return 400 + n;
      if (pq.expandedSep && (findClean(t.vs[k], pq.expandedSep) >= 0 || (pq.expandedSepNoV && findClean(t.vv[k], pq.expandedSepNoV) >= 0))) return 340 + n;
      if (pq.singleShort ? hasSeg(t.vs[k], pq.sep) : (findClean(t.vn[k], pq.rawNorm) >= 0 || findClean(t.vs[k], pq.sep) >= 0)) return 260 + n;
    }
    if (pq.tokenGroups.length) {
      var tg2 = tg || matchTokenGroups(pq.tokenGroups, t);
      if (tg2.allCombined) return 200 + n;
    }
    return -1;
  }
  function prepIdxItem(item) {
    if (!item._t) item._t = prepModelTarget(item.m, item.v);
    return item._t;
  }
  function score(item, pq) {
    var qObj = typeof pq === "string" ? prepareModelQuery(pq) : pq;
    return scoreModelTarget(prepIdxItem(item), qObj, item.n);
  }
  // ---------- Canonical PricingMath & Single-Source DataBus (mirrored with tools/pricing_math.py)
  var RCPricing = {
    CHAT_W_IN: 3.0,
    CHAT_W_OUT: 1.0,
    CACHE_W_READ: 0.7,
    CACHE_W_IN: 0.2,
    CACHE_W_OUT: 0.1,
    DEFAULT_ROUNDS: 50,
    DEFAULT_IN_TOK: 2400,
    DEFAULT_OUT_TOK: 600,
    DEFAULT_CACHE_PCT: 50,
    FALLBACK_CACHE_RATIO: 0.1,
    blendChat: function (pi, po) {
      if (pi == null || pi < 0) return null;
      var o = (po != null && po >= 0) ? Number(po) : Number(pi);
      return (3.0 * Number(pi) + o) / 4.0;
    },
    blendCache: function (pi, po, pc) {
      if (pi == null || pi < 0) return null;
      var i = Number(pi);
      var o = (po != null && po >= 0) ? Number(po) : i;
      var c = (typeof pc === "number" && pc >= 0) ? pc : (i * 0.1);
      return 0.7 * c + 0.2 * i + 0.1 * o;
    },
    monthlyEstimate: function (pi, po, pc, rounds, cachePct) {
      if (pi == null || pi < 0) return 0.01;
      var i = Number(pi);
      var o = (po != null && po >= 0) ? Number(po) : i;
      var c = (typeof pc === "number" && pc >= 0) ? pc : (i * 0.1);
      var rds = Math.max(1, Number(rounds || 50));
      var cp = (cachePct == null) ? 50 : Number(cachePct);
      var hit = Math.max(0, Math.min(0.95, cp / 100));
      var mIn = (rds * 30 * 2400) / 1e6;
      var mOut = (rds * 30 * 600) / 1e6;
      return Math.max(0.01, mIn * ((1 - hit) * i + hit * c) + mOut * o);
    },
    savingsPct: function (stVal, offVal) {
      if (stVal == null || offVal == null || offVal <= 0) return null;
      return Math.round((1 - Number(stVal) / Number(offVal)) * 100);
    }
  };
  window.RCPricing = RCPricing;

  var idx = null, loading = null, stIdx = null, stLoading = null, shardBus = {};
  function load() {
    if (idx) return Promise.resolve(idx);
    if (!loading) loading = fetch("/search-index.json").then(function (r) { return r.ok ? r.json() : []; }).then(function (d) {
      idx = Array.isArray(d) ? d : [];
      for (var i = 0; i < idx.length; i++) prepIdxItem(idx[i]);
      return idx;
    }, function () { idx = []; return idx; });
    return loading;
  }
  function loadStations() {
    if (stIdx) return Promise.resolve(stIdx);
    if (!stLoading) stLoading = fetch("/station-index.json").then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      var doc = d && Array.isArray(d.rows) ? d : { flagships: [], rows: [], closed: [] };
      var byDom = {};
      for (var i = 0; i < doc.rows.length; i++) byDom[doc.rows[i].d] = doc.rows[i];
      doc.byDom = byDom;
      stIdx = doc;
      return stIdx;
    }, function () { stIdx = { flagships: [], rows: [], closed: [], byDom: {} }; return stIdx; });
    return stLoading;
  }
  function loadShard(shd) {
    if (!shd) return Promise.resolve({});
    if (!shardBus[shd]) {
      shardBus[shd] = fetch("/shards/" + shd + ".json").then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; });
    }
    return shardBus[shd];
  }
  window.RCData = { getSearch: load, getStations: loadStations, getShard: loadShard };
  function money(v) {
    if (v == null) return "";
    if (v >= 1) return "¥" + (+v.toFixed(2));
    if (v >= 0.01) return "¥" + (+v.toFixed(4));
    return "¥" + (+v.toFixed(6));
  }
  function extractHost(raw) {
    var s = String(raw || "").trim();
    if (!s) return "";
    try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : ("https://" + s)).hostname.toLowerCase(); }
    catch (e) { return ""; }
  }
  function looksLikeDomain(s) {
    var h = extractHost(s);
    return Boolean(h && h.indexOf(".") > 0 && /^[a-z0-9.-]+$/.test(h));
  }
  function scoreStation(r, raw, host) {
    var d = String(r.d || "").toLowerCase(), n = String(r.n || "").toLowerCase();
    var als = (r.al || []).map(function (x) { return String(x).toLowerCase(); });
    if (d === raw || d === host || n === raw || als.indexOf(raw) >= 0 || als.indexOf(host) >= 0) return 1200 + (Number(r.sc) || 0) / 100;
    if (n && n.indexOf(raw) === 0) return 850 + (Number(r.sc) || 0) / 100;
    if (d.indexOf(raw) === 0 || (host && d.indexOf(host) === 0)) return 800 + (Number(r.sc) || 0) / 100;
    if (n && n.indexOf(raw) > 0) return 560 + (Number(r.sc) || 0) / 100;
    if (d.indexOf(raw) >= 0 || als.some(function (a) { return a.indexOf(raw) >= 0; })) return 450 + (Number(r.sc) || 0) / 100;
    return -1;
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function shortDisc(off) {
    if (off == null || !isFinite(off) || off <= 0) return "";
    if (off < 10) return "不到1折";
    if (off < 95) return (off / 10).toFixed(1) + "折";
    if (off <= 105) return "近官网价";
    return (off / 100).toFixed(1) + "倍";
  }
  function renderHomeStation(item, flagships) {
    var box = document.getElementById("home-sa");
    if (!box) return;
    box.hidden = false;
    if (item.kind === "closed") {
      var d0 = item.d;
      box.innerHTML =
        '<div class="sa-top"><div class="sa-title"><span class="badge warn">仅建档 · HTTP ' + esc(item.http) + '</span> <h3>' + esc(d0) + '</h3></div>'
        + '<div class="sa-acts"><a class="btn sm primary" href="/verify/?station=' + encodeURIComponent(d0) + '#kv-section">上传 Key 实测模型 →</a>'
        + '<a class="btn sm" href="/site/' + encodeURIComponent(d0) + '/">建档页</a>'
        + '<button type="button" class="btn sm" id="home-sa-close" aria-label="收起分析">×</button></div></div>'
        + '<p class="sa-hl">该站未公开报价接口（HTTP ' + esc(item.http) + '），无法自动核验价格；可直接上传小额 Key 实测可用模型与防掉包。</p>';
      return;
    }
    var r = item.row, name = r.n || r.d;
    var stTxt = r.st === 2 ? "已实测认证" : (r.st === 3 ? "实测未达标" : "未实测最高 B 级");
    var ageTxt = r.sh ? ("托管域名 (*." + r.sh + ")") : (r.age == null ? "未知" : (r.age < 90 ? (r.age + " 天 · 新站") : (r.age < 365 ? (Math.round(r.age / 30) + " 个月") : ((r.age / 365).toFixed(1) + " 年"))));
    var pts = (r.ok || []).slice(0, 3).map(function (t) { return '<li class="vp ok">' + esc(t) + "</li>"; }).join("")
      + (r.wn || []).slice(0, 3).map(function (w) { return '<li class="vp ' + esc(w[1] || "warn") + '">' + esc(w[0]) + "</li>"; }).join("");
    var fs = (r.fs || []).slice(0, 4).map(function (f) {
      return '<span class="pill"><em>' + esc((flagships || [])[f[0]] || ("#" + f[0])) + "</em>" + money(f[1]) + " / " + money(f[2]) + "</span>";
    }).join("");
    box.innerHTML =
      '<div class="sa-top"><div class="sa-title"><span class="gr g' + esc(r.g) + '">' + esc(r.g) + '</span> <b class="sa-score">' + esc(r.sc) + ' 分</b> '
      + '<span class="badge' + (r.st === 2 ? " ok" : (r.st === 3 ? " danger" : "")) + '">' + stTxt + '</span> <h3>' + esc(name) + '</h3> <code class="muted">' + esc(r.d) + '</code></div>'
      + '<div class="sa-acts"><a class="btn sm primary" href="/verify/?station=' + encodeURIComponent(r.d) + '#kv-section">上传 Key 测这家站 →</a>'
      + '<a class="btn sm" href="/site/' + encodeURIComponent(r.d) + '/">完整档案 →</a>'
      + '<button type="button" class="btn sm" id="home-sa-close" aria-label="收起分析">×</button></div></div>'
      + '<p class="sa-hl">' + esc(r.hl || "") + '</p>'
      + '<div class="sa-kpis">'
      + '<div><small>建站资历 / 域名</small><b class="' + (r.sh ? "danger" : (r.age >= 365 ? "ok" : "")) + '">' + esc(ageTxt) + '</b></div>'
      + '<div><small>近 30 天在线</small><b>' + (r.up == null ? "观测中" : (r.up + "%")) + '</b></div>'
      + '<div><small>防暗涨稳定性</small><b>' + esc(r.stab) + ' / 100</b></div>'
      + '<div><small>在售型号 / 分组</small><b>' + esc(r.mc) + ' 款 / ' + esc(r.gc) + ' 组</b></div>'
      + '</div>'
      + (pts ? '<ul class="sa-pts">' + pts + '</ul>' : "")
      + (fs ? '<div class="sa-fs"><span class="muted">常规主力价（¥ / 百万 token）：</span>' + fs + '</div>' : "");
  }
  var homeSaBox = document.getElementById("home-sa");
  if (homeSaBox) homeSaBox.addEventListener("click", function (e) {
    if (e.target && e.target.id === "home-sa-close") homeSaBox.hidden = true;
  });

  function bind(input, box, inlineHome) {
    if (!input || !box) return;
    var sel = -1, items = [];
    function paintResults() {
      var raw = input.value.trim();
      var pq = prepareModelQuery(raw);
      if (!pq.sep) { box.hidden = true; items = []; return; }
      if (!idx && !stIdx) {
        items = [];
        box.innerHTML = '<div class="empty">正在加载模型与站点索引…</div>';
        box.hidden = false;
        return;
      }
      var rawLow = raw.toLowerCase(), host = extractHost(raw);
      var md = idx || [], sd = stIdx || { rows: [], closed: [] };
      var stHits = [];
      (sd.rows || []).forEach(function (r) {
        var s = scoreStation(r, rawLow, host);
        if (s >= 0) stHits.push([s, { type: "station", kind: "priced", row: r, href: "/verify/?station=" + encodeURIComponent(r.d) }]);
      });
      (sd.closed || []).forEach(function (c) {
        var d = String(c[0] || "").toLowerCase();
        var s = (d === rawLow || d === host) ? 950 : (d.indexOf(rawLow) === 0 ? 640 : (d.indexOf(rawLow) >= 0 ? 340 : -1));
        if (s >= 0) stHits.push([s, { type: "station", kind: "closed", d: c[0], http: c[1], href: "/verify/?station=" + encodeURIComponent(c[0]) }]);
      });
      stHits.sort(function (a, b) { return b[0] - a[0]; });
      var mHits = [];
      for (var mi = 0; mi < md.length; mi++) {
        var ms = score(md[mi], pq);
        if (ms >= 0) mHits.push([ms, { type: "model", item: md[mi], href: "/model/" + md[mi].s + "/" }]);
      }
      mHits.sort(function (a, b) { return b[0] - a[0]; });

      var sTop = stHits.length ? stHits[0][0] : -1;
      var mTop = mHits.length ? mHits[0][0] : -1;
      var modelsFirst = !looksLikeDomain(raw) && mTop >= 700 && (sTop < 900 || rawLow.length <= 2);
      var topSt, topM;
      if (modelsFirst) {
        topM = mHits.slice(0, 7).map(function (x) { return x[1]; });
        topSt = stHits.slice(0, Math.max(3, 10 - topM.length)).map(function (x) { return x[1]; });
        items = topM.concat(topSt);
      } else {
        topSt = stHits.slice(0, 6).map(function (x) { return x[1]; });
        topM = mHits.slice(0, Math.max(4, 10 - topSt.length)).map(function (x) { return x[1]; });
        items = topSt.concat(topM);
      }
      if (looksLikeDomain(raw) && stIdx && !topSt.some(function (x) { return (x.kind === "closed" ? x.d : x.row.d) === host; })) {
        items.unshift({ type: "live", host: host, href: "/verify/?station=" + encodeURIComponent(host) + "&live=1" });
      }
      sel = items.length ? 0 : -1;
      if (!items.length) {
        if (!idx) {
          box.innerHTML = '<div class="empty">正在加载模型索引…</div>';
        } else {
          box.innerHTML = '<div class="empty">未找到匹配的中转站或模型；输入完整域名（如 api.example.com）可实时在线体检</div>';
        }
        box.hidden = false;
        return;
      }
      box.innerHTML = items.map(function (it, i) {
        var on = i === sel ? " on" : "";
        if (it.type === "live") {
          return '<a href="' + it.href + '" data-si="' + i + '" class="sug-it' + on + '"><span><span class="badge info">在线体检</span> <code>' + esc(it.host) + '</code> <small>未收录站点，现抓公开接口分析</small></span><span class="p">立即体检 →</span></a>';
        }
        if (it.type === "station") {
          if (it.kind === "closed") {
            return '<a href="' + it.href + '" data-si="' + i + '" class="sug-it' + on + '"><span><span class="badge warn">建档站</span> <b>' + esc(it.d) + '</b> <small>HTTP ' + esc(it.http) + ' 未公开价格</small></span><span class="p">查看分析 / 测 Key</span></a>';
          }
          var r = it.row, disc = shortDisc(r.off);
          return '<a href="' + it.href + '" data-si="' + i + '" class="sug-it' + on + '"><span><span class="gr g' + esc(r.g) + '">' + esc(r.g) + '</span> <b>' + esc(r.n || r.d) + '</b> <small>' + esc(r.d) + '</small></span><span class="p">' + r.sc + '分' + (disc ? " · " + disc : "") + " · 分析</span></a>";
        }
        var m = it.item;
        var p = m.p != null ? money(m.p) + " / " + money(m.o) : (m.c != null ? money(m.c) + "/次" : "");
        return '<a href="' + it.href + '" data-si="' + i + '" class="sug-it' + on + '"><span><span class="badge">模型</span> <code>' + esc(m.m) + '</code> <small>' + m.n + ' 家</small></span><span class="p">' + p + "</span></a>";
      }).join("");
      box.hidden = false;
    }
    function render() {
      var raw = input.value.trim();
      if (!raw) { box.hidden = true; items = []; return; }
      paintResults();
      if (!idx) load().then(function () { if (input.value.trim()) paintResults(); });
      if (!stIdx) loadStations().then(function () { if (input.value.trim()) paintResults(); });
    }
    function mark() {
      var as = box.querySelectorAll("a.sug-it");
      for (var i = 0; i < as.length; i++) as[i].classList.toggle("on", i === sel);
    }
    function activate(it, e) {
      if (!it) return;
      if (inlineHome && it.type === "station") {
        if (e) e.preventDefault();
        box.hidden = true;
        input.value = it.kind === "closed" ? it.d : (it.row.n || it.row.d);
        renderHomeStation(it, stIdx && stIdx.flagships);
        return;
      }
      if (!e) location.href = it.href;
    }
    box.addEventListener("click", function (e) {
      var a = e.target && e.target.closest ? e.target.closest("a.sug-it") : null;
      if (!a) return;
      var it = items[Number(a.dataset.si)];
      activate(it, e);
    });
    input.addEventListener("focus", function () { load(); loadStations(); if (input.value.trim()) render(); });
    input.addEventListener("input", render);
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { sel = Math.min(sel + 1, items.length - 1); mark(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); mark(); e.preventDefault(); }
      else if (e.key === "Enter") {
        if (items[sel]) {
          activate(items[sel], e);
          if (!inlineHome || items[sel].type !== "station") location.href = items[sel].href;
        } else if (input.value.trim() && !idx) {
          e.preventDefault();
          load().then(function () {
            paintResults();
            if (items[0]) activate(items[0], null);
          });
        }
      }
      else if (e.key === "Escape") { box.hidden = true; }
    });
    document.addEventListener("click", function (e) { if (!box.contains(e.target) && e.target !== input) box.hidden = true; });
  }
  bind(document.getElementById("q"), document.getElementById("sug"), false);
  bind(document.getElementById("q2"), document.getElementById("sug2"), true);

  // ---------- progressive table hydration (defers long-tail <tr> DOM nodes until scroll/load-more/sort/filter)
  var tblTailCache = {};
  function getTail(tid) {
    if (!tid) return null;
    if (tblTailCache[tid] !== undefined) return tblTailCache[tid];
    var sc = document.querySelector('script.tbl-tail[data-for="' + tid + '"]');
    if (!sc) { tblTailCache[tid] = null; return null; }
    try {
      var arr = JSON.parse(sc.textContent);
      tblTailCache[tid] = Array.isArray(arr) ? arr : null;
    } catch (e) { tblTailCache[tid] = null; }
    sc.remove();
    return tblTailCache[tid];
  }
  function hydrateTable(t, count) {
    if (!t || !t.id || !t.tBodies[0]) return 0;
    var tail = getTail(t.id);
    if (!tail || !tail.length) return 0;
    var n = (count === Infinity || count >= tail.length) ? tail.length : Math.max(1, count | 0);
    var chunk = tail.splice(0, n);
    var tmp = document.createElement("table");
    tmp.innerHTML = "<tbody>" + chunk.join("") + "</tbody>";
    var frag = document.createDocumentFragment();
    var tbSrc = tmp.tBodies[0];
    while (tbSrc && tbSrc.firstChild) frag.appendChild(tbSrc.firstChild);
    t.tBodies[0].appendChild(frag);
    var bar = document.querySelector('.tbl-more[data-more-for="' + t.id + '"]');
    if (bar) {
      if (!tail.length) bar.remove();
      else {
        var bStep = bar.querySelector("[data-more-step]");
        if (bStep) bStep.textContent = bStep.textContent.replace(/剩余 \d+/, "剩余 " + tail.length);
      }
    }
    if (typeof t._onHydrate === "function") t._onHydrate();
    return chunk.length;
  }
  document.addEventListener("click", function (e) {
    var b = e.target && e.target.closest ? e.target.closest(".tbl-more button") : null;
    if (!b) return;
    var bar = b.closest(".tbl-more");
    var tid = bar && bar.getAttribute("data-more-for");
    var t = tid && document.getElementById(tid);
    if (!t) return;
    var step = b.hasAttribute("data-more-all") ? Infinity : (parseInt(b.getAttribute("data-more-step"), 10) || 200);
    hydrateTable(t, step);
  });

  // ---------- sortable tables (rows may have a trailing .sub detail row)
  function groups(tbody) {
    var out = [], rows = tbody.children;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].classList.contains("sub") && out.length) out[out.length - 1].push(rows[i]);
      else out.push([rows[i]]);
    }
    return out;
  }
  function sortTable(t, col, asc) {
    hydrateTable(t, Infinity);
    var ths = t.querySelectorAll("thead th");
    Array.prototype.forEach.call(ths, function (x) { x.removeAttribute("aria-sort"); });
    ths[col].setAttribute("aria-sort", asc ? "ascending" : "descending");
    var num = ths[col].dataset.type === "n", tb = t.tBodies[0];
    var g = groups(tb);
    g.sort(function (a, b) {
      var ca = a[0].children[col], cb = b[0].children[col];
      var va = ca ? ca.dataset.v || ca.textContent : "", vb = cb ? cb.dataset.v || cb.textContent : "";
      if (num) {
        var fa = parseFloat(va), fb = parseFloat(vb);
        // >= 9e8 (no RMB price) or non-numeric ("na" = unknown): always keep at the bottom
        var ma = !(fa < 9e8), mb = !(fb < 9e8);
        if (ma !== mb) return ma ? 1 : -1;
        if (ma && mb) return (isNaN(fa) ? 1 : 0) - (isNaN(fb) ? 1 : 0) || (fa - fb) || 0;
        return asc ? fa - fb : fb - fa;
      }
      var r = String(va).localeCompare(String(vb), "zh");
      return asc ? r : -r;
    });
    var frag = document.createDocumentFragment();
    g.forEach(function (rs) { rs.forEach(function (r) { frag.appendChild(r); }); });
    tb.appendChild(frag);
  }
  Array.prototype.forEach.call(document.querySelectorAll("table.sortable"), function (t) {
    var ths = t.querySelectorAll("thead th");
    Array.prototype.forEach.call(ths, function (th, col) {
      var btn = th.querySelector("button"); if (!btn) return;
      btn.addEventListener("click", function () {
        var cur = th.getAttribute("aria-sort");
        var asc = cur ? cur !== "ascending" : th.dataset.first !== "desc";
        sortTable(t, col, asc);
      });
    });
  });

  // ---------- filters (checkbox hide + endpoint protocol chip + cache perspective toggle)
  Array.prototype.forEach.call(document.querySelectorAll(".filters"), function (bar) {
    var boxes = bar.querySelectorAll("input[data-hide]");
    var epSel = bar.querySelector("select[data-ep]");
    var modeBtns = bar.querySelectorAll("button[data-mode]");
    var scope = bar.parentNode;

    function apply(hydrate) {
      var hide = [];
      Array.prototype.forEach.call(boxes, function (b) { if (b.checked) hide.push(b.dataset.hide); });
      var wantEp = epSel ? epSel.value : "";
      if (hydrate) {
        Array.prototype.forEach.call(scope.querySelectorAll("table.qt"), function (t) { hydrateTable(t, Infinity); });
      }
      Array.prototype.forEach.call(scope.querySelectorAll("table.qt tbody tr"), function (tr) {
        var h = hide.some(function (c) { return tr.classList.contains(c); });
        if (!h && wantEp) {
          var eps = (tr.dataset.eps || "").split(",");
          if (eps.indexOf(wantEp) < 0) h = true;
        }
        tr.classList.toggle("hidden-row", h);
      });
    }
    Array.prototype.forEach.call(scope.querySelectorAll("table.qt"), function (t) { t._onHydrate = function () { apply(false); }; });
    Array.prototype.forEach.call(boxes, function (b) { b.addEventListener("change", function () { apply(true); }); });
    if (epSel) epSel.addEventListener("change", function () { apply(true); });
    Array.prototype.forEach.call(modeBtns, function (btn) {
      btn.addEventListener("click", function () {
        Array.prototype.forEach.call(scope.querySelectorAll("table.qt"), function (t) { hydrateTable(t, Infinity); });
        var mode = btn.dataset.mode;
        Array.prototype.forEach.call(modeBtns, function (b) {
          b.classList.toggle("on", b === btn);
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
        Array.prototype.forEach.call(scope.querySelectorAll("td.mix-col"), function (td) {
          var raw = mode === "cache" ? td.dataset.c : td.dataset.m;
          var num = raw ? parseFloat(raw) : NaN;
          if (isFinite(num) && num < 9e8) {
            td.dataset.v = String(num);
            td.textContent = money(num);
          } else {
            td.dataset.v = "9e9";
            td.innerHTML = '<span class="muted">—</span>';
          }
        });
        Array.prototype.forEach.call(scope.querySelectorAll("th.mix-th button"), function (hb) {
          hb.textContent = mode === "cache" ? "7:2:1 缓存价" : "3:1 综合价";
        });
        // Re-sort by the mix column ascending when switching into cache mode for instant coding cost view
        if (mode === "cache") {
          Array.prototype.forEach.call(scope.querySelectorAll("table.sortable"), function (t) {
            var ths = t.querySelectorAll("thead th");
            for (var i = 0; i < ths.length; i++) {
              if (ths[i].classList.contains("mix-th")) { sortTable(t, i, true); break; }
            }
          });
        }
      });
    });
    apply();
  });

  // ---------- lazy multi-group expander (reads compact #m-groups JSON on click)
  var mgEl = document.getElementById("m-groups"), mgData = null;
  if (mgEl) {
    try { mgData = JSON.parse(mgEl.textContent); } catch (e) { mgData = null; }
  }
  document.addEventListener("click", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest("button.gbtn") : null;
    if (!btn || !mgData) return;
    var td = btn.closest("td");
    var existing = td.querySelector("ul.glist");
    if (existing) { existing.remove(); btn.classList.remove("open"); return; }
    var rows = mgData[btn.dataset.gdom];
    if (!rows || !rows.length) return;
    var ul = document.createElement("ul");
    ul.className = "glist";
    ul.innerHTML = rows.map(function (r) {
      var cavs = (r[3] || []).map(function (c) { return '<span class="badge caveat">' + esc(c) + "</span>"; }).join(" ");
      var dsc = r[4] ? '<span class="muted">' + esc(r[4]) + "</span>" : "";
      return "<li><code>" + esc(r[0]) + "</code> <small>" + esc(r[1]) + "</small> <b>" + esc(r[2]) + "</b> " + cavs + " " + dsc + "</li>";
    }).join("");
    td.appendChild(ul);
    btn.classList.add("open");
  });

  // ---------- outbound click telemetry hook (no-op unless Plausible/Umami is configured)
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[data-out-domain]") : null;
    if (!a) return;
    var dom = a.dataset.outDomain || "", src = location.pathname;
    try {
      if (typeof window.plausible === "function") window.plausible("outbound", { props: { domain: dom, page: src } });
      if (window.umami && typeof window.umami.track === "function") window.umami.track("outbound", { domain: dom, page: src });
    } catch (err) {}
  });

  // ---------- copy buttons (submit page & scenario code boxes)
  function copyText(text, btn, label) {
    function done(ok) {
      if (!btn) return;
      btn.textContent = ok ? (btn.getAttribute("data-done") || "已复制") : "请手动复制";
      btn.classList.toggle("done", ok);
      btn.classList.toggle("is-copied", ok);
      setTimeout(function () { btn.textContent = label; btn.classList.remove("done", "is-copied"); }, 1600);
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
    } else {
      var ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta); done(ok);
    }
  }
  Array.prototype.forEach.call(document.querySelectorAll("button[data-copy]"), function (b) {
    var label = b.textContent;
    b.addEventListener("click", function () {
      var el = document.getElementById(b.dataset.copy);
      if (el) copyText(el.textContent, b, label);
    });
  });
  // literal-text copy buttons (e.g. community QQ group in footer / homepage / start / submit / about)
  Array.prototype.forEach.call(document.querySelectorAll("button[data-copy-text]"), function (b) {
    var label = b.textContent;
    b.addEventListener("click", function () { copyText(b.getAttribute("data-copy-text") || "", b, label); });
  });

  // ---------- 本地「收藏我的常用站」 (localStorage only, max 8, zero login)
  (function () {
    var KEY = "relay_favs_v1", MAX = 8;
    function read() {
      var raw = null;
      try { raw = JSON.parse(localStorage.getItem(KEY) || "[]"); } catch (e) { raw = []; }
      if (!Array.isArray(raw)) raw = [];
      var seen = {}, out = [];
      raw.forEach(function (x) {
        var d = typeof x === "string" ? x : (x && x.d);
        if (typeof d !== "string" || !/^[a-z0-9.-]{3,80}$/i.test(d) || seen[d]) return;
        seen[d] = 1;
        out.push({ d: d.toLowerCase(), n: (x && typeof x.n === "string") ? x.n.slice(0, 24) : "" });
      });
      return out.slice(0, MAX);
    }
    function write(list) {
      try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); return true; } catch (e) { return false; }
    }
    function has(list, d) { return list.some(function (x) { return x.d === d; }); }
    function cmpHref(list) { return "/compare/?s=" + list.slice(0, 4).map(function (x) { return encodeURIComponent(x.d); }).join(","); }

    var btns = document.querySelectorAll("[data-fav-btn]");
    function syncBtns() {
      var list = read();
      Array.prototype.forEach.call(btns, function (b) {
        var on = has(list, b.getAttribute("data-fav-btn"));
        b.setAttribute("aria-pressed", on ? "true" : "false");
        b.classList.toggle("on", on);
        b.textContent = on ? "★ 已收藏" : "☆ 收藏常用站";
      });
    }
    Array.prototype.forEach.call(btns, function (b) {
      b.addEventListener("click", function () {
        var d = b.getAttribute("data-fav-btn"), list = read(), msg = b.nextElementSibling;
        var say = function (t) { if (msg && msg.classList.contains("fav-msg")) { msg.textContent = t; clearTimeout(b._t); b._t = setTimeout(function () { msg.textContent = ""; }, 2400); } };
        if (has(list, d)) {
          list = list.filter(function (x) { return x.d !== d; });
          say(write(list) ? "已取消收藏" : "浏览器禁止本地保存，收藏未生效");
        } else if (list.length >= MAX) {
          say("最多收藏 " + MAX + " 家，请先在排行页取消一家");
          b.classList.remove("pop"); void b.offsetWidth; b.classList.add("pop");
          return;
        } else {
          list.push({ d: d, n: b.getAttribute("data-fav-name") || "" });
          say(write(list) ? "已收藏，可在首页和排行页顶部快速查看" : "浏览器禁止本地保存，收藏未生效");
        }
        syncBtns();
      });
    });
    syncBtns();

    var bar = document.getElementById("fav-bar");
    function rowInfo(d) {
      var tr = null;
      Array.prototype.some.call(document.querySelectorAll("table.rank td[data-dom]"), function (r) {
        if (r.getAttribute("data-dom") === d) { tr = r; return true; }
        return false;
      });
      return tr ? { n: tr.getAttribute("data-name"), g: tr.getAttribute("data-g"), disc: tr.getAttribute("data-disc"), up: tr.getAttribute("data-up") } : null;
    }
    function renderBar() {
      if (!bar) return;
      var list = read();
      if (!list.length) { bar.hidden = true; bar.innerHTML = ""; return; }
      var rich = !!document.querySelector("table.rank td[data-dom]");
      var items = list.map(function (x) {
        var info = rich ? rowInfo(x.d) : null, name = (info && info.n) || x.n || x.d;
        var meta = "";
        if (info) {
          var gk = /^[SABCD]$/.test(info.g || "") ? info.g : "x";
          meta = '<b class="gr gr-' + gk + '">' + esc(info.g || "—") + "</b>"
            + (info.disc && info.disc !== "—" ? '<span class="fav-m">' + esc(info.disc) + "</span>" : "")
            + '<span class="fav-m">' + (info.up ? "在线率 " + esc(info.up) + "%" : "在线率累积中") + "</span>";
        } else if (rich) {
          meta = '<span class="fav-m muted">暂未在排行中（可能暂时下线）</span>';
        }
        return '<li class="fav-it"><a href="/site/' + encodeURIComponent(x.d) + '/">' + esc(name) + "</a>" + meta
          + '<button type="button" class="fav-x" data-unfav="' + esc(x.d) + '" aria-label="取消收藏 ' + esc(name) + '">×</button></li>';
      }).join("");
      var acts = (rich ? "" : '<a class="btn sm" href="/stations/">去排行查看状态 →</a>')
        + (list.length >= 2 ? '<a class="btn sm primary" href="' + cmpHref(list) + '">一键对比收藏 →</a>' : "");
      bar.innerHTML = '<div class="fav-h"><b>我收藏的常用站</b><small>仅保存在本机浏览器，' + list.length + "/" + MAX + "</small></div>"
        + '<ul class="fav-list">' + items + "</ul>" + (acts ? '<div class="fav-acts">' + acts + "</div>" : "");
      bar.hidden = false;
    }
    if (bar) {
      bar.addEventListener("click", function (e) {
        var x = e.target && e.target.closest ? e.target.closest("[data-unfav]") : null;
        if (!x) return;
        var d = x.getAttribute("data-unfav");
        write(read().filter(function (it) { return it.d !== d; }));
        renderBar();
        var nx = bar.querySelector("[data-unfav]");
        if (nx) nx.focus();
      });
      renderBar();
    }
    window.addEventListener("storage", function (e) { if (e.key === KEY) { syncBtns(); renderBar(); } });
  })();

  // ---------- station page: 人民币价格视角 <-> 原始倍率与公式视角 (pure CSS class toggle, no DOM rebuild)
  Array.prototype.forEach.call(document.querySelectorAll(".filters .view-bar"), function (vb) {
    var scope = vb.parentNode.parentNode, vbtns = vb.querySelectorAll("button[data-view]");
    Array.prototype.forEach.call(vbtns, function (btn) {
      btn.addEventListener("click", function () {
        scope.classList.toggle("view-ratio", btn.dataset.view === "ratio");
        Array.prototype.forEach.call(vbtns, function (b) {
          b.classList.toggle("on", b === btn);
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
      });
    });
  });

  // ---------- sticky jump bar: mark the chapter currently in view (aria-current), safe with content-visibility:auto
  var tocLinks = Array.prototype.slice.call(document.querySelectorAll(".toc-bar a[data-toc]"));
  if (tocLinks.length) {
    var tocPairs = tocLinks.map(function (a) {
      var h = document.getElementById(a.dataset.toc);
      var box = h && (h.closest ? h.closest(".sec-block") : null) || h;
      return box ? { a: a, box: box } : null;
    }).filter(Boolean);
    var tocRaf = 0;
    var tocMark = function () {
      tocRaf = 0;
      var cur = null, thresh = window.innerHeight * 0.35;
      if (window.scrollY > 40) {
        for (var i = 0; i < tocPairs.length; i++) {
          var r = tocPairs[i].box.getBoundingClientRect();
          if (r.height > 0 && r.top <= thresh) cur = tocPairs[i].a;
        }
      }
      tocLinks.forEach(function (a) {
        var on = a === cur;
        a.classList.toggle("on", on);
        if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
      });
    };
    var tocSched = function () { if (!tocRaf) tocRaf = requestAnimationFrame(tocMark); };
    window.addEventListener("scroll", tocSched, { passive: true });
    window.addEventListener("resize", tocSched, { passive: true });
    tocMark();
  }

  // ---------- generic accessible tabs ([data-tabs] > [role=tablist] > button[role=tab] + [role=tabpanel])
  Array.prototype.forEach.call(document.querySelectorAll("[data-tabs]"), function (box) {
    var tabs = Array.prototype.slice.call(box.querySelectorAll(':scope > .tab-list > [role="tab"]'));
    function pick(t, focus) {
      tabs.forEach(function (b) {
        var on = b === t;
        b.setAttribute("aria-selected", on ? "true" : "false");
        b.tabIndex = on ? 0 : -1;
        b.classList.toggle("on", on);
        var p = document.getElementById(b.getAttribute("aria-controls"));
        if (p) {
          p.hidden = !on;
          if (on) {
            p.classList.remove("tab-in");
            void p.offsetWidth;
            p.classList.add("tab-in");
            if (bubbleApi && bubbleApi.redraw && p.querySelector("#bubble-chart")) {
              setTimeout(bubbleApi.redraw, 0);
            }
          }
        }
      });
      if (focus) t.focus();
    }
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () { pick(t, false); });
      t.addEventListener("keydown", function (e) {
        var n = tabs.length, j = -1;
        if (e.key === "ArrowRight") j = (i + 1) % n;
        else if (e.key === "ArrowLeft") j = (i - 1 + n) % n;
        else if (e.key === "Home") j = 0;
        else if (e.key === "End") j = n - 1;
        if (j < 0) return;
        e.preventDefault();
        pick(tabs[j], true);
      });
    });
  });

  // ---------- generic floating tooltip for [data-tip] (chart bars, pills, client chips)
  var tipEl = null, tipFor = null;
  function tipShow(el) {
    var text = el.getAttribute("data-tip");
    if (!text) return;
    if (!tipEl) {
      tipEl = document.createElement("div");
      tipEl.className = "tipf";
      tipEl.setAttribute("role", "tooltip");
      tipEl.id = "tipf";
      document.body.appendChild(tipEl);
    }
    tipFor = el;
    tipEl.textContent = text;
    tipEl.classList.add("on");
    var r = el.getBoundingClientRect(), tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    var x = Math.max(6, Math.min(window.innerWidth - tw - 6, r.left + r.width / 2 - tw / 2));
    var y = r.top - th - 8;
    if (y < 6) y = r.bottom + 8;
    tipEl.style.left = x + "px";
    tipEl.style.top = y + "px";
    el.setAttribute("aria-describedby", "tipf");
  }
  function tipHide() {
    if (tipEl) tipEl.classList.remove("on");
    if (tipFor) tipFor.removeAttribute("aria-describedby");
    tipFor = null;
  }
  function tipTarget(e) { return e.target && e.target.closest ? e.target.closest("[data-tip]") : null; }
  document.addEventListener("mouseover", function (e) { var t = tipTarget(e); if (t && t !== tipFor) tipShow(t); else if (!t && tipFor) tipHide(); });
  document.addEventListener("focusin", function (e) { var t = tipTarget(e); if (t) tipShow(t); });
  document.addEventListener("focusout", tipHide);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") tipHide(); });
  window.addEventListener("scroll", tipHide, { passive: true });

  // ---------- /stations/ 「省钱 vs 靠谱」 bubble map (inline #bubble-data, no network fetch)
  var bubbleApi = null;
  (function () {
    var svg = document.getElementById("bubble-chart"), src = document.getElementById("bubble-data");
    var wrap = document.getElementById("bubble-wrap"), card = document.getElementById("bb-card");
    if (!svg || !src || !wrap || !card) return;
    var data;
    try { data = JSON.parse(src.textContent); } catch (e) { return; }
    var ix = {};
    (data.cols || []).forEach(function (c, i) { ix[c] = i; });
    var rows = (data.rows || []).filter(function (r) { return isFinite(r[ix.x]) && isFinite(r[ix.s]); });
    if (!rows.length) { wrap.hidden = true; return; }
    var NS = "http://www.w3.org/2000/svg", SPLIT_X = 50, SPLIT_Y = 65;
    var sMin = Math.min.apply(null, rows.map(function (r) { return r[ix.s]; })), sMax = Math.max.apply(null, rows.map(function (r) { return r[ix.s]; }));
    var Y0 = Math.max(0, Math.min(SPLIT_Y - 15, Math.floor((sMin - 3) / 10) * 10)), Y1 = sMax >= 78 ? 100 : 80;
    var want = [], pts = [], drawOrder = [], order = [], cur = -1, W = 800, H = 460, M = { l: 44, r: 14, t: 18, b: 40 };
    var GRADE_COL = { S: "#7c3aed", A: "#059669", B: "#0284c7", C: "#d97706", D: "#dc2626" };
    var cvs = document.createElement("canvas");
    cvs.className = "bb-cvs";
    cvs.setAttribute("aria-hidden", "true");
    wrap.insertBefore(cvs, card);
    function g(r, c) { return r[ix[c]]; }
    function disc(p) {
      if (p == null) return "暂无统一比价基线";
      if (p < 10) return "不到官网 1 折";
      if (p < 95) return "约官网 " + (p / 10).toFixed(1) + " 折";
      if (p <= 105) return "约等于官网价";
      return "高于官网（约 " + (p / 100).toFixed(1) + " 倍）";
    }
    function age(d) { return d == null ? "开站时长未知" : (d >= 365 ? "开站 " + (d / 365).toFixed(1) + " 年" : "开站 " + d + " 天"); }
    function px(v) { return M.l + (W - M.l - M.r) * v / 100; }
    function py(v) { return M.t + (H - M.t - M.b) * (1 - (v - Y0) / (Y1 - Y0)); }
    function el(tag, attrs, text) {
      var n = document.createElementNS(NS, tag);
      for (var k in attrs) n.setAttribute(k, attrs[k]);
      if (text != null) n.textContent = text;
      return n;
    }
    function matches(r) {
      if (!want.length) return true;
      var toks = " " + (g(r, "f") || "") + " ";
      return want.every(function (t) { return toks.indexOf(" " + t + " ") >= 0; });
    }
    function paintDots() {
      var ctx = cvs.getContext && cvs.getContext("2d");
      if (!ctx) return;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var pw = Math.round(W * dpr), ph = Math.round(H * dpr);
      if (cvs.width !== pw || cvs.height !== ph) { cvs.width = pw; cvs.height = ph; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      var cs = getComputedStyle(document.documentElement);
      var surf = (cs.getPropertyValue("--surface") || "#ffffff").trim();
      var ink = (cs.getPropertyValue("--ink") || "#0f172a").trim();
      var filt = want.length > 0;
      for (var k = 0; k < drawOrder.length; k++) {
        var i = drawOrder[k], pt = pts[i];
        if (!pt || i === cur) continue;
        if (filt && !pt.ok) {
          ctx.globalAlpha = 0.1;
          ctx.fillStyle = pt.col;
          ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r, 0, 6.2832); ctx.fill();
        } else {
          ctx.globalAlpha = filt ? 0.92 : 0.72;
          ctx.fillStyle = pt.col;
          ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r, 0, 6.2832); ctx.fill();
          ctx.strokeStyle = filt ? ink : surf;
          ctx.lineWidth = filt ? 1.1 : 0.9;
          ctx.stroke();
        }
      }
      if (cur >= 0 && pts[cur]) {
        var cp = pts[cur];
        ctx.globalAlpha = 1;
        ctx.fillStyle = cp.col;
        ctx.beginPath(); ctx.arc(cp.x, cp.y, cp.r + 1.5, 0, 6.2832); ctx.fill();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    function draw() {
      var cw = wrap.clientWidth || 800;
      W = Math.max(320, Math.min(820, cw));
      H = W < 520 ? Math.round(W * 0.95) : Math.round(W * 0.56);
      M = W < 520 ? { l: 34, r: 8, t: 14, b: 36 } : { l: 44, r: 14, t: 18, b: 40 };
      svg.setAttribute("viewBox", "0 0 " + W + " " + H);
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      var small = W < 520, x0 = px(0), x1 = px(100), xm = px(SPLIT_X), y0 = py(Y0), y1 = py(Y1), ym = py(SPLIT_Y);
      var zones = [
        ["bq tr", xm, y1, x1 - xm, ym - y1, "既靠谱又便宜 · 优先看", x1 - 6, y1 + 16, "end"],
        ["bq tl", x0, y1, xm - x0, ym - y1, "稳但偏贵", x0 + 6, y1 + 16, "start"],
        ["bq br", xm, ym, x1 - xm, y0 - ym, "低价但需慎选", x1 - 6, y0 - 8, "end"],
        ["bq bl", x0, ym, xm - x0, y0 - ym, "又贵又不稳 · 避坑", x0 + 6, y0 - 8, "start"]
      ];
      zones.forEach(function (z) {
        svg.appendChild(el("rect", { "class": z[0], x: z[1], y: z[2], width: z[3], height: z[4] }));
        svg.appendChild(el("text", { "class": "bq-t " + z[0].split(" ")[1], x: z[6], y: z[7], "text-anchor": z[8] }, small ? z[5].split(" · ")[0] : z[5]));
      });
      [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].filter(function (v) { return v >= Y0 && v <= Y1; }).forEach(function (v) {
        svg.appendChild(el("line", { "class": "bb-grid", x1: x0, x2: x1, y1: py(v), y2: py(v) }));
        svg.appendChild(el("text", { "class": "bb-tick", x: x0 - 6, y: py(v) + 4, "text-anchor": "end" }, String(v)));
      });
      svg.appendChild(el("line", { "class": "bb-split", x1: xm, x2: xm, y1: y1, y2: y0 }));
      svg.appendChild(el("line", { "class": "bb-split", x1: x0, x2: x1, y1: ym, y2: ym }));
      svg.appendChild(el("text", { "class": "bb-ax", x: x0, y: H - 10, "text-anchor": "start" }, "← 偏贵"));
      svg.appendChild(el("text", { "class": "bb-ax", x: (x0 + x1) / 2, y: H - 10, "text-anchor": "middle" }, small ? "便宜程度" : "便宜程度（比全网多少同行便宜）"));
      svg.appendChild(el("text", { "class": "bb-ax", x: x1, y: H - 10, "text-anchor": "end" }, "更省钱 →"));
      svg.appendChild(el("text", { "class": "bb-ax", x: 0, y: 0, "text-anchor": "middle", transform: "translate(11," + ((y0 + y1) / 2) + ") rotate(-90)" }, "靠谱程度 ↑"));
      pts = new Array(rows.length);
      drawOrder = rows.map(function (r, i) { return i; }).sort(function (a, b) { return g(rows[b], "m") - g(rows[a], "m"); });
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i], m = +g(r, "m") || 0;
        var gr = String(g(r, "g")).replace(/[^A-Za-z]/g, "") || "x";
        pts[i] = {
          x: px(Math.max(0, Math.min(100, g(r, "x")))),
          y: py(Math.max(Y0, Math.min(Y1, g(r, "s")))),
          r: Math.min(small ? 6.5 : 9, 2.6 + Math.sqrt(m) / 3.2),
          col: GRADE_COL[gr] || "#94a3b8",
          ok: true
        };
      }
      order = rows.map(function (r, i) { return i; }).sort(function (a, b) { return g(rows[a], "x") - g(rows[b], "x") || g(rows[b], "s") - g(rows[a], "s"); });
      applyWant();
      if (cur >= 0) mark(cur);
    }
    function applyWant() {
      var n = 0;
      for (var i = 0; i < rows.length; i++) {
        var ok = matches(rows[i]);
        if (pts[i]) pts[i].ok = ok;
        if (ok) n++;
      }
      svg.classList.toggle("filtering", want.length > 0);
      paintDots();
      return n;
    }
    function show(i) {
      var r = rows[i], pt = pts[i];
      if (!r || !pt) return;
      var up = g(r, "u");
      card.innerHTML = "<b>" + esc(g(r, "n")) + "</b><small>" + esc(g(r, "d")) + "</small>" +
        '<span class="bb-row"><span class="gr gr-' + esc(String(g(r, "g")).replace(/[^A-Za-z]/g, "") || "x") + '">' + esc(g(r, "g")) + "</span> 综合靠谱分 <b>" + Math.round(g(r, "s")) + "</b></span>" +
        '<span class="bb-row">' + esc(disc(g(r, "o"))) + " · 比全网 " + Math.round(g(r, "x")) + "% 同行便宜</span>" +
        '<span class="bb-row">' + esc(age(g(r, "a"))) + " · " + (up == null ? "在线率累积中" : "近 30 天在线 " + up + "%") + "</span>" +
        '<span class="bb-go">点击或回车打开站点档案 →</span>';
      card.hidden = false;
      var sb = svg.getBoundingClientRect(), wb = wrap.getBoundingClientRect();
      var sx = sb.width / W, sy = sb.height / H;
      var x = sb.left - wb.left + pt.x * sx, y = sb.top - wb.top + pt.y * sy;
      var w = card.offsetWidth, h = card.offsetHeight;
      var left = Math.max(4, Math.min(wb.width - w - 4, x - w / 2));
      var top = y - h - pt.r * sy - 10 < 0 ? y + pt.r * sy + 10 : y - h - pt.r * sy - 10;
      card.style.left = left + "px";
      card.style.top = top + "px";
    }
    function mark(i) {
      cur = i;
      paintDots();
      if (i < 0 || !pts[i]) { card.hidden = true; return; }
      show(i);
    }
    function hitIndex(e) {
      var sb = svg.getBoundingClientRect();
      if (!sb.width || !sb.height) return -1;
      var mx = (e.clientX - sb.left) * W / sb.width;
      var my = (e.clientY - sb.top) * H / sb.height;
      var filt = want.length > 0, best = -1, bestD2 = 1e9;
      for (var k = drawOrder.length - 1; k >= 0; k--) {
        var i = drawOrder[k], pt = pts[i];
        if (!pt || (filt && !pt.ok)) continue;
        var dx = mx - pt.x, dy = my - pt.y, lim = pt.r + 3;
        var d2 = dx * dx + dy * dy;
        if (d2 <= lim * lim && d2 < bestD2) { best = i; bestD2 = d2; if (d2 <= pt.r * pt.r) break; }
      }
      return best;
    }
    svg.addEventListener("mousemove", function (e) {
      var i = hitIndex(e);
      svg.style.cursor = i >= 0 ? "pointer" : "";
      if (i !== cur) mark(i);
    });
    svg.addEventListener("mouseleave", function () { svg.style.cursor = ""; if (document.activeElement !== svg) mark(-1); });
    svg.addEventListener("click", function (e) {
      var i = hitIndex(e);
      if (i >= 0) location.href = "/site/" + encodeURIComponent(g(rows[i], "d")) + "/";
    });
    if (tb) tb.addEventListener("click", function () { setTimeout(paintDots, 0); });
    svg.addEventListener("keydown", function (e) {
      var vis = order.filter(function (i) { return matches(rows[i]); });
      if (!vis.length) return;
      var pos = vis.indexOf(cur), step = e.shiftKey ? 10 : 1, nx = null;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") nx = vis[pos < 0 ? 0 : Math.min(vis.length - 1, pos + step)];
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") nx = vis[pos < 0 ? vis.length - 1 : Math.max(0, pos - step)];
      else if (e.key === "Home") nx = vis[0];
      else if (e.key === "End") nx = vis[vis.length - 1];
      else if (e.key === "Enter" && cur >= 0) { location.href = "/site/" + encodeURIComponent(g(rows[cur], "d")) + "/"; return; }
      else if (e.key === "Escape") { mark(-1); return; }
      if (nx == null) return;
      e.preventDefault();
      mark(nx);
    });
    svg.addEventListener("blur", function () { mark(-1); });
    var rt = null;
    window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(draw, 150); });
    draw();
    wrap.classList.add("ready");
    bubbleApi = {
      filter: function (w) { want = w.slice(); var n = applyWant(); if (cur >= 0 && !matches(rows[cur])) mark(-1); return n; },
      redraw: function () { draw(); }
    };
  })();

  // ---------- /stations/ multi-facet filter (AND across pressed chips) + live counter
  var facets = document.getElementById("facets");
  if (facets) {
    var rankT = document.getElementById("st-rank-tbl") || facets.parentNode.querySelector("table.rank");
    var fchips = facets.querySelectorAll("button.chip[data-f]");
    var fcount = document.getElementById("facet-count");
    var applyFacets = function () {
      var want = [];
      Array.prototype.forEach.call(fchips, function (c) { if (c.getAttribute("aria-pressed") === "true") want.push(c.dataset.f); });
      var runFilter = function () {
        var shown = 0, total = 0;
        if (rankT) Array.prototype.forEach.call(rankT.tBodies[0].rows, function (tr) {
          var td = tr.querySelector("td[data-f]");
          if (!td) return;
          total++;
          var toks = " " + td.dataset.f + " ";
          var ok = want.every(function (t) { return toks.indexOf(" " + t + " ") >= 0; });
          tr.classList.toggle("hidden-row", !ok);
          if (ok) shown++;
        });
        var fullTotal = Number(facets.dataset.total) || total;
        if (fcount) {
          fcount.textContent = want.length
            ? ("当前显示 " + shown + " / " + total + " 家站点" + (!shown ? "，没有同时满足的站点，试试减少条件" : ""))
            : ("当前显示 " + fullTotal + " / " + fullTotal + " 家站点");
        }
        facets.classList.toggle("active", want.length > 0);
        if (bubbleApi) bubbleApi.filter(want);
      };
      if (want.length && rankT) {
        hydrateTable(rankT, Infinity);
        if (typeof window.RCStationsHydrateAll === "function") {
          window.RCStationsHydrateAll().then(runFilter);
          return;
        }
      }
      runFilter();
    };
    Array.prototype.forEach.call(fchips, function (c) {
      c.addEventListener("click", function () {
        c.setAttribute("aria-pressed", c.getAttribute("aria-pressed") === "true" ? "false" : "true");
        applyFacets();
      });
    });
    var freset = document.getElementById("facet-reset");
    if (freset) freset.addEventListener("click", function () {
      Array.prototype.forEach.call(fchips, function (c) { c.setAttribute("aria-pressed", "false"); });
      applyFacets();
    });
  }

  // ---------- /stations/ compare checkboxes -> unified CompareStore (mkt_cmp) + cmp-bar compat -> /compare/?s=dom1,dom2
  var cmpBar = document.getElementById("cmp-bar");
  if (cmpBar) {
    var CMP_MAX = 4, picked = [], pickedNames = {};
    try {
      var savedCmp = JSON.parse(localStorage.getItem("mkt_cmp") || "[]");
      if (Array.isArray(savedCmp)) picked = savedCmp.slice(0, CMP_MAX);
    } catch (e) {}
    var cmpGo = document.getElementById("cmp-go"), cmpN = document.getElementById("cmp-n");
    var cmpNames = document.getElementById("cmp-names"), cmpMsg = document.getElementById("cmp-msg");
    var updCmp = function (skipStore) {
      if (!skipStore) {
        try { localStorage.setItem("mkt_cmp", JSON.stringify(picked.slice(0, CMP_MAX))); } catch (e) {}
      }
      cmpN.textContent = String(picked.length);
      cmpNames.textContent = picked.map(function (d) { return pickedNames[d] || d; }).join("、");
      cmpBar.hidden = true; // Unified global cmp-dock takes over visual bar so there are never 2 stacked bars
      if (picked.length >= 2) {
        cmpGo.href = "/compare/?s=" + picked.map(encodeURIComponent).join(",");
        cmpGo.removeAttribute("aria-disabled");
        cmpMsg.textContent = "";
      } else {
        cmpGo.href = "/compare/";
        cmpGo.setAttribute("aria-disabled", "true");
        cmpMsg.textContent = picked.length ? "再选 1 家即可对比" : "";
      }
      if (!skipStore && typeof window.RCSyncGlobalCmp === "function") window.RCSyncGlobalCmp();
    };
    window._syncStationsCmpChecks = function (list) {
      picked = Array.isArray(list) ? list.slice(0, CMP_MAX) : [];
      Array.prototype.forEach.call(document.querySelectorAll("input[data-cmp]"), function (cb) {
        cb.checked = picked.indexOf(cb.dataset.cmp) >= 0;
        if (cb.checked && cb.dataset.name) pickedNames[cb.dataset.cmp] = cb.dataset.name;
      });
      updCmp(true);
    };
    Array.prototype.forEach.call(document.querySelectorAll("input[data-cmp]"), function (cb) {
      if (picked.indexOf(cb.dataset.cmp) >= 0) { cb.checked = true; pickedNames[cb.dataset.cmp] = cb.dataset.name; }
      else if (cb.checked && picked.length < CMP_MAX) { picked.push(cb.dataset.cmp); pickedNames[cb.dataset.cmp] = cb.dataset.name; }
      else cb.checked = false;
    });
    document.addEventListener("change", function (e) {
      var cb = e.target;
      if (!cb || !cb.matches || !cb.matches("input[data-cmp]")) return;
      var d = cb.dataset.cmp;
      if (cb.checked) {
        if (picked.length >= CMP_MAX) {
          cb.checked = false;
          cmpMsg.textContent = "最多并排对比 4 家，请先取消一家";
          return;
        }
        if (picked.indexOf(d) < 0) picked.push(d);
        pickedNames[d] = cb.dataset.name;
      } else {
        picked = picked.filter(function (x) { return x !== d; });
      }
      updCmp();
    });
    cmpGo.addEventListener("click", function (e) { if (cmpGo.getAttribute("aria-disabled")) e.preventDefault(); });
    document.getElementById("cmp-clear").addEventListener("click", function () {
      Array.prototype.forEach.call(document.querySelectorAll("input[data-cmp]"), function (cb) { cb.checked = false; });
      picked = []; updCmp();
    });
    updCmp();
  }

  // ---------- submit form generator (local only, supports Email + GitHub Issue dual channel)
  var form = document.getElementById("sub-form");
  if (form) {
    var out = document.getElementById("sub-out"), err = document.getElementById("sub-err");
    var mail = document.getElementById("sub-mail"), gh = document.getElementById("sub-gh"), copyBtn = document.getElementById("sub-copy");
    var status = document.getElementById("sub-status");
    var copyLabel = copyBtn.textContent;
    function normDomain(s) {
      s = (s || "").trim().toLowerCase().replace(/^https?:\/\//, "").split(/[\/?#:]/)[0].replace(/^www\./, "");
      return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(s) ? s : "";
    }
    function fail(msg, field) {
      err.textContent = msg; err.hidden = false;
      if (field) { field.setAttribute("aria-invalid", "true"); field.focus(); }
    }
    form.addEventListener("input", function (e) {
      if (e.target.removeAttribute) e.target.removeAttribute("aria-invalid");
      err.hidden = true;
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var f = form.elements, d = normDomain(f.domain.value), p = f.pricing.value.trim(), r = f.ratio.value.trim();
      if (!d) return fail("请填写有效的站点域名，例如 example.com", f.domain);
      if (p && !/^https?:\/\/[^\s\/]+\.[^\s\/]+\//i.test(p + "/")) return fail("价格接口地址需以 http:// 或 https:// 开头", f.pricing);
      if (r && !(parseFloat(r) > 0 && isFinite(r))) return fail("充值比例应为正数，例如 1 或 7.2", f.ratio);
      var kind = f.kind.value;
      var lines = [
        "### 请求类型", kind, "", "### 站点域名", d, "",
        "### 价格接口地址", p || ("https://" + d + "/api/pricing（默认）"), "",
        "### 充值比例（元 / 1 美元额度）", r || "未填写（以 /api/status 公开设置为准）", "",
        "### 备注与证据", f.note.value.trim() || "无", "",
        "---", "提交时间：" + new Date().toISOString(), "来源页面：" + location.href
      ];
      var text = lines.join("\n"), subject = "[" + kind + "] " + d;
      var email = form.dataset.email || "", ghBase = form.dataset.gh || "";
      out.textContent = text; out.hidden = false;
      out.classList.remove("show"); void out.offsetWidth; out.classList.add("show");
      copyBtn.disabled = false;
      if (email) {
        mail.href = "mailto:" + email + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(text);
        mail.removeAttribute("aria-disabled"); mail.removeAttribute("tabindex");
      }
      if (gh && ghBase) {
        var sep = ghBase.indexOf("?") >= 0 ? "&" : "?";
        gh.href = ghBase + sep + "title=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(text);
        gh.removeAttribute("aria-disabled"); gh.removeAttribute("tabindex");
      }
      status.textContent = email ? "已生成，可邮件发送、发 GitHub Issue 或复制" : "已生成，请复制模板";
    });
    mail.addEventListener("click", function (e) { if (mail.getAttribute("aria-disabled")) e.preventDefault(); });
    if (gh) gh.addEventListener("click", function (e) { if (gh.getAttribute("aria-disabled")) e.preventDefault(); });
    copyBtn.addEventListener("click", function () { copyText(out.textContent, copyBtn, copyLabel); });
  }

  // ---------- 1-click inline live price check via POST /api/analyze
  document.addEventListener("click", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest("button[data-live-check]") : null;
    if (!btn || btn.disabled) return;
    var dom = btn.getAttribute("data-live-check");
    var fIdx = btn.getAttribute("data-live-idx");
    var snapIn = parseFloat(btn.getAttribute("data-live-in") || "");
    if (!dom) return;
    btn.disabled = true;
    btn.textContent = "核价中…";
    fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: dom })
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (res) {
        var td = btn.parentElement;
        if (!res.ok || !res.data || !res.data.reachable) {
          btn.disabled = false;
          btn.textContent = "不可达 · 重试";
          return;
        }
        var d = res.data;
        var ms = d.pricing_ms || d.status_ms || 0;
        var hit = null;
        if (fIdx !== null && fIdx !== "" && Array.isArray(d.flagships)) {
          var want = Number(fIdx);
          d.flagships.forEach(function (row) { if (row[0] === want) hit = row; });
        }
        var html = "";
        if (hit && isFinite(snapIn) && snapIn > 0) {
          var diffPct = Math.abs((hit[1] - snapIn) / snapIn) * 100;
          if (diffPct <= 3) {
            html = '<span class="badge ok">✓ 实时一致</span> <small>' + ms + 'ms</small>';
          } else {
            html = '<span class="badge warn">实时 ' + money(hit[1]) + '</span> <small>' + (hit[1] > snapIn ? "涨" : "降") + Math.round(diffPct) + '%</small>';
          }
        } else if (hit) {
          html = '<span class="badge ok">实时 ' + money(hit[1]) + '</span> <small>' + ms + 'ms</small>';
        } else {
          html = '<span class="badge ok">✓ 在线</span> <small>' + d.model_count + '款 · ' + ms + 'ms</small>';
        }
        if (td) td.innerHTML = html;
      }, function () {
        btn.disabled = false;
        btn.textContent = "核价失败 · 重试";
      });
  });

  // ---------- Consumer Model Advantage Board scenario tabs
  var msWrap = document.getElementById("model-showcase");
  if (msWrap) {
    var msTabs = Array.prototype.slice.call(msWrap.querySelectorAll("button[data-ms-tab]"));
    var msCards = Array.prototype.slice.call(msWrap.querySelectorAll(".ms-card"));
    msWrap.addEventListener("click", function (e) {
      var tab = e.target && e.target.closest ? e.target.closest("button[data-ms-tab]") : null;
      if (!tab) return;
      var want = tab.getAttribute("data-ms-tab") || "all";
      msTabs.forEach(function (b) {
        var on = b === tab;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      msCards.forEach(function (c) {
        if (want === "all") { c.hidden = false; return; }
        var tags = (c.getAttribute("data-ms-tags") || "").split(/\s+/);
        c.hidden = tags.indexOf(want) < 0;
      });
    });
  }

  // ---------- Compact tabbed leaderboard tables on `/` & `/models/`
  Array.prototype.forEach.call(document.querySelectorAll("[data-lbtab-root]"), function (root) {
    var btns = Array.prototype.slice.call(root.querySelectorAll("button[data-lbtab]"));
    var panels = Array.prototype.slice.call(root.querySelectorAll("[data-lbpanel]"));
    root.addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest("button[data-lbtab]") : null;
      if (!btn) return;
      var want = btn.getAttribute("data-lbtab");
      btns.forEach(function (b) {
        var on = b === btn;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      panels.forEach(function (p) { p.hidden = p.getAttribute("data-lbpanel") !== want; });
    });
  });

  // ---------- Unified Master Leaderboard Hub (`/leaderboard/`)
  var lbHub = document.getElementById("lb-hub");
  if (lbHub) {
    var lbTbl = lbHub.querySelector("table.lb-master");
    var lbViewBtns = Array.prototype.slice.call(lbHub.querySelectorAll("button[data-lb-view]"));
    var lbOpen = lbHub.querySelector("#lb-f-open");
    var lbPriced = lbHub.querySelector("#lb-f-priced");
    var lbCreator = lbHub.querySelector("#lb-f-creator");
    var lbSearch = lbHub.querySelector("#lb-f-q");
    var lbCnt = lbHub.querySelector("#lb-cnt");
    var lbCurView = lbHub.getAttribute("data-view") || "all";

    function applyLbFilters() {
      if (!lbTbl || !lbTbl.tBodies[0]) return;
      var wantOpen = !!(lbOpen && lbOpen.checked);
      var wantPriced = !!(lbPriced && lbPriced.checked);
      var wantCr = lbCreator ? lbCreator.value : "";
      var qRaw = lbSearch ? lbSearch.value.trim() : "";
      var pq = qRaw ? prepareModelQuery(qRaw) : null;
      var gs = groups(lbTbl.tBodies[0]);
      var visCols = 0;
      Array.prototype.forEach.call(lbTbl.querySelectorAll("thead th"), function (th) {
        if (getComputedStyle(th).display !== "none") visCols++;
      });
      var shown = 0;
      gs.forEach(function (pair) {
        var tr = pair[0], sub = pair[1];
        var ok = true;
        if (wantOpen && tr.dataset.open !== "1") ok = false;
        if (ok && wantPriced && tr.dataset.priced !== "1") ok = false;
        if (ok && wantCr && tr.dataset.creator !== wantCr) ok = false;
        if (ok && lbCurView === "coding" && tr.dataset.coding !== "1") ok = false;
        if (ok && lbCurView === "market" && tr.dataset.market !== "1") ok = false;
        if (ok && pq && pq.sep) {
          if (!tr._mt) tr._mt = prepModelTarget(tr.dataset.q || "", []);
          if (scoreModelTarget(tr._mt, pq, 0) < 0) ok = false;
        }
        tr.hidden = !ok;
        if (ok) {
          shown++;
          if (tr.children[0]) tr.children[0].textContent = String(shown);
        }
        if (sub) {
          if (!ok) sub.hidden = true;
          else sub.hidden = tr.getAttribute("data-exp-open") !== "1";
          if (sub.children[0] && visCols > 0) sub.children[0].colSpan = visCols;
        }
      });
      if (lbCnt) lbCnt.textContent = "显示 " + shown + " 款";
    }

    lbViewBtns.forEach(function (b) {
      b.addEventListener("click", function () {
        lbCurView = b.getAttribute("data-lb-view") || "all";
        lbHub.setAttribute("data-view", lbCurView);
        lbViewBtns.forEach(function (x) {
          var on = x === b;
          x.classList.toggle("on", on);
          x.setAttribute("aria-pressed", on ? "true" : "false");
        });
        var sc = Number(b.getAttribute("data-sort-col"));
        var asc = b.getAttribute("data-sort-asc") === "1";
        if (lbTbl && !isNaN(sc) && lbTbl.querySelectorAll("thead th")[sc]) sortTable(lbTbl, sc, asc);
        applyLbFilters();
      });
    });

    [lbOpen, lbPriced, lbCreator, lbSearch].forEach(function (el) {
      if (!el) return;
      el.addEventListener(el.type === "search" ? "input" : "change", applyLbFilters);
    });

    if (lbTbl) {
      lbTbl.addEventListener("click", function (e) {
        var thBtn = e.target && e.target.closest ? e.target.closest("thead th button") : null;
        if (thBtn) { setTimeout(applyLbFilters, 0); return; }
        if (e.target && e.target.closest && e.target.closest("a")) return;
        var tr = e.target && e.target.closest ? e.target.closest("tbody tr:not(.sub)") : null;
        if (!tr) return;
        var next = tr.nextElementSibling;
        if (!next || !next.classList.contains("sub")) return;
        var willOpen = tr.getAttribute("data-exp-open") !== "1";
        tr.setAttribute("data-exp-open", willOpen ? "1" : "0");
        next.hidden = !willOpen;
        var expBtn = tr.querySelector(".lb-exp");
        if (expBtn) {
          expBtn.textContent = willOpen ? "▾" : "▸";
          expBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
        }
      });
    }
    applyLbFilters();
  }

  // ---------- /stations/ jump-to-tab shortcuts & lazy Stage 0 archive search (/stage0-index.json)
  Array.prototype.forEach.call(document.querySelectorAll("[data-jump-tab]"), function (a) {
    a.addEventListener("click", function () {
      var id = a.getAttribute("data-jump-tab");
      var btn = id && document.getElementById(id);
      if (btn) btn.click();
    });
  });

  var s0App = document.getElementById("s0-app");
  if (s0App) {
    var s0Tab = document.getElementById("st-tab-stage0");
    var s0Q = document.getElementById("s0-q");
    var s0Body = document.getElementById("s0-body");
    var s0Cnt = document.getElementById("s0-count");
    var s0More = document.getElementById("s0-more");
    var s0Chips = Array.prototype.slice.call(s0App.querySelectorAll("[data-s0-sys]"));
    var s0Rows = null, s0Loading = false, s0Sys = "", s0Limit = 120, s0Matched = [];
    var S0_SYS_LBL = {
      "sub2api": "Sub2API",
      "new-api": "New API",
      "rix-api": "Rix API",
      "api-gateway": "兼容 API 网关",
      "waf-or-closed": "鉴权 / WAF"
    };
    var S0_GENERIC = { "sub2api": 1, "new api": 1, "new-api": 1, "one api": 1, "one-api": 1, "api": 1, "ai": 1 };

    function s0Name(dom, raw) {
      var n = String(raw || "").trim();
      var k = n.replace(/[\s_-]+/g, " ").toLowerCase();
      return (!n || S0_GENERIC[k]) ? dom : n;
    }

    function s0Render(reset) {
      if (!s0Rows || !s0Body) return;
      if (reset) s0Limit = 120;
      var q = s0Q ? s0Q.value.trim().toLowerCase() : "";
      s0Matched = s0Rows.filter(function (it) {
        if (s0Sys && it.sys !== s0Sys) return false;
        if (q && it.q.indexOf(q) < 0) return false;
        return true;
      });
      var total = s0Matched.length;
      if (s0Cnt) s0Cnt.textContent = "显示 " + Math.min(total, s0Limit) + " / " + total + " 家（共 " + s0Rows.length + " 家建档站）";
      var frag = document.createDocumentFragment();
      var slice = s0Matched.slice(0, s0Limit);
      if (!slice.length) {
        var tr0 = document.createElement("tr");
        var td0 = document.createElement("td");
        td0.colSpan = 5;
        td0.className = "muted";
        td0.textContent = "没有匹配的建档站点，试试换个关键词或重置系统筛选。";
        tr0.appendChild(td0);
        frag.appendChild(tr0);
      } else {
        slice.forEach(function (it) {
          var tr = document.createElement("tr");
          var td1 = document.createElement("td");
          var a = document.createElement("a");
          a.href = "/site/" + encodeURIComponent(it.dom) + "/";
          var b = document.createElement("b");
          b.textContent = it.name;
          a.appendChild(b);
          td1.appendChild(a);
          if (it.name !== it.dom) {
            var sm = document.createElement("small");
            sm.className = "muted";
            sm.style.display = "block";
            sm.textContent = it.dom;
            td1.appendChild(sm);
          }
          var td2 = document.createElement("td");
          var spSys = document.createElement("span");
          spSys.className = "badge" + (it.sys === "sub2api" || it.sys === "new-api" ? " info" : "");
          spSys.textContent = S0_SYS_LBL[it.sys] || (it.sys || "API 网关");
          td2.appendChild(spSys);
          var td3 = document.createElement("td");
          var spSt = document.createElement("span");
          spSt.className = "badge warn";
          spSt.textContent = it.code ? ("HTTP " + it.code) : "存活网关";
          td3.appendChild(spSt);
          if (it.catCnt > 0) {
            var spCat = document.createElement("span");
            spCat.className = "badge ok";
            spCat.style.marginLeft = "4px";
            spCat.textContent = "已探 " + it.catCnt + " 模型";
            td3.appendChild(spCat);
            if (it.catFams && it.catFams.length) {
              var famSm = document.createElement("small");
              famSm.className = "muted";
              famSm.style.display = "block";
              famSm.textContent = it.catFams.slice(0, 4).join(" · ");
              td3.appendChild(famSm);
            }
          } else if (it.grpCnt > 0) {
            var spGrp = document.createElement("span");
            spGrp.className = "badge info";
            spGrp.style.marginLeft = "4px";
            spGrp.textContent = "已探 " + it.grpCnt + " 分组";
            td3.appendChild(spGrp);
            if (it.grpPlats && it.grpPlats.length) {
              var gpSm = document.createElement("small");
              gpSm.className = "muted";
              gpSm.style.display = "block";
              gpSm.textContent = it.grpPlats.slice(0, 4).join(" · ");
              td3.appendChild(gpSm);
            }
          }
          var td4 = document.createElement("td");
          td4.className = "t";
          td4.textContent = it.at || "—";
          var td5 = document.createElement("td");
          var actWrap = document.createElement("div");
          actWrap.className = "mkt-acts";
          var bTerm = document.createElement("button");
          bTerm.type = "button"; bTerm.className = "mkt-abtn go";
          bTerm.setAttribute("data-mkt-open", "term"); bTerm.setAttribute("data-dom", it.dom);
          bTerm.textContent = "测Key";
          var bRev = document.createElement("button");
          bRev.type = "button"; bRev.className = "mkt-rev-btn";
          bRev.setAttribute("data-mkt-open", "rev"); bRev.setAttribute("data-dom", it.dom); bRev.setAttribute("data-rev-dom", it.dom);
          bRev.textContent = "💬 点评";
          var bVl = document.createElement("button");
          bVl.type = "button"; bVl.className = "mkt-abtn";
          bVl.setAttribute("data-vault-add", it.dom); bVl.setAttribute("data-vault-name", it.name);
          bVl.title = "存进实战舱"; bVl.textContent = "🔑";
          var va = document.createElement("a");
          va.className = "mkt-abtn";
          va.href = "/verify/?station=" + encodeURIComponent(it.dom) + "#kv-section";
          va.textContent = "验真";
          actWrap.appendChild(bTerm); actWrap.appendChild(bRev); actWrap.appendChild(bVl); actWrap.appendChild(va);
          td5.appendChild(actWrap);
          tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(td3); tr.appendChild(td4); tr.appendChild(td5);
          frag.appendChild(tr);
        });
      }
      s0Body.textContent = "";
      s0Body.appendChild(frag);
      if (s0More) {
        s0More.hidden = total <= s0Limit;
        if (!s0More.hidden) s0More.textContent = "继续加载更多（剩余 " + (total - s0Limit) + " 家）→";
      }
    }

    function s0Load() {
      if (s0Rows || s0Loading) return;
      s0Loading = true;
      if (s0Body) s0Body.innerHTML = '<tr><td colspan="5" class="muted">正在加载全部闭源 / 网关建档索引…</td></tr>';
      fetch("/stage0-index.json").then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      }).then(function (doc) {
        var st = (doc && doc.stations) || {};
        s0Rows = Object.keys(st).map(function (dom) {
          var r = st[dom] || [];
          var nm = s0Name(dom, r[0]);
          var sys = String(r[2] || "");
          var cat = Array.isArray(r[8]) ? r[8] : null;
          var catCnt = cat ? Number(cat[0] || 0) : 0;
          var catFams = (cat && Array.isArray(cat[1])) ? cat[1].map(String) : [];
          var catMods = (cat && Array.isArray(cat[2])) ? cat[2].map(String) : [];
          var catGrps = (cat && Array.isArray(cat[3])) ? cat[3] : [];
          var grpCnt = catGrps.length;
          var grpPlats = [], grpWords = [];
          catGrps.forEach(function (g) {
            if (!Array.isArray(g)) return;
            if (g[0]) grpWords.push(String(g[0]));
            if (g[1]) {
              var gp = String(g[1]);
              grpWords.push(gp);
              if (grpPlats.indexOf(gp) < 0) grpPlats.push(gp);
            }
          });
          var qParts = [dom, nm, sys].concat(catFams, catMods, grpWords);
          return { dom: dom, name: nm, code: Number(r[1] || 0), sys: sys, at: String(r[5] || ""), catCnt: catCnt, catFams: catFams, grpCnt: grpCnt, grpPlats: grpPlats, q: qParts.join(" ").toLowerCase() };
        }).sort(function (a, b) {
          if ((b.catCnt > 0) !== (a.catCnt > 0)) return b.catCnt > 0 ? 1 : -1;
          if (b.catCnt !== a.catCnt) return b.catCnt - a.catCnt;
          if ((b.grpCnt > 0) !== (a.grpCnt > 0)) return b.grpCnt > 0 ? 1 : -1;
          if (b.grpCnt !== a.grpCnt) return b.grpCnt - a.grpCnt;
          return a.dom < b.dom ? -1 : (a.dom > b.dom ? 1 : 0);
        });
        s0Loading = false;
        s0Render(true);
      }).catch(function () {
        s0Loading = false;
        if (s0Body) s0Body.innerHTML = '<tr><td colspan="5" class="muted">索引加载失败，请刷新重试。</td></tr>';
      });
    }

    if (s0Tab) s0Tab.addEventListener("click", s0Load);
    if (s0Q) s0Q.addEventListener("input", function () { if (!s0Rows) s0Load(); else s0Render(true); });
    s0Chips.forEach(function (c) {
      c.addEventListener("click", function () {
        s0Sys = c.getAttribute("data-s0-sys") || "";
        s0Chips.forEach(function (x) {
          var on = x === c;
          x.classList.toggle("on", on);
          x.setAttribute("aria-pressed", on ? "true" : "false");
        });
        if (!s0Rows) s0Load(); else s0Render(true);
      });
    });
    if (s0More) s0More.addEventListener("click", function () { s0Limit += 200; s0Render(false); });
    if (location.hash === "#stage0" && s0Tab) { s0Tab.click(); }
  }

  // ---------- /models/ & /family/ instant in-memory model list filter (never forces 9,800 DOM nodes)
  function extractRowModel(trHtml) {
    var m = /<td\b[^>]*\bclass="mn"[^>]*\bdata-v="([^"]*)"/i.exec(trHtml);
    if (m && m[1]) return m[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    var m2 = /<code>([^<]*)<\/code>/i.exec(trHtml);
    return m2 ? m2[1] : "";
  }
  Array.prototype.forEach.call(document.querySelectorAll("input.ml-q[data-ml-for]"), function (inp) {
    var tid = inp.getAttribute("data-ml-for");
    var tbl = tid && document.getElementById(tid);
    var cnt = document.querySelector('output[data-ml-cnt="' + tid + '"]');
    if (!tbl || !tbl.tBodies[0]) return;
    var poolItems = null;
    function ensurePool() {
      if (poolItems) return poolItems;
      var initRows = Array.prototype.map.call(tbl.tBodies[0].rows, function (tr) { return tr.outerHTML; });
      var tail = (getTail(tid) || []).slice();
      var raw = initRows.concat(tail);
      poolItems = raw.map(function (h, i) {
        var name = extractRowModel(h);
        return { html: h, name: name, idx: i, t: prepModelTarget(name, []) };
      });
      return poolItems;
    }
    inp.addEventListener("input", function () {
      var q = inp.value.trim();
      var pool = ensurePool();
      var bar = document.querySelector('.tbl-more[data-more-for="' + tid + '"]');
      var matched;
      if (!q) {
        matched = pool;
      } else {
        var pq = prepareModelQuery(q);
        if (!pq.sep) {
          matched = pool;
        } else {
          var scored = [];
          for (var i = 0; i < pool.length; i++) {
            var it = pool[i];
            var sc = scoreModelTarget(it.t, pq, Math.max(0, pool.length - it.idx) / 10000);
            if (sc >= 0) scored.push([sc, it]);
          }
          scored.sort(function (a, b) { return b[0] - a[0]; });
          matched = scored.map(function (x) { return x[1]; });
        }
      }
      var show = matched.slice(0, 150);
      tbl.tBodies[0].innerHTML = show.map(function (x) { return x.html; }).join("");
      if (!q && bar && bar.parentNode) {
        var remRows = pool.slice(150).map(function (x) { return x.html; });
        tblTailCache[tid] = remRows;
        bar.hidden = !remRows.length;
        var bStep = bar.querySelector("[data-more-step]");
        if (bStep) bStep.textContent = bStep.textContent.replace(/剩余 \d+/, "剩余 " + remRows.length);
      } else if (bar) {
        bar.hidden = true;
      }
      if (cnt) {
        cnt.textContent = q
          ? ("匹配 " + matched.length + " 个模型" + (matched.length > 150 ? "（展示前 150 个）" : ""))
          : ("共 " + pool.length + " 个模型（首批显示 " + show.length + " 个）");
      }
    });
  });
  // Handle ?q= URL landing cleanly after listeners (including ml-q on /models/) are bound
  var qp = new URLSearchParams(location.search).get("q");
  if (qp && !document.getElementById("sa-input")) {
    var mlIn = document.querySelector("input.ml-q[data-ml-for]");
    if (mlIn) {
      mlIn.value = qp;
      mlIn.dispatchEvent(new Event("input"));
    } else {
      var i2 = document.getElementById("q2") || document.getElementById("q");
      if (i2) { i2.value = qp; i2.focus(); i2.dispatchEvent(new Event("input")); }
    }
  }

  // ---------- top nav「更多」dropdown: close on outside click / Esc (pure <details>, works without JS too)
  (function () {
    var dd = document.querySelector("details.nav-more");
    if (!dd) return;
    document.addEventListener("click", function (e) { if (dd.open && !dd.contains(e.target)) dd.open = false; });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && dd.open) { dd.open = false; var s = dd.querySelector("summary"); if (s) s.focus(); }
    });
  })();

  // ---------- Hero spotlight search「查价格」: open the first live suggestion, else /models/?q= (search core untouched)
  (function () {
    var go = document.getElementById("q2-go");
    var inp = document.getElementById("q2");
    var sug = document.getElementById("sug2");
    if (!go || !inp) return;
    go.addEventListener("click", function () {
      var first = sug && !sug.hidden ? sug.querySelector("a[href],button") : null;
      if (first) {
        if (first.tagName === "A") location.href = first.getAttribute("href");
        else first.click();
        return;
      }
      var v = (inp.value || "").trim();
      if (v) location.href = "/models/?q=" + encodeURIComponent(v);
      else inp.focus();
    });
  })();

  // ---------- Homepage 30s Onboarding Wizard (#wiz-app) — dual mode 普通用户 / 开发者
  (function () {
    var app = document.getElementById("wiz-app");
    var dataEl = document.getElementById("wiz-data");
    if (!app || !dataEl) return;
    var wiz;
    try { wiz = JSON.parse(dataEl.textContent); } catch (e) { return; }
    var scenes = wiz.scenes || [];
    if (!scenes.length) return;
    var labels = wiz.setup_labels || {};
    var plan = +wiz.plan || 0;
    var levels = wiz.levels || [];
    var tipEl = document.getElementById("wiz-tip");
    var cardsEl = document.getElementById("wiz-cards");
    var cmpEl = document.getElementById("wiz-cmp");
    var setupEl = document.getElementById("wiz-setup");
    var tabsEl = document.getElementById("wiz-setup-tabs");
    var unitEl = document.getElementById("wiz-unit");
    var goalStep = document.getElementById("wiz-goal-step");
    var curSc = scenes[0].id;
    var curG = (wiz.goals && wiz.goals[0] && wiz.goals[0].id) || "stable";
    var curLv = "mid";
    var curSetup = null;
    var mode = app.getAttribute("data-mode") || scenes[0].mode || "dev";

    function meta(id) { return scenes.filter(function (s) { return s.id === id; })[0] || scenes[0]; }
    function lvK() { var l = levels.filter(function (x) { return x.id === curLv; })[0]; return l ? +l.k : 1; }
    function fmtMon(v) { // mirrors tools/model_showcase.fmt_month_cny
      if (v == null || v < 0) return "—";
      if (v === 0) return "¥0";
      if (v < 0.01) return "不到 1 分";
      if (v < 10) return "¥" + v.toFixed(2);
      if (v < 100) return "¥" + v.toFixed(1);
      return "¥" + v.toFixed(0);
    }
    function shareTxt(v) { // mirrors tools/model_showcase.plan_share_txt
      if (v == null || v < 0 || !plan) return "";
      var pct = v / plan * 100;
      if (pct < 1) return "不到官方会员的 1%";
      if (pct > 300) return "约官方会员的 " + (pct / 100).toFixed(1) + " 倍";
      return "约官方会员的 " + pct.toFixed(0) + "%";
    }
    function shareShort(v) { // mirrors tools/model_showcase.plan_share_short
      if (v == null || v < 0 || !plan) return "";
      var pct = v / plan * 100;
      if (pct < 1) return "不到官方 1%";
      if (pct > 300) return "约官方 " + (pct / 100).toFixed(1) + " 倍";
      return "约官方 " + pct.toFixed(0) + "%";
    }
    function monHtml(it) { // mirrors tools/trust_trial_pages._wiz_mon_html
      if (it.mon == null) return '<div class="wiz-mon na"><span class="wiz-mv"><b>—</b><small>/月</small></span><span class="wiz-share">暂无按量价</span></div>';
      var v = it.mon * lvK();
      var sh = shareTxt(v), ss = shareShort(v);
      return '<div class="wiz-mon"' + (sh ? ' title="' + esc(sh) + "（官方会员约 ¥" + plan.toFixed(0) + '/月）"' : "") + ">"
        + '<span class="wiz-mv"><small>≈</small><b>' + esc(fmtMon(v)) + "</b><small>/月</small></span>"
        + (ss ? '<span class="wiz-share">' + esc(ss) + "</span>" : "") + "</div>";
    }
    function basisTxt(it, m) {
      if (it.mon == null) return "该站此模型暂无可换算的人民币按量价，请看站点详情";
      return "按「" + (m.unit || "") + "」" + (curLv === "mid" ? "" : "×" + (curLv === "light" ? "1/3" : "3")) + "估算";
    }
    function cardHtml(it, idx, m) {
      var isPrimary = idx === 0;
      var role = isPrimary ? "主用推荐" : "独立备用";
      var verH = it.ver ? ('<span class="badge ok">' + esc(it.ver) + "</span>") : "";
      var webH = it.web ? '<span class="badge info">支持网页直聊</span>' : "";
      var tgs = (it.tags || []).map(function (t) { return '<span class="ptag info">' + esc(t) + "</span>"; }).join("");
      var unitLbl = String(it.m || "").indexOf("/次") >= 0 ? "" : " <small>元 / 百万 token（入 / 出）</small>";
      var d = encodeURIComponent(it.d);
      var ctaCls = isPrimary ? "btn sm primary" : "btn sm";
      var ctaTxt = isPrimary ? "查看主用接线 →" : "查看备用档案 →";
      var verTxt = isPrimary ? "测主用真伪" : "测备用真伪";
      return '<article class="wiz-card ' + (isPrimary ? "is-primary" : "is-backup") + '">'
        + '<div class="wiz-ch"><span class="badge ' + (isPrimary ? "ok" : "") + '">' + role + "</span>"
        + '<b class="gr gr-' + esc(it.g) + '">' + esc(it.g) + "</b> <b>" + esc(it.sc) + " 分</b> " + verH + webH + "</div>"
        + '<div class="wiz-top"><div class="wiz-cn"><a href="/site/' + d + '/">' + esc(it.n) + "</a> <code>" + esc(it.d) + "</code></div>"
        + monHtml(it) + "</div>"
        + '<p class="wiz-basis">' + esc(basisTxt(it, m)) + "</p>"
        + '<p class="wiz-cm">' + esc(it.disc) + " · 充值 " + esc(it.tp) + "（" + esc(it.tpv) + "） · " + esc(it.age) + "</p>"
        + '<div class="wiz-cp"><span>代表报价 <code>' + esc(it.m) + "</code>" + unitLbl + "</span><span>建 Key 选分组 <code>" + esc(it.grp) + "</code></span></div>"
        + '<div class="wiz-ct">' + tgs + "</div>"
        + '<div class="wiz-ca"><a class="' + ctaCls + '" href="/site/' + d + '/">' + ctaTxt + "</a>"
        + '<a class="btn sm" href="/verify/?site=' + d + '#kv-section">' + verTxt + "</a></div>"
        + "</article>";
    }
    function snippet(m, p0) {
      var dom = p0 ? p0.d : "站内选中的域名";
      var url = "https://" + dom + (m.suf || "");
      var grp = p0 ? p0.grp : "default";
      return m.ek === "anthropic"
        ? ('export ANTHROPIC_BASE_URL="' + url + '"\nexport ANTHROPIC_AUTH_TOKEN="sk-你在该站新建的密钥（分组选 ' + grp + '）"\nclaude  # 建议先小额充值，并在 /verify/ 测一次缓存命中与防降级')
        : ('export OPENAI_BASE_URL="' + url + '"\nexport OPENAI_API_KEY="sk-你在该站新建的密钥（分组选 ' + grp + '）"\n# 在软件自定义接口地址里填写上方 URL 与密钥即可使用');
    }
    function field(label, value, copy) {
      return '<div class="wiz-f"><span class="wiz-fk">' + esc(label) + '</span><code class="wiz-fv">' + esc(value) + "</code>"
        + (copy ? '<button type="button" class="btn sm" data-wiz-cp="' + esc(value) + '">复制</button>' : "") + "</div>";
    }
    function setupsFor(m, p0) {
      var out = (m.setups || ["cli"]).filter(function (s) { return labels[s] && (s !== "web" || (p0 && p0.web)); });
      return out.length ? out : ["cli"];
    }
    function setupHtml(kind, m, p0) { // mirrors tools/trust_trial_pages.wiz_setup_html
      var dom = p0 ? p0.d : "站点域名";
      var grp = p0 ? p0.grp : "default";
      var mdl = (p0 && p0.mdl) || "模型名";
      var keyTxt = "在该站「令牌 / API Key」页新建，分组选 " + grp;
      if (kind === "web") {
        return '<ol class="wiz-steps"><li>打开 <a class="ext" href="https://' + esc(dom) + '/" rel="nofollow noopener" target="_blank">' + esc(dom) + "</a> 注册并登录</li>"
          + "<li>进入站内「操练场 / Playground / 对话」页面</li>"
          + "<li>模型选 <code>" + esc(mdl) + "</code> 直接开聊，无需装软件（按量扣费，先小额充值）</li></ol>";
      }
      if (kind === "cherry") {
        return '<ol class="wiz-steps"><li>打开 Cherry Studio → 设置 → 模型服务 → 添加，提供商类型选 <b>OpenAI</b></li>'
          + "<li>照下面 3 项填好</li><li>点「检查」通过后，在对话里选这个模型即可</li></ol>"
          + '<div class="wiz-fields">' + field("API 地址", "https://" + dom, true) + field("API 密钥", keyTxt, false) + field("模型 ID", mdl, true) + "</div>"
          + '<p class="wiz-note muted">Cherry Studio 会自动补 <code>/v1</code>；若其他客户端（如 Chatbox）未自动补，填 <code>https://' + esc(dom) + "/v1</code>。</p>";
      }
      if (kind === "immersive") {
        return '<ol class="wiz-steps"><li>安装「沉浸式翻译」浏览器插件 → 设置 → 翻译服务，选 <b>OpenAI</b>（自定义接口）</li>'
          + "<li>照下面 3 项填好</li><li>保存后点「测试服务」，打开任意外文网页即可双语对照</li></ol>"
          + '<div class="wiz-fields">' + field("自定义 API 接口地址", "https://" + dom + "/v1/chat/completions", true) + field("API Key", keyTxt, false) + field("模型", mdl, true) + "</div>";
      }
      return '<pre id="wiz-code"><code>' + esc(snippet(m, p0)) + "</code></pre>"
        + '<div class="wiz-code-acts"><button type="button" class="btn sm" id="wiz-copy">复制配置</button></div>';
    }
    function setPressed(sel, attr, val) {
      Array.prototype.forEach.call(app.querySelectorAll(sel), function (x) {
        var on = x.getAttribute(attr) === val;
        x.classList.toggle("on", on);
        x.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    function rowHas(md, id) {
      var row = app.querySelector('[data-wiz-row="' + md + '"]');
      return !!(row && row.querySelector('[data-wiz-sc="' + id + '"]'));
    }
    function setMode(md) {
      if (!app.querySelector('[data-wiz-row="' + md + '"]')) return;
      mode = md;
      app.setAttribute("data-mode", md);
      Array.prototype.forEach.call(app.querySelectorAll("[data-wiz-row]"), function (r) { r.hidden = r.getAttribute("data-wiz-row") !== md; });
      var devBar = app.querySelector("[data-wiz-devbar]");
      if (devBar) devBar.hidden = md !== "dev";
      setPressed("[data-wiz-mode]", "data-wiz-mode", md);
      if (!rowHas(md, curSc) || (meta(curSc).mode === "user") !== (md === "user")) {
        var first = app.querySelector('[data-wiz-row="' + md + '"] [data-wiz-sc]');
        if (first) curSc = first.getAttribute("data-wiz-sc");
      }
    }
    function renderWiz() {
      var m = meta(curSc);
      var picks = ((wiz.picks && wiz.picks[curSc]) || {})[curG] || [];
      var p0 = picks[0] || null;
      setPressed("[data-wiz-sc]", "data-wiz-sc", curSc);
      setPressed("[data-wiz-g]", "data-wiz-g", curG);
      setPressed("[data-wiz-lv]", "data-wiz-lv", curLv);
      if (goalStep) goalStep.hidden = !!m.goal;
      if (tipEl) tipEl.textContent = m.tip || "";
      if (unitEl) unitEl.textContent = "中度 = " + (m.unit || "") + "；轻度约 1/3，重度约 3 倍";
      if (cardsEl) {
        cardsEl.innerHTML = picks.length
          ? picks.slice(0, 2).map(function (it, idx) { return cardHtml(it, idx, m); }).join("")
          : "<p class=\"muted\">当前条件下暂无匹配常规站，建议切回「稳妥省心」或前往 <a href=\"/trial/\">0 元试水专区</a>。</p>";
      }
      if (cmpEl) {
        cmpEl.href = picks.length >= 2 ? ("/compare/?s=" + picks.slice(0, 3).map(function (p) { return encodeURIComponent(p.d); }).join(",")) : "/compare/";
      }
      var sets = setupsFor(m, p0);
      if (sets.indexOf(curSetup) < 0) curSetup = sets[0];
      if (tabsEl) {
        tabsEl.innerHTML = sets.map(function (k) {
          var on = k === curSetup;
          return '<button type="button" class="wiz-st' + (on ? " on" : "") + '" data-wiz-setup="' + esc(k) + '" aria-pressed="' + (on ? "true" : "false") + '">' + esc(labels[k] || k) + "</button>";
        }).join("");
      }
      if (setupEl) setupEl.innerHTML = setupHtml(curSetup, m, p0);
    }
    function pickScene(id) {
      if (!id || !scenes.some(function (s) { return s.id === id; })) return;
      var m = meta(id);
      // e.g. "写代码 / Agent" in the consumer row is a developer scene: switch the whole wizard to 开发者 mode
      var want = m.mode === "user" ? "user" : "dev";
      if (want !== mode) setMode(want);
      curSc = id;
      curSetup = null;
      renderWiz();
    }

    app.addEventListener("click", function (e) {
      var t = e.target.closest ? e.target.closest("button") : null;
      if (!t || !app.contains(t)) return;
      if (t.hasAttribute("data-wiz-mode")) { setMode(t.getAttribute("data-wiz-mode")); curSetup = null; renderWiz(); }
      else if (t.hasAttribute("data-wiz-sc")) pickScene(t.getAttribute("data-wiz-sc"));
      else if (t.hasAttribute("data-wiz-g")) { curG = t.getAttribute("data-wiz-g") || curG; renderWiz(); }
      else if (t.hasAttribute("data-wiz-lv")) { curLv = t.getAttribute("data-wiz-lv") || curLv; renderWiz(); }
      else if (t.hasAttribute("data-wiz-setup")) { curSetup = t.getAttribute("data-wiz-setup"); renderWiz(); }
      else if (t.hasAttribute("data-wiz-cp")) copyText(t.getAttribute("data-wiz-cp") || "", t, "复制");
      else if (t.id === "wiz-copy") { var c = document.getElementById("wiz-code"); if (c) copyText(c.textContent || "", t, "复制配置"); }
    });
    // Hero intent chips (#sec-wizard anchors) preselect the matching wizard task; the anchor still scrolls.
    Array.prototype.forEach.call(document.querySelectorAll("[data-wiz-jump]"), function (a) {
      a.addEventListener("click", function () {
        var id = a.getAttribute("data-wiz-jump");
        if (meta(id).id === id) pickScene(id);
      });
    });
  })();

  // ---------- /trust/ Tab Switcher & Hash Deep-Link
  (function () {
    var root = document.getElementById("trust-app");
    if (!root) return;
    var tabs = Array.prototype.slice.call(root.querySelectorAll('[role="tab"]'));
    var panels = Array.prototype.slice.call(root.querySelectorAll('[role="tabpanel"]'));
    function pickTab(tab) {
      if (!tab) return;
      tabs.forEach(function (t) {
        var on = t === tab;
        t.classList.toggle("on", on);
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.setAttribute("tabindex", on ? "0" : "-1");
      });
      var wantId = tab.getAttribute("aria-controls");
      panels.forEach(function (p) { p.hidden = p.id !== wantId; });
    }
    tabs.forEach(function (t) { t.addEventListener("click", function () { pickTab(t); }); });
    var h = (location.hash || "").replace(/^#/, "");
    if (h) {
      var targetBtn = document.getElementById("tr-t-" + h);
      if (targetBtn) pickTab(targetBtn);
    }
  })();

  // ---------- /trial/ Zero-Cost Filter Chips
  (function () {
    var app = document.getElementById("trial-app");
    if (!app) return;
    var tbl = document.getElementById("trial-tbl");
    var cnt = document.getElementById("trial-count");
    var chips = Array.prototype.slice.call(app.querySelectorAll("[data-tr-f]"));
    if (!tbl || !chips.length) return;
    chips.forEach(function (c) {
      c.addEventListener("click", function () {
        var want = c.getAttribute("data-tr-f") || "all";
        chips.forEach(function (x) { var on = x === c; x.classList.toggle("on", on); x.setAttribute("aria-pressed", on ? "true" : "false"); });
        if (want !== "all") hydrateTable(tbl, Infinity);
        var rows = tbl.tBodies[0] ? tbl.tBodies[0].rows : [];
        var shown = 0, tailN = (tblTailCache["trial-tbl"] || []).length;
        for (var i = 0; i < rows.length; i++) {
          var tr = rows[i];
          var tf = tr.getAttribute("data-tf") || "";
          var ok = want === "all" || tf.indexOf(" " + want + " ") >= 0;
          tr.style.display = ok ? "" : "none";
          if (ok) shown++;
        }
        if (cnt) {
          cnt.textContent = want === "all"
            ? ("共 " + (rows.length + tailN) + " 家低门槛可试水站点（点按钮秒级筛选）")
            : ("当前匹配 " + shown + " 家低门槛可试水站点");
        }
      });
    });
  })();

  // ---------- Station Peek Screenshot Lightbox ([data-shot-zoom])
  (function () {
    var lb = null, imgEl = null, tEl = null, mEl = null, uEl = null, xBtn = null, lastFocus = null;
    function ensureLb() {
      if (lb) return lb;
      lb = document.createElement("div");
      lb.id = "shot-lb";
      lb.className = "shot-lb";
      lb.setAttribute("role", "dialog");
      lb.setAttribute("aria-modal", "true");
      lb.setAttribute("aria-labelledby", "shot-lb-t");
      lb.hidden = true;
      lb.innerHTML =
        '<div class="shot-lb-box">' +
        '<div class="shot-lb-h"><b id="shot-lb-t"></b><button type="button" class="btn sm shot-lb-x" aria-label="关闭大图">关闭 ✕</button></div>' +
        '<div class="shot-lb-stage"><img id="shot-lb-img" alt=""></div>' +
        '<div class="shot-lb-f"><span id="shot-lb-m" class="muted"></span><a id="shot-lb-u" class="ext" rel="nofollow noopener" target="_blank" hidden>原站页面 →</a></div>' +
        "</div>";
      document.body.appendChild(lb);
      imgEl = document.getElementById("shot-lb-img");
      tEl = document.getElementById("shot-lb-t");
      mEl = document.getElementById("shot-lb-m");
      uEl = document.getElementById("shot-lb-u");
      xBtn = lb.querySelector(".shot-lb-x");
      xBtn.addEventListener("click", closeLb);
      lb.addEventListener("click", function (e) { if (e.target === lb) closeLb(); });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape" && lb && !lb.hidden) closeLb(); });
      return lb;
    }
    function closeLb() {
      if (!lb || lb.hidden) return;
      lb.hidden = true;
      document.body.style.overflow = "";
      if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
      lastFocus = null;
    }
    document.addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest("button[data-shot-zoom]") : null;
      if (!btn) return;
      var src = btn.getAttribute("data-src") || "";
      if (!src || !(/^(\/|https?:\/\/)/.test(src))) return;
      var title = btn.getAttribute("data-title") || "站内实拍快照";
      var meta = btn.getAttribute("data-meta") || "";
      var url = btn.getAttribute("data-url") || "";
      ensureLb();
      lastFocus = btn;
      tEl.textContent = title;
      mEl.textContent = meta;
      imgEl.src = src;
      imgEl.alt = title;
      if (url && /^https?:\/\//i.test(url)) { uEl.href = url; uEl.hidden = false; }
      else { uEl.removeAttribute("href"); uEl.hidden = true; }
      lb.hidden = false;
      document.body.style.overflow = "hidden";
      xBtn.focus();
    });
  })();

  // ---------- Site-wide Click-to-Open Deals, Charity & Freebies Window (#deals-btn / #deals-panel / [data-open-deals])
  (function () {
    var btn = document.getElementById("deals-btn");
    if (!btn) return;
    var dot = btn.querySelector(".msg-dot");
    var ver = btn.getAttribute("data-ver") || "";
    var SEEN_KEY = "deals_seen_ver";
    try {
      if (ver && dot && localStorage.getItem(SEEN_KEY) !== ver) dot.hidden = false;
    } catch (e) {}

    var panel = null, listEl = null, tabsEl = null, tsEl = null, spEl = null, closeBtn = null;
    var feedData = null, loading = false, curTab = "all", lastTrigger = btn;
    var TABS = [
      ["all", "全部"],
      ["charity", "公益站"],
      ["free", "免费送Token"],
      ["promo", "近期活动"]
    ];

    function el(tag, cls, txt) {
      var n = document.createElement(tag);
      if (cls) n.className = cls;
      if (txt != null) n.textContent = String(txt);
      return n;
    }

    function validTab(k) {
      return TABS.some(function (t) { return t[0] === k; });
    }

    function renderSponsor() {
      if (!spEl) return;
      spEl.textContent = "";
      var sps = feedData && Array.isArray(feedData.sponsors) ? feedData.sponsors : [];
      var sp = sps.length && sps[0] && typeof sps[0] === "object" ? sps[0] : null;
      if (sp && sp.title) {
        var sh = typeof sp.href === "string" && (sp.href.indexOf("/site/") === 0 || sp.href.indexOf("https://") === 0)
          ? sp.href : "/submit/#sponsor";
        var a = el("a", "dp-sp-link");
        a.href = sh;
        if (sh.indexOf("https://") === 0) {
          a.target = "_blank";
          a.rel = "sponsored nofollow noopener";
        } else {
          a.rel = "sponsored";
        }
        a.appendChild(el("span", "dp-sp-tag is-sp", sp.tag || "赞助"));
        a.appendChild(el("span", "dp-sp-txt", sp.title + (sp.desc ? " · " + sp.desc : "")));
        a.appendChild(el("span", "dp-sp-note", "不影响评分"));
        spEl.appendChild(a);
        return;
      }
      var rent = el("a", "dp-sp-link is-rent");
      rent.href = "/submit/#sponsor";
      rent.appendChild(el("span", "dp-sp-tag", "广告位"));
      rent.appendChild(el("span", "dp-sp-txt", "广告位招租 · 仅限非造假站，不影响评分"));
      rent.appendChild(el("span", "dp-sp-arr", "合作 →"));
      spEl.appendChild(rent);
    }

    function ensurePanel() {
      if (panel) return panel;
      panel = document.createElement("aside");
      panel.id = "deals-panel";
      panel.className = "deals-panel";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", "近期活动与公益情报");
      panel.hidden = true;

      var head = el("div", "dp-h");
      var hLeft = el("div", "dp-hl");
      hLeft.appendChild(el("b", "", "近期活动与公益情报"));
      tsEl = el("span", "dp-ts muted", "");
      hLeft.appendChild(tsEl);
      closeBtn = el("button", "dp-x", "×");
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", "关闭消息窗口");
      head.appendChild(hLeft);
      head.appendChild(closeBtn);

      tabsEl = el("div", "dp-tabs");
      tabsEl.setAttribute("role", "tablist");
      tabsEl.setAttribute("aria-label", "消息分类");
      TABS.forEach(function (t) {
        var b = el("button", "dp-tab" + (t[0] === curTab ? " on" : ""), t[1]);
        b.type = "button";
        b.setAttribute("role", "tab");
        b.setAttribute("data-dp-tab", t[0]);
        b.setAttribute("aria-selected", t[0] === curTab ? "true" : "false");
        var cnt = el("span", "dp-cnt", "");
        b.appendChild(cnt);
        b.addEventListener("click", function () {
          curTab = t[0];
          renderFeed();
        });
        tabsEl.appendChild(b);
      });

      listEl = el("div", "dp-list");
      listEl.setAttribute("aria-live", "polite");

      spEl = el("div", "dp-sp");
      renderSponsor();

      var foot = el("div", "dp-foot");
      var links = el("div", "dp-links");
      var a1 = el("a", "", "0 元试水专区 →"); a1.href = "/trial/";
      var a2 = el("a", "", "调价记录 →"); a2.href = "/changes/";
      links.appendChild(a1);
      links.appendChild(a2);
      foot.appendChild(links);
      foot.appendChild(el("p", "dp-disc muted", "自动采集自站点公开公告、公益/免费分组与 7 日调价，已排除造假/降智站；时效以原站为准，切勿大额预充。"));

      panel.appendChild(head);
      panel.appendChild(tabsEl);
      panel.appendChild(listEl);
      panel.appendChild(spEl);
      panel.appendChild(foot);
      document.body.appendChild(panel);

      closeBtn.addEventListener("click", function () { closePanel(true); });
      return panel;
    }

    function syncTabs() {
      if (!tabsEl) return;
      var counts = (feedData && feedData.counts) || {};
      Array.prototype.forEach.call(tabsEl.querySelectorAll("[data-dp-tab]"), function (b) {
        var k = b.getAttribute("data-dp-tab");
        var on = k === curTab;
        b.classList.toggle("on", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
        var cEl = b.querySelector(".dp-cnt");
        if (cEl) cEl.textContent = counts[k] != null ? String(counts[k]) : "";
      });
    }

    function renderFeed() {
      if (!listEl || !tabsEl) return;
      syncTabs();
      renderSponsor();
      listEl.textContent = "";
      if (!feedData) return;
      if (tsEl && feedData.updated_cst) tsEl.textContent = "更新于 " + feedData.updated_cst;
      var items = (feedData.items || []).filter(function (it) { return curTab === "all" || it.tab === curTab; });
      if (!items.length) {
        listEl.appendChild(el("p", "dp-empty muted", "当前分类暂无最新情报，可切到「全部」或前往 0 元试水专区查看。"));
        return;
      }
      var frag = document.createDocumentFragment();
      items.forEach(function (it) {
        var href = typeof it.href === "string" && it.href.indexOf("/site/") === 0 ? it.href : "/trial/";
        var card = el("a", "deal-it");
        card.href = href;
        var top = el("div", "deal-top");
        top.appendChild(el("span", "deal-tag c-" + String(it.cat || "promo").replace(/[^a-z]/g, ""), it.tag || "情报"));
        top.appendChild(el("b", "deal-name", it.name || it.domain || ""));
        if (it.grade) {
          var g = String(it.grade).replace(/[^A-Z]/g, "");
          top.appendChild(el("span", "gr gr-" + g, g));
        }
        if (it.verified) top.appendChild(el("span", "deal-ver", "已验真"));
        if (it.date) top.appendChild(el("time", "deal-dt", it.date));
        card.appendChild(top);
        if (it.title) card.appendChild(el("div", "deal-t", it.title));
        if (it.summary && it.summary !== it.title) card.appendChild(el("p", "deal-s deal-sub", it.summary));
        frag.appendChild(card);
      });
      listEl.appendChild(frag);
    }

    function openPanel(trigger, tab) {
      if (tab && validTab(tab)) curTab = tab;
      lastTrigger = trigger || btn;
      ensurePanel();
      panel.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      if (dot) dot.hidden = true;
      if (ver) { try { localStorage.setItem(SEEN_KEY, ver); } catch (e) {} }
      if (feedData) {
        renderFeed();
      } else {
        syncTabs();
        if (!loading) {
          loading = true;
          listEl.textContent = "";
          listEl.appendChild(el("p", "dp-empty muted", "正在加载近期活动与公益情报…"));
          fetch("/deals-feed.json")
            .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
            .then(function (doc) {
              loading = false;
              feedData = doc && typeof doc === "object" ? doc : { counts: {}, items: [], sponsors: [] };
              if (feedData.version) {
                ver = String(feedData.version);
                try { localStorage.setItem(SEEN_KEY, ver); } catch (e) {}
              }
              renderFeed();
            })
            .catch(function () {
              loading = false;
              if (listEl) {
                listEl.textContent = "";
                listEl.appendChild(el("p", "dp-empty muted", "情报加载失败，可直接前往下方「0 元试水专区」或「调价记录」查看。"));
              }
            });
        }
      }
      if (closeBtn) closeBtn.focus();
    }

    function closePanel(restoreFocus) {
      if (!panel || panel.hidden) return;
      panel.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      if (restoreFocus) {
        var target = lastTrigger || btn;
        try { target.focus(); } catch (e) {}
      }
    }

    btn.addEventListener("click", function () {
      if (panel && !panel.hidden) closePanel(false);
      else openPanel(btn);
    });

    document.addEventListener("click", function (e) {
      var trig = e.target && e.target.closest ? e.target.closest("[data-open-deals]") : null;
      if (trig) {
        e.preventDefault();
        var req = trig.getAttribute("data-open-deals") || "all";
        openPanel(trig, validTab(req) ? req : "all");
        return;
      }
      if (!panel || panel.hidden) return;
      if (!panel.contains(e.target) && !btn.contains(e.target)) closePanel(false);
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && panel && !panel.hidden) closePanel(true);
    });
  })();

  // ---------- L3 Crowd Telemetry Live Hydration & Live SVG Monitor Badge Builder (/site/<domain>/)
  (function () {
    var crowdPanel = document.querySelector("[data-crowd-host]");
    var badgeBox = document.querySelector("[data-badge-builder]");
    if (!crowdPanel && !badgeBox) return;

    function escH(s) {
      return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
      });
    }
    function fmtMs(ms) {
      if (typeof ms !== "number" || !isFinite(ms) || ms <= 0) return "—";
      return ms < 1000 ? Math.round(ms) + "ms" : (ms / 1000).toFixed(1) + "s";
    }
    function readSeed() {
      var el = crowdPanel && crowdPanel.querySelector("script.crowd-seed");
      if (!el) return { hm: [], recent: [], fallback: {} };
      try { return JSON.parse(el.textContent) || { hm: [], recent: [], fallback: {} }; } catch (e) { return { hm: [], recent: [], fallback: {} }; }
    }
    var seed = readSeed();

    // 1. Live SVG Monitor Badge Builder
    if (badgeBox) {
      var bDom = badgeBox.getAttribute("data-badge-builder") || "";
      var bImg = badgeBox.querySelector("[data-bdg-img]");
      var bCode = badgeBox.querySelector("[data-bdg-code]");
      var bCopy = badgeBox.querySelector("[data-bdg-copy]");
      var modeBtns = Array.prototype.slice.call(badgeBox.querySelectorAll("[data-bdg-mode]"));
      var fmtBtns = Array.prototype.slice.call(badgeBox.querySelectorAll("[data-bdg-fmt]"));
      var curMode = "status", curFmt = "md";
      var MODE_META = {
        status: ["agentied.work · 档案状态", "在线状态", "#0284c7"],
        price: ["agentied.work · 官价参考", "官价参考", "#059669"],
        probe: ["agentied.work · 真伪验真", "真伪验真", "#475569"]
      };
      function fallbackSvgUri(mode) {
        var m = MODE_META[mode] || MODE_META.status;
        var left = m[0];
        var right = (seed.fallback && seed.fallback[mode]) || "实时同步";
        var col = m[2];
        var estW = function (t) { var w = 0; for (var i = 0; i < t.length; i++) w += t.charCodeAt(i) > 127 ? 12.2 : 6.9; return Math.ceil(w); };
        var lw = Math.max(76, estW(left) + 18), rw = Math.max(66, estW(right) + 18), tw = lw + rw;
        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + tw + '" height="22" viewBox="0 0 ' + tw + ' 22">'
          + '<clipPath id="c"><rect width="' + tw + '" height="22" rx="4" fill="#fff"/></clipPath>'
          + '<g clip-path="url(#c)"><rect width="' + lw + '" height="22" fill="#1e293b"/><rect x="' + lw + '" width="' + rw + '" height="22" fill="' + col + '"/></g>'
          + '<g fill="#fff" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="600">'
          + '<text x="' + Math.round(lw / 2) + '" y="14.5">' + escH(left) + '</text>'
          + '<text x="' + (lw + Math.round(rw / 2)) + '" y="14.5">' + escH(right) + '</text></g></svg>';
        return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      }
      function syncBadge() {
        var enc = encodeURIComponent(bDom);
        var relSrc = "/api/badge/" + enc + ".svg?mode=" + curMode;
        var absSrc = "https://agentied.work" + relSrc;
        var siteHref = "https://agentied.work/site/" + enc + "/";
        var alt = bDom + " " + ((MODE_META[curMode] && MODE_META[curMode][1]) || "实时状态");
        if (bImg) {
          bImg.dataset.fbMode = curMode;
          bImg.src = relSrc;
          bImg.alt = alt;
        }
        if (bCode) {
          bCode.textContent = curFmt === "html"
            ? '<a href="' + siteHref + '" target="_blank" rel="noopener"><img src="' + absSrc + '" alt="' + alt + '" height="22"></a>'
            : "[![" + alt + "](" + absSrc + ")](" + siteHref + ")";
        }
        modeBtns.forEach(function (b) {
          var on = b.getAttribute("data-bdg-mode") === curMode;
          b.classList.toggle("primary", on);
          b.setAttribute("aria-pressed", on ? "true" : "false");
        });
        fmtBtns.forEach(function (b) {
          var on = b.getAttribute("data-bdg-fmt") === curFmt;
          b.classList.toggle("primary", on);
          b.setAttribute("aria-pressed", on ? "true" : "false");
        });
      }
      if (bImg) {
        bImg.addEventListener("error", function () {
          if (bImg.src.indexOf("data:image/svg+xml") === 0) return;
          bImg.src = fallbackSvgUri(bImg.dataset.fbMode || curMode);
        });
        if (bImg.complete && bImg.naturalWidth === 0) bImg.src = fallbackSvgUri(curMode);
      }
      modeBtns.forEach(function (b) { b.addEventListener("click", function () { curMode = b.getAttribute("data-bdg-mode") || "status"; syncBadge(); }); });
      fmtBtns.forEach(function (b) { b.addEventListener("click", function () { curFmt = b.getAttribute("data-bdg-fmt") || "md"; syncBadge(); }); });
      if (bCopy && bCode) {
        bCopy.addEventListener("click", function () {
          var txt = bCode.textContent || "";
          var done = function () { bCopy.textContent = "已复制 ✓"; setTimeout(function () { bCopy.textContent = "复制代码"; }, 1600); };
          if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(txt).then(done, function () { bCopy.textContent = "请手动复制"; });
          else bCopy.textContent = "请手动复制";
        });
      }
    }

    // 2. Live L3 Crowd Telemetry Hydration (server /api/telemetry + browser localStorage own tests)
    if (!crowdPanel) return;
    var host = (crowdPanel.getAttribute("data-crowd-host") || "").toLowerCase();
    if (!host) return;
    var hmEl = crowdPanel.querySelector("[data-crowd-hm]");
    var listEl = crowdPanel.querySelector("[data-crowd-list]");
    var statEl = crowdPanel.querySelector("[data-crowd-stat]");

    function loadLocalCrowd() {
      try {
        var raw = JSON.parse(localStorage.getItem("rc_crowd_v1") || "[]");
        if (!Array.isArray(raw)) return [];
        return raw.filter(function (x) { return x && String(x.d || "").toLowerCase() === host && x.m; });
      } catch (e) { return []; }
    }

    function median(arr) {
      if (!arr.length) return null;
      var s = arr.slice().sort(function (a, b) { return a - b; });
      return s[Math.floor((s.length - 1) / 2)];
    }

    function applyHydration(apiDoc, localList) {
      var apiModels = (apiDoc && Array.isArray(apiDoc.models)) ? apiDoc.models : [];
      var apiRecent = (apiDoc && Array.isArray(apiDoc.recent)) ? apiDoc.recent : [];
      var hasLive = (apiDoc && apiDoc.samples > 0) || localList.length > 0;
      if (!hasLive) return;

      // Merge per-model heatmap rows: static L2/L4 + live API L3 + local own runs
      var map = {};
      (seed.hm || []).forEach(function (r) {
        map[r.model] = { model: r.model, cells: (r.cells || []).slice() };
      });
      apiModels.forEach(function (m) {
        if (!map[m.model]) map[m.model] = { model: m.model, cells: [] };
        (m.cells || []).forEach(function (c) {
          map[m.model].cells.push({
            st: c.st, ts: String(c.ts || "").slice(0, 10), src: "社区众测",
            ttfb: c.ttfb, tps: c.tps, diag: c.diag || (c.st === "ok" ? "通过" : (c.st === "warn" ? "存疑" : "异常"))
          });
        });
      });
      localList.slice().reverse().forEach(function (r) {
        var key = String(r.m);
        if (!map[key]) map[key] = { model: key, cells: [] };
        var st = r.st === "pass" ? "ok" : (r.st === "warn" ? "warn" : "fail");
        map[key].cells.push({
          st: st, ts: String(r.ts || "").slice(0, 10), src: "我的实测",
          ttfb: r.ttfb, tps: r.tps, diag: r.diag || (st === "ok" ? "通过" : "异常")
        });
      });
      var rows = Object.keys(map).map(function (k) {
        var cs = map[k].cells.slice(-14);
        var pass = cs.filter(function (c) { return c.st === "ok"; }).length;
        return { model: k, pass: pass, total: cs.length, cells: cs };
      }).sort(function (a, b) { return b.total - a.total || a.model.localeCompare(b.model); }).slice(0, 12);

      if (hmEl && rows.length) {
        hmEl.innerHTML = rows.map(function (r) {
          var sqs = r.cells.map(function (c) {
            var parts = [c.ts, c.src, c.diag];
            if (typeof c.ttfb === "number" && c.ttfb > 0) parts.push("首字 " + fmtMs(c.ttfb));
            if (typeof c.tps === "number" && c.tps > 0) parts.push(Math.round(c.tps) + " tok/s");
            return '<i class="hm-sq ' + escH(c.st) + '" tabindex="0" data-tip="' + escH(parts.filter(Boolean).join(" · ")) + '"></i>';
          }).join("");
          return '<div class="hm-row"><code class="hm-m">' + escH(r.model) + '</code><span class="hm-ratio">通过 ' + r.pass + "/" + r.total + '</span><div class="hm-cells">' + sqs + "</div></div>";
        }).join("");
      }

      // Merge recent diagnostic cards (local own -> API L3 -> static L2/L4)
      var cards = [];
      localList.slice(0, 4).forEach(function (r) {
        var st = r.st === "pass" ? "ok" : (r.st === "warn" ? "warn" : "fail");
        cards.push({
          model: r.m, status: st,
          label: st === "ok" ? "实测通过" : (st === "warn" ? "存疑" : "异常"),
          source: "我的本机实测", ts: String(r.ts || "").slice(0, 10),
          ttfb_ms: r.ttfb, tps: r.tps, summary: r.diag || "已完成匿名验真探测"
        });
      });
      apiRecent.slice(0, 4).forEach(function (r) {
        cards.push({
          model: r.model, status: r.status || "ok",
          label: r.status === "ok" ? "众测通过" : (r.status === "warn" ? "存疑" : "异常"),
          source: "社区众测", ts: String(r.ts || "").slice(0, 10),
          ttfb_ms: r.ttfb_ms, tps: r.tps, summary: r.diag || "社区匿名实测记录"
        });
      });
      (seed.recent || []).slice(0, 4).forEach(function (r) { cards.push(r); });

      if (listEl && cards.length) {
        listEl.innerHTML = cards.slice(0, 6).map(function (r) {
          var bCls = r.status === "ok" ? "ok" : (r.status === "warn" ? "warn" : "danger");
          var spdBits = [];
          if (typeof r.ttfb_ms === "number" && r.ttfb_ms > 0) spdBits.push("首字 <b>" + escH(fmtMs(r.ttfb_ms)) + "</b>");
          if (typeof r.tps === "number" && r.tps > 0) spdBits.push("吞吐 <b>" + Math.round(r.tps) + " tok/s</b>");
          return '<article class="cr-card s-' + escH(r.status) + '">'
            + '<div class="cr-top"><code>' + escH(r.model) + '</code><span class="badge ' + bCls + '">' + escH(r.label) + '</span><small class="muted">' + escH(r.source) + " · " + escH(r.ts) + "</small></div>"
            + (spdBits.length ? '<p class="cr-spd">' + spdBits.join(" · ") + "</p>" : "")
            + '<p class="cr-sum">' + escH(r.summary) + "</p></article>";
        }).join("");
      }

      var totalCrowd = (apiDoc && apiDoc.samples ? apiDoc.samples : 0) + (apiDoc && apiDoc.enabled ? 0 : localList.length);
      if (statEl) {
        statEl.textContent = "已聚合 " + rows.length + " 款模型 · 近期实测 " + Math.max(totalCrowd, cards.length) + " 次";
      }

      // Promote L0 heartbeat card in Section 01 to L3 社区众测 when live/local crowd telemetry exists!
      var telGrid = document.querySelector('[data-tel-host="' + host.replace(/"/g, "") + '"]');
      if (telGrid && telGrid.getAttribute("data-tel-level") === "L0") {
        var allSamples = apiRecent.length ? apiRecent : localList.map(function (r) {
          return { ok: r.ok, ttfb_ms: r.ttfb, tps: r.tps, cache_hit: r.cache, tool_ok: r.tool };
        });
        var ttfbM = (apiDoc && apiDoc.p50_ttfb_ms) || median(allSamples.map(function (x) { return x.ttfb_ms; }).filter(function (v) { return typeof v === "number" && v > 0; }));
        var tpsM = (apiDoc && apiDoc.p50_tps) || median(allSamples.map(function (x) { return x.tps; }).filter(function (v) { return typeof v === "number" && v > 0; }));
        var okRate = (apiDoc && typeof apiDoc.ok_rate === "number")
          ? apiDoc.ok_rate
          : (allSamples.length ? Math.round(allSamples.filter(function (x) { return x.ok; }).length / allSamples.length * 1000) / 10 : null);
        var spdParts = [];
        if (ttfbM) spdParts.push("首字 " + fmtMs(ttfbM));
        if (tpsM) spdParts.push(Math.round(tpsM) + " tok/s");
        if (spdParts.length || okRate != null) {
          var hbCard = telGrid.closest(".hb-card");
          var tierEl = hbCard && hbCard.querySelector("[data-tel-tier]");
          if (tierEl) {
            tierEl.className = "tel-tier t-l3";
            tierEl.textContent = "用户实测点亮";
            tierEl.setAttribute("data-tip", "L3 社区众测点亮：由真实用户带 Key 匿名测速聚合");
          }
          var windowEl = telGrid.querySelector("[data-tel-window]");
          if (windowEl && okRate != null) windowEl.textContent = "近 14 日众测";
          var upEl = telGrid.querySelector("[data-tel-up]");
          var upSub = telGrid.querySelector("[data-tel-up-sub]");
          if (upEl && okRate != null) {
            upEl.textContent = okRate.toFixed(1) + "%";
            upEl.className = "tel-v " + (okRate >= 95 ? "ok" : (okRate >= 80 ? "warn" : "fail"));
          }
          if (upSub) upSub.textContent = "近 14 日众测成功率（" + Math.max(allSamples.length, (apiDoc && apiDoc.samples) || 0) + " 次）";
          var spdEl = telGrid.querySelector("[data-tel-spd]");
          var spdSub = telGrid.querySelector("[data-tel-spd-sub]");
          if (spdEl && spdParts.length) spdEl.textContent = spdParts.join(" · ");
          if (spdSub && spdParts.length) spdSub.textContent = "社区匿名实测中位值";
          var featEl = telGrid.querySelector("[data-tel-feat]");
          var featSub = telGrid.querySelector("[data-tel-feat-sub]");
          var cacheObs = allSamples.filter(function (x) { return typeof x.cache_hit === "boolean"; });
          var toolObs = allSamples.filter(function (x) { return typeof x.tool_ok === "boolean"; });
          var cRate = (apiDoc && typeof apiDoc.cache_rate === "number") ? apiDoc.cache_rate : (cacheObs.length ? Math.round(cacheObs.filter(function (x) { return x.cache_hit; }).length / cacheObs.length * 100) : null);
          var tRate = (apiDoc && typeof apiDoc.tool_rate === "number") ? apiDoc.tool_rate : (toolObs.length ? Math.round(toolObs.filter(function (x) { return x.tool_ok; }).length / toolObs.length * 100) : null);
          var featParts = [];
          if (cRate != null) featParts.push("缓存 " + cRate + "%");
          if (tRate != null) featParts.push("工具 " + tRate + "%");
          if (featEl && featParts.length) {
            featEl.textContent = featParts.join(" · ");
            if (featSub) featSub.textContent = "社区匿名实测通过率";
          }
          var srcEl = telGrid.querySelector("[data-tel-src]");
          var srcSub = telGrid.querySelector("[data-tel-src-sub]");
          if (srcEl) srcEl.textContent = "L3";
          if (srcSub) srcSub.textContent = apiDoc && apiDoc.samples ? "社区匿名众测聚合" : "本机自测即时点亮";
          var ctaEl = hbCard && hbCard.querySelector("[data-tel-cta]");
          if (ctaEl) {
            var sp0 = ctaEl.querySelector("span");
            if (sp0) sp0.textContent = "已由社区实测点亮 · ";
          }
        }
      }
    }

    var localRecs = loadLocalCrowd();
    if (localRecs.length) applyHydration(null, localRecs);
    fetch("/api/telemetry?domain=" + encodeURIComponent(host))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (doc) { if (doc && doc.ok) applyHydration(doc, localRecs); })
      .catch(function () {});
  })();

  // ---------- /merchant/ interactive claim & notice submission portal
  (function initMerchantPortal() {
    var app = document.getElementById("merchant-app");
    if (!app) return;
    var cf = document.getElementById("mc-claim-form");
    var nf = document.getElementById("mc-notice-form");
    var initBtn = document.getElementById("mc-init-btn");
    var copyClaimBtn = document.getElementById("mc-copy-claim");
    var claimSt = document.getElementById("mc-claim-status");
    var claimOut = document.getElementById("mc-claim-out");
    var copyNoticeBtn = document.getElementById("mc-copy-notice");
    var noticeSt = document.getElementById("mc-notice-status");
    var noticeOut = document.getElementById("mc-notice-out");

    function showOut(outEl, statusEl, txt, msg, isErr) {
      if (statusEl) {
        statusEl.textContent = msg || "";
        statusEl.style.color = isErr ? "var(--bad)" : "var(--ok)";
      }
      if (outEl) {
        outEl.textContent = txt || "";
        outEl.hidden = !txt;
      }
    }

    function copyText(txt, statusEl) {
      if (!txt || !navigator.clipboard) return;
      navigator.clipboard.writeText(txt).then(function () {
        if (statusEl) statusEl.textContent = "已复制到剪贴板";
      }).catch(function () {});
    }

    if (cf && initBtn) {
      initBtn.addEventListener("click", function () {
        var fd = new FormData(cf);
        var dom = String(fd.get("domain") || "").trim();
        var method = String(fd.get("method") || "well_known_txt");
        if (!dom) { showOut(claimOut, claimSt, "", "请先输入站点域名", true); return; }
        showOut(claimOut, claimSt, "", "正在生成所有权挑战码…", false);
        fetch("/api/merchant", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "init_claim", domain: dom, method: method })
        }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (res) {
            if (!res.ok || !res.j.ok) {
              showOut(claimOut, claimSt, "", (res.j && res.j.error) || "挑战码生成失败", true);
              return;
            }
            var codeInp = cf.querySelector('input[name="code"]');
            if (codeInp) codeInp.value = res.j.code || "";
            var txt = "验证指令：" + (res.j.instructions || "") + "\n标记全文：\n" + (res.j.marker || "") + "\n\n归档命令示例：\n" + (res.j.cli_preview || "");
            showOut(claimOut, claimSt, txt, "挑战码已生成，请放置后点「2. 实时机检所有权」", false);
            if (copyClaimBtn) copyClaimBtn.disabled = false;
          }).catch(function () {
            var code = "chk_" + Math.random().toString(16).slice(2, 12);
            var codeInp = cf.querySelector('input[name="code"]');
            if (codeInp) codeInp.value = code;
            var marker = "agentied-claim=" + dom.toLowerCase() + ":" + code;
            showOut(claimOut, claimSt, "本地静态预览标记（生产环境会通过边缘 API 实时校验）：\n" + marker, "已生成本地预览挑战码", false);
            if (copyClaimBtn) copyClaimBtn.disabled = false;
          });
      });

      cf.addEventListener("submit", function (e) {
        e.preventDefault();
        var fd = new FormData(cf);
        var payload = {
          action: "verify_claim",
          domain: String(fd.get("domain") || "").trim(),
          brand_name: String(fd.get("brand_name") || "").trim(),
          method: String(fd.get("method") || "well_known_txt"),
          code: String(fd.get("code") || "").trim(),
          qq_group: String(fd.get("qq_group") || "").trim(),
          telegram: String(fd.get("telegram") || "").trim(),
          daily_usage_tier: String(fd.get("daily_usage_tier") || "").trim(),
          public_status_url: String(fd.get("public_status_url") || "").trim(),
          open_pricing: cf.querySelector('input[name="open_pricing"]').checked,
          probe_key: cf.querySelector('input[name="probe_key"]').checked,
          no_tamper_pledge: cf.querySelector('input[name="no_tamper_pledge"]').checked
        };
        if (!payload.domain || !payload.code) {
          showOut(claimOut, claimSt, "", "请填写域名并先生成挑战码", true);
          return;
        }
        if (!payload.no_tamper_pledge) {
          showOut(claimOut, claimSt, "", "必须勾选反掉包与客观打分合规契约", true);
          return;
        }
        showOut(claimOut, claimSt, "", "正在发起实时 HTTPS / DNS 所有权机检…", false);
        fetch("/api/merchant", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (res) {
            if (!res.ok || !res.j.ok) {
              showOut(claimOut, claimSt, JSON.stringify(res.j.proof || res.j, null, 2), (res.j && res.j.error) || "所有权核验未通过", true);
              return;
            }
            var lines = ["域名所有权核验通过！"];
            if (res.j.manage_token) lines.push("商家管理令牌（仅显示一次，请妥善保存）：" + res.j.manage_token);
            lines.push("归档命令：\n" + (res.j.cli_archive_cmd || ""));
            lines.push("\n认领凭证 JSON：\n" + JSON.stringify(res.j.claim, null, 2));
            showOut(claimOut, claimSt, lines.join("\n"), res.j.kv_saved ? "认领已实时入库！" : "核验通过，请复制凭证通过 Issue/审核归档", false);
            if (copyClaimBtn) copyClaimBtn.disabled = false;
            if (nf && res.j.manage_token) {
              var mt = nf.querySelector('input[name="manage_token"]');
              var nd = nf.querySelector('input[name="domain"]');
              if (mt) mt.value = res.j.manage_token;
              if (nd) nd.value = payload.domain;
            }
          }).catch(function () {
            showOut(claimOut, claimSt, "", "当前为静态本地预览，无边缘 /api/merchant 运行时；生产环境可实时机检", true);
          });
      });

      if (copyClaimBtn && claimOut) {
        copyClaimBtn.addEventListener("click", function () { copyText(claimOut.textContent, claimSt); });
      }
    }

    if (nf) {
      nf.addEventListener("submit", function (e) {
        e.preventDefault();
        var fd = new FormData(nf);
        var tok = String(fd.get("manage_token") || "").trim();
        var payload = {
          action: "publish_notice",
          domain: String(fd.get("domain") || "").trim(),
          kind: String(fd.get("kind") || "promo"),
          title: String(fd.get("title") || "").trim(),
          summary: String(fd.get("summary") || "").trim(),
          cta_url: String(fd.get("cta_url") || "").trim(),
          days: Number(fd.get("days") || 14)
        };
        if (!payload.domain || !payload.title || !payload.summary) {
          showOut(noticeOut, noticeSt, "", "请完整填写域名、标题与详情说明", true);
          return;
        }
        var hdrs = { "Content-Type": "application/json" };
        if (tok) hdrs["Authorization"] = "Bearer " + tok;
        showOut(noticeOut, noticeSt, "", "正在执行严格规则校验…", false);
        fetch("/api/merchant", { method: "POST", headers: hdrs, body: JSON.stringify(payload) })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (res) {
            if (!res.ok || !res.j.ok) {
              showOut(noticeOut, noticeSt, "", (res.j && res.j.error) || "校验未通过", true);
              return;
            }
            var txt = "严格规则校验通过！\n归档命令：\n" + (res.j.cli_archive_cmd || "") + "\n\n活动 Payload：\n" + JSON.stringify(res.j.notice, null, 2);
            showOut(noticeOut, noticeSt, txt, res.j.kv_queued ? "已进入边缘待审发布队列！" : "校验通过，请复制清单提交审核", false);
            if (copyNoticeBtn) copyNoticeBtn.disabled = false;
          }).catch(function () {
            showOut(noticeOut, noticeSt, "", "无法连接 /api/merchant，请部署至 Cloudflare Pages 后试用在线校验", true);
          });
      });

      if (copyNoticeBtn && noticeOut) {
        copyNoticeBtn.addEventListener("click", function () { copyText(noticeOut.textContent, noticeSt); });
      }
    }
  })();

  // ---------- Unified Market Workbench, 5 Cell-Level Primitives & /stations/ Index Tail Hydration
  (function () {
    var stIdxPromise = null;
    var searchIdxPromise = null;
    var shardCache = {};
    var popEl = null;
    var modalBg = null;
    var toastEl = null;
    var toastTimer = null;

    var FLAG_OFFICIAL = {
      "claude-sonnet-5-5": [20.0, 100.0],
      "claude-opus-5-5": [33.4, 166.8],
      "gpt-6-astra": [66.7, 266.8],
      "gpt-6.1-sol": [13.3, 53.4],
      "deepseek-v4.1-flash": [1.0, 4.0],
      "gemini-4-carbon": [8.3, 33.4]
    };
    var DIM_LABELS = ["在线", "资历", "透明", "口碑", "速度", "防暗涨", "干净"];
    var DIM_MED_DEF = [70, 52, 92, 30, 50, 100, 80];
    var FLAGGED_VER = { fake: 1, downgraded: 1, suspect: 1 };

    function escH(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }
    function fmtMoney(v) {
      if (v == null || !isFinite(v)) return "—";
      if (v === 0) return "¥0";
      if (v >= 100) return "¥" + Math.round(v).toLocaleString();
      if (v >= 1) return "¥" + Number(v).toFixed(2).replace(/\.?0+$/, "");
      if (v >= 0.01) return "¥" + Number(v).toFixed(4).replace(/\.?0+$/, "");
      return "¥" + Number(v).toFixed(6).replace(/\.?0+$/, "");
    }
    function fmtRank(tr) {
      if (!tr) return "未上榜";
      if (tr >= 10000) return tr < 1000000 ? "#" + (tr / 10000).toFixed(1) + "万" : "#" + Math.round(tr / 10000) + "万";
      return "#" + Number(tr).toLocaleString();
    }
    function fmtAge(days) {
      if (days == null) return "—";
      return days >= 365 ? (days / 365).toFixed(1) + "年" : Math.max(1, Math.round(days / 30)) + "个月";
    }
    function fmtSecZh(ms) {
      if (ms == null || !isFinite(ms) || ms <= 0) return "";
      var sec = Number(ms) / 1000;
      if (sec < 0.05) return "<0.1秒";
      return sec.toFixed(1) + "秒";
    }
    function fmtTenBudget(estMon) {
      if (estMon == null || !isFinite(estMon) || estMon <= 0) return "";
      var months = Math.min(99, 10 / Number(estMon));
      if (months < 1) return "¥10约用" + Math.max(1, Math.round(months * 30)) + "天";
      if (months >= 10) return "¥10约用" + Math.round(months) + "个月";
      return "¥10约用" + months.toFixed(1) + "个月";
    }
    function showToast(msg) {
      if (!toastEl) {
        toastEl = document.createElement("div");
        toastEl.className = "mkt-toast";
        toastEl.hidden = true;
        document.body.appendChild(toastEl);
      }
      toastEl.textContent = msg;
      toastEl.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { toastEl.hidden = true; }, 1600);
    }
    function loadStIdx() {
      return window.RCData.getStations();
    }
    function loadSearchIdx() {
      return window.RCData.getSearch();
    }
    function loadEntity(row) {
      if (!row || !row.shd) return Promise.resolve(null);
      return window.RCData.getShard(row.shd).then(function (bucket) { return (bucket && bucket[row.d]) || null; });
    }
    function ensurePop() {
      if (!popEl) {
        popEl = document.createElement("div");
        popEl.className = "mkt-pop";
        popEl.hidden = true;
        document.body.appendChild(popEl);
      }
      return popEl;
    }
    function closePop() { if (popEl) popEl.hidden = true; }
    function ensureModal() {
      if (!modalBg) {
        modalBg = document.createElement("div");
        modalBg.className = "mkt-modal-bg";
        modalBg.hidden = true;
        modalBg.addEventListener("click", function (e) { if (e.target === modalBg) closeModal(); });
        document.body.appendChild(modalBg);
      }
      return modalBg;
    }
    function closeModal() { if (modalBg) modalBg.hidden = true; }
    function openModal(title, sub, bodyHtml, footHtml) {
      closePop();
      var bg = ensureModal();
      bg.innerHTML =
        '<div class="mkt-modal" role="dialog" aria-modal="true">' +
        '<div class="mkt-modal-h"><div><strong>' + escH(title) + '</strong>' + (sub ? '<div class="muted" style="font-size:12px;margin-top:2px">' + escH(sub) + '</div>' : '') + '</div>' +
        '<button type="button" class="mkt-abtn" data-mkt-close="1">关闭 ✕</button></div>' +
        '<div class="mkt-modal-b" id="mkt-modal-b">' + bodyHtml + '</div>' +
        (footHtml ? '<div class="mkt-modal-f">' + footHtml + '</div>' : '') +
        '</div>';
      bg.hidden = false;
      var cb = bg.querySelector('[data-mkt-close]');
      if (cb) cb.addEventListener("click", closeModal);
      return bg;
    }

    function renderMonogram(dom, name, grade) {
      var raw = String(name || dom || "R").trim();
      var ch = "";
      for (var i = 0; i < raw.length; i++) {
        var c = raw.charAt(i);
        if (/[A-Za-z0-9\u4e00-\u9fff]/.test(c)) { ch = c.toUpperCase(); break; }
      }
      if (!ch) ch = String(dom || "R").charAt(0).toUpperCase();
      var g = String(grade || "").toUpperCase();
      var cls = g === "S" ? "av-s" : (g === "A" ? "av-a" : (g === "C" ? "av-c" : (g === "D" ? "av-d" : "av-b")));
      return '<span class="mkt-av ' + cls + '" aria-hidden="true">' + escH(ch) + '</span>';
    }
    function renderFpSvg(d7) {
      var arr = Array.isArray(d7) && d7.length === 7 ? d7 : [50, 50, 50, 50, 50, 100, 70];
      var out = [];
      for (var i = 0; i < 7; i++) {
        var v = Math.max(0, Math.min(100, Number(arr[i]) || 0));
        var h = Math.max(2, Math.round(v / 100 * 16));
        var col = v >= 90 ? "#22c55e" : (v >= 60 ? "#3662e3" : "#f59e0b");
        out.push('<rect x="' + (i * 6 + 1) + '" y="' + (17 - h) + '" width="4.5" height="' + h + '" rx="1.2" fill="' + col + '"/>');
      }
      return '<svg class="mkt-fp" viewBox="0 0 44 18" aria-hidden="true">' + out.join("") + '</svg>';
    }
    function renderHbStrip(hb) {
      var s = String(hb || "............");
      var out = [];
      for (var i = 0; i < 12; i++) {
        var c = s.charAt(i);
        var cls = (c === "o" || c === "s" || c === "x" || c === "l" || c === "e") ? c : "n";
        out.push('<i class="mkt-hb-b ' + cls + '"></i>');
      }
      return '<div class="mkt-hb-strip">' + out.join("") + '</div>';
    }
    function getOfficial(doc, canon) {
      var o = doc && doc.official && doc.official[canon];
      if (Array.isArray(o) && o.length >= 2) return o;
      return FLAG_OFFICIAL[canon] || [20.0, 100.0];
    }

    // Shared 5 Cell-Level Primitives (callable on /, /stations/, /site/*/)
    var activeModelIdx = 0;
    function activeCanon(doc) {
      var fl = (doc && doc.flagships) || Object.keys(FLAG_OFFICIAL);
      return fl[activeModelIdx] || fl[0] || "claude-sonnet-5-5";
    }
    function openPopover(dom, anchorEl) {
      closeModal();
      var pop = ensurePop();
      pop.innerHTML = '<div class="muted">正在加载站点实体…</div>';
      pop.hidden = false;
      var rect = anchorEl ? anchorEl.getBoundingClientRect() : { left: 40, bottom: 120 };
      var left = Math.min(window.innerWidth - 426, Math.max(12, rect.left - 20));
      var top = Math.min(window.innerHeight - 320, Math.max(66, rect.bottom + 8));
      pop.style.left = left + "px";
      pop.style.top = top + "px";
      loadStIdx().then(function (doc) {
        var row = doc.byDom[dom];
        if (!row) { pop.innerHTML = '<div class="muted">未找到该站点档案</div>'; return; }
        return loadEntity(row).then(function (ent) {
          var nm = row.n || row.d;
          var grps = (ent && ent.grps) || [];
          var grpHtml = grps.length ? grps.slice(0, 8).map(function (g) {
            return '<span class="mkt-tag ' + (g.k ? "warn" : "blue") + '">' + escH(g.n) + ' ×' + g.r + (g.k ? ' ⚠' : '') + '</span>';
          }).join(" ") : '<span class="muted">单默认分组</span>';
          var epHtml = (ent && ent.ep && ent.ep.length) ? ent.ep.join(" · ") : "OpenAI 兼容";
          pop.innerHTML =
            '<div class="mkt-pop-h"><div><strong style="font-size:15px">' + escH(nm) + '</strong> ' +
            '<span class="mkt-tag ' + (row.sc >= 70 ? "ok" : (row.sc >= 55 ? "warn" : "bad")) + '">' + escH(row.g) + '·' + row.sc + '</span>' +
            '<div class="mono muted" style="font-size:11.5px;margin-top:2px">https://' + escH(dom) + '</div></div>' +
            '<button type="button" class="mkt-abtn" data-pop-close="1">✕</button></div>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:9px">' +
            '<button type="button" class="mkt-abtn" data-pop-cp="https://' + escH(dom) + '">复制接口地址</button>' +
            '<span class="mkt-tag blue">流量 ' + escH(fmtRank(row.tr)) + '</span>' +
            '<span class="mkt-tag mute">站龄 ' + escH(fmtAge(row.age)) + '</span>' +
            (row.tp != null ? '<span class="mkt-tag mute">充值 ¥' + row.tp + '/$1</span>' : '') +
            '</div>' +
            '<div style="font-size:11.5px;color:var(--ink3);margin-bottom:5px"><strong>真实内部自分组（共 ' + grps.length + ' 组）</strong></div>' +
            '<div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:10px">' + grpHtml + '</div>' +
            '<div style="font-size:11.5px;color:var(--ink3);margin-bottom:10px">协议支持：' + escH(epHtml) + '</div>' +
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:8px;border-top:1px solid var(--line);flex-wrap:wrap">' +
            '<div style="display:flex;gap:5px;flex-wrap:wrap">' +
            '<button type="button" class="mkt-abtn brw" data-mini-browse="' + escH(dom) + '" data-mini-name="' + escH(row.n || dom) + '">🌐 站内开窗</button>' +
            '<button type="button" class="mkt-abtn" data-vault-add="' + escH(dom) + '" data-vault-name="' + escH(row.n || dom) + '">🔑 进实战舱</button>' +
            '<button type="button" class="mkt-abtn" data-mkt-open="price" data-dom="' + escH(dom) + '">完整计价</button>' +
            '<button type="button" class="mkt-abtn" data-mkt-open="health" data-dom="' + escH(dom) + '">7维</button>' +
            '</div>' +
            '<a class="mkt-abtn go" href="/site/' + escH(dom) + '/" style="display:inline-flex;align-items:center">档案页 →</a></div>';
          pop.querySelector("[data-pop-close]").addEventListener("click", closePop);
          var cp = pop.querySelector("[data-pop-cp]");
          if (cp) cp.addEventListener("click", function () { copyText(cp.getAttribute("data-pop-cp")); showToast("已复制接口地址"); });
        });
      });
    }

    function openPricingModal(dom) {
      openModal("完整计价与分组建模", dom, '<div class="muted">正在加载站点分组与价目模型…</div>', "");
      loadStIdx().then(function (doc) {
        var row = doc.byDom[dom];
        if (!row) return;
        return loadEntity(row).then(function (ent) {
          var canon = activeCanon(doc);
          var off = getOfficial(doc, canon);
          var offIn = off[0], offOut = off[1];
          var offChat = window.RCPricing.blendChat(offIn, offOut);
          var offCache = window.RCPricing.blendCache(offIn, offOut, offIn * 0.1);
          var fsHit = null;
          if (Array.isArray(row.fs)) {
            for (var i = 0; i < row.fs.length; i++) if (row.fs[i][0] === activeModelIdx) { fsHit = row.fs[i]; break; }
          }
          var pxHit = null;
          if (ent && Array.isArray(ent.px)) {
            for (var j = 0; j < ent.px.length; j++) if (ent.px[j][0] === canon) { pxHit = ent.px[j]; break; }
            if (!pxHit && ent.px.length) { pxHit = ent.px[0]; canon = pxHit[0]; }
          }
          var baseIn = fsHit ? fsHit[1] : (pxHit ? pxHit[1] : offIn * (row.off ? row.off / 100 : 0.35));
          var baseOut = fsHit ? fsHit[2] : (pxHit ? pxHit[2] : offOut * (row.off ? row.off / 100 : 0.35));
          var baseCache = (fsHit && typeof fsHit[3] === "number")
            ? fsHit[3]
            : ((pxHit && typeof pxHit[3] === "number") ? pxHit[3] : +(baseIn * 0.1).toFixed(4));
          var grps = (ent && ent.grps && ent.grps.length) ? ent.grps : [{ n: "default", r: 1, s: 1, k: 0, b: "常规", t: "" }];
          var selIdx = 0, rounds = 50, cachePct = 50;
          var baseRatio = grps[0].r > 0 ? grps[0].r : 1;

          function renderInner() {
            var g = grps[selIdx] || grps[0];
            var scale = baseRatio > 0 ? (g.r / baseRatio) : 1;
            var sIn = baseIn * scale, sOut = baseOut * scale, sCache = baseCache * scale;
            var sChat = window.RCPricing.blendChat(sIn, sOut);
            var sCacheMix = window.RCPricing.blendCache(sIn, sOut, sCache);
            var mulChat = offChat > 0 ? sChat / offChat : 1;
            var saveChat = Math.round((1 - mulChat) * 100);
            var mulCache = offCache > 0 ? sCacheMix / offCache : 1;
            var saveCache = Math.round((1 - mulCache) * 100);
            var offMon = window.RCPricing.monthlyEstimate(offIn, offOut, offIn * 0.1, rounds, cachePct);
            var stMon = window.RCPricing.monthlyEstimate(sIn, sOut, sCache, rounds, cachePct);
            var monSave = offMon > 0 ? Math.round((1 - stMon / offMon) * 100) : 0;

            var grpBtns = grps.slice(0, 12).map(function (it, idx) {
              return '<button type="button" class="mkt-grp-btn' + (idx === selIdx ? " on" : "") + (it.k ? " risk" : "") + '" data-pg="' + idx + '">' +
                '<span class="mono">' + escH(it.n) + '</span><span class="mkt-tag ' + (it.k ? "warn" : "blue") + '">×' + it.r + '</span>' +
                (it.k ? '<span style="color:var(--warn)">⚠</span>' : '') + '</button>';
            }).join("");

            var html =
              '<div><div style="font-size:12px;font-weight:700;color:var(--ink3);margin-bottom:6px">① 切该站真实内部自分组（共 ' + grps.length + ' 组 · 充值口径 ' + (row.tp != null ? ("¥" + row.tp + "/$1") : "未公开") + '）</div>' +
              '<div class="mkt-grp-grid">' + grpBtns + '</div>' +
              (g.k ? '<div style="margin-top:6px;font-size:12px;color:var(--warn)">提醒：分组 <code>' + escH(g.n) + '</code> 含特惠/逆向标记（' + escH(g.b) + '），主力生产建议优先选常规按量组。</div>' : '') +
              '</div>' +
              '<table class="mkt-ptbl"><thead><tr><th>计价项目（' + escH(canon) + ' · ' + escH(g.n) + '）</th><th>本站实付</th><th>官方参考</th><th>相对折算</th></tr></thead><tbody>' +
              '<tr><td>输入价格（每百万 token）</td><td class="mono" style="color:var(--rose-dark);font-weight:800">' + fmtMoney(sIn) + '</td><td class="mono">' + fmtMoney(offIn) + '</td><td class="mono">×' + (offIn > 0 ? (sIn / offIn).toFixed(2) : "—") + '</td></tr>' +
              '<tr><td>输出价格（每百万 token）</td><td class="mono" style="color:var(--rose-dark);font-weight:800">' + fmtMoney(sOut) + '</td><td class="mono">' + fmtMoney(offOut) + '</td><td class="mono">×' + (offOut > 0 ? (sOut / offOut).toFixed(2) : "—") + '</td></tr>' +
              '<tr><td>缓存读取（长对话命中）</td><td class="mono" style="color:var(--accent);font-weight:700">' + fmtMoney(sCache) + '</td><td class="mono">' + fmtMoney(offIn * 0.1) + '</td><td class="mono">×' + (offIn > 0 ? (sCache / (offIn * 0.1)).toFixed(2) : "—") + '</td></tr>' +
              '<tr><td><strong>对话 3:1 综合折合</strong></td><td class="mono" style="color:var(--rose-dark);font-weight:800">' + fmtMoney(sChat) + '</td><td class="mono">' + fmtMoney(offChat) + '</td><td><span class="mkt-tag ' + (saveChat >= 0 ? "ok" : "bad") + '">' + (saveChat >= 0 ? ("省 " + saveChat + "% · ×" + mulChat.toFixed(2)) : ("高 " + (-saveChat) + "%")) + '</span></td></tr>' +
              '<tr><td><strong>编程缓存 7:2:1 折合</strong></td><td class="mono" style="color:var(--accent);font-weight:800">' + fmtMoney(sCacheMix) + '</td><td class="mono">' + fmtMoney(offCache) + '</td><td><span class="mkt-tag ' + (saveCache >= 0 ? "ok" : "bad") + '">' + (saveCache >= 0 ? ("省 " + saveCache + "% · ×" + mulCache.toFixed(2)) : ("高 " + (-saveCache) + "%")) + '</span></td></tr>' +
              '</tbody></table>' +
              '<div class="mkt-sim-box">' +
              '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">' +
              '<strong>② 单站实时月费模拟（每天 ' + rounds + ' 轮 · 默认 50 轮/50%缓存与表格一致）</strong>' +
              '<div class="mkt-seg">' +
              [0, 50, 70].map(function (c) { return '<button type="button" class="' + (cachePct === c ? "on" : "") + '" data-pc="' + c + '">缓存 ' + c + '%</button>'; }).join("") +
              '</div></div>' +
              '<input type="range" min="10" max="200" step="10" value="' + rounds + '" id="mkt-sim-rng" style="width:100%;accent-color:var(--accent)">' +
              '<div style="display:flex;justify-content:space-between;font-size:12.5px;margin-top:8px"><span class="muted">官方 API 月账单</span><strong class="mono">' + fmtMoney(offMon) + ' / 月</strong></div>' +
              '<div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;margin-top:4px"><span><strong>' + escH(row.n || dom) + '（' + escH(g.n) + '）</strong>预估实付</span><span><span class="mkt-tag ' + (monSave >= 0 ? "ok" : "bad") + '">' + (monSave >= 0 ? ("省 " + monSave + "%") : ("高 " + (-monSave) + "%")) + '</span> <strong class="mono" style="font-size:16px;color:var(--ok);margin-left:6px">' + fmtMoney(stMon) + ' / 月</strong></span></div>' +
              '</div>';
            var mb = document.getElementById("mkt-modal-b");
            if (!mb) return;
            mb.innerHTML = html;
            mb.querySelectorAll("[data-pg]").forEach(function (b) { b.addEventListener("click", function () { selIdx = Number(b.getAttribute("data-pg")); renderInner(); }); });
            mb.querySelectorAll("[data-pc]").forEach(function (b) { b.addEventListener("click", function () { cachePct = Number(b.getAttribute("data-pc")); renderInner(); }); });
            var rng = mb.querySelector("#mkt-sim-rng");
            if (rng) rng.addEventListener("input", function () { rounds = Number(rng.value); renderInner(); });
          }
          openModal((row.n || dom) + " · 完整计价与内部分组建模", "https://" + dom + " · 清洗后人民币实付口径（未计入充值卡密折扣）", "", '<a href="/site/' + escH(dom) + '/">查看全部 ' + row.mc + ' 款模型完整价目 →</a><button type="button" class="mkt-abtn go" data-mkt-open="setup" data-dom="' + escH(dom) + '">30 秒接入此站</button>');
          renderInner();
        });
      });
    }

    function openHealthModal(dom) {
      openModal("可用性心跳与 7 维评分拆解", dom, '<div class="muted">正在加载逐点心跳与 7 维数据…</div>', "");
      loadStIdx().then(function (doc) {
        var row = doc.byDom[dom];
        if (!row) return;
        return loadEntity(row).then(function (ent) {
          var hb2 = (ent && ent.hb2) || [];
          var hb0 = (ent && ent.hb0) || [];
          var useL2 = hb2.length > 0;
          var ticks = useL2 ? hb2 : hb0;
          var maxMs = 1000;
          for (var i = 0; i < ticks.length; i++) {
            var msv = useL2 ? ticks[i][2] : ticks[i][2];
            if (msv && msv > maxMs) maxMs = msv;
          }
          var bars = ticks.map(function (tk, idx) {
            var ms = tk[2];
            var ok = useL2 ? (tk[0] !== "x") : Boolean(tk[0]);
            var h = ms ? Math.max(8, Math.round(ms / maxMs * 66)) : 10;
            var x = 8 + idx * 34;
            var fill = !ok ? "#ef4444" : (useL2 ? (tk[0] === "s" ? "#f59e0b" : "#22c55e") : "#3662e3");
            var lbl = !ok ? "失败" : (ms ? (ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : ms + "ms") : "—");
            return '<rect x="' + x + '" y="' + (80 - h) + '" width="22" height="' + h + '" rx="4" fill="' + fill + '"/>' +
              '<text x="' + (x + 11) + '" y="' + (76 - h) + '" text-anchor="middle" font-size="8.5" fill="#64748b" font-family="monospace">' + lbl + '</text>' +
              '<text x="' + (x + 11) + '" y="94" text-anchor="middle" font-size="8.5" fill="#94a3b8">#' + (idx + 1) + '</text>';
          }).join("");
          var svgBlock = ticks.length
            ? '<svg viewBox="0 0 ' + Math.max(240, ticks.length * 34 + 16) + ' 102" style="width:100%;height:112px;display:block;background:var(--surface2);border:1px solid var(--line);border-radius:10px;padding:6px">' + bars + '</svg>'
            : '<div class="muted">暂无逐点心跳记录，仅保留最近刷新状态。</div>';

          var d7 = (ent && ent.d7) || row.d7 || [50, 50, 50, 50, 50, 100, 70];
          var med = (ent && ent.med) || doc.med7 || DIM_MED_DEF;
          var dimRows = DIM_LABELS.map(function (lbl, idx) {
            var v = d7[idx] != null ? d7[idx] : 50;
            var mv = med[idx] != null ? med[idx] : 50;
            var col = v >= 90 ? "#22c55e" : (v >= 60 ? "#3662e3" : "#f59e0b");
            return '<div class="mkt-dim-row"><span>' + lbl + '</span><div class="mkt-dim-t"><div class="mkt-dim-f" style="width:' + v + '%;background:' + col + '"></div><i style="position:absolute;left:' + mv + '%;top:0;bottom:0;width:2px;background:var(--ink);opacity:.45"></i></div><strong class="mono">' + v + '</strong></div>';
          }).join("");

          var proofHtml = (ent && ent.v) ? (
            '<div style="padding:10px 12px;border-radius:10px;background:var(--surface2);border:1px solid var(--line);font-size:12px">' +
            '<strong>外部/实测证据（' + escH(ent.v.src) + ' · ' + escH(ent.v.dt) + '）</strong>' +
            '<div style="margin-top:4px;color:var(--ink2)">' + escH(ent.v.sum || "") + '</div>' +
            (ent.v.url ? '<a href="' + escH(ent.v.url) + '" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:4px">查看原始证明链接 ↗</a>' : '') +
            '</div>'
          ) : "";

          var body =
            '<div><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
            '<strong>' + (useL2 ? "外部实测近 12 次响应延迟（真实对话）" : "近 12 次接口自动巡检（测能否打开，非对话速度）") + '</strong>' +
            '<span class="mkt-tag ' + (useL2 ? (row.vl === "L2!" ? "bad" : "ok") : "blue") + '">' + (useL2 ? "已实测" : "自动巡检") + '</span></div>' +
            svgBlock + '</div>' +
            '<div><div style="display:flex;justify-content:space-between;margin-bottom:8px"><strong>七项稳健度评分拆解（竖线 = 全网中位）</strong><span class="mkt-tag ok">' + escH(row.g) + ' 级 · ' + row.sc + ' 分</span></div>' +
            dimRows +
            '<div class="muted" style="font-size:11.5px;margin-top:6px">' + escH((ent && ent.cap) || "仅抓取公开报价，未人工实测（最高 B 级 74 分）") + '</div></div>' +
            proofHtml;
          openModal((row.n || dom) + " · 稳定性与评分拆解", "https://" + dom + " · 严格区分真实对话实测与自动巡检", body,
            '<a href="/site/' + escH(dom) + '/">进入完整站点档案 →</a><button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="' + escH(dom) + '">带我的 Key 现场实测</button>');
        });
      });
    }

    // ---------- Local Encrypted Relay Launchpad & Vault (Pure Web, Zero Server Storage)
    var VL_STORE = "relay_vault_v1";
    var VL_STATUS = {
      todo: "待注册",
      reg: "已注册",
      keyed: "已存Key",
      verified: "实测通过",
      primary: "★ 主用",
      backup: "备用"
    };
    var vlMem = { v: 1, profile: { baseEmail: "", plusAlias: true, username: "" }, items: {} };
    var vlPass = "";
    var vlLocked = false;
    var vlDrawerEl = null;
    var vlTab = "list";
    var vlFocusDom = "";
    var vlStDoc = null;
    var vlPkState = { model: "claude-sonnet-5-5", running: false, rows: [] };

    function vlB64Enc(bytes) {
      var bin = "";
      for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    }
    function vlB64Dec(str) {
      var bin = atob(str);
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    function vlHasCrypto() {
      return Boolean(window.crypto && window.crypto.subtle && window.TextEncoder && window.TextDecoder);
    }
    function vlDeriveKey(pass, salt) {
      var enc = new TextEncoder();
      return window.crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveKey"]).then(function (k) {
        return window.crypto.subtle.deriveKey(
          { name: "PBKDF2", salt: salt, iterations: 120000, hash: "SHA-256" },
          k,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"]
        );
      });
    }
    function vlEncryptObj(obj, pass) {
      var salt = new Uint8Array(16);
      var iv = new Uint8Array(12);
      window.crypto.getRandomValues(salt);
      window.crypto.getRandomValues(iv);
      var data = new TextEncoder().encode(JSON.stringify(obj));
      return vlDeriveKey(pass, salt).then(function (key) {
        return window.crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, data);
      }).then(function (buf) {
        return { v: 1, enc: true, salt: vlB64Enc(salt), iv: vlB64Enc(iv), ct: vlB64Enc(new Uint8Array(buf)) };
      });
    }
    function vlDecryptObj(env, pass) {
      var salt = vlB64Dec(env.salt);
      var iv = vlB64Dec(env.iv);
      var ct = vlB64Dec(env.ct);
      return vlDeriveKey(pass, salt).then(function (key) {
        return window.crypto.subtle.decrypt({ name: "AES-GCM", iv: iv }, key, ct);
      }).then(function (buf) {
        return JSON.parse(new TextDecoder().decode(buf));
      });
    }
    function vlLoadRaw() {
      try {
        var raw = localStorage.getItem(VL_STORE);
        if (!raw) return;
        var parsed = JSON.parse(raw);
        if (parsed && parsed.enc && parsed.ct) {
          vlLocked = true;
          return;
        }
        if (parsed && typeof parsed === "object" && parsed.items) {
          vlMem = {
            v: 1,
            profile: Object.assign({ baseEmail: "", plusAlias: true, username: "" }, parsed.profile || {}),
            items: parsed.items || {}
          };
        }
      } catch (e) {}
    }
    function vlSave() {
      if (vlLocked) return Promise.resolve();
      syncVaultUI();
      if (vlPass && vlHasCrypto()) {
        return vlEncryptObj(vlMem, vlPass).then(function (env) {
          try { localStorage.setItem(VL_STORE, JSON.stringify(env)); } catch (e) {}
        }).catch(function () {});
      }
      try { localStorage.setItem(VL_STORE, JSON.stringify(vlMem)); } catch (e) {}
      return Promise.resolve();
    }
    function genStrongPass(len) {
      var n = len || 16;
      var pools = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#$%*-_"];
      var all = pools.join("");
      var buf = new Uint32Array(n + 4);
      if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(buf);
      else for (var k = 0; k < buf.length; k++) buf[k] = Math.floor(Math.random() * 1e9);
      var chars = [];
      for (var p = 0; p < pools.length; p++) chars.push(pools[p][buf[p] % pools[p].length]);
      for (var i = pools.length; i < n; i++) chars.push(all[buf[i] % all.length]);
      for (var j = chars.length - 1; j > 0; j--) {
        var sw = buf[(j + 3) % buf.length] % (j + 1);
        var tmp = chars[j]; chars[j] = chars[sw]; chars[sw] = tmp;
      }
      return chars.join("");
    }
    function deriveEmail(baseEmail, dom, plusAlias) {
      var e = String(baseEmail || "").trim();
      if (!e || !plusAlias) return e;
      var at = e.indexOf("@");
      if (at < 1) return e;
      var tag = String(dom || "").toLowerCase().replace(/^(?:api|www|ai|chat|relay)\./, "").split(".")[0].replace(/[^a-z0-9]/g, "").slice(0, 14);
      if (!tag) return e;
      var local = e.slice(0, at).split("+")[0];
      return local + "+" + tag + e.slice(at);
    }
    function maskKey(k) {
      var s = String(k || "").trim();
      if (!s) return "";
      if (s.length <= 10) return s.slice(0, 3) + "••••";
      return s.slice(0, 6) + "••••" + s.slice(-4);
    }
    function getVaultItem(dom) {
      if (vlLocked || !dom) return null;
      return vlMem.items[dom] || null;
    }
    function ensureVaultItem(dom, name) {
      if (vlLocked || !dom) return null;
      var cur = vlMem.items[dom];
      if (!cur) {
        var slug = String(dom).toLowerCase().replace(/^(?:api|www)\./, "").split(".")[0].replace(/[^a-z0-9]/g, "").slice(0, 12);
        var baseU = String((vlMem.profile && vlMem.profile.username) || "").trim();
        cur = {
          dom: dom,
          name: name || dom,
          status: "todo",
          email: deriveEmail(vlMem.profile.baseEmail, dom, vlMem.profile.plusAlias),
          user: baseU ? (baseU + "_" + slug) : "",
          pass: genStrongPass(16),
          apiKey: "",
          baseUrl: "https://" + dom,
          note: "",
          models: [],
          lastTest: null,
          monitorLog: [],
          updatedAt: Date.now()
        };
        vlMem.items[dom] = cur;
        vlSave();
      } else if (name && (!cur.name || cur.name === dom)) {
        cur.name = name;
      }
      return cur;
    }
    function openCompanion(url) {
      try {
        var aw = window.screen.availWidth || 1280;
        var ah = window.screen.availHeight || 800;
        var al = window.screen.availLeft || 0;
        var at = window.screen.availTop || 0;
        var w = Math.max(480, Math.round(aw * 0.52));
        var h = Math.max(620, ah - 40);
        var l = al + Math.max(0, aw - w);
        var t = at + 16;
        var win = window.open(url, "relay_companion_win", "width=" + w + ",height=" + h + ",left=" + l + ",top=" + t + ",resizable=yes,scrollbars=yes");
        if (win && win.focus) win.focus();
        else window.open(url, "_blank", "noopener,noreferrer");
      } catch (e) {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    }
    function syncVaultUI() {
      var keys = vlLocked ? [] : Object.keys(vlMem.items);
      var total = keys.length;
      var keyed = 0;
      for (var i = 0; i < keys.length; i++) if (vlMem.items[keys[i]] && vlMem.items[keys[i]].apiKey) keyed++;
      var badge = document.getElementById("vault-cnt");
      if (badge) {
        if (vlLocked) { badge.textContent = "🔒"; badge.hidden = false; }
        else if (total > 0) { badge.textContent = String(total); badge.hidden = false; }
        else { badge.hidden = true; }
      }
      document.querySelectorAll(".vault-inline-n").forEach(function (el) {
        el.textContent = vlLocked ? " 🔒" : (total ? (" (" + (keyed ? (keyed + " Key / ") : "") + total + ")") : "");
      });
      document.querySelectorAll("[data-vault-add]").forEach(function (btn) {
        var d = btn.getAttribute("data-vault-add");
        var it = getVaultItem(d);
        var compact = Boolean(btn.closest(".mkt-acts"));
        if (it && it.apiKey) {
          btn.textContent = compact ? "🔑Key" : "🔑 已存Key";
          btn.classList.add("vl-saved");
        } else if (it) {
          btn.textContent = compact ? "🔑✓" : "🔑 已进舱";
          btn.classList.add("vl-saved");
        } else {
          btn.textContent = compact ? "🔑" : "🔑 进实战舱";
          btn.classList.remove("vl-saved");
        }
      });
      document.querySelectorAll("[data-mkt-row], #st-rank-tbl tbody tr").forEach(function (tr) {
        var d = tr.getAttribute("data-mkt-row");
        if (!d) {
          var td = tr.querySelector("td.st[data-dom]");
          d = td && td.getAttribute("data-dom");
        }
        if (!d) return;
        var top = tr.querySelector(".mkt-st-top");
        if (!top) return;
        var pill = top.querySelector(".mkt-keyed-pill");
        var it = getVaultItem(d);
        if (it && it.apiKey) {
          if (!pill) {
            pill = document.createElement("span");
            pill.className = "mkt-keyed-pill";
            pill.textContent = "🔑Key";
            top.appendChild(pill);
          }
        } else if (pill) {
          pill.remove();
        }
      });
    }
    vlLoadRaw();

    function ensureVaultDrawer() {
      if (vlDrawerEl) return vlDrawerEl;
      var bg = document.createElement("div");
      bg.className = "vl-bg";
      bg.id = "vl-drawer";
      bg.hidden = true;
      bg.innerHTML =
        '<aside class="vl-panel" role="dialog" aria-modal="true" aria-label="中转站实战工作台与本地密码本">' +
        '<div class="vl-hd"><div><h3>🔑 中转站实战工作台</h3><div class="vl-hd-sub">纯本机存储 · 一键分屏注册 · 存 Key 测模型 · 带真 Key 导出</div></div>' +
        '<button type="button" class="mkt-abtn" id="vl-close">✕</button></div>' +
        '<div class="vl-tabs" id="vl-tabs">' +
        '<button type="button" class="on" data-vt="list">我的中转舱</button>' +
        '<button type="button" data-vt="pk">多站同题 PK</button>' +
        '<button type="button" data-vt="sec">加密与备份</button>' +
        '</div>' +
        '<div class="vl-body" id="vl-body"></div>' +
        '<div class="vl-ft"><span id="vl-ft-st">仅存本机浏览器，服务器永不收集账密与 Key</span>' +
        '<a href="/verify/" style="color:var(--accent);font-weight:700">完整验真台 →</a></div>' +
        '</aside>';
      document.body.appendChild(bg);
      bg.addEventListener("click", function (e) { if (e.target === bg) closeVault(); });
      bg.querySelector("#vl-close").addEventListener("click", closeVault);
      bg.querySelector("#vl-tabs").addEventListener("click", function (e) {
        var b = e.target.closest("[data-vt]");
        if (!b) return;
        vlTab = b.getAttribute("data-vt");
        renderVaultDrawer();
      });
      var vBody = bg.querySelector("#vl-body");
      vBody.addEventListener("click", function (e) {
        var pickB = e.target.closest("[data-vl-pick]");
        if (pickB) {
          var pd = pickB.getAttribute("data-vl-pick");
          var pn = pickB.getAttribute("data-vl-pn");
          ensureVaultItem(pd, pn);
          vlFocusDom = pd;
          renderVaultDrawer();
          showToast("已为 " + pn + " 生成独立强密码并加入实战舱");
          return;
        }
        var popB = e.target.closest("[data-vl-pop]");
        if (popB) { openCompanion(popB.getAttribute("data-vl-pop")); return; }
        var delB = e.target.closest("[data-vl-del]");
        if (delB) {
          var dd = delB.getAttribute("data-vl-del");
          delete vlMem.items[dd];
          vlSave(); renderVaultDrawer(); showToast("已移出实战舱");
          return;
        }
        var genB = e.target.closest("[data-vl-gen]");
        if (genB) {
          var gd = genB.getAttribute("data-vl-gen");
          if (vlMem.items[gd]) {
            vlMem.items[gd].pass = genStrongPass(16);
            vlMem.items[gd].updatedAt = Date.now();
            vlSave(); renderVaultDrawer(); showToast("已重新生成 16 位随机强密码");
          }
          return;
        }
        var eyeB = e.target.closest("[data-vl-eye]");
        if (eyeB) {
          var field = eyeB.getAttribute("data-vl-eye");
          var ed = eyeB.getAttribute("data-dom");
          var inp = vBody.querySelector('input[data-vl-f="' + field + '"][data-dom="' + ed + '"]');
          if (inp) inp.type = inp.type === "password" ? "text" : "password";
          return;
        }
        var cpB = e.target.closest("[data-vl-cp]");
        if (cpB) {
          var cf = cpB.getAttribute("data-vl-cp");
          var cd = cpB.getAttribute("data-dom");
          var val = vlMem.items[cd] && vlMem.items[cd][cf];
          if (!val) { showToast("该字段为空"); return; }
          copyText(val);
          showToast(cf === "pass" ? "已复制独立强密码" : (cf === "apiKey" ? "已复制 API Key" : "已复制邮箱"));
          return;
        }
      });
      vBody.addEventListener("change", function (e) {
        var sel = e.target.closest("[data-vl-st]");
        if (sel) {
          var sd = sel.getAttribute("data-vl-st");
          if (vlMem.items[sd]) {
            vlMem.items[sd].status = sel.value;
            vlMem.items[sd].updatedAt = Date.now();
            vlSave(); renderVaultDrawer();
          }
          return;
        }
        var inp = e.target.closest("input[data-vl-f]");
        if (inp) {
          var f = inp.getAttribute("data-vl-f");
          var idom = inp.getAttribute("data-dom");
          var it = vlMem.items[idom];
          if (it) {
            it[f] = inp.value.trim();
            it.updatedAt = Date.now();
            if (f === "apiKey" && it.apiKey && (it.status === "todo" || it.status === "reg")) it.status = "keyed";
            vlSave();
            if (f === "apiKey") { renderVaultDrawer(); showToast(it.apiKey ? "Key 已存本机，全站测模型与接线已解锁" : "已清除 Key"); }
          }
        }
      });
      vlDrawerEl = bg;
      return bg;
    }
    function closeVault() { if (vlDrawerEl) vlDrawerEl.hidden = true; }
    function openVault(focusDom) {
      var bg = ensureVaultDrawer();
      bg.hidden = false;
      if (focusDom) { vlTab = "list"; vlFocusDom = focusDom; }
      renderVaultDrawer();
    }

    function callVerifyApi(payload) {
      return fetch("/api/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).then(function (r) {
        return r.json().then(function (j) { return { ok: r.ok, st: r.status, j: j }; });
      });
    }

    function renderVaultDrawer() {
      var bg = ensureVaultDrawer();
      bg.querySelectorAll("#vl-tabs button").forEach(function (b) {
        b.classList.toggle("on", b.getAttribute("data-vt") === vlTab);
      });
      var body = document.getElementById("vl-body");
      var ft = document.getElementById("vl-ft-st");
      if (!body) return;

      if (vlLocked) {
        body.innerHTML =
          '<div class="vl-lock-box">' +
          '<div style="font-size:32px">🔒</div>' +
          '<strong>本机密码本已用 AES-256 口令加密</strong>' +
          '<div class="muted" style="font-size:12px">输入主口令在本地解密；忘记口令无法找回，只能清空重置。</div>' +
          '<input type="password" class="vl-in" id="vl-unlk-p" placeholder="输入主口令…" style="max-width:260px">' +
          '<div style="display:flex;gap:8px"><button type="button" class="mkt-abtn go" id="vl-unlk-go">解锁</button>' +
          '<button type="button" class="mkt-abtn" id="vl-unlk-rst">清空重置</button></div>' +
          '<div id="vl-unlk-err" style="font-size:12px;color:var(--danger)"></div></div>';
        var doUnlk = function () {
          var p = (document.getElementById("vl-unlk-p").value || "");
          var raw = localStorage.getItem(VL_STORE);
          if (!raw) { vlLocked = false; renderVaultDrawer(); return; }
          vlDecryptObj(JSON.parse(raw), p).then(function (obj) {
            vlMem = { v: 1, profile: Object.assign({ baseEmail: "", plusAlias: true, username: "" }, obj.profile || {}), items: obj.items || {} };
            vlPass = p;
            vlLocked = false;
            syncVaultUI();
            renderVaultDrawer();
            showToast("密码本已解锁");
          }).catch(function () {
            var er = document.getElementById("vl-unlk-err");
            if (er) er.textContent = "主口令不正确，无法解密。";
          });
        };
        body.querySelector("#vl-unlk-go").addEventListener("click", doUnlk);
        body.querySelector("#vl-unlk-p").addEventListener("keydown", function (e) { if (e.key === "Enter") doUnlk(); });
        body.querySelector("#vl-unlk-rst").addEventListener("click", function () {
          if (!confirm("确认清空本机加密密码本？此操作不可撤销。")) return;
          localStorage.removeItem(VL_STORE);
          vlLocked = false; vlPass = ""; vlMem = { v: 1, profile: { baseEmail: "", plusAlias: true, username: "" }, items: {} };
          syncVaultUI(); renderVaultDrawer();
        });
        return;
      }

      var items = Object.keys(vlMem.items).map(function (k) { return vlMem.items[k]; });
      items.sort(function (a, b) {
        if (vlFocusDom && a.dom === vlFocusDom) return -1;
        if (vlFocusDom && b.dom === vlFocusDom) return 1;
        var ord = { primary: 0, backup: 1, verified: 2, keyed: 3, reg: 4, todo: 5 };
        var oa = ord[a.status] != null ? ord[a.status] : 9;
        var ob = ord[b.status] != null ? ord[b.status] : 9;
        if (oa !== ob) return oa - ob;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
      if (ft) ft.textContent = (vlPass ? "🔒 AES-256 已加密 · " : "🔓 未设口令 · ") + items.length + " 站已建档";

      if (vlTab === "pk") {
        var keyed = items.filter(function (x) { return Boolean(x.apiKey); });
        var presets = ["claude-sonnet-5-5", "claude-opus-5-5", "deepseek-v4.1-flash", "gpt-6-astra", "gemini-4-carbon"];
        body.innerHTML =
          '<div class="vl-notice"><span>用你密码本里已存的真实 Key，同时向多家站发同一轮极速测通（首字延迟 + tok/s + 防掉包检查），不落盘不存日志。</span></div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
          '<input type="text" class="vl-in" id="vl-pk-mdl" value="' + escH(vlPkState.model) + '" placeholder="输入测试模型名…" style="flex:1">' +
          '<button type="button" class="mkt-abtn go" id="vl-pk-run"' + (!keyed.length || vlPkState.running ? " disabled" : "") + '>' + (vlPkState.running ? "实测中…" : ("▶ 同时实测 " + keyed.length + " 家")) + '</button>' +
          '</div>' +
          '<div style="display:flex;gap:5px;flex-wrap:wrap">' +
          presets.map(function (m) {
            return '<button type="button" class="mkt-abtn' + (vlPkState.model === m ? " on" : "") + '" data-pk-m="' + m + '" style="font-family:var(--mono);font-size:11px">' + m + '</button>';
          }).join("") + '</div>' +
          (!keyed.length
            ? '<div class="muted" style="text-align:center;padding:24px 8px;font-size:12.5px">还没有存入 API Key 的站点。先切回「我的中转舱」，分屏注册并粘回至少 1–2 个站的 Key 即可一键横向 PK。</div>'
            : '<table class="vl-pk-tbl"><thead><tr><th>站点</th><th>状态</th><th>首字</th><th>速度</th><th>操作</th></tr></thead><tbody>' +
              keyed.map(function (it) {
                var r = null;
                for (var j = 0; j < vlPkState.rows.length; j++) if (vlPkState.rows[j].dom === it.dom) { r = vlPkState.rows[j]; break; }
                var stH = !r ? '<span class="muted">待测</span>' : (r.pending ? '<span style="color:var(--accent)">测速中…</span>' : (r.ok ? '<span style="color:var(--ok);font-weight:700">✓ 真通</span>' : '<span style="color:var(--danger);font-weight:700">✗ ' + escH(r.err || "失败") + '</span>'));
                var ttfbH = r && r.ttfb_ms != null ? ((r.ttfb_ms / 1000).toFixed(2) + "s") : "—";
                var tpsH = r && r.tps != null ? (Number(r.tps).toFixed(1) + " t/s") : "—";
                return '<tr><td><strong>' + escH(it.name || it.dom) + '</strong><div class="mono muted" style="font-size:10.5px">' + escH((r && r.ret) || it.dom) + '</div></td>' +
                  '<td>' + stH + '</td><td class="mono">' + ttfbH + '</td><td class="mono">' + tpsH + '</td>' +
                  '<td><button type="button" class="mkt-abtn" data-mkt-open="setup" data-dom="' + escH(it.dom) + '">带Key接线</button></td></tr>';
              }).join("") + '</tbody></table>');
        body.querySelectorAll("[data-pk-m]").forEach(function (b) {
          b.addEventListener("click", function () { vlPkState.model = b.getAttribute("data-pk-m"); renderVaultDrawer(); });
        });
        var pkIn = body.querySelector("#vl-pk-mdl");
        if (pkIn) pkIn.addEventListener("input", function () { vlPkState.model = pkIn.value.trim(); });
        var pkRun = body.querySelector("#vl-pk-run");
        if (pkRun) pkRun.addEventListener("click", function () {
          var mdl = (vlPkState.model || "").trim() || "claude-sonnet-5-5";
          vlPkState.running = true;
          vlPkState.rows = keyed.map(function (it) { return { dom: it.dom, pending: true }; });
          renderVaultDrawer();
          Promise.all(keyed.map(function (it, idx) {
            return callVerifyApi({ action: "quick_probe", base_url: it.baseUrl || ("https://" + it.dom), api_key: it.apiKey, model: mdl })
              .then(function (res) {
                var j = res.j || {};
                var ok = Boolean(res.ok && j.ok);
                vlPkState.rows[idx] = {
                  dom: it.dom,
                  pending: false,
                  ok: ok,
                  ttfb_ms: j.ttfb_ms != null ? j.ttfb_ms : j.total_ms,
                  tps: j.tok_per_sec,
                  ret: j.returned_model || "",
                  err: ok ? "" : (j.error || j.diagnosis || ("HTTP " + (j.http_status || res.st)))
                };
                if (ok) {
                  it.lastTest = { at: Date.now(), model: mdl, ok: true, ttfb_ms: vlPkState.rows[idx].ttfb_ms, tps: j.tok_per_sec, ret: j.returned_model || "" };
                  if (it.status === "todo" || it.status === "reg" || it.status === "keyed") it.status = "verified";
                  vlSave();
                }
                renderVaultDrawer();
              }).catch(function () {
                vlPkState.rows[idx] = { dom: it.dom, pending: false, ok: false, err: "本地预览无边缘API" };
                renderVaultDrawer();
              });
          })).then(function () {
            vlPkState.running = false;
            vlPkState.rows.sort(function (a, b) {
              if (a.ok !== b.ok) return a.ok ? -1 : 1;
              return (a.ttfb_ms || 9e9) - (b.ttfb_ms || 9e9);
            });
            renderVaultDrawer();
          });
        });
        return;
      }

      if (vlTab === "sec") {
        body.innerHTML =
          '<div class="vl-notice"><span>🛡️ <strong>隐私与安全边界</strong>：所有邮箱、随机密码与 API Key <strong>只保存在你当前浏览器的 localStorage</strong>，本站后端不存储任何账号或密钥。在线测 Key 时仅通过开源无状态边缘函数内存转发，不落盘、不打日志。</span></div>' +
          '<div class="vl-card"><strong>AES-GCM-256 本机主口令加密</strong>' +
          '<div class="muted" style="font-size:12px">' + (vlHasCrypto() ? (vlPass ? "当前状态：已启用口令加密，可随时一键锁定或更换口令。" : "当前状态：明文存于本机浏览器（零门槛即开即用）；若在共用电脑使用，建议设置主口令加密。") : "当前为非 HTTPS 本地预览，AES-GCM 加密将在生产 HTTPS（agentied.work）下自动启用。") + '</div>' +
          '<div style="display:flex;gap:6px"><input type="password" class="vl-in" id="vl-set-p" placeholder="' + (vlPass ? "输入新口令（留空则取消加密）" : "设置主口令（至少 4 位）") + '">' +
          '<button type="button" class="mkt-abtn go" id="vl-set-p-btn">' + (vlPass ? "更新/取消" : "启用加密") + '</button>' +
          (vlPass ? '<button type="button" class="mkt-abtn" id="vl-lock-now">立即锁定</button>' : '') + '</div></div>' +
          '<div class="vl-card"><strong>换设备迁移：导出 / 导入备份文件</strong>' +
          '<div class="muted" style="font-size:12px">导出的 JSON 直接沿用当前加密态（已设口令则导出密文，未设口令则导出可读 JSON）。</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
          '<button type="button" class="mkt-abtn go" id="vl-exp">⬇ 导出备份 JSON</button>' +
          '<label class="mkt-abtn" style="cursor:pointer;display:inline-flex;align-items:center">⬆ 导入恢复<input type="file" id="vl-imp" accept=".json,application/json" hidden></label>' +
          '<button type="button" class="mkt-abtn" id="vl-clear" style="color:var(--danger);margin-left:auto">清空全部</button>' +
          '</div></div>';
        var spb = body.querySelector("#vl-set-p-btn");
        if (spb) spb.addEventListener("click", function () {
          var np = (document.getElementById("vl-set-p").value || "").trim();
          if (np && !vlHasCrypto()) { showToast("需在 HTTPS 环境启用 AES-256 加密"); return; }
          if (np && np.length < 4) { showToast("主口令请至少设置 4 位"); return; }
          vlPass = np;
          vlSave().then(function () {
            showToast(np ? "已启用本机 AES-256 加密" : "已关闭口令加密");
            renderVaultDrawer();
          });
        });
        var ln = body.querySelector("#vl-lock-now");
        if (ln) ln.addEventListener("click", function () {
          vlSave().then(function () { vlPass = ""; vlLocked = true; syncVaultUI(); renderVaultDrawer(); });
        });
        var ex = body.querySelector("#vl-exp");
        if (ex) ex.addEventListener("click", function () {
          var raw = localStorage.getItem(VL_STORE) || JSON.stringify(vlMem, null, 2);
          var blob = new Blob([raw], { type: "application/json" });
          var a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = "agentied-vault-" + new Date().toISOString().slice(0, 10) + ".json";
          a.click();
          showToast("已导出本地密码本备份");
        });
        var imp = body.querySelector("#vl-imp");
        if (imp) imp.addEventListener("change", function () {
          var f = imp.files && imp.files[0];
          if (!f) return;
          var rd = new FileReader();
          rd.onload = function () {
            try {
              var obj = JSON.parse(String(rd.result || ""));
              if (obj && obj.enc && obj.ct) {
                localStorage.setItem(VL_STORE, JSON.stringify(obj));
                vlPass = ""; vlLocked = true; syncVaultUI(); renderVaultDrawer();
                showToast("已导入加密备份，请输入原主口令解锁");
              } else if (obj && obj.items) {
                vlMem.items = Object.assign({}, vlMem.items, obj.items);
                if (obj.profile) vlMem.profile = Object.assign(vlMem.profile, obj.profile);
                vlSave(); renderVaultDrawer();
                showToast("已合并导入 " + Object.keys(obj.items).length + " 家站档案");
              } else showToast("备份文件格式无效");
            } catch (e) { showToast("解析备份 JSON 失败"); }
          };
          rd.readAsText(f);
        });
        var clr = body.querySelector("#vl-clear");
        if (clr) clr.addEventListener("click", function () {
          if (!confirm("确认清空本机密码本中的全部站点与 Key？")) return;
          localStorage.removeItem(VL_STORE);
          vlPass = ""; vlMem = { v: 1, profile: { baseEmail: "", plusAlias: true, username: "" }, items: {} };
          syncVaultUI(); renderVaultDrawer(); showToast("已清空本地密码本");
        });
        return;
      }

      // Default Tab: list
      var prof = vlMem.profile;
      var html =
        '<div class="vl-notice"><span><strong>闭环流程</strong>：添站生成独立账密 → 右侧分屏注册进后台 → 粘回 Key → 一键测模型 & 带真 Key 复制接线。</span></div>' +
        '<details class="vl-prof"' + (!prof.baseEmail && !items.length ? " open" : "") + '>' +
        '<summary><span>⚙️ 防撞库注册资料模板（填一次，每站自动生成独立账密）</span><span style="color:var(--accent);font-size:11px">' + (prof.baseEmail ? escH(prof.baseEmail) : "未设置 ▾") + '</span></summary>' +
        '<div class="vl-prof-g">' +
        '<div><div class="muted" style="font-size:11px;margin-bottom:3px">常用邮箱（支持 +站名 防撞库）</div><input type="email" class="vl-in" id="vl-prof-em" value="' + escH(prof.baseEmail || "") + '" placeholder="如 me@gmail.com"></div>' +
        '<div><div class="muted" style="font-size:11px;margin-bottom:3px">常用用户名（可选）</div><input type="text" class="vl-in" id="vl-prof-un" value="' + escH(prof.username || "") + '" placeholder="如 alice"></div>' +
        '</div>' +
        '<label style="display:inline-flex;align-items:center;gap:6px;margin-top:6px;font-size:11.5px;cursor:pointer"><input type="checkbox" id="vl-prof-plus"' + (prof.plusAlias ? " checked" : "") + '>自动按站生成 +别名（如 me+aiberm@gmail.com）</label>' +
        '</details>' +
        '<div class="vl-addbar">' +
        '<input type="text" class="vl-in" id="vl-add-q" placeholder="搜索全网 5,000+ 中转站并加入实战舱（如 aiberm / apiyi / packy）…">' +
        '<div class="vl-sugs" id="vl-sugs" hidden></div></div>';

      if (!items.length) {
        html += '<div class="muted" style="text-align:center;padding:26px 12px;font-size:12.5px;line-height:1.7">实战舱还是空的。<br>在上方搜索任意站名，或在表格/店铺页点 <strong>「🔑 进实战舱」</strong>，即刻生成独立账密并分屏打开注册页。</div>';
      } else {
        html += items.map(function (it) {
          var row = vlStDoc && vlStDoc.byDom && vlStDoc.byDom[it.dom];
          var tgs = (row && row.tg) || [];
          var hints = [];
          if (tgs.indexOf("免邮箱秒注册") !== -1) hints.push('<span class="mkt-tag ok">免邮箱秒注册</span>');
          if (tgs.indexOf("GitHub 登录") !== -1) hints.push('<span class="mkt-tag blue">GitHub一键登</span>');
          if (tgs.indexOf("Linux.do 登录") !== -1) hints.push('<span class="mkt-tag blue">Linux.do登</span>');
          if (tgs.indexOf("支持网页试测") !== -1) hints.push('<span class="mkt-tag ok">网页直聊</span>');
          var cardCls = "vl-card" + (it.status === "primary" ? " is-primary" : (it.apiKey ? " is-keyed" : ""));
          var base = (it.baseUrl || ("https://" + it.dom)).replace(/\/+$/, "");
          var lt = it.lastTest;
          var ltH = lt ? ('<span style="color:' + (lt.ok ? "var(--ok)" : "var(--danger)") + ';font-weight:700">' + (lt.ok ? "✓ " : "✗ ") + escH(lt.model) + '</span>' + (lt.ttfb_ms ? (" · 首字 " + (lt.ttfb_ms / 1000).toFixed(2) + "s") : "") + (lt.tps ? (" · " + Number(lt.tps).toFixed(1) + " t/s") : "")) : (it.models && it.models.length ? ("已扫出 " + it.models.length + " 款可用模型") : "存好 Key 后点右侧直接实测");
          return '<div class="' + cardCls + '" data-vl-card="' + escH(it.dom) + '">' +
            '<div class="vl-card-hd"><div class="vl-card-t"><a href="/site/' + escH(it.dom) + '/">' + escH(it.name || it.dom) + '</a>' +
            '<span class="mono muted" style="font-size:11px">' + escH(it.dom) + '</span>' +
            '<select class="vl-st-sel" data-vl-st="' + escH(it.dom) + '">' +
            Object.keys(VL_STATUS).map(function (sk) { return '<option value="' + sk + '"' + (it.status === sk ? " selected" : "") + '>' + VL_STATUS[sk] + '</option>'; }).join("") +
            '</select></div>' +
            '<button type="button" class="mkt-abtn" data-vl-del="' + escH(it.dom) + '" title="移出实战舱">删除</button></div>' +
            (hints.length ? '<div class="vl-hints">' + hints.join("") + '</div>' : '') +
            '<div class="vl-links">' +
            '<button type="button" class="go" data-mini-browse="' + escH(it.dom) + '" data-mini-name="' + escH(it.name || it.dom) + '" data-mini-path="/register" title="在当前页面内置小窗打开注册并实时记录监控">🌐 站内开窗注册</button>' +
            '<button type="button" data-mini-browse="' + escH(it.dom) + '" data-mini-name="' + escH(it.name || it.dom) + '" data-mini-path="/token" title="站内小窗直达令牌页建 Key">🔑 令牌页</button>' +
            '<button type="button" data-mini-browse="' + escH(it.dom) + '" data-mini-name="' + escH(it.name || it.dom) + '" data-mini-path="/topup" title="站内小窗查看充值与余额">💰 充值</button>' +
            '<button type="button" data-vl-pop="' + escH(base + "/register") + '" title="若该站禁止内嵌，用独立小窗打开">↗ 独立窗</button>' +
            '</div>' +
            '<div class="vl-cred"><label>邮箱</label><input type="text" class="vl-in" data-vl-f="email" data-dom="' + escH(it.dom) + '" value="' + escH(it.email || "") + '" placeholder="填或自动生成邮箱"><div class="vl-cred-acts"><button type="button" class="mkt-abtn" data-vl-cp="email" data-dom="' + escH(it.dom) + '">复制</button></div></div>' +
            '<div class="vl-cred"><label>强密码</label><input type="password" class="vl-in" data-vl-f="pass" data-dom="' + escH(it.dom) + '" value="' + escH(it.pass || "") + '"><div class="vl-cred-acts"><button type="button" class="mkt-abtn" data-vl-eye="pass" data-dom="' + escH(it.dom) + '" title="显示/隐藏">👁</button><button type="button" class="mkt-abtn" data-vl-gen="' + escH(it.dom) + '" title="重新生成强密码">↻</button><button type="button" class="mkt-abtn" data-vl-cp="pass" data-dom="' + escH(it.dom) + '">复制</button></div></div>' +
            '<div class="vl-cred"><label>Key</label><input type="password" class="vl-in" data-vl-f="apiKey" data-dom="' + escH(it.dom) + '" value="' + escH(it.apiKey || "") + '" placeholder="建好后粘贴 sk-... 立即解锁一键实测"><div class="vl-cred-acts"><button type="button" class="mkt-abtn" data-vl-eye="apiKey" data-dom="' + escH(it.dom) + '" title="显示/隐藏">👁</button><button type="button" class="mkt-abtn" data-vl-cp="apiKey" data-dom="' + escH(it.dom) + '">复制</button></div></div>' +
            '<div class="vl-test-strip"><div class="vl-res">' + ltH + '</div><div style="display:flex;gap:5px;flex:none">' +
            '<button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="' + escH(it.dom) + '">测模型</button>' +
            '<button type="button" class="mkt-abtn" data-mkt-open="setup" data-dom="' + escH(it.dom) + '">' + (it.apiKey ? "带真Key接线" : "接线配置") + '</button>' +
            '</div></div></div>';
        }).join("");
      }
      body.innerHTML = html;

      // Wire profile inputs
      var pEm = body.querySelector("#vl-prof-em");
      var pUn = body.querySelector("#vl-prof-un");
      var pPl = body.querySelector("#vl-prof-plus");
      function saveProf() {
        vlMem.profile.baseEmail = pEm ? pEm.value.trim() : "";
        vlMem.profile.username = pUn ? pUn.value.trim() : "";
        vlMem.profile.plusAlias = pPl ? pPl.checked : true;
        // Fill empty emails for existing items automatically
        Object.keys(vlMem.items).forEach(function (d) {
          if (!vlMem.items[d].email && vlMem.profile.baseEmail) {
            vlMem.items[d].email = deriveEmail(vlMem.profile.baseEmail, d, vlMem.profile.plusAlias);
          }
        });
        vlSave();
      }
      if (pEm) pEm.addEventListener("change", function () { saveProf(); renderVaultDrawer(); });
      if (pUn) pUn.addEventListener("change", saveProf);
      if (pPl) pPl.addEventListener("change", function () { saveProf(); renderVaultDrawer(); });

      // Wire live add-station search (exact/prefix matches prioritized first)
      var addQ = body.querySelector("#vl-add-q");
      var sugs = body.querySelector("#vl-sugs");
      if (addQ && sugs) {
        addQ.addEventListener("input", function () {
          var kw = addQ.value.trim().toLowerCase();
          if (!kw) { sugs.hidden = true; return; }
          loadStIdx().then(function (doc) {
            var exact = [], rest = [];
            for (var i = 0; i < doc.rows.length; i++) {
              var r = doc.rows[i];
              if (r.ver && FLAGGED_VER[r.ver]) continue;
              var dl = r.d.toLowerCase(), nl = (r.n || "").toLowerCase();
              if (dl === kw || dl.indexOf(kw) === 0 || nl === kw || nl.indexOf(kw) === 0) exact.push(r);
              else if (dl.indexOf(kw) !== -1 || nl.indexOf(kw) !== -1) rest.push(r);
              if (exact.length >= 8) break;
            }
            var hits = exact.concat(rest).slice(0, 8);
            if (!hits.length) {
              var cleanD = kw.replace(/^https?:\/\//, "").split("/")[0];
              if (cleanD.indexOf(".") !== -1) {
                sugs.innerHTML = '<button type="button" class="vl-sug" data-vl-pick="' + escH(cleanD) + '" data-vl-pn="' + escH(cleanD) + '"><span>+ 手动添加自定义域名 <strong class="mono">' + escH(cleanD) + '</strong></span><span class="mkt-tag blue">新建</span></button>';
                sugs.hidden = false;
              } else sugs.hidden = true;
              return;
            }
            sugs.innerHTML = hits.map(function (r) {
              var exists = Boolean(vlMem.items[r.d]);
              return '<button type="button" class="vl-sug" data-vl-pick="' + escH(r.d) + '" data-vl-pn="' + escH(r.n || r.d) + '">' +
                '<span><strong>' + escH(r.n || r.d) + '</strong> <span class="mono muted">' + escH(r.d) + '</span></span>' +
                '<span class="mkt-tag ' + (exists ? "ok" : "blue") + '">' + (exists ? "已在舱" : "+ 加入") + '</span></button>';
            }).join("");
            sugs.hidden = false;
          });
        });
      }
      // Ensure station index is loaded so registration hints show up
      if (!vlStDoc) loadStIdx().then(function (doc) { vlStDoc = doc; if (vlDrawerEl && !vlDrawerEl.hidden && vlTab === "list") renderVaultDrawer(); }).catch(function () {});
    }

    function openSetupModal(dom) {
      loadStIdx().then(function (doc) {
        var row = doc.byDom[dom] || { d: dom, n: dom };
        var canon = activeCanon(doc);
        var cli = "Cherry Studio";
        var vItem = getVaultItem(dom);
        var savedKey = (vItem && vItem.apiKey) ? vItem.apiKey : "";
        var useReal = Boolean(savedKey);
        function snippet(c) {
          var tok = (useReal && savedKey) ? savedKey : "sk-换成你的令牌";
          if (c === "Claude Code") return 'export ANTHROPIC_BASE_URL="https://' + dom + '"\nexport ANTHROPIC_AUTH_TOKEN="' + tok + '"\nclaude --model ' + canon;
          if (c === "Cursor") return "OpenAI Base URL：https://" + dom + "/v1\nAPI Key：" + tok + "\n自定义模型名：" + canon;
          if (c === "ChatBox") return "提供商类型：OpenAI 兼容\nAPI 域名：https://" + dom + "\nAPI 密钥：" + tok + "\n模型：" + canon;
          if (c === "cURL 测速") return 'curl -sS https://' + dom + '/v1/chat/completions \\\n  -H "Authorization: Bearer ' + (useReal && savedKey ? tok : "$API_KEY") + '" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"model":"' + canon + '","messages":[{"role":"user","content":"ping"}]}\'';
          return "提供商类型：OpenAI 兼容\nAPI 地址：https://" + dom + "\nAPI 密钥：" + tok + "\n模型名称：" + canon;
        }
        function render() {
          var mb = document.getElementById("mkt-modal-b");
          if (!mb) return;
          var keyBar = savedKey
            ? '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:8px;background:var(--ok-bg);border:1px solid color-mix(in srgb,var(--ok) 35%,var(--line));font-size:12px">' +
              '<span style="color:var(--ok);font-weight:700">🔑 ' + (useReal ? ("已自动填入本机实存 Key（" + escH(maskKey(savedKey)) + "）") : "当前为占位符模式") + '</span>' +
              '<button type="button" class="mkt-abtn" id="mkt-sc-real">' + (useReal ? "切回脱敏占位" : "填入本机真实 Key") + '</button></div>'
            : '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:8px;background:var(--surface2);border:1px solid var(--line);font-size:12px">' +
              '<span class="muted">本机密码本尚未保存该站 Key，当前为占位符模板</span>' +
              '<button type="button" class="mkt-abtn" id="mkt-sc-go-vl">🔑 去实战舱分屏建 Key →</button></div>';
          mb.innerHTML =
            keyBar +
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">' +
            '<div class="mkt-seg">' + ["Cherry Studio", "ChatBox", "Claude Code", "Cursor", "cURL 测速"].map(function (c) {
              return '<button type="button" class="' + (cli === c ? "on" : "") + '" data-sc="' + c + '">' + c + '</button>';
            }).join("") + '</div>' +
            '<button type="button" class="mkt-abtn go" id="mkt-sc-cp">' + (useReal && savedKey ? "一键复制（含真 Key）" : "一键复制配置") + '</button></div>' +
            '<pre class="mkt-term" id="mkt-sc-pre">' + escH(snippet(cli)) + '</pre>' +
            '<div class="muted" style="font-size:12px">安全提示：首次使用任何中转站建议首充不超过 ¥10，并优先小额实测核对真实账单。</div>';
          mb.querySelectorAll("[data-sc]").forEach(function (b) { b.addEventListener("click", function () { cli = b.getAttribute("data-sc"); render(); }); });
          mb.querySelector("#mkt-sc-cp").addEventListener("click", function () { copyText(snippet(cli)); showToast(useReal && savedKey ? "完整配置（含真实 Key）已复制" : "配置模板已复制"); });
          var rb = mb.querySelector("#mkt-sc-real");
          if (rb) rb.addEventListener("click", function () { useReal = !useReal; render(); });
          var gv = mb.querySelector("#mkt-sc-go-vl");
          if (gv) gv.addEventListener("click", function () { closeModal(); ensureVaultItem(dom, row.n || dom); openVault(dom); });
        }
        openModal((row.n || dom) + " · 30 秒接入配置", "目标模型：" + canon, "", '<button type="button" class="mkt-abtn" id="mkt-sc-pop">↗ 分屏打开官网</button><a href="/site/' + escH(dom) + '/">查看完整档案 →</a>');
        var pb = document.getElementById("mkt-sc-pop");
        if (pb) pb.addEventListener("click", function () { openCompanion("https://" + dom + "/"); });
        render();
      });
    }

    function openTestTerminal(dom) {
      loadStIdx().then(function (doc) {
        var row = doc.byDom[dom] || { d: dom, n: dom };
        var canon = activeCanon(doc);
        var vItem = getVaultItem(dom);
        var savedKey = (vItem && vItem.apiKey) ? vItem.apiKey : "";
        var savedModels = (vItem && Array.isArray(vItem.models) && vItem.models.length) ? vItem.models.slice(0, 8) : [];
        var body =
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px">' +
          '<span style="color:' + (savedKey ? "var(--ok)" : "var(--ink3)") + ';font-weight:600">' + (savedKey ? ("🔑 已自动填入本机密码本 Key（" + escH(maskKey(savedKey)) + "）") : "还没有 Key？点右侧直接分屏去注册/建 Key") + '</span>' +
          '<div style="display:flex;gap:5px"><button type="button" class="mkt-abtn" id="mkt-tk-pop">↗ 分屏去建 Key</button>' +
          '<button type="button" class="mkt-abtn" id="mkt-tk-save">💾 存进密码本</button></div></div>' +
          '<div class="mkt-term">' +
          '<div class="mkt-term-in">' +
          '<input type="password" id="mkt-tk-key" value="' + escH(savedKey) + '" placeholder="粘贴小额临时 API Key（sk-...），仅内存转发不落盘">' +
          '<input type="text" id="mkt-tk-mdl" value="' + escH(canon) + '" style="flex:0 0 180px">' +
          '</div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">' +
          '<button type="button" class="mkt-abtn" id="mkt-tk-disc">① 扫可用模型</button>' +
          '<button type="button" class="mkt-abtn go" id="mkt-tk-run">② 极速测通 / 测速</button>' +
          '<button type="button" class="mkt-abtn" id="mkt-tk-l2">③ L2 真伪+智商</button>' +
          '</div>' +
          '<div class="mkt-mdl-chips" id="mkt-tk-chips"' + (savedModels.length ? "" : " hidden") + '>' +
          savedModels.map(function (m) { return '<button type="button" data-tk-m="' + escH(m) + '">' + escH(m) + '</button>'; }).join("") +
          '</div>' +
          '<div class="mkt-term-log" id="mkt-tk-log">$ ready — 目标站 https://' + escH(dom) + '\n步骤：点「① 扫可用模型」自动发现该 Key 下真实模型，或直接点「② 极速测通 / 测速」测量首字延迟、tok/s 与防掉包回显。\n隐私：无状态边缘函数仅内存转发，永不记录或保存你的 Key。</div>' +
          '</div>';
        openModal((row.n || dom) + " · 现场测 Key 终端", "直连无状态 /api/verify：扫模型 · 极速测速 · L2 真伪智商", body,
          '<button type="button" class="mkt-abtn" data-mkt-open="setup" data-dom="' + escH(dom) + '">带真 Key 复制接线</button><a href="/verify/?site=' + encodeURIComponent(dom) + '">前往完整验真台 →</a>');

        var popBtn = document.getElementById("mkt-tk-pop");
        if (popBtn) popBtn.addEventListener("click", function () { openCompanion("https://" + dom + "/token"); });
        var saveBtn = document.getElementById("mkt-tk-save");
        if (saveBtn) saveBtn.addEventListener("click", function () {
          var k = (document.getElementById("mkt-tk-key").value || "").trim();
          if (vlLocked) { openVault(dom); return; }
          var it = ensureVaultItem(dom, row.n || dom);
          if (it) {
            if (k) {
              it.apiKey = k;
              if (it.status === "todo" || it.status === "reg") it.status = "keyed";
            }
            it.updatedAt = Date.now();
            vlSave();
            showToast(k ? "Key 已存进本机密码本，全站一键实测与接线已解锁" : "已加入本机实战舱，可随时补填 Key");
          }
        });
        var chipsEl = document.getElementById("mkt-tk-chips");
        if (chipsEl) chipsEl.addEventListener("click", function (e) {
          var b = e.target.closest("[data-tk-m]");
          if (!b) return;
          var mIn = document.getElementById("mkt-tk-mdl");
          if (mIn) mIn.value = b.getAttribute("data-tk-m");
          chipsEl.querySelectorAll("button").forEach(function (x) { x.classList.toggle("on", x === b); });
        });
        function runAction(act) {
          var key = (document.getElementById("mkt-tk-key").value || "").trim();
          var mdl = (document.getElementById("mkt-tk-mdl").value || canon).trim();
          var log = document.getElementById("mkt-tk-log");
          if (!key) { log.textContent = "! 请先粘贴 API Key，或点上方「↗ 分屏去建 Key」快速创建。"; return; }
          var payload = act === "discover"
            ? { action: "discover", base_url: "https://" + dom, api_key: key }
            : (act === "verify"
              ? { action: "verify", base_url: "https://" + dom, api_key: key, model: mdl, tier: "l2_iq" }
              : { action: "quick_probe", base_url: "https://" + dom, api_key: key, model: mdl });
          log.textContent = "$ POST /api/verify (" + act + ") -> https://" + dom + (mdl && act !== "discover" ? (" [" + mdl + "]") : "") + " ...";
          var t0 = Date.now();
          callVerifyApi(payload).then(function (res) {
            var ms = Date.now() - t0;
            var j = res.j || {};
            if (act === "discover" && j.ok) {
              var recs = (j.recommended || []).map(function (x) { return typeof x === "string" ? x : x.id; }).filter(Boolean);
              var allIds = (j.models || []).slice(0, 12).map(function (x) { return typeof x === "string" ? x : x.id; }).filter(Boolean);
              var showList = recs.length ? recs : allIds;
              if (chipsEl && showList.length) {
                chipsEl.innerHTML = showList.map(function (m) { return '<button type="button" data-tk-m="' + escH(m) + '">' + escH(m) + '</button>'; }).join("");
                chipsEl.hidden = false;
              }
              if (!vlLocked && vlMem.items[dom]) {
                vlMem.items[dom].models = showList;
                if (!vlMem.items[dom].apiKey) vlMem.items[dom].apiKey = key;
                vlSave();
              }
              log.textContent = "$ ✓ 发现 " + (j.total || showList.length) + " 款可用模型（" + ms + "ms，端点 " + (j.endpoint_used || "/v1/models") + "）\n点击上方任意蓝色模型芯片，再点「② 极速测通 / 测速」即可立即实测！";
            } else if (act === "quick_probe") {
              var okLine = j.ok ? "✓ 真通" : ("✗ 异常 (" + (j.error || j.diagnosis || ("HTTP " + (j.http_status || res.st))) + ")");
              log.textContent = "$ " + okLine + " | 总耗时 " + ms + "ms" +
                (j.ttfb_ms != null ? (" | 首字 TTFB " + (j.ttfb_ms / 1000).toFixed(2) + "s") : "") +
                (j.tok_per_sec != null ? (" | 速度 " + Number(j.tok_per_sec).toFixed(1) + " tok/s") : "") +
                "\n返回模型：" + (j.returned_model || "—") + " | 协议：" + (j.protocol || "auto") +
                "\n诊断：" + (j.diagnosis || j.summary || "—");
              if (!vlLocked && vlMem.items[dom]) {
                vlMem.items[dom].lastTest = { at: Date.now(), model: mdl, ok: Boolean(j.ok), ttfb_ms: j.ttfb_ms != null ? j.ttfb_ms : j.total_ms, tps: j.tok_per_sec, ret: j.returned_model || "" };
                if (j.ok && (vlMem.items[dom].status === "todo" || vlMem.items[dom].status === "reg" || vlMem.items[dom].status === "keyed")) vlMem.items[dom].status = "verified";
                vlSave();
              }
              // Bridge quick_probe telemetry into local L3 crowd store so /site/<dom>/ lights up immediately
              try {
                var cl = JSON.parse(localStorage.getItem("rc_crowd_v1") || "[]");
                if (!Array.isArray(cl)) cl = [];
                cl.unshift({
                  host: dom,
                  model: mdl,
                  verdict: j.ok ? "authentic" : "failed",
                  ttft_ms: j.ttfb_ms != null ? j.ttfb_ms : (j.total_ms || ms),
                  tps: j.tok_per_sec || null,
                  ts: new Date().toISOString(),
                  source: "vault_terminal"
                });
                localStorage.setItem("rc_crowd_v1", JSON.stringify(cl.slice(0, 60)));
              } catch (e) {}
            } else {
              log.textContent = "$ HTTP " + res.st + " (" + ms + "ms)\n" + JSON.stringify(j, null, 2);
            }
          }).catch(function () {
            log.textContent = "! 当前为静态本地预览，无边缘 /api/verify 运行时。\n在生产站点 https://agentied.work/ 上可直接在线实测，或点「带真 Key 复制接线」拿 cURL 在本机运行。";
          });
        }
        var dBtn = document.getElementById("mkt-tk-disc");
        var rBtn = document.getElementById("mkt-tk-run");
        var l2Btn = document.getElementById("mkt-tk-l2");
        if (dBtn) dBtn.addEventListener("click", function () { runAction("discover"); });
        if (rBtn) rBtn.addEventListener("click", function () { runAction("quick_probe"); });
        if (l2Btn) l2Btn.addEventListener("click", function () { runAction("verify"); });
      });
    }

    // ---------- Live Community Reviews & Ratings (/api/reviews backed by Cloudflare KV)
    var REV_TAGS = ["稳", "便宜", "速度快", "真缓存", "客服好", "偶发报错", "疑似降智", "限流/慢"];
    var revSumMap = {};
    var revSumLoaded = false;
    var revSumP = null;

    function loadRevSummary() {
      if (revSumLoaded) return Promise.resolve(revSumMap);
      if (!revSumP) {
        revSumP = fetch("/api/reviews?summary=1")
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (j) {
            if (j && j.map && typeof j.map === "object") revSumMap = j.map;
            revSumLoaded = true;
            syncRevBadges();
            return revSumMap;
          })
          .catch(function () { revSumLoaded = true; return revSumMap; });
      }
      return revSumP;
    }
    function revBadgeText(dom) {
      var m = revSumMap[dom];
      if (!m || !m[2]) return { txt: "💬", cls: "" };
      var pct = Math.round((m[0] / m[2]) * 100);
      return { txt: "👍" + pct + "%·" + m[2], cls: pct < 60 ? "has-rev low" : "has-rev" };
    }
    function syncRevBadges() {
      document.querySelectorAll("[data-rev-dom]").forEach(function (el) {
        if (el.id === "st-live-rev") return;
        var d = el.getAttribute("data-rev-dom");
        var b = revBadgeText(d);
        el.textContent = b.txt;
        if (el.classList.contains("mkt-rev-btn")) {
          el.classList.toggle("has-rev", b.cls.indexOf("has-rev") !== -1);
          el.classList.toggle("low", b.cls.indexOf("low") !== -1);
        }
      });
    }
    function renderReviewPanel(container, dom, name, onAfterPost) {
      var st = { vote: "up", tags: [], submitting: false, doc: null };
      function draw() {
        var doc = st.doc;
        var cnt = doc ? Number(doc.cnt || 0) : 0;
        var pct = doc && doc.pct != null ? doc.pct : null;
        var tagCounts = (doc && doc.tags) || {};
        var tagBadges = Object.keys(tagCounts).sort(function (a, b) { return tagCounts[b] - tagCounts[a]; }).map(function (t) {
          return '<span class="rev-tag-stat">' + escH(t) + ' <b>' + tagCounts[t] + '</b></span>';
        }).join("");
        var reviews = (doc && Array.isArray(doc.reviews)) ? doc.reviews : [];
        var listHtml = !doc
          ? '<div class="muted" style="font-size:12px">正在加载实时用户评价…</div>'
          : (!reviews.length
            ? '<div class="muted" style="text-align:center;padding:16px 8px;font-size:12px">还没有人点评这家站，来发第一条真实体验，帮后来人避坑！</div>'
            : reviews.map(function (r) {
                var ts = String(r.ts || "").slice(0, 16).replace("T", " ");
                var vH = r.vote === "up" ? '<span class="mkt-tag ok">👍 推荐</span>' : '<span class="mkt-tag bad">👎 避雷</span>';
                var tH = (r.tags || []).map(function (t) { return '<span class="mkt-tag mute">' + escH(t) + '</span>'; }).join(" ");
                return '<div class="rev-item">' +
                  '<div class="rev-item-hd"><div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">' + vH +
                  '<strong>' + escH(r.nick || "匿名用户") + '</strong>' +
                  (r.model ? ('<span class="mono" style="font-size:10.5px">' + escH(r.model) + '</span>') : '') + tH + '</div>' +
                  '<span>' + escH(ts) + '</span></div>' +
                  (r.text ? ('<div class="rev-item-txt">' + escH(r.text) + '</div>') : '') +
                  '<div style="display:flex;justify-content:flex-end"><button type="button" class="mkt-abtn" data-rev-help="' + escH(r.id) + '">👍 有用 (' + Number(r.helpful || 0) + ')</button></div>' +
                  '</div>';
              }).join(""));
        container.innerHTML =
          '<div class="rev-head-sum">' +
          '<div style="display:flex;align-items:baseline;gap:10px">' +
          '<span class="rev-score-big' + (pct != null && pct < 60 ? " low" : "") + '">' + (pct != null ? (pct + "%") : "暂无") + '</span>' +
          '<span class="muted" style="font-size:12px">' + (cnt ? (cnt + " 人实评 · 推荐 " + doc.up + " / 避雷 " + doc.down) : "暂无实评 · 免登录 10 秒匿名点评") + '</span></div>' +
          '<div class="rev-tag-bar">' + (tagBadges || '<span class="muted" style="font-size:11px">选标签即可快速投票</span>') + '</div></div>' +
          '<div class="rev-form">' +
          '<div class="rev-vrow">' +
          '<button type="button" class="rev-vbtn' + (st.vote === "up" ? " on-up" : "") + '" data-rv="up">👍 推荐可用</button>' +
          '<button type="button" class="rev-vbtn' + (st.vote === "down" ? " on-dn" : "") + '" data-rv="down">👎 踩坑避雷</button>' +
          '<input type="text" class="vl-in" id="rev-mdl" placeholder="常用模型（选填，如 claude-sonnet-5-5）" style="flex:1;min-width:150px">' +
          '<input type="text" class="vl-in" id="rev-nick" placeholder="昵称（选填）" style="width:100px">' +
          '</div>' +
          '<div class="rev-tchips">' + REV_TAGS.map(function (t) {
            return '<button type="button" class="rev-tchip' + (st.tags.indexOf(t) !== -1 ? " on" : "") + '" data-rt="' + escH(t) + '">' + escH(t) + '</button>';
          }).join("") + '</div>' +
          '<textarea class="rev-ta" id="rev-txt" maxlength="280" placeholder="写一句真实体验：响应速度、有没有暗涨、客服态度、是否疑似降智…（切勿粘贴 API Key，服务端也会自动脱敏）"></textarea>' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">' +
          '<span id="rev-msg" style="font-size:11.5px;color:var(--ink3)">24 小时内每站限评 1 次 · 实时同步全站口碑</span>' +
          '<button type="button" class="mkt-abtn go" id="rev-sub"' + (st.submitting ? " disabled" : "") + '>' + (st.submitting ? "提交中…" : "发布真实评价") + '</button>' +
          '</div></div>' +
          '<div class="rev-list">' + listHtml + '</div>';

        container.querySelectorAll("[data-rv]").forEach(function (b) {
          b.addEventListener("click", function () { st.vote = b.getAttribute("data-rv"); draw(); });
        });
        container.querySelectorAll("[data-rt]").forEach(function (b) {
          b.addEventListener("click", function () {
            var tg = b.getAttribute("data-rt");
            var ix = st.tags.indexOf(tg);
            if (ix !== -1) st.tags.splice(ix, 1);
            else if (st.tags.length < 3) st.tags.push(tg);
            else showToast("最多选 3 个标签");
            draw();
          });
        });
        container.querySelectorAll("[data-rev-help]").forEach(function (b) {
          b.addEventListener("click", function () {
            var rid = b.getAttribute("data-rev-help");
            fetch("/api/reviews", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "helpful", domain: dom, review_id: rid })
            }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
              .then(function (res) {
                if (res.ok && res.j && res.j.ok) {
                  b.textContent = "👍 有用 (" + res.j.helpful + ")";
                  b.disabled = true;
                  showToast("已赞 +1");
                } else showToast((res.j && res.j.error) || "点赞失败");
              }).catch(function () { showToast("静态本地预览无边缘 KV，线上站可直接点赞"); });
          });
        });
        var subBtn = container.querySelector("#rev-sub");
        if (subBtn) subBtn.addEventListener("click", function () {
          var txt = (container.querySelector("#rev-txt").value || "").trim();
          var mdl = (container.querySelector("#rev-mdl").value || "").trim();
          var nick = (container.querySelector("#rev-nick").value || "").trim();
          var msg = container.querySelector("#rev-msg");
          if (!txt && !st.tags.length) {
            if (msg) { msg.textContent = "请至少点选 1 个标签或写一句体验"; msg.style.color = "var(--danger)"; }
            return;
          }
          st.submitting = true;
          subBtn.disabled = true;
          fetch("/api/reviews", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "post", domain: dom, vote: st.vote, tags: st.tags, model: mdl, nick: nick, text: txt })
          }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
            .then(function (res) {
              st.submitting = false;
              if (res.ok && res.j && res.j.ok) {
                st.doc = res.j;
                st.tags = [];
                revSumMap[dom] = [res.j.up, res.j.down, res.j.cnt, res.j.top_tag || ""];
                syncRevBadges();
                draw();
                showToast("评价已发布并同步全站口碑！");
                if (onAfterPost) onAfterPost(res.j);
              } else {
                subBtn.disabled = false;
                if (msg) { msg.textContent = (res.j && res.j.error) || "提交失败"; msg.style.color = "var(--danger)"; }
              }
            }).catch(function () {
              st.submitting = false;
              subBtn.disabled = false;
              if (msg) { msg.textContent = "当前为静态本地预览无边缘 KV；上线至 agentied.work 后即时写入 Cloudflare KV"; msg.style.color = "var(--warn)"; }
            });
        });
      }
      draw();
      fetch("/api/reviews?domain=" + encodeURIComponent(dom))
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          st.doc = j || { up: 0, down: 0, cnt: 0, pct: null, tags: {}, reviews: [] };
          if (j && j.cnt != null) {
            revSumMap[dom] = [j.up, j.down, j.cnt, j.top_tag || ""];
            syncRevBadges();
          }
          draw();
        }).catch(function () {
          st.doc = { up: 0, down: 0, cnt: 0, pct: null, tags: {}, reviews: [] };
          draw();
        });
    }
    function openReviewsModal(dom) {
      loadStIdx().then(function (doc) {
        var row = (doc && doc.byDom && doc.byDom[dom]) || { d: dom, n: dom };
        openModal((row.n || dom) + " · 真实用户评价与踩坑避雷", "https://" + dom + " · 实时社区口碑（Cloudflare 边缘 KV 持久存储，自动脱敏密钥）", '<div id="mkt-rev-host"></div>',
          '<button type="button" class="mkt-abtn" data-mkt-open="term" data-dom="' + escH(dom) + '">带 Key 现场实测</button><a href="/site/' + escH(dom) + '/">进入站点完整档案 →</a>');
        var host = document.getElementById("mkt-rev-host");
        if (host) renderReviewPanel(host, dom, row.n || dom, function () {
          if (typeof window._mktRerender === "function") window._mktRerender();
        });
      });
    }
    var siteRevEl = document.getElementById("st-live-rev");
    if (siteRevEl) {
      var sDom = siteRevEl.getAttribute("data-rev-dom");
      var sNm = siteRevEl.getAttribute("data-rev-name") || sDom;
      if (sDom) {
        siteRevEl.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center"><h3 style="margin:0;font-size:15px">💬 实时用户评价与踩坑避雷</h3><span class="muted" style="font-size:12px">免登录 10 秒匿名点评</span></div><div id="st-live-rev-in"></div>';
        var sIn = document.getElementById("st-live-rev-in");
        if (sIn) renderReviewPanel(sIn, sDom, sNm);
      }
    }
    document.querySelectorAll("[data-live-rev-mount]").forEach(function (el) {
      var ld = el.getAttribute("data-live-rev-mount");
      var ln = el.getAttribute("data-live-rev-name") || ld;
      var box = el.querySelector("[data-live-rev-list]") || el;
      if (ld && box) renderReviewPanel(box, ld, ln);
    });
    window.RCRefreshReviews = syncRevBadges;

    // ---------- Unified Global CompareStore (localStorage["mkt_cmp"]) across ALL routes
    function readGlobalCmp() {
      try {
        var arr = JSON.parse(localStorage.getItem("mkt_cmp") || "[]");
        return Array.isArray(arr) ? arr.slice(0, 4) : [];
      } catch (e) { return []; }
    }
    function writeGlobalCmp(arr) {
      var next = (arr || []).filter(Boolean).slice(0, 4);
      try { localStorage.setItem("mkt_cmp", JSON.stringify(next)); } catch (e) {}
      syncGlobalCompareUI(next);
      return next;
    }
    function syncGlobalCompareUI(list) {
      var cur = list || readGlobalCmp();
      document.querySelectorAll("[data-mkt-cmp]").forEach(function (b) {
        var on = cur.indexOf(b.getAttribute("data-mkt-cmp")) !== -1;
        b.classList.toggle("on", on);
        b.textContent = on ? "✓已加" : "+对比";
      });
      if (typeof window._syncStationsCmpChecks === "function") window._syncStationsCmpChecks(cur);
      if (typeof window._syncHomeCmpState === "function") window._syncHomeCmpState(cur);
      syncCompareDock(cur, function (rd) {
        writeGlobalCmp(readGlobalCmp().filter(function (x) { return x !== rd; }));
      }, function () {
        writeGlobalCmp([]);
      });
    }
    window.RCSyncGlobalCmp = function () { syncGlobalCompareUI(); };

    // ---------- In-Page Side-by-Side Comparison PK Matrix Modal + Sticky Bottom Compare Dock
    function openComparePkModal(doms) {
      var list = (doms || []).slice(0, 4);
      if (list.length < 2) { showToast("请先勾选至少 2 家站点进行同屏比价"); return; }
      openModal("⚡ 同屏逐项比价 PK（" + list.length + " 家）", "逐模型对齐实付月费与单价，每行最低价自动亮绿标出省钱差价", '<div class="muted">正在拉取站内实时报价…</div>', "");
      loadStIdx().then(function (doc) {
        var rows = list.map(function (d) { return doc.byDom[d]; }).filter(Boolean);
        if (rows.length < 2) return;
        var fNames = doc.flagships || [];
        var heads = '<th>对比项</th>' + rows.map(function (r) {
          return '<th><a href="/site/' + escH(r.d) + '/" style="color:var(--ink)">' + escH(r.n || r.d) + '</a><div class="mono muted" style="font-size:10px;font-weight:500">' + escH(r.d) + '</div></th>';
        }).join("");
        function metaRow(lbl, fn) {
          return '<tr><td><strong>' + lbl + '</strong></td>' + rows.map(fn).join("") + '</tr>';
        }
        var metaRows = [
          metaRow("综合评分", function (r) { return '<td><span class="mkt-tag ' + (r.sc >= 70 ? "ok" : "warn") + '">' + escH(r.g) + '·' + r.sc + '</span> ' + (r.vl === "L2+" ? '<span class="mkt-tag ok">已实测</span>' : '') + '</td>'; }),
          metaRow("折合官网 / 稳价", function (r) { return '<td class="mono">' + (r.off != null ? ('约 ' + (r.off / 10).toFixed(1) + ' 折') : '—') + ' · 稳价 ' + (r.stab || 100) + '</td>'; }),
          metaRow("30天在线 / 热度", function (r) { return '<td class="mono">' + (r.up != null ? (Math.round(r.up) + '%') : '—') + ' · ' + escH(fmtRank(r.tr)) + '</td>'; }),
          metaRow("用户实时口碑", function (r) { var b = revBadgeText(r.d); return '<td><button type="button" class="mkt-rev-btn ' + b.cls + '" data-mkt-open="rev" data-dom="' + escH(r.d) + '">' + escH(b.txt) + '</button></td>'; }),
          metaRow("分组情况", function (r) { return '<td>' + (r.gc || 1) + ' 组' + (r.cg ? (' <span class="mkt-tag warn">含' + r.cg + '个低价组</span>') : ' <span class="mkt-tag ok">常规分组</span>') + '</td>'; })
        ].join("");
        var modelRows = fNames.map(function (canon, mid) {
          var vals = rows.map(function (r) {
            var c = null;
            if (Array.isArray(r.fs)) for (var k = 0; k < r.fs.length; k++) if (r.fs[k][0] === mid) { c = r.fs[k]; break; }
            if (!c) return null;
            var est = window.RCPricing.monthlyEstimate(c[1], c[2], typeof c[3] === "number" ? c[3] : null);
            return { pi: c[1], po: c[2], est: est };
          });
          var validEsts = vals.filter(Boolean).map(function (v) { return v.est; });
          var minE = validEsts.length ? Math.min.apply(null, validEsts) : null;
          var maxE = validEsts.length ? Math.max.apply(null, validEsts) : null;
          var gapPct = (minE && maxE && maxE > minE * 1.03) ? Math.round((1 - minE / maxE) * 100) : 0;
          return '<tr><td class="mono" style="font-size:11.5px"><strong>' + escH(canon) + '</strong>' + (gapPct ? ('<div style="font-size:10px;color:var(--ok)">差价省 ' + gapPct + '%</div>') : '') + '</td>' +
            vals.map(function (v) {
              if (!v) return '<td class="muted">未收录</td>';
              var best = minE != null && Math.abs(v.est - minE) < 1e-6 && validEsts.length > 1;
              return '<td class="' + (best ? "pk-best" : "") + '"><div>≈' + fmtMoney(v.est) + '/月' + (best ? ' <span class="pk-gap">🏆最低</span>' : '') + '</div><div class="mono muted" style="font-size:10.5px;font-weight:500">' + fmtMoney(v.pi) + ' / ' + fmtMoney(v.po) + '</div></td>';
            }).join("") + '</tr>';
        }).join("");
        var actRow = '<tr><td><strong>快捷操作</strong></td>' + rows.map(function (r) {
          return '<td><div style="display:flex;gap:4px;flex-wrap:wrap"><button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="' + escH(r.d) + '">测Key</button>' +
            '<button type="button" class="mkt-abtn" data-vault-add="' + escH(r.d) + '" data-vault-name="' + escH(r.n || r.d) + '">🔑实战舱</button></div></td>';
        }).join("") + '</tr>';
        var html = '<div style="overflow-x:auto"><table class="pk-mat"><thead><tr>' + heads + '</tr></thead><tbody>' + metaRows + modelRows + actRow + '</tbody></table></div>';
        openModal("⚡ 同屏逐项比价 PK（" + rows.length + " 家）", "绿色 🏆最低 标出每款模型最便宜站点，直观看出差价", html,
          '<a class="mkt-abtn go" href="/compare/?s=' + encodeURIComponent(list.join(",")) + '" style="display:inline-flex;align-items:center">打开可分享独立对比页 →</a>');
      });
    }

    var cmpDockEl = null;
    function syncCompareDock(list, onRemove, onClear) {
      if (!list || !list.length || (location.pathname && location.pathname.indexOf("/compare") === 0)) {
        if (cmpDockEl) cmpDockEl.hidden = true;
        return;
      }
      if (!cmpDockEl) {
        cmpDockEl = document.createElement("div");
        cmpDockEl.className = "cmp-dock";
        cmpDockEl.id = "cmp-dock";
        document.body.appendChild(cmpDockEl);
      }
      cmpDockEl.hidden = false;
      cmpDockEl.innerHTML =
        '<strong>已选比价 (' + list.length + '/4)</strong>' +
        '<div class="cmp-dock-list">' + list.map(function (d) {
          var nm = (vlStDoc && vlStDoc.byDom && vlStDoc.byDom[d] && vlStDoc.byDom[d].n) || d;
          return '<span class="mkt-chip-rm">' + escH(nm) + ' <button type="button" data-dock-rm="' + escH(d) + '">×</button></span>';
        }).join("") + '</div>' +
        '<button type="button" class="mkt-abtn go" id="dock-pk-go"' + (list.length < 2 ? " disabled" : "") + '>⚡ 同屏比价 PK</button>' +
        '<a class="mkt-abtn" href="/compare/?s=' + encodeURIComponent(list.join(",")) + '" style="display:inline-flex;align-items:center">独立对比页 →</a>' +
        '<button type="button" class="mkt-abtn" id="dock-clr">清空</button>';
      cmpDockEl.querySelectorAll("[data-dock-rm]").forEach(function (b) {
        b.addEventListener("click", function () { if (onRemove) onRemove(b.getAttribute("data-dock-rm")); });
      });
      var go = cmpDockEl.querySelector("#dock-pk-go");
      if (go) go.addEventListener("click", function () { openComparePkModal(list); });
      var clr = cmpDockEl.querySelector("#dock-clr");
      if (clr) clr.addEventListener("click", function () { if (onClear) onClear(); });
    }

    // ---------- Integrated In-Page Mini-Browser & Live Station Monitor (#rc-mb-bg)
    var mbBg = null, mbTimer = null, mbState = { dom: "", name: "", path: "/register", model: "claude-sonnet-5-5", expanded: false, autoOn: false, probing: false };
    function stopMbAuto() {
      if (mbTimer) { clearInterval(mbTimer); mbTimer = null; }
      mbState.autoOn = false;
    }
    function closeMiniBrowser() {
      stopMbAuto();
      if (mbBg) {
        var fr = mbBg.querySelector("#rc-mb-frame");
        if (fr) fr.src = "about:blank";
        mbBg.hidden = true;
      }
    }
    function recordMonitorSample(dom, mdl, j, elapsedMs) {
      var rec = {
        at: Date.now(),
        model: mdl,
        ok: Boolean(j && j.ok),
        ttfb_ms: (j && j.ttfb_ms != null) ? j.ttfb_ms : ((j && j.total_ms != null) ? j.total_ms : elapsedMs),
        tps: (j && j.tok_per_sec != null) ? Number(j.tok_per_sec) : null,
        ret: (j && j.returned_model) || "",
        err: (j && !j.ok) ? (j.error || j.diagnosis || ("HTTP " + (j.http_status || ""))) : ""
      };
      if (!vlLocked && vlMem.items[dom]) {
        var it = vlMem.items[dom];
        if (!Array.isArray(it.monitorLog)) it.monitorLog = [];
        it.monitorLog.unshift(rec);
        it.monitorLog = it.monitorLog.slice(0, 30);
        it.lastTest = rec;
        if (rec.ok && (it.status === "todo" || it.status === "reg" || it.status === "keyed")) it.status = "verified";
        it.updatedAt = Date.now();
        vlSave();
      }
      try {
        var cl = JSON.parse(localStorage.getItem("rc_crowd_v1") || "[]");
        if (!Array.isArray(cl)) cl = [];
        cl.unshift({ host: dom, model: mdl, verdict: rec.ok ? "authentic" : "failed", ttft_ms: rec.ttfb_ms, tps: rec.tps, ts: new Date().toISOString(), source: "mini_browser" });
        localStorage.setItem("rc_crowd_v1", JSON.stringify(cl.slice(0, 60)));
      } catch (e) {}
      return rec;
    }
    function renderMbMonitorRail() {
      var rail = document.getElementById("rc-mb-rail");
      if (!rail) return;
      var dom = mbState.dom;
      var it = (!vlLocked && dom) ? ensureVaultItem(dom, mbState.name) : null;
      if (!it) {
        rail.innerHTML = '<div class="vl-lock-box"><strong>密码本已锁定</strong><button type="button" class="mkt-abtn go" id="rc-mb-unlk">解锁密码本</button></div>';
        var ub = rail.querySelector("#rc-mb-unlk");
        if (ub) ub.addEventListener("click", function () { closeMiniBrowser(); openVault(dom); });
        return;
      }
      var logs = Array.isArray(it.monitorLog) ? it.monitorLog : (it.lastTest ? [it.lastTest] : []);
      var okCnt = 0, sumTtfb = 0, nTtfb = 0, sumTps = 0, nTps = 0;
      for (var i = 0; i < logs.length; i++) {
        if (logs[i].ok) okCnt++;
        if (logs[i].ttfb_ms != null) { sumTtfb += Number(logs[i].ttfb_ms); nTtfb++; }
        if (logs[i].tps != null) { sumTps += Number(logs[i].tps); nTps++; }
      }
      var rateTxt = logs.length ? (Math.round((okCnt / logs.length) * 100) + "%") : "—";
      var avgMsTxt = nTtfb ? ((sumTtfb / nTtfb / 1000).toFixed(2) + "s") : "—";
      var avgTpsTxt = nTps ? ((sumTps / nTps).toFixed(1) + " t/s") : "—";
      var logRows = logs.length ? logs.slice(0, 12).map(function (l) {
        var d = new Date(l.at || Date.now());
        var tm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") + ":" + String(d.getSeconds()).padStart(2, "0");
        return '<div class="mb-log-row">' +
          '<span class="mb-log-st ' + (l.ok ? "ok" : "bad") + '">' + (l.ok ? "✓" : "✗") + '</span>' +
          '<span class="mb-log-m mono" title="' + escH(l.ret || l.err || l.model) + '">' + escH(l.model) + '</span>' +
          '<span class="mb-log-v mono">' + (l.ttfb_ms != null ? ((l.ttfb_ms / 1000).toFixed(2) + "s") : "—") + (l.tps ? (" · " + Number(l.tps).toFixed(0) + "t/s") : "") + '</span>' +
          '<span class="mb-log-t mono">' + tm + '</span></div>';
      }).join("") : '<div class="muted" style="font-size:11.5px;padding:10px 4px;text-align:center">左侧登录建好 Key 并粘到上方，即可立即开始实时测速与监控留档。</div>';
      var mdls = Array.isArray(it.models) ? it.models.slice(0, 6) : [];
      rail.innerHTML =
        '<div class="mb-sec"><div class="mb-sec-h"><strong>① 独立账密（自动防撞库）</strong><a href="/site/' + escH(dom) + '/" style="font-size:11px">站点档案 →</a></div>' +
        '<div class="vl-cred"><label>邮箱</label><input type="text" class="vl-in" id="mb-em" value="' + escH(it.email || "") + '" placeholder="填或自动生成"><div class="vl-cred-acts"><button type="button" class="mkt-abtn" id="mb-cp-em">复制</button></div></div>' +
        '<div class="vl-cred"><label>密码</label><input type="password" class="vl-in" id="mb-pw" value="' + escH(it.pass || "") + '"><div class="vl-cred-acts"><button type="button" class="mkt-abtn" id="mb-eye-pw">👁</button><button type="button" class="mkt-abtn" id="mb-gen-pw">↻</button><button type="button" class="mkt-abtn" id="mb-cp-pw">复制</button></div></div>' +
        '<div class="vl-cred"><label>Key</label><input type="password" class="vl-in" id="mb-key" value="' + escH(it.apiKey || "") + '" placeholder="建好后粘回 sk-... 自动监控"><div class="vl-cred-acts"><button type="button" class="mkt-abtn" id="mb-eye-key">👁</button><button type="button" class="mkt-abtn" id="mb-cp-key">复制</button></div></div>' +
        '</div>' +
        '<div class="mb-sec"><div class="mb-sec-h"><strong>② 实时监控与探针留档</strong><span class="muted" style="font-size:11px">' + logs.length + ' 次样本</span></div>' +
        '<div class="mb-kpis"><div><span>连通率</span><strong class="' + (logs.length ? (okCnt === logs.length ? "ok" : "warn") : "") + '">' + rateTxt + '</strong></div>' +
        '<div><span>平均首字</span><strong>' + avgMsTxt + '</strong></div>' +
        '<div><span>平均吞吐</span><strong>' + avgTpsTxt + '</strong></div></div>' +
        '<div style="display:flex;gap:5px"><input type="text" class="vl-in mono" id="mb-mdl" value="' + escH(mbState.model) + '" placeholder="测试模型名" style="flex:1">' +
        '<button type="button" class="mkt-abtn" id="mb-disc" title="拉取可用模型">扫模型</button></div>' +
        (mdls.length ? '<div class="mb-chips">' + mdls.map(function (m) { return '<button type="button" class="mkt-abtn' + (m === mbState.model ? " on" : "") + '" data-mb-m="' + escH(m) + '">' + escH(m) + '</button>'; }).join("") + '</div>' : '') +
        '<div style="display:flex;gap:5px;flex-wrap:wrap">' +
        '<button type="button" class="mkt-abtn go" id="mb-probe"' + (mbState.probing ? " disabled" : "") + '>' + (mbState.probing ? "巡检中…" : "▶ 立即巡检") + '</button>' +
        '<button type="button" class="mkt-abtn' + (mbState.autoOn ? " on" : "") + '" id="mb-auto">' + (mbState.autoOn ? "⏹ 停止每60s监控" : "⏱ 每60s自动监控") + '</button>' +
        '<button type="button" class="mkt-abtn" data-mkt-open="setup" data-dom="' + escH(dom) + '">带Key接线</button>' +
        '</div>' +
        '<div class="mb-log-box">' + logRows + '</div></div>';

      function bindField(id, field) {
        var el = rail.querySelector(id);
        if (!el) return;
        el.addEventListener("input", function () {
          it[field] = el.value.trim();
          if (field === "apiKey" && it.apiKey && (it.status === "todo" || it.status === "reg")) it.status = "keyed";
          it.updatedAt = Date.now();
          vlSave();
        });
      }
      bindField("#mb-em", "email");
      bindField("#mb-pw", "pass");
      bindField("#mb-key", "apiKey");
      var mdlIn = rail.querySelector("#mb-mdl");
      if (mdlIn) mdlIn.addEventListener("input", function () { mbState.model = mdlIn.value.trim(); });
      var cpEm = rail.querySelector("#mb-cp-em");
      if (cpEm) cpEm.addEventListener("click", function () { copyText(it.email || ""); showToast("已复制独立邮箱"); });
      var cpPw = rail.querySelector("#mb-cp-pw");
      if (cpPw) cpPw.addEventListener("click", function () { copyText(it.pass || ""); showToast("已复制强密码"); });
      var cpKey = rail.querySelector("#mb-cp-key");
      if (cpKey) cpKey.addEventListener("click", function () { copyText(it.apiKey || ""); showToast("已复制 API Key"); });
      var genPw = rail.querySelector("#mb-gen-pw");
      if (genPw) genPw.addEventListener("click", function () { it.pass = genStrongPass(16); vlSave(); renderMbMonitorRail(); showToast("已重新生成 16 位强密码"); });
      var eyePw = rail.querySelector("#mb-eye-pw");
      if (eyePw) eyePw.addEventListener("click", function () { var el = rail.querySelector("#mb-pw"); if (el) el.type = el.type === "password" ? "text" : "password"; });
      var eyeKey = rail.querySelector("#mb-eye-key");
      if (eyeKey) eyeKey.addEventListener("click", function () { var el = rail.querySelector("#mb-key"); if (el) el.type = el.type === "password" ? "text" : "password"; });
      rail.querySelectorAll("[data-mb-m]").forEach(function (b) {
        b.addEventListener("click", function () { mbState.model = b.getAttribute("data-mb-m"); renderMbMonitorRail(); });
      });
      function runMbProbe() {
        var key = (it.apiKey || "").trim();
        var mdl = (mbState.model || "claude-sonnet-5-5").trim();
        if (!key) { showToast("请先在上方粘贴该站 API Key"); return; }
        mbState.probing = true;
        renderMbMonitorRail();
        var t0 = Date.now();
        callVerifyApi({ action: "quick_probe", base_url: "https://" + dom, api_key: key, model: mdl }).then(function (res) {
          mbState.probing = false;
          var rec = recordMonitorSample(dom, mdl, res.j || { ok: false, http_status: res.st }, Date.now() - t0);
          showToast(rec.ok ? ("✓ 巡检真通 · " + ((rec.ttfb_ms || 0) / 1000).toFixed(2) + "s") : ("✗ 巡检异常：" + (rec.err || "失败")));
          renderMbMonitorRail();
        }).catch(function () {
          mbState.probing = false;
          recordMonitorSample(dom, mdl, { ok: false, error: "本地预览无边缘API" }, Date.now() - t0);
          renderMbMonitorRail();
        });
      }
      var bProbe = rail.querySelector("#mb-probe");
      if (bProbe) bProbe.addEventListener("click", runMbProbe);
      var bDisc = rail.querySelector("#mb-disc");
      if (bDisc) bDisc.addEventListener("click", function () {
        var key = (it.apiKey || "").trim();
        if (!key) { showToast("请先粘贴 API Key 再扫可用模型"); return; }
        callVerifyApi({ action: "discover", base_url: "https://" + dom, api_key: key }).then(function (res) {
          var j = res.j || {};
          if (j.ok) {
            var list = ((j.recommended && j.recommended.length) ? j.recommended : (j.models || []).slice(0, 12)).map(function (x) { return typeof x === "string" ? x : x.id; }).filter(Boolean);
            it.models = list;
            if (list.length) mbState.model = list[0];
            vlSave();
            showToast("发现 " + (j.total || list.length) + " 款可用模型");
            renderMbMonitorRail();
          } else showToast("扫模型失败：" + (j.error || ("HTTP " + res.st)));
        }).catch(function () { showToast("本地预览无 /api/verify 运行时"); });
      });
      var bAuto = rail.querySelector("#mb-auto");
      if (bAuto) bAuto.addEventListener("click", function () {
        if (mbState.autoOn) {
          stopMbAuto();
          showToast("已停止定时监控");
          renderMbMonitorRail();
        } else {
          if (!(it.apiKey || "").trim()) { showToast("请先粘贴 API Key 再开启定时监控"); return; }
          mbState.autoOn = true;
          runMbProbe();
          mbTimer = setInterval(runMbProbe, 60000);
          showToast("已开启本页每 60 秒自动巡检监控");
        }
      });
    }
    function openMiniBrowser(dom, name, initPath) {
      closePop();
      closeModal();
      closeVault();
      stopMbAuto();
      mbState.dom = dom;
      mbState.name = name || dom;
      mbState.path = initPath || "/register";
      mbState.expanded = false;
      if (!mbBg) {
        mbBg = document.createElement("div");
        mbBg.className = "mb-bg";
        mbBg.id = "rc-mb-bg";
        mbBg.hidden = true;
        mbBg.addEventListener("click", function (e) { if (e.target === mbBg) closeMiniBrowser(); });
        document.body.appendChild(mbBg);
      }
      var fullUrl = "https://" + dom + mbState.path;
      var paths = [
        ["/register", "注册"],
        ["/login", "登录"],
        ["/token", "令牌/Key"],
        ["/topup", "充值"],
        ["/", "首页"]
      ];
      mbBg.innerHTML =
        '<div class="mb-win" id="rc-mb-win" role="dialog" aria-modal="true" aria-label="站内集成小窗浏览器">' +
        '<div class="mb-bar">' +
        '<div class="mb-bar-l">' + renderMonogram(dom, mbState.name, "B") +
        '<strong>' + escH(mbState.name) + '</strong>' +
        '<div class="mb-tabs">' + paths.map(function (p) {
          return '<button type="button" class="' + (p[0] === mbState.path ? "on" : "") + '" data-mb-p="' + p[0] + '">' + p[1] + '</button>';
        }).join("") + '</div></div>' +
        '<div class="mb-urlbar"><input type="text" id="rc-mb-url" value="' + escH(fullUrl) + '" aria-label="站内小窗网址"><button type="button" class="mkt-abtn" id="rc-mb-go">前往</button><button type="button" class="mkt-abtn" id="rc-mb-rel" title="刷新页面">↻</button></div>' +
        '<div class="mb-bar-r">' +
        '<button type="button" class="mkt-abtn" id="rc-mb-exp" title="展开/还原小窗尺寸">⛶ 展开</button>' +
        '<button type="button" class="mkt-abtn go" id="rc-mb-pop" title="若目标站禁止 iframe 内嵌，用独立小窗打开">↗ 独立小窗</button>' +
        '<button type="button" class="mkt-abtn" id="rc-mb-x">关闭 ✕</button></div></div>' +
        '<div class="mb-body">' +
        '<div class="mb-view">' +
        '<div class="mb-hint">🔒 站内小窗安全加载原站；若目标站设置了防嵌入策略（X-Frame-Options / 盾校验）导致白屏，点右上角 <strong>「↗ 独立小窗」</strong> 并排登录，右侧账密与实时监控保持联动。</div>' +
        '<iframe id="rc-mb-frame" src="' + escH(fullUrl) + '" sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" title="' + escH(mbState.name) + '"></iframe>' +
        '</div>' +
        '<aside class="mb-rail" id="rc-mb-rail"></aside>' +
        '</div></div>';
      mbBg.hidden = false;
      function navigate(urlStr) {
        var u = String(urlStr || "").trim();
        if (!/^https?:\/\//i.test(u)) u = "https://" + dom + (u.charAt(0) === "/" ? u : "/" + u);
        var fr = document.getElementById("rc-mb-frame");
        var inp = document.getElementById("rc-mb-url");
        if (inp) inp.value = u;
        if (fr) fr.src = u;
      }
      mbBg.querySelectorAll("[data-mb-p]").forEach(function (b) {
        b.addEventListener("click", function () {
          mbState.path = b.getAttribute("data-mb-p");
          mbBg.querySelectorAll("[data-mb-p]").forEach(function (x) { x.classList.toggle("on", x === b); });
          navigate("https://" + dom + mbState.path);
        });
      });
      var bGo = document.getElementById("rc-mb-go");
      var uIn = document.getElementById("rc-mb-url");
      if (bGo && uIn) bGo.addEventListener("click", function () { navigate(uIn.value); });
      if (uIn) uIn.addEventListener("keydown", function (e) { if (e.key === "Enter") navigate(uIn.value); });
      var bRel = document.getElementById("rc-mb-rel");
      if (bRel) bRel.addEventListener("click", function () { navigate(uIn ? uIn.value : fullUrl); });
      var bExp = document.getElementById("rc-mb-exp");
      if (bExp) bExp.addEventListener("click", function () {
        mbState.expanded = !mbState.expanded;
        var win = document.getElementById("rc-mb-win");
        if (win) win.classList.toggle("is-full", mbState.expanded);
        bExp.textContent = mbState.expanded ? "🗗 还原" : "⛶ 展开";
      });
      var bPop = document.getElementById("rc-mb-pop");
      if (bPop) bPop.addEventListener("click", function () { openCompanion(uIn ? uIn.value : fullUrl); });
      var bX = document.getElementById("rc-mb-x");
      if (bX) bX.addEventListener("click", closeMiniBrowser);
      renderMbMonitorRail();
    }

    // Global delegated triggers for [data-mini-browse], [data-mkt-open], [data-vault-open], [data-vault-add]
    document.addEventListener("click", function (e) {
      var mbTrg = e.target.closest("[data-mini-browse]");
      if (mbTrg) {
        e.preventDefault();
        var md = mbTrg.getAttribute("data-mini-browse");
        var mn = mbTrg.getAttribute("data-mini-name") || md;
        var mp = mbTrg.getAttribute("data-mini-path") || "/register";
        if (md) openMiniBrowser(md, mn, mp);
        return;
      }
      var vOpen = e.target.closest("[data-vault-open]");
      if (vOpen) {
        e.preventDefault();
        closePop();
        openVault("");
        return;
      }
      var vAdd = e.target.closest("[data-vault-add]");
      if (vAdd) {
        e.preventDefault();
        closePop();
        var vd = vAdd.getAttribute("data-vault-add");
        var vn = vAdd.getAttribute("data-vault-name") || vd;
        if (!vlLocked && vd) {
          var existed = Boolean(vlMem.items[vd]);
          ensureVaultItem(vd, vn);
          if (!existed) showToast("已为 " + vn + " 生成独立强密码并加入实战舱");
        }
        openVault(vd);
        return;
      }
      var cmpG = e.target.closest("[data-mkt-cmp]");
      if (cmpG) {
        e.preventDefault();
        var cd = cmpG.getAttribute("data-mkt-cmp");
        var clist = readGlobalCmp();
        var cix = clist.indexOf(cd);
        if (cix !== -1) clist.splice(cix, 1);
        else if (clist.length < 4) clist.push(cd);
        else showToast("同屏对比最多选 4 家");
        writeGlobalCmp(clist);
        return;
      }
      var trg = e.target.closest("[data-mkt-open]");
      if (trg) {
        e.preventDefault();
        var kind = trg.getAttribute("data-mkt-open");
        var dom = trg.getAttribute("data-dom");
        if (!dom) return;
        if (kind === "pop") openPopover(dom, trg);
        else if (kind === "price") openPricingModal(dom);
        else if (kind === "health") openHealthModal(dom);
        else if (kind === "setup") openSetupModal(dom);
        else if (kind === "term") openTestTerminal(dom);
        else if (kind === "rev") openReviewsModal(dom);
        return;
      }
      if (popEl && !popEl.hidden && !e.target.closest(".mkt-pop")) closePop();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { closePop(); closeModal(); closeVault(); closeMiniBrowser(); }
    });
    syncVaultUI();
    loadRevSummary();
    syncGlobalCompareUI();

    // ---------- Homepage Full-Width Interactive Market Workbench (#mkt-app)
    var mktApp = document.getElementById("mkt-app");
    if (mktApp) {
      var mState = {
        brand: "all",
        mid: 0,
        bundleMode: false,
        bundleMids: [0, 4],
        bundleScale: 1,
        pmode: "month",
        sort: "score",
        sortDir: "desc",
        budget: "",
        q: "",
        onlyWeb: false,
        onlyFree: false,
        onlyL2: false,
        onlyClean: false,
        page: 1,
        pageSize: 20,
        cmp: [],
        pins: [],
        hiddenCols: {}
      };
      var DEFAULT_SORT_DIR = { price: "asc", lat: "asc", traffic: "asc", score: "desc", value: "desc", hb: "desc", cache: "desc", rev: "desc" };
      var planCny = Number(mktApp.getAttribute("data-plan") || 133) || 133;
      try { mState.pins = JSON.parse(localStorage.getItem("mkt_pins") || "[]") || []; } catch (e) {}
      try { mState.cmp = JSON.parse(localStorage.getItem("mkt_cmp") || "[]") || []; } catch (e) {}
      var stDoc = null;

      function savePrefs() {
        try { localStorage.setItem("mkt_pins", JSON.stringify(mState.pins.slice(0, 12))); } catch (e) {}
        try { localStorage.setItem("mkt_cmp", JSON.stringify(mState.cmp.slice(0, 4))); } catch (e) {}
      }
      function updateCtxBar() {
        var chips = document.getElementById("mkt-cmp-chips");
        var pkBtn = document.getElementById("mkt-cmp-pk");
        if (chips) {
          chips.innerHTML = !mState.cmp.length
            ? (mState.pins.length ? ('<span class="mkt-tag warn">★' + mState.pins.length + '</span>') : "")
            : mState.cmp.map(function (d) {
                var nm = (stDoc && stDoc.byDom[d] && stDoc.byDom[d].n) || d;
                return '<span class="mkt-chip-rm">' + escH(nm) + ' <button type="button" data-mkt-rmcmp="' + escH(d) + '">×</button></span>';
              }).join("");
        }
        if (pkBtn) {
          pkBtn.hidden = mState.cmp.length < 2;
          pkBtn.textContent = "⚡ 同屏PK(" + mState.cmp.length + ")";
        }
      }
      window._syncHomeCmpState = function (list) {
        mState.cmp = Array.isArray(list) ? list.slice(0, 4) : [];
        updateCtxBar();
        if (stDoc) renderMarketRows();
      };
      function syncSortIndicators() {
        mktApp.querySelectorAll("#mkt-sort button").forEach(function (x) {
          x.classList.toggle("on", x.getAttribute("data-sort") === mState.sort);
        });
        mktApp.querySelectorAll("#mkt-tbl thead th[data-th-sort]").forEach(function (th) {
          var k = th.getAttribute("data-th-sort");
          var on = k === mState.sort || (k === "price" && mState.sort === "value");
          th.classList.toggle("th-on", on);
          var arr = th.querySelector(".th-arr");
          if (arr) arr.textContent = on ? (mState.sortDir === "asc" ? "▲" : "▼") : "";
        });
      }

      function renderMarketRows() {
        if (!stDoc) return;
        vlStDoc = stDoc;
        activeModelIdx = mState.mid;
        var isBundle = mState.bundleMode && mState.bundleMids.length >= 2;
        var bScale = Number(mState.bundleScale || 1);
        var canon = activeCanon(stDoc);
        var off = getOfficial(stDoc, canon);
        var offBlend = window.RCPricing.blendChat(off[0], off[1]) || 26.68;
        var bundleOffMon = 0;
        if (isBundle) {
          var fNames = stDoc.flagships || [];
          for (var bm = 0; bm < mState.bundleMids.length; bm++) {
            var bo = getOfficial(stDoc, fNames[mState.bundleMids[bm]] || canon);
            bundleOffMon += window.RCPricing.monthlyEstimate(bo[0], bo[1], bo[0] * 0.1) * bScale / mState.bundleMids.length;
          }
        }
        var q = mState.q.trim().toLowerCase();
        var matched = [];
        var priceList = [];
        var kTopTr = null, kL2 = 0, kFree = 0, kRisk = 0;
        for (var i = 0; i < stDoc.rows.length; i++) {
          var r = stDoc.rows[i];
          if (r.ver && FLAGGED_VER[r.ver]) { kRisk++; continue; }
          var pi = 0, po = 0, pc = null, blend = 0, estMon = 0, mul = 1;
          if (isBundle) {
            if (!Array.isArray(r.fs)) continue;
            var hitAll = true, sumMon = 0, sumIn = 0, sumOut = 0;
            for (var bi = 0; bi < mState.bundleMids.length; bi++) {
              var needId = mState.bundleMids[bi], fc = null;
              for (var k2 = 0; k2 < r.fs.length; k2++) if (r.fs[k2][0] === needId) { fc = r.fs[k2]; break; }
              if (!fc) { hitAll = false; break; }
              sumIn += fc[1]; sumOut += fc[2];
              sumMon += window.RCPricing.monthlyEstimate(fc[1], fc[2], typeof fc[3] === "number" ? fc[3] : null) * bScale / mState.bundleMids.length;
            }
            if (!hitAll) continue;
            pi = sumIn / mState.bundleMids.length;
            po = sumOut / mState.bundleMids.length;
            estMon = Math.max(0.01, sumMon);
            blend = estMon;
            mul = bundleOffMon > 0 ? (estMon / bundleOffMon) : 1;
          } else {
            var cell = null;
            if (Array.isArray(r.fs)) {
              for (var k = 0; k < r.fs.length; k++) if (r.fs[k][0] === mState.mid) { cell = r.fs[k]; break; }
            }
            if (!cell) continue;
            pi = cell[1]; po = cell[2];
            pc = typeof cell[3] === "number" ? cell[3] : null;
            blend = window.RCPricing.blendChat(pi, po) || pi;
            estMon = window.RCPricing.monthlyEstimate(pi, po, pc);
            mul = offBlend > 0 ? (blend / offBlend) : 1;
          }
          var tgs = r.tg || [];
          var hasWeb = tgs.indexOf("支持网页试测") !== -1;
          var hasFree = tgs.indexOf("有免费模型") !== -1 || tgs.indexOf("支持每日签到") !== -1 || tgs.indexOf("有免费/体验分组") !== -1 || tgs.indexOf("注册送额度") !== -1;
          priceList.push({ pi: pi, po: po, blend: blend, estMon: estMon });
          if (r.vl === "L2+") kL2++;
          if (hasFree) kFree++;
          if (r.tr && (!kTopTr || r.tr < kTopTr.tr)) kTopTr = r;

          if (mState.budget === "m10" && estMon > 10) continue;
          if (mState.budget === "m30" && estMon > 30) continue;
          if (mState.budget === "m60" && estMon > 60) continue;
          if (mState.budget === "d30" && mul > 0.30) continue;
          if (mState.budget === "d50" && mul > 0.50) continue;
          if (mState.onlyWeb && !hasWeb) continue;
          if (mState.onlyFree && !hasFree) continue;
          if (mState.onlyL2 && r.vl !== "L2+") continue;
          if (mState.onlyClean && r.cg > 0) continue;
          if (q) {
            var hay = (r.d + " " + (r.n || "") + " " + tgs.join(" ")).toLowerCase();
            if (hay.indexOf(q) === -1) continue;
          }
          var hbPct = r.up7 != null ? r.up7 : (r.up != null ? Math.round(r.up) : null);
          var rm = revSumMap[r.d];
          var revScore = (rm && rm[2]) ? ((rm[0] / rm[2]) * 100 + Math.min(20, rm[2] * 2)) : -1;
          // Value score balances reliability (score) with realistic affordability (penalizing near-zero broken anomalies < ¥0.5/mo)
          var effMul = estMon < 0.5 ? 2.5 : Math.max(0.08, Math.min(2.0, mul));
          var valScore = (r.sc || 0) * 0.72 + Math.max(0, (1.2 - effMul) * 32) - (r.cg ? 4 : 0);
          matched.push({ r: r, pi: pi, po: po, blend: blend, estMon: estMon, mul: mul, hbPct: hbPct, revScore: revScore, valScore: valScore, pin: mState.pins.indexOf(r.d) !== -1 });
        }

        // Compute market median & honest price rank across matched set (ignoring <¥0.5/mo anomalies for #1 crown)
        priceList.sort(function (a, b) { return a.estMon - b.estMon; });
        var medEntry = priceList.length ? priceList[Math.floor(priceList.length / 2)] : null;
        var medEst = medEntry ? medEntry.estMon : 0;
        var byPrice = matched.slice().filter(function (x) { return x.estMon >= 0.5; }).sort(function (a, b) { return a.estMon - b.estMon; });
        var pRankMap = {};
        for (var pr = 0; pr < byPrice.length; pr++) pRankMap[byPrice[pr].r.d] = pr + 1;

        var elKl = document.getElementById("mkt-kl-cheap"), elC = document.getElementById("mkt-kv-cheap"), elCs = document.getElementById("mkt-ks-cheap");
        if (elKl) elKl.textContent = isBundle ? ("组合中位月费(" + mState.bundleMids.length + "模)") : (mState.pmode === "month" ? "全网中位月费" : "全网中位输入价");
        if (elC && medEntry) {
          var refCap = isBundle ? Math.max(planCny, bundleOffMon) : planCny;
          var mSav = Math.round((1 - medEntry.estMon / refCap) * 100);
          elC.textContent = (isBundle || mState.pmode === "month") ? ("≈" + fmtMoney(medEntry.estMon) + "/月") : (fmtMoney(medEntry.pi) + "/M");
          if (elCs) elCs.textContent = (isBundle || mState.pmode === "month")
            ? ((mSav >= 0 ? ("比官省" + mSav + "%") : ("官" + fmtMoney(refCap) + "/月")) + " · 点按低价 ↓")
            : ("全网 " + priceList.length.toLocaleString() + " 站中位 · 点按低价 ↓");
        }
        var elT = document.getElementById("mkt-kv-tr"), elTs = document.getElementById("mkt-ks-tr");
        if (elT && kTopTr) {
          elT.textContent = fmtRank(kTopTr.tr);
          if (elTs) elTs.textContent = (kTopTr.n || kTopTr.d) + " · 点按流量 ↓";
        }
        var elL2 = document.getElementById("mkt-kv-l2");
        if (elL2) elL2.textContent = kL2 + " 家";
        var elFr = document.getElementById("mkt-kv-free");
        if (elFr) elFr.textContent = kFree + " 家";
        var elRk = document.getElementById("mkt-kv-risk");
        if (elRk && kRisk) elRk.textContent = kRisk + " 家已隔离";
        var thPx = document.getElementById("mkt-th-px");
        if (thPx) {
          var pxLbl = isBundle ? "组合总月费 / 省幅" : (mState.pmode === "month" ? "估算月费 / 比官网省" : "百万字单价 / 省幅");
          thPx.innerHTML = pxLbl + '<span class="th-arr"></span>';
        }
        var bBar = document.getElementById("mkt-bundle-bar");
        var bBtn = document.getElementById("mkt-bundle-btn");
        var bDesc = document.getElementById("mkt-bundle-desc");
        if (bBar) bBar.hidden = !mState.bundleMode;
        if (bBtn) bBtn.classList.toggle("on", mState.bundleMode);
        if (bDesc && mState.bundleMode) {
          var fArr = stDoc.flagships || [];
          var pickedNames = mState.bundleMids.map(function (id) { return fArr[id] || ("#" + id); });
          bDesc.textContent = "已选 " + pickedNames.length + " 款（" + pickedNames.join(" + ") + "）· 仅展示全部有售站，实时算总月账单";
        }
        mktApp.querySelectorAll("[data-mkt-mid]").forEach(function (x) {
          var midVal = Number(x.getAttribute("data-mkt-mid"));
          var active = mState.bundleMode ? (mState.bundleMids.indexOf(midVal) !== -1) : (midVal === mState.mid);
          x.classList.toggle("on", active);
        });
        mktApp.querySelectorAll("[data-mkt-kpi]").forEach(function (c) {
          var k = c.getAttribute("data-mkt-kpi");
          c.classList.toggle("on", (k === "cheap" && mState.sort === "price") || (k === "traffic" && mState.sort === "traffic") || (k === "l2" && mState.onlyL2) || (k === "free" && mState.onlyFree));
        });
        syncSortIndicators();

        var dirMul = mState.sortDir === "asc" ? 1 : -1;
        matched.sort(function (a, b) {
          if (a.pin !== b.pin) return a.pin ? -1 : 1;
          var diff = 0;
          if (mState.sort === "price") {
            if (dirMul > 0) {
              var oa = a.estMon < 0.5 ? 1 : 0, ob = b.estMon < 0.5 ? 1 : 0;
              if (oa !== ob) return oa - ob;
            }
            diff = a.estMon - b.estMon;
          } else if (mState.sort === "value") diff = a.valScore - b.valScore;
          else if (mState.sort === "traffic") diff = (a.r.tr || 9e9) - (b.r.tr || 9e9);
          else if (mState.sort === "cache") diff = (a.r.chr != null ? a.r.chr : -1) - (b.r.chr != null ? b.r.chr : -1);
          else if (mState.sort === "hb") diff = (a.hbPct != null ? a.hbPct : -1) - (b.hbPct != null ? b.hbPct : -1);
          else if (mState.sort === "lat") diff = (a.r.ms || 9e9) - (b.r.ms || 9e9);
          else if (mState.sort === "rev") diff = a.revScore - b.revScore;
          else diff = (a.r.sc || 0) - (b.r.sc || 0);
          if (diff !== 0) return diff * dirMul;
          return (b.r.sc || 0) - (a.r.sc || 0);
        });
        var total = matched.length;
        var pages = Math.max(1, Math.ceil(total / mState.pageSize));
        if (mState.page > pages) mState.page = pages;
        var start = (mState.page - 1) * mState.pageSize;
        var slice = matched.slice(start, start + mState.pageSize);
        var cntEl = document.getElementById("mkt-count");
        if (cntEl) cntEl.textContent = total.toLocaleString() + " 站";

        var body = document.getElementById("mkt-body");
        if (!slice.length) {
          body.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;padding:24px">当前预算/筛选条件下暂无匹配站点，可放宽预算或取消勾选筛选条件。</td></tr>';
        } else {
          body.innerHTML = slice.map(function (item) {
            var r = item.r;
            var nm = r.n || r.d;
            var save = Math.round((1 - item.mul) * 100);
            var isCmp = mState.cmp.indexOf(r.d) !== -1;
            var isPin = item.pin;
            var rowCls = r.vl === "L2!" ? "is-warn" : (isPin ? "is-pin" : (isCmp ? "is-cmp" : ""));
            var scCls = r.sc >= 70 ? "ok" : (r.sc >= 55 ? "warn" : "bad");
            var vTag = r.vl === "L2+" ? '<span class="mkt-sub-tag ok" data-tip="已通过真实对话测试">已实测</span>' : (r.vl === "L2!" ? '<span class="mkt-sub-tag bad" data-tip="实测异常，请先查红黑榜">预警</span>' : '');
            var rb = revBadgeText(r.d);
            var revBtn = '<button type="button" class="mkt-rev-btn ' + rb.cls + '" data-mkt-open="rev" data-dom="' + escH(r.d) + '" data-rev-dom="' + escH(r.d) + '" title="查看或发布用户实测评价">' + escH(rb.txt) + '</button>';
            var diffPill = save >= 0 ? '<span class="mkt-save-pill">省' + save + '%</span>' : '<span class="mkt-over-pill">高' + (-save) + '%</span>';
            var hbPct = item.hbPct;
            var hbPctTxt = hbPct != null ? (hbPct + "%") : "—";
            var secTxt = fmtSecZh(r.ms);
            var hbLbl = r.vl !== "L0" ? (secTxt ? ("实测 " + secTxt) : "已实测") : (secTxt ? ("响应 " + secTxt) : (hbPct != null ? "自动巡检" : "累积中"));
            var spdH = r.tps != null
              ? '<span class="mkt-ul ok">' + r.tps + ' 字/秒</span><span class="mkt-ksub">' + escH(r.tr ? fmtRank(r.tr) : fmtAge(r.age)) + (r.chr != null ? (' · 缓' + r.chr + '%') : '') + '</span>'
              : '<span class="mkt-ul ' + (r.tr ? "blue" : "mute") + '">' + escH(r.tr ? fmtRank(r.tr) : fmtAge(r.age)) + '</span><span class="mkt-ksub">' + escH(r.tr ? fmtAge(r.age) : "小众新站") + ' · ' + r.mc + '款模型</span>';
            var estMon = item.estMon;
            var refCap = isBundle ? Math.max(planCny, bundleOffMon) : planCny;
            var monSave = Math.round((1 - estMon / refCap) * 100);
            var saveYuan = Math.max(0, Math.round(refCap - estMon));
            var tenLbl = fmtTenBudget(estMon);
            var pRk = pRankMap[r.d];
            var rkBadge = (pRk && pRk <= 3) ? ('<span class="mkt-px-rk">#' + pRk + '低价</span>') : (medEst > 0 && estMon < medEst * 0.72 && estMon >= 0.5 ? ('<span class="mkt-px-rk">低于中位' + Math.round((1 - estMon / medEst) * 100) + '%</span>') : '');
            var monPill = monSave >= 0 ? ('<span class="mkt-save-pill">' + (isBundle ? ('省¥' + saveYuan) : ('省' + monSave + '%')) + '</span>') : ('<span class="mkt-over-pill">高' + (-monSave) + '%</span>');
            var pxBlock = (isBundle || mState.pmode === "month")
              ? ('<div><div class="mkt-px-row"><span class="mkt-px">' + (isBundle ? "合" : "") + fmtMoney(estMon) + '<small>/月</small></span>' + monPill + rkBadge + '</div>' +
                 '<div class="mkt-px-sub">' + (isBundle ? (mState.bundleMids.length + "款打包") : ("输入 " + fmtMoney(item.pi) + "/百万")) + (tenLbl ? (' · ' + tenLbl) : '') + '</div></div>')
              : ('<div><div class="mkt-px-row"><span class="mkt-px">' + fmtMoney(item.pi) + '<small> / ' + fmtMoney(item.po) + '</small></span>' + diffPill + rkBadge + '</div>' +
                 '<div class="mkt-px-sub"><s>官网 ' + fmtMoney(offBlend) + '</s> · 折合官网 ' + (item.mul * 10).toFixed(1) + ' 折</div></div>');
            return '<tr class="' + rowCls + '" data-mkt-row="' + escH(r.d) + '">' +
              '<td class="st"><div class="mkt-st-cell">' + renderMonogram(r.d, nm, r.g) + '<div class="mkt-st-meta">' +
              '<div class="mkt-st-top"><a class="mkt-st-name" href="/site/' + escH(r.d) + '/">' + escH(nm) + '</a>' +
              '<span class="mkt-tag mkt-sc-pill ' + scCls + '">' + escH(r.g) + ' ' + r.sc + '</span>' + revBtn +
              '<button type="button" class="mkt-ibtn" data-mkt-open="pop" data-dom="' + escH(r.d) + '" title="站点详情与内部分组">i</button></div>' +
              '<div class="mkt-st-sub"><span class="mono">' + escH(r.d) + '</span> · ' + (r.gc || 1) + '组' + (vTag ? (' · ' + vTag) : '') + (r.cg ? ' <span class="mkt-sub-warn" tabindex="0" data-tip="含低价特惠或逆向分组，下单前请核对分组名">含低价组</span>' : '') + '</div></div></div></td>' +
              '<td><div class="mkt-px-cell" data-mkt-open="price" data-dom="' + escH(r.d) + '" role="button" tabindex="0">' + pxBlock + '</div></td>' +
              '<td><div class="mkt-hb-cell" data-mkt-open="health" data-dom="' + escH(r.d) + '" role="button" tabindex="0">' +
              '<div class="mkt-hb-top"><span class="hb-num">' + hbPctTxt + '</span><span class="hb-lbl">' + escH(hbLbl) + '</span></div>' +
              renderHbStrip(r.hb) + '</div></td>' +
              '<td class="col-spd">' + spdH + '</td>' +
              '<td class="col-fp" data-mkt-open="health" data-dom="' + escH(r.d) + '">' + renderFpSvg(r.d7) + '</td>' +
              '<td><div class="mkt-acts">' +
              '<button type="button" class="mkt-abtn brw" data-mini-browse="' + escH(r.d) + '" data-mini-name="' + escH(nm) + '" title="站内小窗打开登录并监控">开窗</button>' +
              '<button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="' + escH(r.d) + '">测Key</button>' +
              '<button type="button" class="mkt-abtn ' + (isCmp ? "on" : "") + '" data-mkt-cmp="' + escH(r.d) + '">' + (isCmp ? "✓已加" : "+对比") + '</button>' +
              '<button type="button" class="mkt-abtn" data-vault-add="' + escH(r.d) + '" data-vault-name="' + escH(nm) + '" title="存进本地加密实战舱">🔑</button>' +
              '</div></td></tr>';
          }).join("");
        }

        var piEl = document.getElementById("mkt-page-info");
        if (piEl) piEl.textContent = "显示第 " + (total ? (start + 1) : 0) + " – " + Math.min(total, start + mState.pageSize) + " 家 / 共 " + total.toLocaleString() + " 家（第 " + mState.page + " / " + pages + " 页）";
        var pg = document.getElementById("mkt-pager");
        if (pg) {
          pg.innerHTML =
            '<button type="button" class="mkt-abtn" data-mkt-pg="' + Math.max(1, mState.page - 1) + '"' + (mState.page <= 1 ? " disabled" : "") + '>上一页</button>' +
            '<button type="button" class="mkt-abtn" data-mkt-pg="' + Math.min(pages, mState.page + 1) + '"' + (mState.page >= pages ? " disabled" : "") + '>下一页</button>';
        }
        updateCtxBar();
        syncVaultUI();
      }
      window._mktRerender = renderMarketRows;

      // Wire Market Workbench controls
      var bmore = document.getElementById("mkt-bmore");
      if (bmore) bmore.addEventListener("click", function () {
        var ex = mktApp.querySelectorAll("[data-mkt-bextra]");
        var open = ex.length && ex[0].hidden;
        ex.forEach(function (el) { el.hidden = !open; });
        bmore.textContent = open ? "收起品牌 ⌃" : "全部品牌 +" + ex.length + " ⌄";
      });
      var mmore = document.getElementById("mkt-mmore");
      if (mmore) mmore.addEventListener("click", function () {
        openModal("全部模型系列快搜", "直连 search-index.json（8,800+ 型号），点任意型号直达比价页",
          '<input type="text" class="mkt-q" id="mkt-am-q" placeholder="搜索任意型号，如 deepseek / claude / gpt / gemini / qwen…" style="width:100%">' +
          '<div class="mkt-mdl-grid" id="mkt-am-grid"><div class="muted">正在加载模型目录…</div></div>', "");
        loadSearchIdx().then(function (list) {
          var qIn = document.getElementById("mkt-am-q");
          var grid = document.getElementById("mkt-am-grid");
          function draw(kw) {
            var s = (kw || "").trim().toLowerCase();
            var hits = [];
            for (var i = 0; i < list.length && hits.length < 48; i++) {
              if (!s || list[i].m.toLowerCase().indexOf(s) !== -1) hits.push(list[i]);
            }
            grid.innerHTML = hits.map(function (x) {
              return '<a class="mkt-mdl-card" href="/model/' + escH(x.s) + '/"><span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escH(x.m) + '</span><span class="mkt-tag blue">' + x.n + '站</span></a>';
            }).join("") || '<div class="muted">无匹配型号</div>';
          }
          draw("");
          if (qIn) { qIn.focus(); qIn.addEventListener("input", function () { draw(qIn.value); }); }
        });
      });
      var colsBtn = document.getElementById("mkt-cols-btn");
      if (colsBtn) colsBtn.addEventListener("click", function () {
        var defs = [
          ["spd", "流量排名与站龄"],
          ["fp", "7 维评分微柱指纹"]
        ];
        var html = '<div class="muted" style="font-size:12px">固定显示 4 核心列（站点实体、实付价/省幅、心跳与延迟、站内开窗与操作），以下辅助列可按需显隐：</div><div class="mkt-col-grid">' +
          defs.map(function (d) {
            var on = !mState.hiddenCols[d[0]];
            return '<label class="mkt-col-opt"><span>' + d[1] + '</span><input type="checkbox" data-col-k="' + d[0] + '"' + (on ? " checked" : "") + '></label>';
          }).join("") + '</div>';
        var bg = openModal("列设置", "自定义市场表格显示维度", html, '<button type="button" class="mkt-abtn" id="mkt-col-rst">恢复默认</button><button type="button" class="mkt-abtn go" data-mkt-close="1">完成</button>');
        var tbl = document.getElementById("mkt-tbl");
        bg.querySelectorAll("[data-col-k]").forEach(function (chk) {
          chk.addEventListener("change", function () {
            var k = chk.getAttribute("data-col-k");
            mState.hiddenCols[k] = !chk.checked;
            if (tbl) tbl.classList.toggle("hide-" + k, !chk.checked);
          });
        });
        var rst = bg.querySelector("#mkt-col-rst");
        if (rst) rst.addEventListener("click", function () {
          mState.hiddenCols = {};
          if (tbl) defs.forEach(function (d) { tbl.classList.remove("hide-" + d[0]); });
          bg.querySelectorAll("[data-col-k]").forEach(function (c) { c.checked = true; });
        });
      });
      var legBtn = document.getElementById("mkt-legend-btn");
      if (legBtn) legBtn.addEventListener("click", function () {
        openModal("稳定性色条与价格说明", "严格区分真实对话测试和自动巡检，绝不混淆",
          '<div style="display:flex;flex-direction:column;gap:10px;font-size:13px">' +
          '<div><i class="mkt-hb-b o" style="vertical-align:-2px;margin-right:6px"></i><strong>实心绿块（已实测正常）</strong>：真实发消息测试通过且首字 &lt; 15秒</div>' +
          '<div><i class="mkt-hb-b s" style="vertical-align:-2px;margin-right:6px"></i><strong>实心橙块（实测偏慢）</strong>：真实发消息成功但等待 &gt; 15秒</div>' +
          '<div><i class="mkt-hb-b x" style="vertical-align:-2px;margin-right:6px"></i><strong>实心红块（实测失败）</strong>：当次对话测试报错或超时</div>' +
          '<div><i class="mkt-hb-b l" style="vertical-align:-2px;margin-right:6px"></i><strong>蓝斜纹块（自动巡检）</strong>：定时检查网站接口能否打开，不代表模型真伪或回复速度</div>' +
          '<div style="padding-top:8px;border-top:1px solid var(--line)"><strong>配色规律</strong>：玫红是价格；绿色是省钱或状态正常；蓝色是操作按钮；橙红是低价分组或风险预警。</div>' +
          '</div>', '<button type="button" class="mkt-abtn go" data-mkt-close="1">我知道了</button>');
      });

      mktApp.addEventListener("click", function (e) {
        var kc = e.target.closest("[data-mkt-kpi]");
        if (kc) {
          var kk = kc.getAttribute("data-mkt-kpi");
          if (kk === "cheap") {
            mState.sort = (mState.sort === "price") ? "score" : "price";
            mState.sortDir = DEFAULT_SORT_DIR[mState.sort] || "desc";
          } else if (kk === "traffic") {
            mState.sort = (mState.sort === "traffic") ? "score" : "traffic";
            mState.sortDir = DEFAULT_SORT_DIR[mState.sort] || "desc";
          } else if (kk === "l2") {
            mState.onlyL2 = !mState.onlyL2;
            var c1 = document.getElementById("mkt-only-l2");
            if (c1) c1.checked = mState.onlyL2;
            document.getElementById("mkt-l2-lbl").classList.toggle("on", mState.onlyL2);
          } else if (kk === "free") {
            mState.onlyFree = !mState.onlyFree;
            var c2 = document.getElementById("mkt-only-free");
            if (c2) c2.checked = mState.onlyFree;
            document.getElementById("mkt-free-lbl").classList.toggle("on", mState.onlyFree);
          }
          mState.page = 1;
          renderMarketRows();
          return;
        }
        if (e.target.closest("#mkt-bundle-btn")) {
          mState.bundleMode = !mState.bundleMode;
          if (mState.bundleMode) {
            if (mState.bundleMids.length < 2) mState.bundleMids = [0, 4];
            mState.sort = "price";
            mState.sortDir = "asc";
          }
          mState.page = 1;
          renderMarketRows();
          return;
        }
        if (e.target.closest("#mkt-bundle-exit")) {
          mState.bundleMode = false;
          mState.page = 1;
          renderMarketRows();
          return;
        }
        var bsB = e.target.closest("#mkt-bscale button");
        if (bsB) {
          mState.bundleScale = Number(bsB.getAttribute("data-bs") || 1);
          mktApp.querySelectorAll("#mkt-bscale button").forEach(function (x) { x.classList.toggle("on", x === bsB); });
          renderMarketRows();
          return;
        }
        if (e.target.closest("#mkt-cmp-pk")) {
          openComparePkModal(mState.cmp);
          return;
        }
        var thS = e.target.closest("#mkt-tbl thead th[data-th-sort]");
        if (thS) {
          var sk = thS.getAttribute("data-th-sort");
          if (mState.sort === sk) mState.sortDir = mState.sortDir === "asc" ? "desc" : "asc";
          else { mState.sort = sk; mState.sortDir = DEFAULT_SORT_DIR[sk] || "desc"; }
          mState.page = 1;
          renderMarketRows();
          return;
        }
        var pmB = e.target.closest("#mkt-pmode button");
        if (pmB) {
          mState.pmode = pmB.getAttribute("data-pm");
          mktApp.querySelectorAll("#mkt-pmode button").forEach(function (x) { x.classList.toggle("on", x === pmB); });
          renderMarketRows();
          return;
        }
        var b = e.target.closest("[data-mkt-brand]");
        if (b) {
          mState.brand = b.getAttribute("data-mkt-brand");
          mktApp.querySelectorAll("[data-mkt-brand]").forEach(function (x) { x.classList.toggle("on", x === b); });
          var mBtns = mktApp.querySelectorAll("[data-mkt-mid]");
          var firstVis = null;
          mBtns.forEach(function (mb) {
            var ok = mState.brand === "all" || mb.getAttribute("data-mkt-fam") === mState.brand;
            mb.hidden = !ok;
            if (ok && !firstVis) firstVis = mb;
          });
          if (firstVis && mState.brand !== "all" && !mState.bundleMode) {
            mState.mid = Number(firstVis.getAttribute("data-mkt-mid"));
          }
          mState.page = 1;
          renderMarketRows();
          return;
        }
        var mb = e.target.closest("[data-mkt-mid]");
        if (mb) {
          var clickedMid = Number(mb.getAttribute("data-mkt-mid"));
          if (mState.bundleMode) {
            var bix = mState.bundleMids.indexOf(clickedMid);
            if (bix !== -1) {
              if (mState.bundleMids.length > 2) mState.bundleMids.splice(bix, 1);
              else showToast("组合比价至少保留 2 款模型");
            } else {
              mState.bundleMids.push(clickedMid);
            }
          } else {
            mState.mid = clickedMid;
          }
          mState.page = 1;
          renderMarketRows();
          return;
        }
        var sb = e.target.closest("#mkt-sort button");
        if (sb) {
          var nextS = sb.getAttribute("data-sort");
          if (mState.sort === nextS) mState.sortDir = mState.sortDir === "asc" ? "desc" : "asc";
          else { mState.sort = nextS; mState.sortDir = DEFAULT_SORT_DIR[nextS] || "desc"; }
          mState.page = 1;
          renderMarketRows();
          return;
        }
        var rmB = e.target.closest("[data-mkt-rmcmp]");
        if (rmB) {
          var rd = rmB.getAttribute("data-mkt-rmcmp");
          writeGlobalCmp(readGlobalCmp().filter(function (x) { return x !== rd; }));
          return;
        }
        var pinB = e.target.closest("[data-mkt-pin]");
        if (pinB) {
          var pd = pinB.getAttribute("data-mkt-pin");
          var pix = mState.pins.indexOf(pd);
          if (pix !== -1) mState.pins.splice(pix, 1);
          else mState.pins.unshift(pd);
          savePrefs();
          renderMarketRows();
          return;
        }
        var pgB = e.target.closest("[data-mkt-pg]");
        if (pgB && !pgB.disabled) {
          mState.page = Number(pgB.getAttribute("data-mkt-pg"));
          renderMarketRows();
        }
      });
      var mq = document.getElementById("mkt-q");
      if (mq) mq.addEventListener("input", function () { mState.q = mq.value; mState.page = 1; renderMarketRows(); });
      var mbud = document.getElementById("mkt-budget");
      if (mbud) mbud.addEventListener("change", function () {
        mState.budget = mbud.value;
        mbud.classList.toggle("on", Boolean(mbud.value));
        mState.page = 1;
        renderMarketRows();
      });
      var wc = document.getElementById("mkt-only-web");
      if (wc) wc.addEventListener("change", function () {
        mState.onlyWeb = wc.checked;
        document.getElementById("mkt-web-lbl").classList.toggle("on", wc.checked);
        mState.page = 1;
        renderMarketRows();
      });
      var fc = document.getElementById("mkt-only-free");
      if (fc) fc.addEventListener("change", function () {
        mState.onlyFree = fc.checked;
        document.getElementById("mkt-free-lbl").classList.toggle("on", fc.checked);
        mState.page = 1;
        renderMarketRows();
      });
      var l2c = document.getElementById("mkt-only-l2");
      if (l2c) l2c.addEventListener("change", function () {
        mState.onlyL2 = l2c.checked;
        document.getElementById("mkt-l2-lbl").classList.toggle("on", l2c.checked);
        mState.page = 1;
        renderMarketRows();
      });
      var clc = document.getElementById("mkt-only-clean");
      if (clc) clc.addEventListener("change", function () {
        mState.onlyClean = clc.checked;
        document.getElementById("mkt-clean-lbl").classList.toggle("on", clc.checked);
        mState.page = 1;
        renderMarketRows();
      });

      loadStIdx().then(function (doc) { stDoc = doc; renderMarketRows(); }).catch(function () {});
    }

    // ---------- /stations/ Index-Backed Tail Hydration & Instant Search (replaces 7.6 MB inline HTML dump)
    var stTbl = document.getElementById("st-rank-tbl");
    var stMore = document.querySelector("[data-st-idx-more]");
    var stQ = document.getElementById("st-rank-q");
    if (stTbl) {
      var stBody = stTbl.tBodies[0];
      var loaded = stMore ? Number(stMore.getAttribute("data-loaded") || 60) : (stBody ? stBody.rows.length : 0);
      var cleanRows = null;
      var origSsrHtml = stBody ? stBody.innerHTML : "";
      var searchingIdx = false;

      function rowHtmlFromIdx(r, rankNum) {
        var nm = r.n || r.d;
        var fsMap = {};
        if (Array.isArray(r.fs)) {
          for (var fi = 0; fi < r.fs.length; fi++) fsMap[r.fs[fi][0]] = r.fs[fi];
        }
        var stabV = r.stab != null ? r.stab : 100;
        var isProbed = r.vl === "L2+" || r.vl === "L4+";
        var isUnstable = (r.up != null && r.up < 92) || stabV < 75;
        var isSlow = r.ms != null && r.ms > 3000;
        var erStars = 3.9, erLbl = "公开参考", erTone = "blue";
        if (isProbed && !isUnstable) {
          if (isSlow) {
            erStars = 3.6; erLbl = "实测偏慢"; erTone = "warn";
          } else {
            var fastB = (r.ms != null && r.ms <= 1500) ? 0.2 : 0;
            var scaleB = (r.tr && r.tr <= 500000) ? 0.1 : 0;
            erStars = Math.min(4.9, Math.max(4.4, Math.round((4.3 + Math.max(0, Number(r.sc || 74) - 70) * 0.025 + fastB + scaleB) * 10) / 10));
            erLbl = "实测靠谱"; erTone = "ok";
          }
        } else if (isUnstable) {
          erStars = 2.9; erLbl = "近期波动"; erTone = "bad";
        } else if (r.cg) {
          var base = (r.tr && r.tr <= 500000) ? 3.9 : 3.6;
          erStars = isSlow ? Math.max(3.1, Math.round((base - 0.3) * 10) / 10) : base;
          erLbl = "留意分组"; erTone = "warn";
        } else if (r.tr && r.tr <= 500000) {
          erStars = 4.3; erLbl = "热门大站"; erTone = "blue";
        } else if (isSlow) {
          erStars = 3.5; erLbl = "接口偏慢"; erTone = "warn";
        }
        var erTd = '<td class="n" data-v="' + erStars.toFixed(1) + '"><button type="button" class="lb-er-btn" data-mkt-open="pop" data-dom="' + escH(r.d) + '"><span class="lb-er-st">★ ' + erStars.toFixed(1) + '</span><span class="lb-er-pill ' + erTone + '">' + erLbl + '</span></button></td>';

        var fpSpec = [[0, "Claude"], [3, "GPT"], [4, "DeepSeek"]];
        var fpLines = [], fpMons = [];
        for (var k = 0; k < fpSpec.length; k++) {
          var c = fsMap[fpSpec[k][0]];
          if (!c) {
            fpLines.push('<div class="lb-fp-row"><span class="lb-fp-k">' + fpSpec[k][1] + '</span><span class="lb-fp-na">未上架</span></div>');
          } else {
            var pi = Number(c[1]), po = Number(c[2]), pc = typeof c[3] === "number" ? c[3] : null;
            var mon = window.RCPricing.monthlyEstimate(pi, po, pc) || 0.01;
            fpMons.push(mon);
            fpLines.push('<div class="lb-fp-row"><span class="lb-fp-k">' + fpSpec[k][1] + '</span><span class="lb-fp-v">' + fmtMoney(mon) + '<small>/月</small></span></div>');
          }
        }
        var tp = r.tp;
        var tpMeta = (typeof tp === "number" && tp > 0)
          ? '<span class="' + (tp <= 2.5 ? 'lb-tp ok' : 'lb-tp') + '">充 ¥' + tp + '=$1' + (tp <= 2.5 ? ' 折价' : '') + '</span>'
          : '<span class="lb-tp mute">充值未公开</span>';
        var cavMeta = r.cg ? ' <span class="mkt-sub-warn">⚠特惠组</span>' : '';
        var minMon = fpMons.length ? Math.min.apply(null, fpMons) : 999999;
        var flagshipTd = '<td class="pr" data-v="' + minMon.toFixed(2) + '"><div class="lb-fp-stack" data-mkt-open="price" data-dom="' + escH(r.d) + '" role="button" tabindex="0">' + fpLines.join("") + '<div class="lb-fp-foot">' + tpMeta + cavMeta + '</div></div></td>';

        var secTxt = fmtSecZh(r.ms);
        var stabTd = "";
        if (isProbed) {
          var spTop = secTxt ? ("首字 " + secTxt) : "实测稳定";
          var spSub = (r.tps ? (r.tps + " 字/秒") : "真实对话核验") + (r.up != null ? (" · " + Math.round(r.up) + "%") : "");
          stabTd = '<td data-v="1"><div class="mkt-hb-cell" data-mkt-open="health" data-dom="' + escH(r.d) + '" role="button" tabindex="0"><span class="mkt-ul ok">' + escH(spTop) + '</span><span class="mkt-ksub">' + escH(spSub) + '</span></div></td>';
        } else if ((r.up != null && r.up < 95) || stabV < 75 || isSlow) {
          var warnTxt = (r.up != null && r.up < 95) ? ("近期掉线 " + Math.round(r.up) + "%") : (stabV < 75 ? ("近期涨价 (稳价 " + stabV + ")") : ("接口偏慢 " + secTxt));
          stabTd = '<td data-v="3"><div class="mkt-hb-cell" data-mkt-open="health" data-dom="' + escH(r.d) + '" role="button" tabindex="0"><span class="mkt-sub-warn">⚠ ' + escH(warnTxt) + '</span><span class="mkt-ksub">建议先小额试测</span></div></td>';
        } else {
          var upLbl = r.up != null ? (Math.round(r.up) + "% 在线") : "接口正常";
          stabTd = '<td data-v="2"><div class="mkt-hb-cell" data-mkt-open="health" data-dom="' + escH(r.d) + '" role="button" tabindex="0"><span class="lb-st-ok">● ' + escH(upLbl) + '</span><span class="mkt-ksub">' + (secTxt ? ("响应 " + secTxt + " · ") : "") + '未实测对话</span></div></td>';
        }

        var cacheTd = "";
        if (r.chr != null) {
          var cp = Math.max(0, Math.min(100, Math.round(r.chr)));
          cacheTd = '<td class="n" data-v="' + (1000 + cp) + '"><div class="lb-cache-box"><div class="lb-cache-top ok"><span>真缓存</span><b>' + cp + '%</b></div><div class="lb-cache-bar"><i class="ok" style="width:' + cp + '%"></i></div><span class="mkt-ksub">对话实测</span></div></td>';
        } else if (typeof r.cc === "number" && r.cc > 0) {
          var cc = Math.max(0, Math.min(100, Math.round(r.cc)));
          cacheTd = '<td class="n" data-v="' + cc + '"><div class="lb-cache-box"><div class="lb-cache-top"><span>支持缓存</span><b>' + cc + '%</b></div><div class="lb-cache-bar"><i class="' + (cc >= 80 ? 'blue' : 'mute') + '" style="width:' + cc + '%"></i></div><span class="mkt-ksub">公开缓存价</span></div></td>';
        } else {
          cacheTd = '<td class="n" data-v="-1"><span class="mkt-ul mute">未公开</span><div class="mkt-ksub">未标缓存价</div></td>';
        }

        var scaleTd = "";
        if (r.tr && r.tr > 0) {
          var trTxt = r.tr >= 10000 ? (r.tr < 1000000 ? ("Top " + (r.tr / 10000).toFixed(1) + "万") : ("Top " + Math.round(r.tr / 10000) + "万")) : ("Top " + Number(r.tr).toLocaleString());
          scaleTd = '<td class="n" data-v="' + r.tr + '"><span class="' + (r.tr <= 100000 ? 'mkt-ul blue' : 'mkt-ul') + '">' + escH(trTxt) + '</span><div class="mkt-ksub">全球热度榜</div></td>';
        } else {
          scaleTd = '<td class="n" data-v="99999999"><span class="mkt-ul mute">小众站</span><div class="mkt-ksub">未进百万榜</div></td>';
        }

        var isCmp = readGlobalCmp().indexOf(r.d) !== -1;
        var hasAnth = typeof r.ep === "string" && r.ep.indexOf("a") !== -1;
        var capHtml = (hasAnth ? '<span class="rtag pure">CC</span>' : '') + (r.fc && r.fc.indexOf("free") !== -1 ? '<span class="rtag free">免费试</span>' : '');
        return '<tr>' +
          '<td class="n st-rk" data-v="' + rankNum + '" data-f="' + escH(r.fc || "") + '">' + rankNum + '</td>' +
          '<td class="st" data-dom="' + escH(r.d) + '" data-v="' + escH(r.d) + '">' +
          '<div class="mkt-st-cell">' + renderMonogram(r.d, nm, r.g) + '<div class="mkt-st-meta">' +
          '<div class="mkt-st-top"><a class="mkt-st-name" href="/site/' + escH(r.d) + '/">' + escH(nm) + '</a>' +
          '<button type="button" class="mkt-rev-btn ' + revBadgeText(r.d).cls + '" data-mkt-open="rev" data-dom="' + escH(r.d) + '" data-rev-dom="' + escH(r.d) + '">' + escH(revBadgeText(r.d).txt) + '</button>' +
          '<button type="button" class="mkt-ibtn" data-mkt-open="pop" data-dom="' + escH(r.d) + '">i</button></div>' +
          '<div class="mkt-st-sub"><span class="mono">' + escH(r.d) + '</span> · <b class="lb-mc">' + (r.mc || 0) + '款模型</b>' + (capHtml ? '<span class="rtags">' + capHtml + '</span>' : '') + '</div></div></div></td>' +
          erTd + flagshipTd + stabTd + cacheTd + scaleTd +
          '<td class="cmp"><div class="mkt-acts">' +
          '<button type="button" class="mkt-abtn brw" data-mini-browse="' + escH(r.d) + '" data-mini-name="' + escH(nm) + '" title="站内小窗打开登录并监控">开窗</button>' +
          '<button type="button" class="mkt-abtn go" data-mkt-open="term" data-dom="' + escH(r.d) + '">测Key</button>' +
          '<label class="st-cmp-lbl" title="加入全站对比篮"><input type="checkbox" data-cmp="' + escH(r.d) + '" data-name="' + escH(nm) + '"' + (isCmp ? " checked" : "") + ' aria-label="加入对比：' + escH(nm) + '">对比</label>' +
          '</div></td></tr>';
      }
      function getCleanRows() {
        return loadStIdx().then(function (doc) {
          if (!cleanRows) cleanRows = doc.rows.filter(function (r) { return !(r.ver && FLAGGED_VER[r.ver]); });
          return cleanRows;
        });
      }
      function appendFromIdx(count) {
        if (!stBody || !stMore) return Promise.resolve();
        return getCleanRows().then(function (rows) {
          var end = count === -1 ? rows.length : Math.min(rows.length, loaded + count);
          if (end <= loaded) { stMore.hidden = true; return; }
          var frag = [];
          for (var i = loaded; i < end; i++) frag.push(rowHtmlFromIdx(rows[i], i + 1));
          stBody.insertAdjacentHTML("beforeend", frag.join(""));
          syncVaultUI();
          loaded = end;
          var rem = rows.length - loaded;
          if (rem <= 0) stMore.hidden = true;
          else {
            var bStep = stMore.querySelector("[data-st-idx-step]");
            if (bStep) bStep.textContent = "按需加载更多（剩余 " + rem + " 家站点）→";
          }
        });
      }
      window.RCStationsHydrateAll = function () { return appendFromIdx(-1); };
      if (stMore) {
        stMore.addEventListener("click", function (e) {
          var bStep = e.target.closest("[data-st-idx-step]");
          var bAll = e.target.closest("[data-st-idx-all]");
          if (bStep) appendFromIdx(Number(bStep.getAttribute("data-st-idx-step") || 100));
          else if (bAll) appendFromIdx(-1);
        });
      }
      if (stQ && stBody) {
        stQ.addEventListener("input", function () {
          var kw = stQ.value.trim().toLowerCase();
          if (!kw) {
            if (searchingIdx) {
              stBody.innerHTML = origSsrHtml;
              loaded = stMore ? Number(stMore.getAttribute("data-loaded") || 60) : stBody.rows.length;
              if (stMore) stMore.hidden = false;
              searchingIdx = false;
            }
            return;
          }
          searchingIdx = true;
          if (stMore) stMore.hidden = true;
          getCleanRows().then(function (rows) {
            var hits = [];
            for (var i = 0; i < rows.length && hits.length < 100; i++) {
              var r = rows[i];
              var hay = (r.d + " " + (r.n || "") + " " + (r.tg || []).join(" ")).toLowerCase();
              if (hay.indexOf(kw) !== -1) hits.push(rowHtmlFromIdx(r, i + 1));
            }
            stBody.innerHTML = hits.length ? hits.join("") : '<tr><td colspan="9" class="muted" style="text-align:center;padding:20px">未找到匹配站点</td></tr>';
          });
        });
      }
    }
  })();
})();
