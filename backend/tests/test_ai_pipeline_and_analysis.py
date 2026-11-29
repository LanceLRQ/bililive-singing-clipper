import sys
from pathlib import Path

from app.ai.pipeline import resolve_device
from app.ai.postprocess import (
    build_dense_singing_clusters,
    fuse_predictions,
    merge_window_predictions,
)
from app.ai.types import DetectionSegmentDraft, WindowPrediction
from app.db.models import ExportJob, ProjectStatus
from app.services.analysis_service import (
    compare_analysis_runs,
    execute_analysis_run,
    restore_edits_from_run,
    start_project_analysis,
)


def _smad_scores(
    singing_music: float = 0.0,
    speech_music: float = 0.0,
    speech_noise: float = 0.0,
    none: float = 0.0,
) -> dict[str, float]:
    return {
        "singing_music": singing_music,
        "speech_music": speech_music,
        "speech_noise": speech_noise,
        "none": none,
    }


class ScriptedSmadAdapter:
    name = "mock-smad"
    window_ms = 4000
    step_ms = 2000

    def __init__(self, script: list[dict] | None = None) -> None:
        self.calls = 0
        self.script = script or []

    def predict_pcm(
        self,
        _samples,
        offset_ms: int,
        *,
        sample_rate: int = 16000,
        device: str = "cpu",
    ):
        self.calls += 1
        out: list[WindowPrediction] = []
        for idx, item in enumerate(self.script):
            start = offset_ms + idx * 4000
            end = start + 4000
            out.append(
                WindowPrediction(
                    start_ms=start,
                    end_ms=end,
                    model_name=self.name,
                    scores=item["scores"],
                    energy_rms=item.get("rms", 0.05),
                )
            )
        return out


class ScriptedAstAdapter:
    name = "mock-ast"
    window_ms = 6000
    step_ms = 2000

    def __init__(self, scores_by_start: dict[int, dict[str, float]] | None = None) -> None:
        self.calls = 0
        self.scores_by_start = scores_by_start or {}

    def predict_pcm(
        self,
        _samples,
        offset_ms: int,
        *,
        sample_rate: int = 16000,
        device: str = "cpu",
        target_ranges_ms=None,
    ):
        self.calls += 1
        ranges = target_ranges_ms or [(offset_ms, offset_ms + 4000)]
        out: list[WindowPrediction] = []
        for s_ms, e_ms in ranges:
            scores = self.scores_by_start.get(
                s_ms, {"singing": 0.1, "acapella_humming": 0.05, "speech": 0.7, "music": 0.05}
            )
            out.append(
                WindowPrediction(
                    start_ms=s_ms,
                    end_ms=e_ms,
                    model_name=self.name,
                    scores=scores,
                    energy_rms=0.05,
                )
            )
        return out


def test_fuse_and_merge_covers_bgm_speech_acapella_pauses_and_alternation():
    # 0-8s: Speech over BGM -> speech
    # 8-20s: Full singing -> singing
    # 20-24s: Mid-song instrumental/pause (<= 8s) -> bridged into 8-32s singing
    # 32-44s: Acapella (SMAD says speech_noise, AST confirms Singing + A capella)
    smad = [
        WindowPrediction(0, 4000, "smad", _smad_scores(0.10, 0.85, 0.03, 0.02), 0.05),
        WindowPrediction(4000, 8000, "smad", _smad_scores(0.12, 0.80, 0.05, 0.03), 0.05),
        WindowPrediction(8000, 12000, "smad", _smad_scores(0.90, 0.05, 0.03, 0.02), 0.08),
        WindowPrediction(12000, 20000, "smad", _smad_scores(0.88, 0.06, 0.04, 0.02), 0.08),
        WindowPrediction(20000, 24000, "smad", _smad_scores(0.10, 0.05, 0.03, 0.82), 0.02),
        WindowPrediction(24000, 32000, "smad", _smad_scores(0.89, 0.05, 0.04, 0.02), 0.08),
        WindowPrediction(32000, 44000, "smad", _smad_scores(0.15, 0.08, 0.72, 0.05), 0.06),
    ]

    # Strict rule: smad_only NEVER fabricates singing_acapella
    fused_smad_only = fuse_predictions(smad, profile="smad_only")
    drafts_smad_only = merge_window_predictions(fused_smad_only)
    assert all(d.label != "singing_acapella" for d in drafts_smad_only)
    assert drafts_smad_only[0].label == "speech"
    assert drafts_smad_only[1].label == "singing"
    assert drafts_smad_only[1].start_ms == 8000
    assert drafts_smad_only[1].end_ms == 32000

    # Auxiliary AST confirms acapella
    ast = [
        WindowPrediction(
            32000,
            44000,
            "ast",
            {"singing": 0.72, "acapella_humming": 0.65, "speech": 0.12, "music": 0.08},
            0.06,
        )
    ]
    fused_combo = fuse_predictions(smad, ast, profile="smad_plus_ast_selective")
    drafts_combo = merge_window_predictions(fused_combo)
    assert [d.label for d in drafts_combo] == ["speech", "singing", "singing_acapella"]


