"""English landing page (/en/) for overseas developers arriving from GitHub, Hacker News, Reddit & Dev.to."""

from __future__ import annotations

from html import escape as E
from typing import Any

import model_specs as MS
import pricing as P
import scoring as S
import ui_cells as UC

EN_FLAGSHIPS = [
    "claude-sonnet-5-5",
    "claude-opus-5-5",
    "claude-fable-5-2",
    "gpt-6-astra",
    "gpt-6.1-sol",
    "deepseek-v4.1-flash",
    "deepseek-v4-pro",
    "gemini-4-carbon",
]


def build_en(
    site: Any,
    model_pages: dict[str, dict[str, Any]],
    stations: dict[str, dict[str, Any]],
    specs: dict[str, dict[str, Any]],
    n_stage0: int,
    helpers: dict[str, Any],
) -> None:
    usd_rate = float(site.cfg.get("usd_cny_rate", 6.67))
    money = helpers["money"]
    grade_badge = helpers["grade_badge"]

    trs = []
    for canon in EN_FLAGSHIPS:
        mp = model_pages.get(canon)
        if not mp:
            continue
        r = mp.get("rec")
        sp = specs.get(canon) or {}
        ctx = MS.fmt_ctx(sp.get("context")) or "—"
        off_in_c, off_out_c, _ = MS.official_cny(sp, usd_rate)
        if sp.get("in_usd") is not None and sp.get("out_usd") is not None and str(sp.get("currency") or "").upper() != "CNY":
            off_s = f"${sp['in_usd']:g} / ${sp['out_usd']:g}"
        elif off_in_c is not None and off_out_c is not None:
            off_s = f"¥{off_in_c:g} / ¥{off_out_c:g}"
        else:
            off_s = "—"
        if r and r.input_cny is not None:
            st = stations[r.domain]
            in_usd_eff = r.input_cny / usd_rate
            out_usd_eff = (r.output_cny or r.input_cny) / usd_rate
            rel_s = f'<span class="ui-px">${in_usd_eff:.3g} / ${out_usd_eff:.3g}</span><small class="mkt-ksub">{money(r.input_cny)} / {money(r.output_cny)}</small>'
            disc = (r.input_cny / off_in_c) if (off_in_c and off_in_c > 0) else None
            disc_cls = "warn" if (disc is not None and (disc < 0.15 or disc > 1.05)) else "ok"
            disc_s = f'<span class="badge {disc_cls}">{disc * 100:.0f}% of official</span>' if disc is not None else "—"
            nm = str(st["display_name"])
            rec_s = (
                f'<div class="ml-rec">{UC._monogram_html(r.domain, nm, st["score"].grade)}'
                f'<a class="ml-rec-n" href="/site/{E(r.domain)}/">{E(nm[:20])}</a> {grade_badge(r.score)}'
                f'<button type="button" class="mkt-abtn brw xs" data-mini-browse="{E(r.domain)}" data-mini-name="{E(nm[:24])}">Open</button></div>'
            )
        else:
            rel_s, disc_s, rec_s = "—", "—", "—"
        trs.append(
            f'<tr><td class="mn"><a href="/model/{mp["slug"]}/"><code>{E(canon)}</code></a></td>'
            f'<td><span class="badge ep">{E(ctx)}</span></td>'
            f'<td class="n">{off_s}</td>'
            f'<td class="n hl">{rel_s}</td>'
            f'<td class="n">{disc_s}</td>'
            f'<td class="st">{rec_s}</td></tr>'
        )

    en_chips = (
        '<div class="chips pg-chips">'
        '<a class="chip" href="/verify/">LLM Authenticity Verifier →</a>'
        '<a class="chip" href="/calc/">Monthly TCO Calculator →</a>'
        '<a class="chip" href="/scenes/claude-code/">Claude Code</a>'
        '<a class="chip" href="/scenes/codex-gpt/">Codex / GPT-6</a>'
        '<a class="chip" href="/scenes/deepseek/">DeepSeek</a>'
        '<a class="chip" href="https://github.com/Guoz7/relay_price" target="_blank" rel="noopener">GitHub →</a>'
        '</div>'
    )
    en_head = UC.page_header(
        "API Price Radar (agentied.work)",
        "Open-source AI API relay pricing, 7:2:1 prompt-cache TCO & honest Stage 0/1/2 benchmark",
        kpis=[
            (str(len(stations)), "Public Relays", "blue"),
            (str(n_stage0), "Stage-0 Archives", ""),
            (str(len(model_pages)), "Models", "ok"),
        ],
        tip="Unprobed relays are hard-capped at Stage 1 (Grade B / 74); multi-group spreads are expanded in full.",
        tip_label="? Methodology",
        extra_html=en_chips,
    )
    audit_fold = UC.fold_drawer(
        "Why We Built This · Data Audit Findings",
        '<ul>'
        '<li><b>Cheapest-first rankings mislead 83% of the time</b>: Across 6 flagship models, naive price-first rankings promoted self-declared reverse/Kiro/test groups or extreme &lt;0.25× outliers into Top 3.</li>'
        '<li><b>Same-station multi-group spreads reach 3×–6.25×</b>: 87.2% of relays expose multiple paid groups per model. We expand every group transparently.</li>'
        '<li><b>No S/A grades without paid real-call probing</b>: Unprobed stations stay capped at <b>Stage 1 (Grade B / 74)</b>. Only relays passing continuous paid micro-probes (<code>tools/probes.py</code>) unlock <b>Stage 2 (A/S)</b>.</li>'
        '<li><b>Open-source model metadata</b>: Synced from <code>anomalyco/models.dev</code> &amp; <code>BerriAI/litellm</code>. Full code: <a href="https://github.com/Guoz7/relay_price" target="_blank" rel="noopener">github.com/Guoz7/relay_price</a> · <a href="/about/">Methodology</a> · <a href="/">Chinese Main Site</a>.</li>'
        '</ul>',
        sub="Bait-and-switch audit · Stage 0/1/2 cap · Open-source metadata",
    )
    body = f"""
{en_head}
<section>
  <div class="calc-sec-h"><h2>Flagship Models: Official API vs. Standard-Lane Relays</h2>{UC.info_tip("? FX Rate", f"Per 1M tokens (USD equivalent @ 1 USD = ¥{usd_rate:g}).")}</div>
  <div class="tbl-wrap mkt-tbl-wrap"><table class="qt">
    <thead><tr><th>Model</th><th>Context</th><th class="n">Official API (In/Out)</th><th class="n">Best Standard Relay</th><th class="n">vs. Official</th><th>Recommended Station</th></tr></thead>
    <tbody>{"".join(trs)}</tbody>
  </table></div>
</section>
{audit_fold}"""
    site.page(
        "/en/",
        "API Price Radar — Open-Source AI API Relay Pricing, Cache TCO & Trust Benchmark",
        f"Compare {len(stations)} AI API relays across Claude, GPT-6, DeepSeek & Gemini with official discount ratios (models.dev/LiteLLM), protocol filters, 7:2:1 prompt-cache TCO, and Stage 0/1/2 honest grading.",
        body,
        crumbs=[("English", "/en/")],
        priority=0.8,
        lang="en",
    )
