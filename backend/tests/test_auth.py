def test_public_health_and_auth_guards(client):
    assert client.get("/api/health").status_code == 200

    for method, url in (
        ("GET", "/api/auth/me"),
        ("GET", "/api/settings"),
        ("GET", "/api/files/recordings"),
        ("GET", "/api/projects"),
        ("GET", "/api/dashboard/summary"),
    ):
        resp = client.request(method, url)
        assert resp.status_code == 401, f"{method} {url} should require login"


def test_login_logout_flow_and_invalid_password(client):
    bad = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "wrong-password"},
    )
    assert bad.status_code == 401

    ok = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "admin-password"},
    )
    assert ok.status_code == 200
    assert ok.json()["user"]["role"] == "admin"
    assert "bsc_session" in ok.cookies

    me = client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "admin"

    client.post("/api/auth/logout")
    assert client.get("/api/auth/me").status_code == 401


def test_operator_cannot_view_or_modify_directory_settings(user_client, sandbox_env):
    resp = user_client.get("/api/settings")
    assert resp.status_code == 200
    data = resp.json()
    assert data["can_manage_paths"] is False
    assert data["recording_dir"] is None
    assert data["export_dir"] is None
    assert data["allowed_recording_roots"] == []

    put_resp = user_client.put(
        "/api/settings",
        json={"recording_dir": str(sandbox_env["rec_dir"])},
    )
    assert put_resp.status_code == 403

    val_resp = user_client.post(
        "/api/settings/validate-dir",
        json={"kind": "recording", "path": str(sandbox_env["rec_dir"])},
    )
    assert val_resp.status_code == 403

    browse_resp = user_client.get("/api/settings/browse-roots?kind=recording")
    assert browse_resp.status_code == 403


def test_admin_can_validate_browse_and_update_settings(admin_client, sandbox_env):
    new_rec = sandbox_env["allowed_rec_root"] / "recordings_alt"
    new_rec.mkdir()

    # Browse allowed roots
    browse = admin_client.get("/api/settings/browse-roots?kind=recording")
    assert browse.status_code == 200
    names = [d["name"] for d in browse.json()["directories"]]
    assert "recordings" in names and "recordings_alt" in names

    # Validate outside root fails
    bad_val = admin_client.post(
        "/api/settings/validate-dir",
        json={"kind": "recording", "path": str(sandbox_env["outside_root"])},
    )
    assert bad_val.status_code == 200
    assert bad_val.json()["valid"] is False

    # Update to valid dir succeeds and auto-clip bounds validate properly
    bad_bounds = admin_client.put(
        "/api/settings",
        json={
            "auto_clip_min_duration_sec": 320,
            "auto_clip_max_duration_sec": 180,
        },
    )
    assert bad_bounds.status_code == 400

    upd = admin_client.put(
        "/api/settings",
        json={
            "recording_dir": str(new_rec),
            "export_conflict_policy": "skip",
            "auto_clip_min_duration_sec": 150,
            "auto_clip_max_duration_sec": 360,
        },
    )
    assert upd.status_code == 200
    assert upd.json()["recording_dir"] == str(new_rec.resolve())
    assert upd.json()["export_conflict_policy"] == "skip"
    assert upd.json()["auto_clip_min_duration_sec"] == 150
    assert upd.json()["auto_clip_max_duration_sec"] == 360