def test_build_dense_singing_clusters_merges_interludes_splits_speech_and_filters_short_blips():
    def _seg(start_ms: int, end_ms: int, label: str = "singing") -> DetectionSegmentDraft:
        return DetectionSegmentDraft(
            start_ms=start_ms,
            end_ms=end_ms,
            label=label,
            confidence=0.88,
            model_name="mock-smad",
            needs_review=False,
        )

    detections = [
        # 1. Isolated short singing blips (< 120s default) separated by chat -> ignored
        _seg(10_000, 14_000, "singing"),
        _seg(14_000, 40_000, "speech"),
        _seg(40_000, 115_000, "singing"),
        _seg(115_000, 140_000, "speech"),
        # 2. Dense singing block (~140s) with short interlude & brief speech -> 1 cluster
        _seg(140_000, 185_000, "singing"),
        _seg(185_000, 191_000, "speech"),
        _seg(191_000, 215_000, "instrumental"),
        _seg(215_000, 280_000, "singing"),
        # Sustained 30s chat between songs -> forces split
        _seg(280_000, 310_000, "speech"),
        # 3. Overlong cluster (> 300s): 200s + 14s speech/gap + 190s -> split into 2 segments
        _seg(320_000, 440_000, "singing"),
        _seg(440_000, 445_000, "speech"),
        _seg(445_000, 520_000, "singing"),
        _seg(520_000, 528_000, "speech"),
        _seg(528_000, 534_000, "instrumental"),
        _seg(534_000, 724_000, "singing"),
        # Sustained 30s chat
        _seg(724_000, 754_000, "speech"),
        # 4. Single continuous 420s acapella span -> balanced split into two 210s clips
        _seg(760_000, 1_180_000, "singing_acapella"),
    ]

    clusters = build_dense_singing_clusters(detections)
    assert len(clusters) == 5

    # Default bounds [90s, 360s] strictly enforced on every generated clip
    for c in clusters:
        assert 90_000 <= (c.end_ms - c.start_ms) <= 360_000

    assert clusters[0].start_ms == 140_000
    assert clusters[0].end_ms == 280_000
    assert clusters[0].label == "singing"

    # Overlong block (>360s) splits at natural speech+instrumental break and absorbs adjacent intro
    assert clusters[1].start_ms == 320_000
    assert clusters[1].end_ms == 520_000
    assert clusters[2].start_ms == 528_000
    assert clusters[2].end_ms == 724_000

    # Single 420s acapella block split into two equal 210s parts
    assert clusters[3].start_ms == 760_000
    assert clusters[3].end_ms == 970_000
    assert clusters[3].label == "singing_acapella"
    assert clusters[4].start_ms == 970_000
    assert clusters[4].end_ms == 1_180_000
    assert clusters[4].label == "singing_acapella"

    # Custom narrower bounds (60s..180s) allow shorter cluster [40s..115s]
    custom = build_dense_singing_clusters(
        detections[:9],
        min_cluster_span_ms=60_000,
        max_cluster_span_ms=180_000,
    )
    assert len(custom) == 2
    assert custom[0].start_ms == 40_000
    assert custom[0].end_ms == 115_000


def test_resolve_device_falls_back_to_cpu_gracefully(monkeypatch):
    monkeypatch.setitem(sys.modules, "torch", None)
    assert resolve_device("cpu") == "cpu"
    assert resolve_device("auto") in ("cuda", "cpu")


