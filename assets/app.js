(function () {
  "use strict";
  // ---------- theme
  var tb = document.getElementById("theme");
  if (tb) tb.addEventListener("click", function () {
    var cur = document.documentElement.dataset.theme ||
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    var next = cur === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch (e) {}
  });

  // ---------- unified search (relays + models) & inline homepage station analyzer
  var idx = null, loading = null, stIdx = null, stLoading = null;
  function load() {
    if (idx) return Promise.resolve(idx);
    if (!loading) loading = fetch("/search-index.json").then(function (r) { return r.ok ? r.json() : []; }).then(function (d) { idx = Array.isArray(d) ? d : []; return idx; }, function () { idx = []; return idx; });
    return loading;
  }
  function loadStations() {
    if (stIdx) return Promise.resolve(stIdx);
    if (!stLoading) stLoading = fetch("/station-index.json").then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      stIdx = d && Array.isArray(d.rows) ? d : { flagships: [], rows: [], closed: [] };
      return stIdx;
    }, function () { stIdx = { flagships: [], rows: [], closed: [] }; return stIdx; });
    return stLoading;
  }
  function norm(s) { return String(s || "").toLowerCase().replace(/[\s_]+/g, "-"); }
  function money(v) {
    if (v == null) return "";
    if (v >= 1) return "¥" + (+v.toFixed(2));
    if (v >= 0.01) return "¥" + (+v.toFixed(4));
    return "¥" + (+v.toFixed(6));
  }
  function score(item, q) {
    var m = item.m, i = m.indexOf(q);
    if (m === q) return 1000 + item.n;
    if (i === 0) return 600 + item.n;
    if (i > 0) return 400 + item.n;
    for (var k = 0; k < item.v.length; k++) if (norm(item.v[k]).indexOf(q) >= 0) return 200 + item.n;
    var parts = q.split("-").filter(Boolean);
    if (parts.length > 1 && parts.every(function (p) { return m.indexOf(p) >= 0; })) return 100 + item.n;
    return -1;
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
    function render() {
      var raw = input.value.trim();
      var q = norm(raw);
      if (!q) { box.hidden = true; return; }
      var rawLow = raw.toLowerCase(), host = extractHost(raw);
      Promise.all([load(), loadStations()]).then(function (pair) {
        var md = pair[0], sd = pair[1];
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
        var mHits = md.map(function (it) { return [score(it, q), { type: "model", item: it, href: "/model/" + it.s + "/" }]; })
          .filter(function (x) { return x[0] >= 0; })
          .sort(function (a, b) { return b[0] - a[0]; });

        var topSt = stHits.slice(0, 6).map(function (x) { return x[1]; });
        var topM = mHits.slice(0, Math.max(4, 10 - topSt.length)).map(function (x) { return x[1]; });
        items = topSt.concat(topM);
        if (looksLikeDomain(raw) && !topSt.some(function (x) { return (x.kind === "closed" ? x.d : x.row.d) === host; })) {
          items.unshift({ type: "live", host: host, href: "/verify/?station=" + encodeURIComponent(host) + "&live=1" });
        }
        sel = items.length ? 0 : -1;
        if (!items.length) {
          box.innerHTML = '<div class="empty">未找到匹配的中转站或模型；输入完整域名（如 api.example.com）可实时在线体检</div>';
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
      });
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
    input.addEventListener("focus", function () { load(); loadStations(); if (input.value) render(); });
    input.addEventListener("input", render);
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { sel = Math.min(sel + 1, items.length - 1); mark(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); mark(); e.preventDefault(); }
      else if (e.key === "Enter" && items[sel]) { activate(items[sel], e); if (!inlineHome || items[sel].type !== "station") location.href = items[sel].href; }
      else if (e.key === "Escape") { box.hidden = true; }
    });
    document.addEventListener("click", function (e) { if (!box.contains(e.target) && e.target !== input) box.hidden = true; });
  }
  bind(document.getElementById("q"), document.getElementById("sug"), false);
  bind(document.getElementById("q2"), document.getElementById("sug2"), true);
  var qp = new URLSearchParams(location.search).get("q");
  if (qp && !document.getElementById("sa-input")) {
    var i2 = document.getElementById("q2") || document.getElementById("q");
    if (i2) { i2.value = qp; i2.focus(); i2.dispatchEvent(new Event("input")); }
  }
  if (location.pathname === "/" && document.getElementById("q2") && matchMedia("(min-width: 861px)").matches) document.getElementById("q2").focus();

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
      setTimeout(function () { btn.textContent = label; btn.classList.remove("done"); }, 1600);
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

  // ---------- sticky jump bar: mark the chapter currently in view (aria-current), no scroll hijacking
  var tocLinks = Array.prototype.slice.call(document.querySelectorAll(".toc-bar a[data-toc]"));
  if (tocLinks.length && "IntersectionObserver" in window) {
    var tocSeen = {};
    var tocMark = function () {
      var cur = null;
      tocLinks.forEach(function (a) { if (tocSeen[a.dataset.toc]) cur = a; });
      tocLinks.forEach(function (a) {
        var on = a === cur;
        a.classList.toggle("on", on);
        if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
      });
    };
    var tocObs = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { tocSeen[en.target.id] = en.boundingClientRect.top < window.innerHeight * 0.45; });
      tocMark();
    }, { rootMargin: "0px 0px -55% 0px", threshold: [0, 1] });
    tocLinks.forEach(function (a) {
      var h = document.getElementById(a.dataset.toc);
      if (h) tocObs.observe(h);
    });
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
        if (p) { p.hidden = !on; if (on) { p.classList.remove("tab-in"); void p.offsetWidth; p.classList.add("tab-in"); } }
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
    bubbleApi = { filter: function (w) { want = w.slice(); var n = applyWant(); if (cur >= 0 && !matches(rows[cur])) mark(-1); return n; } };
  })();

  // ---------- /stations/ multi-facet filter (AND across pressed chips) + live counter
  var facets = document.getElementById("facets");
  if (facets) {
    var rankT = facets.parentNode.querySelector("table.rank");
    var fchips = facets.querySelectorAll("button.chip[data-f]");
    var fcount = document.getElementById("facet-count");
    var applyFacets = function () {
      var want = [];
      Array.prototype.forEach.call(fchips, function (c) { if (c.getAttribute("aria-pressed") === "true") want.push(c.dataset.f); });
      if (want.length && rankT) hydrateTable(rankT, Infinity);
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

  // ---------- /stations/ compare checkboxes -> sticky bar -> /compare/?s=dom1,dom2
  var cmpBar = document.getElementById("cmp-bar");
  if (cmpBar) {
    var CMP_MAX = 4, picked = [], pickedNames = {};
    var cmpGo = document.getElementById("cmp-go"), cmpN = document.getElementById("cmp-n");
    var cmpNames = document.getElementById("cmp-names"), cmpMsg = document.getElementById("cmp-msg");
    var updCmp = function () {
      cmpN.textContent = String(picked.length);
      cmpNames.textContent = picked.map(function (d) { return pickedNames[d] || d; }).join("、");
      cmpBar.hidden = picked.length === 0;
      if (picked.length >= 2) {
        cmpGo.href = "/compare/?s=" + picked.map(encodeURIComponent).join(",");
        cmpGo.removeAttribute("aria-disabled");
        cmpMsg.textContent = "";
      } else {
        cmpGo.href = "/compare/";
        cmpGo.setAttribute("aria-disabled", "true");
        cmpMsg.textContent = picked.length ? "再选 1 家即可对比" : "";
      }
    };
    Array.prototype.forEach.call(document.querySelectorAll("input[data-cmp]"), function (cb) {
      if (cb.checked && picked.length < CMP_MAX) { picked.push(cb.dataset.cmp); pickedNames[cb.dataset.cmp] = cb.dataset.name; }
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
          cmpBar.classList.remove("shake"); void cmpBar.offsetWidth; cmpBar.classList.add("shake");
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
      var q = lbSearch ? lbSearch.value.trim().toLowerCase() : "";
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
        if (ok && q && (tr.dataset.q || "").indexOf(q) < 0) ok = false;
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
          var td4 = document.createElement("td");
          td4.className = "t";
          td4.textContent = it.at || "—";
          var td5 = document.createElement("td");
          var va = document.createElement("a");
          va.className = "btn sm";
          va.href = "/verify/?station=" + encodeURIComponent(it.dom) + "#kv-section";
          va.textContent = "测 Key →";
          td5.appendChild(va);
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
        s0Rows = Object.keys(st).sort().map(function (dom) {
          var r = st[dom] || [];
          var nm = s0Name(dom, r[0]);
          var sys = String(r[2] || "");
          return { dom: dom, name: nm, code: Number(r[1] || 0), sys: sys, at: String(r[5] || ""), q: (dom + " " + nm + " " + sys).toLowerCase() };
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
  Array.prototype.forEach.call(document.querySelectorAll("input.ml-q[data-ml-for]"), function (inp) {
    var tid = inp.getAttribute("data-ml-for");
    var tbl = tid && document.getElementById(tid);
    var cnt = document.querySelector('output[data-ml-cnt="' + tid + '"]');
    if (!tbl || !tbl.tBodies[0]) return;
    var allHtml = null;
    function ensurePool() {
      if (allHtml) return allHtml;
      var initRows = Array.prototype.map.call(tbl.tBodies[0].rows, function (tr) { return tr.outerHTML; });
      var tail = getTail(tid) || [];
      allHtml = initRows.concat(tail);
      return allHtml;
    }
    inp.addEventListener("input", function () {
      var q = inp.value.trim().toLowerCase();
      var pool = ensurePool();
      var bar = document.querySelector('.tbl-more[data-more-for="' + tid + '"]');
      var matched = q ? pool.filter(function (h) { return h.toLowerCase().indexOf(q) >= 0; }) : pool;
      var show = matched.slice(0, 150);
      tbl.tBodies[0].innerHTML = show.join("");
      if (bar) bar.hidden = Boolean(q) || !(tblTailCache[tid] && tblTailCache[tid].length);
      if (cnt) {
        cnt.textContent = q
          ? ("匹配 " + matched.length + " 个模型" + (matched.length > 150 ? "（展示前 150 个）" : ""))
          : ("共 " + pool.length + " 个模型（首批显示 " + show.length + " 个）");
      }
    });
  });

  // ---------- Homepage 30s Onboarding Wizard (#wiz-app)
  (function () {
    var app = document.getElementById("wiz-app");
    var dataEl = document.getElementById("wiz-data");
    if (!app || !dataEl) return;
    var wiz;
    try { wiz = JSON.parse(dataEl.textContent); } catch (e) { return; }
    var scBtns = Array.prototype.slice.call(app.querySelectorAll("[data-wiz-sc]"));
    var gBtns = Array.prototype.slice.call(app.querySelectorAll("[data-wiz-g]"));
    var tipEl = document.getElementById("wiz-tip");
    var cardsEl = document.getElementById("wiz-cards");
    var codeEl = document.getElementById("wiz-code");
    var cmpEl = document.getElementById("wiz-cmp");
    var copyBtn = document.getElementById("wiz-copy");
    var curSc = (wiz.scenes && wiz.scenes[0] && wiz.scenes[0].id) || "claude-code";
    var curG = (wiz.goals && wiz.goals[0] && wiz.goals[0].id) || "stable";

    function renderWiz() {
      var meta = (wiz.scenes || []).filter(function (s) { return s.id === curSc; })[0] || wiz.scenes[0];
      var picks = ((wiz.picks && wiz.picks[curSc]) || {})[curG] || [];
      if (tipEl && meta) tipEl.textContent = meta.tip || "";
      if (cardsEl) {
        if (!picks.length) {
          cardsEl.innerHTML = "<p class=\"muted\">当前条件下暂无匹配常规站，建议切回「稳妥省心」或前往 <a href=\"/trial/\">0 元试水专区</a>。</p>";
        } else {
          cardsEl.innerHTML = picks.slice(0, 2).map(function (it, idx) {
            var role = idx === 0 ? "主用推荐" : "独立备用";
            var rCls = idx === 0 ? "ok" : "";
            var verH = it.ver ? ('<span class="badge ok">' + esc(it.ver) + "</span>") : "";
            var tgs = (it.tags || []).map(function (t) { return '<span class="ptag info">' + esc(t) + "</span>"; }).join("");
            return '<article class="wiz-card">'
              + '<div class="wiz-ch"><span class="badge ' + rCls + '">' + role + '</span>'
              + '<b class="gr gr-' + esc(it.g) + '">' + esc(it.g) + '</b> <b>' + esc(it.sc) + ' 分</b> ' + verH + '</div>'
              + '<div class="wiz-cn"><a href="/site/' + encodeURIComponent(it.d) + '/">' + esc(it.n) + '</a> <code>' + esc(it.d) + '</code></div>'
              + '<p class="wiz-cm">' + esc(it.disc) + ' · 充值 ' + esc(it.tp) + '（' + esc(it.tpv) + '） · ' + esc(it.age) + '</p>'
              + '<p class="wiz-cp">代表报价：<code>' + esc(it.m) + '</code> · 建 Key 推荐选分组 <code>' + esc(it.grp) + '</code></p>'
              + '<div class="wiz-ct">' + tgs + '</div>'
              + '<div class="wiz-ca"><a class="btn sm primary" href="/site/' + encodeURIComponent(it.d) + '/">查看档案与接线 →</a>'
              + '<a class="btn sm" href="/verify/?site=' + encodeURIComponent(it.d) + '#kv-section">验真测速</a></div>'
              + '</article>';
          }).join("");
        }
      }
      var p0 = picks[0];
      if (codeEl && meta) {
        var dom = p0 ? p0.d : "站内选中的域名";
        var url = "https://" + dom + (meta.suf || "");
        var grp = p0 ? p0.grp : "default";
        var txt = meta.ek === "anthropic"
          ? ('export ANTHROPIC_BASE_URL="' + url + '"\nexport ANTHROPIC_AUTH_TOKEN="sk-你在该站新建的密钥（分组选 ' + grp + '）"\nclaude  # 建议先小额充值，并在 /verify/ 测一次缓存命中与防降级')
          : ('export OPENAI_BASE_URL="' + url + '"\nexport OPENAI_API_KEY="sk-你在该站新建的密钥（分组选 ' + grp + '）"\n# 在软件自定义接口地址里填写上方 URL 与密钥即可使用');
        codeEl.textContent = txt;
      }
      if (cmpEl) {
        cmpEl.href = picks.length >= 2 ? ("/compare/?s=" + picks.slice(0, 3).map(function (p) { return encodeURIComponent(p.d); }).join(",")) : "/compare/";
      }
    }

    scBtns.forEach(function (b) {
      b.addEventListener("click", function () {
        curSc = b.getAttribute("data-wiz-sc") || curSc;
        scBtns.forEach(function (x) { var on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-pressed", on ? "true" : "false"); });
        renderWiz();
      });
    });
    gBtns.forEach(function (b) {
      b.addEventListener("click", function () {
        curG = b.getAttribute("data-wiz-g") || curG;
        gBtns.forEach(function (x) { var on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-pressed", on ? "true" : "false"); });
        renderWiz();
      });
    });
    if (copyBtn && codeEl) {
      copyBtn.addEventListener("click", function () { copyText(codeEl.textContent || "", copyBtn, "复制配置"); });
    }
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
})();
