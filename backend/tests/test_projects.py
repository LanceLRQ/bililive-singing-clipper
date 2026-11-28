from pathlib import Path


def test_batch_create_is_idempotent_and_never_auto_exports(admin_client, sandbox_env):
    first = admin_client.post(
        "/api/projects/batch",
        json={"relative_paths": ["alpha.mp4", "streamer_a/song_session.flv"]},
    )
    assert first.status_code == 200
    d1 = first.json()
    assert d1["created_count"] == 2
    assert d1["existing_count"] == 0
    assert all(p["status"] == "unanalyzed" for p in d1["projects"])
    assert all(p["export_job_count"] == 0 for p in d1["projects"])

    # Re-selecting the same video must not create duplicate projects
    second = admin_client.post(
        "/api/projects/batch",
        json={"relative_paths": ["alpha.mp4"]},
    )
    assert second.status_code == 200
    d2 = second.json()
    assert d2["created_count"] == 0
    assert d2["existing_count"] == 1
    assert d2["projects"][0]["id"] == d1["projects"][0]["id"]

    # Directory B remains untouched
    exp_files = list((sandbox_env["exp_dir"] / "20261128_120000").iterdir())
    assert [f.name for f in exp_files] == ["01_test.mp4"]


def test_create_projects_from_folder_and_search(admin_client):
    res = admin_client.post(
        "/api/projects/from-folder",
        json={"folder_path": "streamer_b", "recursive": True},
    )
    assert res.status_code == 200
    assert res.json()["created_count"] == 1
    proj_id = res.json()["projects"][0]["id"]

    listing = admin_client.get("/api/projects?q=deep")
    assert listing.status_code == 200
    assert listing.json()["total"] == 1
    assert listing.json()["items"][0]["id"] == proj_id

    detail = admin_client.get(f"/api/projects/{proj_id}")
    assert detail.status_code == 200
    assert detail.json()["source_file"]["relative_path"] == "streamer_b/nested/deep.mp4"
    assert detail.json()["export_jobs"] == []

    summary = admin_client.get("/api/dashboard/summary")
    assert summary.status_code == 200
    assert summary.json()["total_projects"] == 1
    assert summary.json()["status_counts"]["unanalyzed"] == 1


def test_delete_project_preserves_original_recording(admin_client, sandbox_env):
    created = admin_client.post(
        "/api/projects/batch",
        json={"relative_paths": ["bravo.flv"]},
    )
    assert created.status_code == 200
    proj_id = created.json()["projects"][0]["id"]

    deleted = admin_client.delete(f"/api/projects/{proj_id}")
    assert deleted.status_code == 200
    assert deleted.json()["source_file_preserved"] is True

    # Database record is gone, original recording stays intact
    assert admin_client.get(f"/api/projects/{proj_id}").status_code == 404
    original_file: Path = sandbox_env["rec_dir"] / "bravo.flv"
    assert original_file.exists()
    assert original_file.read_bytes() == b"mock-media-content-bravo.flv"


def test_file_browser_shows_project_badge_after_creation(admin_client):
    created = admin_client.post(
        "/api/projects/batch",
        json={"relative_paths": ["alpha.mp4"]},
    )
    proj_id = created.json()["projects"][0]["id"]

    listing = admin_client.get("/api/files/recordings?search=alpha")
    assert listing.status_code == 200
    items = listing.json()["items"]
    assert len(items) == 1
    assert items[0]["project_id"] == proj_id
    assert items[0]["project_status"] == "unanalyzed"
