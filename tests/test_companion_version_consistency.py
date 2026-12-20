"""Contract tests ensuring the companion browser extension version stays in sync across all 5 sources."""
from __future__ import annotations

import json
import re
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_MANIFEST = ROOT / "v2" / "apps" / "extension" / "manifest.json"
COMPANION_JSON = ROOT / "v2" / "apps" / "web" / "public" / "downloads" / "companion-version.json"
COMPANION_ZIP = ROOT / "v2" / "apps" / "web" / "public" / "downloads" / "relayprice-companion-ext.zip"
INSTALL_MODAL = ROOT / "v2" / "apps" / "web" / "src" / "components" / "ExtensionInstallModal.tsx"
MINI_BROWSER = ROOT / "v2" / "apps" / "web" / "src" / "components" / "MiniBrowserModal.tsx"


class CompanionVersionConsistencyTests(unittest.TestCase):
    def test_all_companion_version_sources_match(self) -> None:
        manifest = json.loads(EXT_MANIFEST.read_text(encoding="utf-8-sig"))
        manifest_ver = str(manifest.get("version") or "").strip()
        self.assertRegex(manifest_ver, r"^\d+\.\d+\.\d+$")

        comp_doc = json.loads(COMPANION_JSON.read_text(encoding="utf-8-sig"))
        json_ver = str(comp_doc.get("version") or "").strip()
        self.assertEqual(json_ver, manifest_ver, "companion-version.json drifted from extension/manifest.json")

        dl_url = str(comp_doc.get("downloadUrl") or "").strip()
        self.assertTrue(dl_url.endswith(".zip"), f"Unexpected downloadUrl: {dl_url}")
        self.assertTrue(COMPANION_ZIP.is_file() and COMPANION_ZIP.stat().st_size > 0)

        with zipfile.ZipFile(COMPANION_ZIP, "r") as zf:
            names = [n for n in zf.namelist() if n.endswith("manifest.json")]
            self.assertTrue(names, "No manifest.json inside relayprice-companion-ext.zip")
            zip_manifest = json.loads(zf.read(names[0]).decode("utf-8-sig"))
        self.assertEqual(zip_manifest.get("manifest_version"), 3)
        self.assertEqual(str(zip_manifest.get("version") or "").strip(), manifest_ver)
        self.assertEqual(zip_manifest.get("permissions"), manifest.get("permissions"))
        self.assertEqual(zip_manifest.get("host_permissions"), manifest.get("host_permissions"))

        modal_src = INSTALL_MODAL.read_text(encoding="utf-8-sig")
        m_modal = re.search(r'LATEST_COMPANION_VERSION\s*=\s*"([^"]+)"', modal_src)
        self.assertIsNotNone(m_modal, "LATEST_COMPANION_VERSION not found in ExtensionInstallModal.tsx")
        self.assertEqual(m_modal.group(1), manifest_ver)

        mini_src = MINI_BROWSER.read_text(encoding="utf-8-sig")
        self.assertNotIn("刷新加载 v1.6.1", mini_src, "Stale v1.6.1 upgrade hint in MiniBrowserModal.tsx")
        self.assertIn(f"v{manifest_ver}", mini_src)


if __name__ == "__main__":
    unittest.main()