def test_analysis_cache_reuse_invalidation_and_reanalyze_preserves_edits(
    admin_client, test_db_factory, sandbox_env
):
    rec_dir: Path = sandbox_env["rec_dir"]
    target_file = rec_dir / "bravo.flv"

    created = admin_client.post(
        "/api/projects/batch",
        json={"relative_paths": ["bravo.flv"]},
    )
    assert created.status_code == 200
    proj_id = created.json()["projects"][0]["id"]

    singing_win = {"scores": _smad_scores(0.90, 0.05, 0.03, 0.02)}
    speech_win = {"scores": _smad_scores(0.05, 0.85, 0.05, 0.05)}
    # v1: 1 dense singing region (32 * 4s = 128s >= 120s)
    script_v1 = [singing_win] * 32
    # v2: 2 dense singing regions separated by 24s continuous speech
    script_v2 = [singing_win] * 32 + [speech_win] * 6 + [singing_win] * 32

    smad_v1 = ScriptedSmadAdapter(script_v1)
    ast_v1 = ScriptedAstAdapter()

    def _fake_pcm(_path, _start, _dur, *, sample_rate=16000):
        return b"\x00\x00\x80\x3b" * (sample_rate * 12)

    settings = sandbox_env["settings"]
    with test_db_factory() as db:
        from app.db.models import EditSegment, Project, SourceFile

        sf = db.query(SourceFile).filter(SourceFile.relative_path == "bravo.flv").one()
        sf.duration_ms = 280_000
        db.commit()

        run1, reused1, _ = start_project_analysis(
            db,
            settings,
            proj_id,
            run_inline=True,
            smad_adapter=smad_v1,
            ast_adapter=ast_v1,
            pcm_extractor=_fake_pcm,
        )
        assert reused1 is False
        assert run1.version == 1
        assert run1.status == "completed"
        assert smad_v1.calls == 1
        assert db.query(ExportJob).count() == 0

        # Re-opening / calling analyze without force_reanalyze reuses cache
        run_cached, reused2, _ = start_project_analysis(
            db,
            settings,
            proj_id,
            force_reanalyze=False,
            run_inline=True,
            smad_adapter=smad_v1,
            ast_adapter=ast_v1,
            pcm_extractor=_fake_pcm,
        )
        assert reused2 is True
        assert run_cached.id == run1.id
        assert smad_v1.calls == 1

        # Simulate user editing Layer B
        edits = db.query(EditSegment).filter(EditSegment.project_id == proj_id).all()
        assert len(edits) == 1
        edits[0].title = "人工精修歌曲"
        edits[0].is_manually_modified = True
        db.commit()

        # Modify source file size -> cache invalidation detected
        target_file.write_bytes(b"updated-video-bytes-larger-payload")
        _, reused3, _ = start_project_analysis(
            db,
            settings,
            proj_id,
            force_reanalyze=False,
            run_inline=True,
            smad_adapter=smad_v1,
            ast_adapter=ast_v1,
            pcm_extractor=_fake_pcm,
        )
        assert reused3 is False
        proj = db.get(Project, proj_id)
        assert proj is not None
        assert len(proj.analysis_runs) == 2

        # Force reanalyze v3 with script_v2; verify v1 & manual edits stay intact
        smad_v2 = ScriptedSmadAdapter(script_v2)
        run3, reused4, _ = start_project_analysis(
            db,
            settings,
            proj_id,
            force_reanalyze=True,
            run_inline=True,
            smad_adapter=smad_v2,
            ast_adapter=ast_v1,
            pcm_extractor=_fake_pcm,
        )
        assert reused4 is False
        assert run3.version == 3
        db.expire_all()
        edits_after = db.query(EditSegment).filter(EditSegment.project_id == proj_id).all()
        assert len(edits_after) == 1
        assert edits_after[0].title == "人工精修歌曲"

        cmp = compare_analysis_runs(db, proj_id, run1.id, run3.id)
        assert cmp.base.version == 1
        assert cmp.target.version == 3
        assert cmp.delta_singing_count == 1

        # Explicit restore from v3 updates Layer B while Layer A remains intact
        restored = restore_edits_from_run(db, proj_id, run3.id, user_id=1)
        assert restored == 2
        assert db.query(ExportJob).count() == 0


def test_checkpoint_resume_and_in_flight_dedup(admin_client, test_db_factory, sandbox_env):
    created = admin_client.post(
        "/api/projects/batch",
        json={"relative_paths": ["alpha.mp4"]},
    )
    proj_id = created.json()["projects"][0]["id"]
    settings = sandbox_env["settings"]

    with test_db_factory() as db:
        from app.db.models import AnalysisRun, Project, SourceFile

        sf = db.query(SourceFile).filter(SourceFile.relative_path == "alpha.mp4").one()
        sf.duration_ms = 600_000
        proj = db.get(Project, proj_id)
        assert proj is not None

        interrupted_run = AnalysisRun(
            project_id=proj_id,
            version=1,
            model_profile="smad_only",
            model_names=["mock-smad"],
            device_used="cpu",
            status="running",
            progress=0.5,
            current_chunk=1,
            total_chunks=2,
            checkpoint_json={
                "completed_chunks": 1,
                "total_chunks": 2,
                "smad_windows": [
                    {
                        "start_ms": 0,
                        "end_ms": 12000,
                        "model_name": "mock-smad",
                        "scores": _smad_scores(0.90, 0.05, 0.03, 0.02),
                        "energy_rms": 0.05,
                        "extra": {},
                    }
                ],
                "ast_windows": [],
            },
        )
        proj.status = ProjectStatus.ANALYZING.value
        db.add(interrupted_run)
        db.commit()
        db.refresh(interrupted_run)

        dedup_run, reused, _ = start_project_analysis(db, settings, proj_id, run_inline=False)
        assert reused is False
        assert dedup_run.id == interrupted_run.id

        extracted_starts: list[float] = []

        def _track_pcm(_path, start_sec, _dur, *, sample_rate=16000):
            extracted_starts.append(start_sec)
            return b"\x00\x00\x80\x3b" * (sample_rate * 12)

        singing_win = {"scores": _smad_scores(0.88, 0.05, 0.05, 0.02)}
        smad = ScriptedSmadAdapter([singing_win, singing_win])
        resumed = execute_analysis_run(
            db,
            settings,
            interrupted_run.id,
            smad_adapter=smad,
            pcm_extractor=_track_pcm,
        )
        assert resumed.status == "completed"
        assert resumed.current_chunk == 2
        assert extracted_starts == [300.0]
        assert smad.calls == 1


