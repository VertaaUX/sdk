import hashlib
import io
import json
import tarfile
import unittest
from unittest.mock import patch

import verify_release as release


VERSION = "1.2.3-rc.1"
MANIFEST = {
    "name": "@vertaaux/sdk",
    "version": VERSION,
    "repository": {"url": "git+https://github.com/VertaaUX/sdk.git"},
    "main": "./dist/index.cjs",
    "module": "./dist/index.js",
    "types": "./dist/index.d.ts",
    "exports": {
        ".": {
            "import": {"types": "./dist/index.d.ts", "default": "./dist/index.js"},
            "require": {"types": "./dist/index.d.cts", "default": "./dist/index.cjs"},
        },
    },
}


FILES = (
    "package/package.json", "package/dist/index.js", "package/dist/index.cjs",
    "package/dist/index.d.ts", "package/dist/index.d.cts",
)


def tarball(manifest=MANIFEST, files=FILES):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as archive:
        for name in files:
            payload = json.dumps(manifest).encode() if name.endswith(".json") else b"fixture"
            info = tarfile.TarInfo(name)
            info.size = len(payload)
            archive.addfile(info, io.BytesIO(payload))
    return out.getvalue()


class VerifyRelease(unittest.TestCase):
    def setUp(self):
        self.data = tarball()
        self.digest = hashlib.sha256(self.data).hexdigest()
        self.rule = {"name": "main", "type": "branch"}
        self.policy = {"custom_branch_policies": True, "protected_branches": False}
        self.rules = {"total_count": 1, "branch_policies": [self.rule]}
        self.asset = {
            "id": 8, "state": "uploaded", "size": len(self.data),
            "name": f"vertaaux-sdk-{VERSION}.tgz", "digest": "sha256:" + self.digest,
        }
        self.prerelease = {
            "id": 7, "draft": False, "prerelease": True, "published_at": "2026-12-30T00:00:00Z",
            "tag_name": "v" + VERSION, "assets": [self.asset],
        }
        self.metadata = {
            "environments/npm-publish": {"deployment_branch_policy": self.policy},
            "environments/npm-publish/deployment-branch-policies": self.rules,
            "releases/7": self.prerelease,
        }

    def fetch(self, path, *, binary=False):
        if binary:
            self.assertEqual(path, "releases/assets/8")
            return self.data
        return self.metadata[path]

    def check(self):
        with patch.object(release, "api", self.fetch):
            release.verify_release("7", VERSION, self.digest)

    def test_reviewed_prerelease(self):
        self.check()

    def test_github_prerelease_can_stage_a_stable_npm_version(self):
        version = "2.1.1"
        self.data = tarball({**MANIFEST, "version": version})
        digest = hashlib.sha256(self.data).hexdigest()
        self.prerelease["tag_name"] = "v" + version
        self.asset.update(name=f"vertaaux-sdk-{version}.tgz", size=len(self.data),
                          digest="sha256:" + digest)
        with patch.object(release, "api", self.fetch):
            release.verify_release("7", version, digest)

    def test_only_published_prereleases_reach_the_download(self):
        for changes in [
            {"draft": True, "published_at": None}, {"draft": True},
            {"prerelease": False}, {"published_at": None}, {"published_at": ""},
            {"id": 9}, {"draft": None}, {"prerelease": None},
        ]:
            with self.subTest(changes=changes), patch.dict(self.prerelease, changes):
                with patch.object(release, "api", side_effect=self.fetch) as api:
                    with self.assertRaises(ValueError):
                        release.verify_release("7", VERSION, self.digest)
                    self.assertFalse(any(c.kwargs.get("binary") for c in api.call_args_list))

    def test_invalid_inputs_stop_before_access(self):
        with patch.object(release, "api") as api:
            for args in [("../", VERSION, self.digest), ("7", "01.2.3", self.digest),
                         ("7", "1.2.3-01", self.digest), ("7", VERSION, "abc")]:
                with self.subTest(args=args), self.assertRaises(ValueError):
                    release.verify_release(*args)
            api.assert_not_called()

    def test_protection_and_release_metadata(self):
        for target, updates in [
            (self.policy, {"custom_branch_policies": False}),
            (self.rules, {"total_count": 2}),
            (self.rule, {"name": "*"}),
            (self.rule, {"type": "tag"}),
            (self.prerelease, {"tag_name": "v0.0.0"}),
            (self.prerelease, {"assets": [self.asset, self.asset]}),
            (self.asset, {"state": "starter"}),
            (self.asset, {"size": 0}),
            (self.asset, {"digest": "sha256:" + "0" * 64}),
        ]:
            with self.subTest(updates=updates), patch.dict(target, updates), self.assertRaises(ValueError):
                self.check()

    def test_actual_download_must_match_review(self):
        self.data = bytes(len(self.data))
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.check()

    def test_archive_identity(self):
        for changes in [{"name": "other"}, {"version": "0.0.0"}, {"bin": {}},
                        {"repository": {}}, {"publishConfig": {"tag": "latest"}}]:
            data = tarball({**MANIFEST, **changes})
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                release.verify_archive(data, VERSION, hashlib.sha256(data).hexdigest())

    def test_missing_sdk_files(self):
        for excluded in FILES:
            data = tarball(files=[name for name in FILES if name != excluded])
            with self.subTest(excluded=excluded), self.assertRaises(ValueError):
                release.verify_archive(data, VERSION, hashlib.sha256(data).hexdigest())

    def test_changed_entrypoints(self):
        for change in [{"main": "./wrong.cjs"}, {"module": "./wrong.js"},
                       {"types": "missing"}, {"exports": {}}]:
            data = tarball({**MANIFEST, **change})
            with self.subTest(change=change), self.assertRaises(ValueError):
                release.verify_archive(data, VERSION, hashlib.sha256(data).hexdigest())

    def test_missing_or_ambiguous_files(self):
        for files in [("package/package.json",), ("package/dist/index.js",),
                      ("package/package.json", "package/package.json", "package/dist/index.js")]:
            data = tarball(files=files)
            with self.subTest(files=files), self.assertRaises(ValueError):
                release.verify_archive(data, VERSION, hashlib.sha256(data).hexdigest())
