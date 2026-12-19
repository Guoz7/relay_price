"""Exclusions for the single-customer Gemini wholesale RFQ only."""

EXCLUDED = {
    'openlux.ai': '大单排除｜2026-12-13 用户已实际使用，现有供给不足以承接目标规模，仅留历史对照',
    'foxrouter.org': '大单排除｜2026-12-13 用户已实际使用，现有供给不足以承接目标规模，仅留历史对照',
    'maodouapi.cc': '大单排除｜此前已排除，停止询价和试用',
}


def exclusion(domain):
    host = domain.lower().rstrip('.')
    return next((note for root, note in EXCLUDED.items()
                 if host == root or host.endswith('.' + root)), '')