def test_ast_review_gating_coalescing_and_soft_vocal_rescue():
    from app.ai.pipeline import _coalesce_ast_review_ranges, _needs_ast_review

    # SMAD speech_music and low-music none trigger review; high-confidence singing & silence skip.
    w0 = WindowPrediction(0, 4000, "smad", _smad_scores(0.85, 0.08, 0.04, 0.03), 0.12)
    w1 = WindowPrediction(2000, 6000, "smad", _smad_scores(0.18, 0.72, 0.05, 0.05), 0.15)
    w2 = WindowPrediction(4000, 8000, "smad", _smad_scores(0.22, 0.68, 0.04, 0.06), 0.14)
    w3 = WindowPrediction(6000, 10000, "smad", _smad_scores(0.16, 0.70, 0.05, 0.09), 0.14)
    w_quiet = WindowPrediction(12000, 16000, "smad", _smad_scores(0.0, 0.0, 0.0, 1.0), 0.001)
    assert _needs_ast_review(w0) is False
    assert _needs_ast_review(w1) is True
    assert _needs_ast_review(w2) is True
    assert _needs_ast_review(w3) is True
    assert _needs_ast_review(w_quiet) is False

    coalesced = _coalesce_ast_review_ranges([w0, w1, w2, w3, w_quiet], min_step_ms=4000)
    assert coalesced == [(2000, 8000), (6000, 10000)]

    # AST music + low speech rescues soft vocals mislabeled speech_music by SMAD,
    # while AST high speech rejects BGM chat falsely leaning toward singing_music.
    smad_wins = [
        WindowPrediction(0, 12000, "smad", _smad_scores(0.18, 0.74, 0.04, 0.04), 0.15),
        WindowPrediction(12000, 24000, "smad", _smad_scores(0.62, 0.30, 0.04, 0.04), 0.10),
    ]
    ast_wins = [
        WindowPrediction(
            0,
            12000,
            "ast",
            {"singing": 0.08, "acapella_humming": 0.0, "speech": 0.04, "music": 0.76},
            0.15,
        ),
        WindowPrediction(
            12000,
            24000,
            "ast",
            {"singing": 0.04, "acapella_humming": 0.0, "speech": 0.72, "music": 0.58},
            0.10,
        ),
    ]
    drafts = merge_window_predictions(fuse_predictions(smad_wins, ast_wins))
    assert [d.label for d in drafts] == ["singing", "speech"]


def test_cluster_instrumental_intro_outro_expansion_respects_speech():
    def _seg(start_ms: int, end_ms: int, label: str) -> DetectionSegmentDraft:
        return DetectionSegmentDraft(
            start_ms=start_ms,
            end_ms=end_ms,
            label=label,
            confidence=0.85,
            model_name="mock",
            needs_review=False,
        )

    detections = [
        _seg(0, 12_000, "speech"),
        _seg(12_000, 20_000, "instrumental"),  # contiguous intro before singing
        _seg(20_000, 110_000, "singing"),      # 90s singing core
        _seg(110_000, 126_000, "instrumental"),  # 16s outro (clamped to max 10s)
        _seg(126_000, 150_000, "speech"),
    ]
    clusters = build_dense_singing_clusters(detections)
    assert len(clusters) == 1
    assert clusters[0].start_ms == 12_000
    assert clusters[0].end_ms == 120_000

    # Intro expansion never crosses a speech block even when instrumental precedes it.
    detections_blocked = [
        _seg(0, 8_000, "instrumental"),
        _seg(8_000, 16_000, "speech"),
        _seg(16_000, 116_000, "singing"),
    ]
    blocked_clusters = build_dense_singing_clusters(detections_blocked)
    assert len(blocked_clusters) == 1
    assert blocked_clusters[0].start_ms == 16_000
