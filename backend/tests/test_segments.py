from app.db.models import AnalysisRun, DetectionSegment, Project, ProjectStatus
from app.services.analysis_service import restore_edits_from_run


def test_edit_segments_crud_merge_split_confirm_and_layer_a_isolation(
    admin_client, test_db_factory
):
    created = admin_client.post(
        "/api/projects/batch",
        json={"relative_paths": ["alpha.mp4"]},
    )
    proj_id = created.json()["projects"][0]["id"]

    # Seed immutable Layer A detection segments
    with test_db_factory() as db:
        proj = db.get(Project, proj_id)
        assert proj is not None
        run = AnalysisRun(
            project_id=proj_id,
            version=1,
            model_profile="smad_only",
            model_names=["mock-smad"],
            device_used="cpu",
            status="completed",
            progress=1.0,
        )
        db.add(run)
        db.flush()

        det1 = DetectionSegment(
            analysis_run_id=run.id,
            project_id=proj_id,
            segment_index=0,
            start_ms=10_000,
            end_ms=140_000,
            label="singing",
            confidence=0.92,
            model_name="mock-smad",
            needs_review=False,
        )
        det_speech = DetectionSegment(
            analysis_run_id=run.id,
            project_id=proj_id,
            segment_index=1,
            start_ms=140_000,
            end_ms=170_000,
            label="speech",
            confidence=0.90,
            model_name="mock-smad",
            needs_review=False,
        )
        det2 = DetectionSegment(
            analysis_run_id=run.id,
            project_id=proj_id,
            segment_index=2,
            start_ms=170_000,
            end_ms=300_000,
            label="singing",
            confidence=0.89,
            model_name="mock-smad",
            needs_review=False,
        )
        db.add_all([det1, det_speech, det2])
        proj.active_analysis_run_id = run.id
        proj.status = ProjectStatus.ANALYZED.value
        db.commit()
        run_id = run.id
        restore_edits_from_run(db, proj_id, run_id, user_id=1)

    # Read initial segments
    initial = admin_client.get(f"/api/projects/{proj_id}/segments")
    assert initial.status_code == 200
    data = initial.json()
    assert len(data["detection_segments"]) == 3
    assert len(data["edit_segments"]) == 2

    # Save modified Layer B boundaries + add manual segment
    e1, e2 = data["edit_segments"]
    saved = admin_client.put(
        f"/api/projects/{proj_id}/segments",
        json={
            "segments": [
                {
                    "id": e1["id"],
                    "source_detection_id": e1["source_detection_id"],
                    "title": "手动微调第一首",
                    "start_ms": 12_000,
                    "end_ms": 68_000,
                    "label": "singing",
                    "is_manually_modified": True,
                    "is_confirmed": True,
                    "is_false_positive": False,
                },
                {
                    "id": e2["id"],
                    "source_detection_id": e2["source_detection_id"],
                    "title": e2["title"],
                    "start_ms": e2["start_ms"],
                    "end_ms": e2["end_ms"],
                    "label": e2["label"],
                    "is_manually_modified": False,
                    "is_confirmed": False,
                    "is_false_positive": False,
                },
                {
                    "title": "手动补录清唱",
                    "start_ms": 400_000,
                    "end_ms": 440_000,
                    "label": "singing_acapella",
                },
            ]
        },
    )
    assert saved.status_code == 200
    edits = saved.json()["edit_segments"]
    assert len(edits) == 3
    assert edits[0]["title"] == "手动微调第一首"
    assert edits[0]["start_ms"] == 12_000
    assert edits[2]["is_manually_modified"] is True

    # Layer A detection_segments must remain completely untouched
    assert saved.json()["detection_segments"][0]["start_ms"] == 10_000
    assert saved.json()["detection_segments"][0]["end_ms"] == 140_000

    # Split the 3rd segment at 420_000
    split_res = admin_client.post(
        f"/api/projects/{proj_id}/segments/{edits[2]['id']}/split",
        json={"split_at_ms": 420_000},
    )
    assert split_res.status_code == 200
    after_split = split_res.json()["edit_segments"]
    assert len(after_split) == 4
    assert after_split[2]["end_ms"] == 420_000
    assert after_split[3]["start_ms"] == 420_000

    # Merge the split pair back together
    merge_res = admin_client.post(
        f"/api/projects/{proj_id}/segments/merge",
        json={
            "segment_ids": [after_split[2]["id"], after_split[3]["id"]],
            "title": "合并后的清唱",
        },
    )
    assert merge_res.status_code == 200
    after_merge = merge_res.json()["edit_segments"]
    assert len(after_merge) == 3
    assert after_merge[2]["title"] == "合并后的清唱"
    assert after_merge[2]["start_ms"] == 400_000
    assert after_merge[2]["end_ms"] == 440_000

    # Confirm review updates project status to confirmed without creating any exports
    conf = admin_client.post(f"/api/projects/{proj_id}/confirm-review")
    assert conf.status_code == 200
    assert conf.json()["project_status"] == "confirmed"

    detail = admin_client.get(f"/api/projects/{proj_id}").json()
    assert detail["export_jobs"] == []
