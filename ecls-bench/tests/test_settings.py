"""Folder shortcuts for the recordings folder browser (settings.py)."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from ecls_remote import settings


class CloudShortcuts(unittest.TestCase):
    def test_team_dropbox_appears_once(self):
        # A team Dropbox: the app reports the member's folder, CloudStorage lists the team root,
        # and ~/Dropbox-… is a symlink to it. One "Dropbox" shortcut: the app's folder.
        home = Path(tempfile.mkdtemp())
        root = home / "Library" / "CloudStorage" / "Dropbox-UniversityofMichigan"
        mine = root / "Akshay Dhawan"
        mine.mkdir(parents=True)
        (home / "Dropbox-UniversityofMichigan").symlink_to(root)
        (home / ".dropbox").mkdir()
        (home / ".dropbox" / "info.json").write_text(json.dumps({"business": {"path": str(mine)}}))
        (home / "Library" / "CloudStorage" / "OneDrive-Personal").mkdir()
        with mock.patch.object(Path, "home", return_value=home):
            got = [(c["label"], c["path"]) for c in settings._cloud_folders()]
        self.assertEqual(got, [("Dropbox", str(mine)), ("OneDrive", str(home / "Library" / "CloudStorage" / "OneDrive-Personal"))])


if __name__ == "__main__":
    unittest.main()
