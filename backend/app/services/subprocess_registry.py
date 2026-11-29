import os
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from typing import Any

from app.config import get_settings

_processes: set[subprocess.Popen] = set()
_lock = threading.Lock()


def subprocess_hidden_kwargs() -> dict[str, Any]:
    if os.name == "nt":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}
    return {}


def register_subprocess(proc: subprocess.Popen) -> None:
    with _lock:
        _processes.add(proc)


def unregister_subprocess(proc: subprocess.Popen) -> None:
    with _lock:
        _processes.discard(proc)


def graceful_kill_process(proc: subprocess.Popen, timeout: float = 3.0) -> None:
    if proc.poll() is not None:
        return
    # terminate() sends SIGTERM on POSIX and uses TerminateProcess on Windows.
    proc.terminate()
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def terminate_all_subprocesses(timeout: float = 3.0) -> int:
    with _lock:
        registered = set(_processes)
    running = [proc for proc in registered if proc.poll() is None]
    if timeout <= 0:
        for proc in running:
            proc.kill()
        for proc in running:
            proc.wait(timeout=5)
    elif running:
        with ThreadPoolExecutor(max_workers=len(running)) as pool:
            futures = [pool.submit(graceful_kill_process, proc, timeout) for proc in running]
            for future in futures:
                future.result()
    with _lock:
        _processes.difference_update(registered)
    return len(running)


@contextmanager
def tracked_subprocess(args: list[str], **kwargs):
    from app.services.local_runner import is_shutting_down

    with subprocess.Popen(
        args, stdin=subprocess.DEVNULL, **kwargs, **subprocess_hidden_kwargs()
    ) as proc:
        register_subprocess(proc)
        try:
            if is_shutting_down():
                raise RuntimeError("应用正在关闭")
            yield proc
        finally:
            graceful_kill_process(proc)
            unregister_subprocess(proc)


def run_media_probe(args: list[str], *, timeout: float) -> subprocess.CompletedProcess:
    """Collect the bounded probe output; sidecars must also reap probes on parent exit."""
    # FFprobe emits UTF-8 JSON even on Windows systems that use another code page.
    if not get_settings().desktop_mode:
        return subprocess.run(
            args,
            capture_output=True,
            encoding="utf-8",
            check=False,
            timeout=timeout,
            **subprocess_hidden_kwargs(),
        )
    with tracked_subprocess(
        args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8"
    ) as proc:
        stdout, stderr = proc.communicate(timeout=timeout)
        return subprocess.CompletedProcess(args, proc.returncode, stdout, stderr)
