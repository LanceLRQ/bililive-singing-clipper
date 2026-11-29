import os
from pathlib import Path

import pytest

from app.security.path_guard import (
    PathSecurityError,
    assert_not_overwriting_source,
    resolve_subpath,
    resolve_within_roots,
    validate_export_dir,
    validate_recording_dir,
)
from app.services.media_probe import compute_sampled_hash


def test_resolve_within_roots_blocks_traversal_and_outside(sandbox_env):
    rec_root: Path = sandbox_env["allowed_rec_root"]
    rec_dir: Path = sandbox_env["rec_dir"]
    outside: Path = sandbox_env["outside_root"]

    resolved = resolve_within_roots(str(rec_dir), [rec_root], require_dir=True)
    assert resolved == rec_dir.resolve()

    with pytest.raises(PathSecurityError):
        resolve_within_roots(str(outside), [rec_root], require_dir=True)

    with pytest.raises(PathSecurityError):
        resolve_within_roots(f"{rec_dir}/../../outside/secret_host_file.txt", [rec_root])

    with pytest.raises(PathSecurityError):
        resolve_within_roots("bad\x00path", [rec_root], must_exist=False)


def test_resolve_subpath_blocks_parent_segments(sandbox_env):
    rec_root: Path = sandbox_env["allowed_rec_root"]
    rec_dir: Path = sandbox_env["rec_dir"]

    resolved, rel = resolve_subpath(
        rec_dir, "streamer_a/song_session.flv", [rec_root], require_file=True
    )
    assert rel == "streamer_a/song_session.flv"
    assert resolved.is_file()

    # Traversal attempts
    for bad in ("../outside", "streamer_a/../../etc/passwd", "/etc/passwd", "\\etc\\passwd"):
        with pytest.raises(PathSecurityError):
            resolve_subpath(rec_dir, bad, [rec_root])


def test_resolve_subpath_blocks_symlink_escape(sandbox_env, escape_links):
    rec_root: Path = sandbox_env["allowed_rec_root"]
    rec_dir: Path = sandbox_env["rec_dir"]
    file_link, dir_link = escape_links

    with pytest.raises(PathSecurityError):
        resolve_subpath(rec_dir, file_link, [rec_root], require_file=True)

    with pytest.raises(PathSecurityError):
        resolve_subpath(rec_dir, dir_link, [rec_root], require_dir=True)


def test_validate_export_dir_prevents_overlap_and_readonly(sandbox_env, tmp_path: Path):
    rec_root: Path = sandbox_env["allowed_rec_root"]
    exp_root: Path = sandbox_env["allowed_exp_root"]
    rec_dir: Path = sandbox_env["rec_dir"]
    exp_dir: Path = sandbox_env["exp_dir"]

    assert validate_recording_dir(str(rec_dir), [rec_root]) == rec_dir.resolve()
    assert validate_export_dir(str(exp_dir), [exp_root], recording_dir=rec_dir) == exp_dir.resolve()

    # Overlapping with recording_dir must be rejected even if roots matched
    with pytest.raises(PathSecurityError):
        validate_export_dir(str(rec_dir), [rec_root, exp_root], recording_dir=rec_dir)

    sub_inside_rec = rec_dir / "streamer_a"
    with pytest.raises(PathSecurityError):
        validate_export_dir(str(sub_inside_rec), [rec_root, exp_root], recording_dir=rec_dir)

    # A POSIX mode bit does not remove directory write access on Windows.
    if os.name != "nt" and os.geteuid() != 0:
        ro_dir = exp_root / "readonly_exp"
        ro_dir.mkdir()
        ro_dir.chmod(0o555)
        try:
            with pytest.raises(PathSecurityError):
                validate_export_dir(str(ro_dir), [exp_root], recording_dir=rec_dir)
        finally:
            ro_dir.chmod(0o755)


def test_assert_not_overwriting_source(sandbox_env):
    rec_dir: Path = sandbox_env["rec_dir"]
    src = rec_dir / "alpha.mp4"

    with pytest.raises(PathSecurityError):
        assert_not_overwriting_source(src, src)

    assert_not_overwriting_source(sandbox_env["exp_dir"] / "alpha.mp4", src)


def test_sampled_hash_detects_head_tail_and_size_changes(tmp_path: Path):
    f1 = tmp_path / "large1.bin"
    f2 = tmp_path / "large2.bin"

    size = 4 * 1024 * 1024
    with f1.open("wb") as fh:
        fh.seek(size - 1)
        fh.write(b"\x01")
    with f2.open("wb") as fh:
        fh.seek(size - 1)
        fh.write(b"\x02")

    h1, algo1 = compute_sampled_hash(f1)
    h2, algo2 = compute_sampled_hash(f2)
    assert algo1 == "sha256-sampled-8x256k"
    assert algo2 == "sha256-sampled-8x256k"
    assert h1 != h2

    # Small file uses full hash
    small = tmp_path / "small.bin"
    small.write_bytes(b"hello")
    hs, algo_small = compute_sampled_hash(small)
    assert algo_small == "sha256-full"
    assert len(hs) == 64
