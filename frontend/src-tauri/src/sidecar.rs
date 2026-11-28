use rand::{rngs::OsRng, RngCore};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    env, fs,
    io::{self, BufRead, BufReader, Read},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const POLL: Duration = Duration::from_millis(200);
const HTTP_TIMEOUT: Duration = Duration::from_millis(800);
const EXIT_GRACE: Duration = Duration::from_millis(1500);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Serialize)]
pub struct BackendConfigInfo {
    pub base_url: String,
    pub token: String,
    pub data_dir: PathBuf,
    pub status: &'static str,
    pub error: Option<String>,
    pub pid: Option<u32>,
    pub launch_mode: Option<String>,
    pub ffmpeg_path: Option<PathBuf>,
    pub ffprobe_path: Option<PathBuf>,
    pub bundled_models_dir: Option<PathBuf>,
}

#[derive(Default)]
struct Logs {
    lines: VecDeque<String>,
    stderr_tail: VecDeque<String>,
}

fn capture(
    pipe: impl Read + Send + 'static,
    stream: &'static str,
    token: String,
    logs: Arc<Mutex<Logs>>,
) -> JoinHandle<()> {
    thread::spawn(move || {
        for bytes in BufReader::new(pipe).split(b'\n').map_while(Result::ok) {
            let line = String::from_utf8_lossy(&bytes)
                .trim_end_matches('\r')
                .replace(&token, "[已隐藏]");
            let mut logs = logs.lock().unwrap();
            if stream == "stderr" {
                if logs.stderr_tail.len() == 10 {
                    logs.stderr_tail.pop_front();
                }
                logs.stderr_tail.push_back(line.clone());
            }
            if logs.lines.len() == 500 {
                logs.lines.pop_front();
            }
            logs.lines.push_back(format!("[{stream}] {line}"));
        }
    })
}

fn available_port() -> io::Result<u16> {
    Ok(TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port())
}

fn local_client() -> reqwest::Result<Client> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(HTTP_TIMEOUT)
        .build()
}

fn executable(path: PathBuf) -> Option<PathBuf> {
    let metadata = fs::metadata(&path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return None;
        }
    }
    // 保留 venv 内 Python 的符号链接；解析链接会丢失虚拟环境。
    env::current_dir().ok().map(|cwd| cwd.join(path))
}

fn path_dirs() -> Vec<PathBuf> {
    env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect())
        .unwrap_or_default()
}

fn env_binary(key: &str) -> Option<PathBuf> {
    let value = PathBuf::from(env::var_os(key)?);
    if value.components().count() == 1 {
        let mut name = value.clone();
        if cfg!(windows) && name.extension().is_none() {
            name.set_extension("exe");
        }
        return path_dirs()
            .into_iter()
            .find_map(|dir| executable(dir.join(&name)));
    }
    executable(value)
}

fn bundled_models_dir(resources: &Path) -> Option<PathBuf> {
    let candidates = [
        resources.join("models"),
        resources.join("resources/models"),
        #[cfg(debug_assertions)]
        Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/models"),
    ];
    let mut first_existing = None;
    for dir in candidates.into_iter().filter(|dir| dir.is_dir()) {
        if let Ok(mut entries) = dir.read_dir() {
            if entries.any(|entry| entry.is_ok_and(|entry| entry.path().is_dir())) {
                return Some(dir);
            }
        }
        first_existing.get_or_insert(dir);
    }
    first_existing
}

fn media_tool(key: &str, name: &str, resources: &Path, data: &Path) -> Option<PathBuf> {
    if let Some(path) = env_binary(key) {
        return Some(path);
    }
    let name = format!("{name}{}", env::consts::EXE_SUFFIX);
    let mut dirs = vec![
        resources.join("bin"),
        resources.join("resources/bin"),
        #[cfg(debug_assertions)]
        Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/bin"),
        data.join("bin"),
    ];
    dirs.extend(path_dirs());
    #[cfg(target_os = "macos")]
    dirs.extend(["/opt/homebrew/bin".into(), "/usr/local/bin".into()]);
    #[cfg(windows)]
    for (key, suffix) in [
        ("LOCALAPPDATA", "Microsoft/WinGet/Links"),
        ("SCOOP", "shims"),
        ("USERPROFILE", "scoop/shims"),
        ("ChocolateyInstall", "bin"),
        ("ProgramData", "chocolatey/bin"),
        ("ProgramFiles", "ffmpeg/bin"),
        ("ProgramFiles(x86)", "ffmpeg/bin"),
    ] {
        if let Some(root) = env::var_os(key) {
            dirs.push(PathBuf::from(root).join(suffix));
        }
    }
    dirs.into_iter().find_map(|dir| executable(dir.join(&name)))
}

fn launch_command(resources: &Path) -> io::Result<(Command, &'static str)> {
    if let Some(binary) = env_binary("BSC_SIDECAR_BIN") {
        return Ok((Command::new(binary), "custom"));
    }

    let name = format!("bsc-sidecar{}", env::consts::EXE_SUFFIX);
    #[cfg(debug_assertions)]
    let backend = [
        env::current_dir().ok(),
        Some(PathBuf::from(env!("CARGO_MANIFEST_DIR"))),
    ]
    .into_iter()
    .flatten()
    .find_map(|start| {
        start
            .ancestors()
            .map(|dir| dir.join("backend"))
            .find(|dir| dir.join("app/desktop_entry.py").is_file())
    });
    #[cfg(debug_assertions)]
    let dev_python = |python: PathBuf, dir: &Path| {
        let mut cmd = Command::new(python);
        cmd.current_dir(dir).args(["-m", "app.desktop_entry"]);
        (cmd, "python")
    };
    #[cfg(debug_assertions)]
    if let Some(dir) = backend
        .as_ref()
        .filter(|_| env::var("BSC_PREFER_PACKAGED_SIDECAR").as_deref() != Ok("1"))
    {
        let venv = if cfg!(windows) {
            ".venv/Scripts/python.exe"
        } else {
            ".venv/bin/python"
        };
        if let Some(python) = env_binary("BSC_PYTHON_BIN").or_else(|| executable(dir.join(venv))) {
            return Ok(dev_python(python, dir));
        }
    }
    for bundle in [
        resources.join("resources/sidecar"),
        resources.join("sidecar"),
        #[cfg(debug_assertions)]
        Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/sidecar"),
    ] {
        if let Some(binary) = executable(bundle.join(&name)) {
            return Ok((Command::new(binary), "packaged"));
        }
    }
    #[cfg(debug_assertions)]
    if let Some(dir) = backend {
        let names = if cfg!(windows) {
            &["python.exe"][..]
        } else {
            &["python3", "python"][..]
        };
        for name in names {
            if let Some(python) = path_dirs()
                .into_iter()
                .find_map(|dir| executable(dir.join(name)))
            {
                return Ok(dev_python(python, &dir));
            }
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        format!("找不到桌面后端 {name}，可通过 BSC_SIDECAR_BIN 指定位置"),
    ))
}

pub struct SidecarManager {
    resources: PathBuf,
    config: Arc<Mutex<BackendConfigInfo>>,
    logs: Arc<Mutex<Logs>>,
    monitor: Option<(mpsc::Sender<()>, JoinHandle<()>)>,
}

impl SidecarManager {
    pub fn new(data_dir: PathBuf, resource_dir: PathBuf) -> Self {
        Self {
            resources: resource_dir,
            config: Arc::new(Mutex::new(BackendConfigInfo {
                base_url: String::new(),
                token: String::new(),
                data_dir,
                status: "stopped",
                error: None,
                pid: None,
                launch_mode: None,
                ffmpeg_path: None,
                ffprobe_path: None,
                bundled_models_dir: None,
            })),
            logs: Arc::default(),
            monitor: None,
        }
    }

    pub fn config(&self) -> BackendConfigInfo {
        self.config.lock().unwrap().clone()
    }

    pub fn logs(&self) -> Vec<String> {
        self.logs.lock().unwrap().lines.iter().cloned().collect()
    }

    pub fn start(&mut self) {
        if self.monitor.is_some() && matches!(self.config().status, "starting" | "ready") {
            return;
        }
        self.stop();
        *self.logs.lock().unwrap() = Logs::default();
        let mut config = self.config();
        config.status = "starting";
        config.token.clear();
        config.base_url.clear();
        config.launch_mode = None;
        config.ffmpeg_path = media_tool("FFMPEG_PATH", "ffmpeg", &self.resources, &config.data_dir);
        config.ffprobe_path =
            media_tool("FFPROBE_PATH", "ffprobe", &self.resources, &config.data_dir);
        config.bundled_models_dir = bundled_models_dir(&self.resources);
        let spawned = (|| -> io::Result<ProcessTree> {
            fs::create_dir_all(&config.data_dir)?;
            let port = available_port()?;
            let mut secret = [0u8; 32];
            OsRng
                .try_fill_bytes(&mut secret)
                .map_err(io::Error::other)?;
            config.token = secret.iter().map(|byte| format!("{byte:02x}")).collect();
            config.base_url = format!("http://127.0.0.1:{port}");
            let (mut cmd, mode) = launch_command(&self.resources)?;
            config.launch_mode = Some(mode.into());
            cmd.args(["--host", "127.0.0.1", "--port"])
                .arg(port.to_string())
                .arg("--data-dir")
                .arg(&config.data_dir)
                .arg("--parent-pid")
                .arg(std::process::id().to_string())
                .env("DESKTOP_AUTH_TOKEN", &config.token)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            if let Some(dir) = &config.bundled_models_dir {
                cmd.env("BUNDLED_MODELS_DIR", dir)
                    .arg("--bundled-models-dir")
                    .arg(dir);
            }
            let mut dirs = Vec::new();
            for (key, arg, path) in [
                ("FFMPEG_PATH", "--ffmpeg-path", &config.ffmpeg_path),
                ("FFPROBE_PATH", "--ffprobe-path", &config.ffprobe_path),
            ] {
                if let Some(path) = path {
                    cmd.env(key, path).arg(arg).arg(path);
                    if let Some(dir) = path.parent() {
                        if !dirs.contains(&dir.to_owned()) {
                            dirs.push(dir.to_owned());
                        }
                    }
                }
            }
            if !dirs.is_empty() {
                dirs.extend(path_dirs());
                cmd.env("PATH", env::join_paths(dirs).map_err(io::Error::other)?);
            }
            ProcessTree::spawn(&mut cmd)
        })();

        match spawned {
            Err(err) => {
                config.status = "error";
                config.error = Some(format!("桌面后端启动失败：{err}"));
                *self.config.lock().unwrap() = config;
            }
            Ok(tree) => self.supervise(tree, config),
        }
    }

    fn supervise(&mut self, mut tree: ProcessTree, mut config: BackendConfigInfo) {
        config.pid = Some(tree.child.id());
        *self.config.lock().unwrap() = config.clone();
        let stdout = capture(
            tree.child.stdout.take().unwrap(),
            "stdout",
            config.token.clone(),
            self.logs.clone(),
        );
        let stderr = capture(
            tree.child.stderr.take().unwrap(),
            "stderr",
            config.token.clone(),
            self.logs.clone(),
        );
        let (tx, rx) = mpsc::channel();
        let state = self.config.clone();
        let logs = self.logs.clone();
        let join = thread::spawn(move || {
            let client = local_client();
            let error = match client.as_ref() {
                Err(err) => Some(format!("无法建立本机连接：{err}")),
                Ok(client) => tree.monitor(client, &config, &state, rx),
            };
            tree.finish();
            drop(tree);
            let _ = stdout.join();
            let _ = stderr.join();
            let mut state = state.lock().unwrap();
            state.pid = None;
            if let Some(mut error) = error {
                for line in &logs.lock().unwrap().stderr_tail {
                    error.push('\n');
                    error.push_str(line);
                }
                state.error = Some(error);
                state.status = "error";
            } else {
                state.status = "stopped";
            }
        });
        self.monitor = Some((tx, join));
    }

    pub fn has_active_tasks(&self) -> Option<(u64, u64, u64)> {
        #[derive(Deserialize)]
        struct Tasks {
            analysis_active: u64,
            export_active: u64,
            waveform_active: u64,
        }
        let config = self.config();
        if config.status != "ready" {
            return None;
        }
        let tasks: Tasks = local_client()
            .ok()?
            .get(format!("{}/api/system/active-tasks", config.base_url))
            .bearer_auth(config.token)
            .send()
            .ok()?
            .error_for_status()
            .ok()?
            .json()
            .ok()?;
        Some((
            tasks.analysis_active,
            tasks.export_active,
            tasks.waveform_active,
        ))
    }

    pub fn stop(&mut self) {
        if let Some((tx, join)) = self.monitor.take() {
            let _ = tx.send(());
            let _ = join.join();
        }
        let mut config = self.config.lock().unwrap();
        config.status = "stopped";
        config.error = None;
        config.pid = None;
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.stop();
    }
}

struct ProcessTree {
    stdin: Mutex<Option<ChildStdin>>,
    child: Child,
    #[cfg(windows)]
    job: std::os::windows::io::OwnedHandle,
}

impl ProcessTree {
    fn spawn(cmd: &mut Command) -> io::Result<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // fork 与 exec 之间只调用异步信号安全的 setpgid。
            unsafe {
                cmd.pre_exec(|| {
                    if libc::setpgid(0, 0) == -1 {
                        Err(io::Error::last_os_error())
                    } else {
                        Ok(())
                    }
                });
            }
            let mut child = cmd.spawn()?;
            Ok(Self {
                stdin: Mutex::new(child.stdin.take()),
                child,
            })
        }
        #[cfg(windows)]
        {
            use std::os::windows::{io::AsRawHandle, process::CommandExt};
            use windows_sys::Win32::System::{
                JobObjects::AssignProcessToJobObject, Threading::CREATE_NO_WINDOW,
            };
            let job = windows::new_job()?;
            let mut child = cmd.creation_flags(CREATE_NO_WINDOW).spawn()?;
            if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0
            {
                let err = io::Error::last_os_error();
                windows::taskkill(child.id());
                let _ = child.kill();
                let _ = child.wait();
                return Err(err);
            }
            Ok(Self {
                stdin: Mutex::new(child.stdin.take()),
                child,
                job,
            })
        }
    }

    fn monitor(
        &mut self,
        client: &Client,
        config: &BackendConfigInfo,
        state: &Mutex<BackendConfigInfo>,
        stop: mpsc::Receiver<()>,
    ) -> Option<String> {
        let start = Instant::now();
        let mut ready = false;
        loop {
            match stop.recv_timeout(POLL) {
                Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                    drop(self.stdin.lock().unwrap().take());
                    let _ = client
                        .post(format!("{}/api/system/shutdown", config.base_url))
                        .bearer_auth(&config.token)
                        .send();
                    return None;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            match self.child.try_wait() {
                Ok(Some(status)) => return Some(format!("桌面后端意外退出（{status}）")),
                Err(err) => return Some(format!("无法读取桌面后端进程状态：{err}")),
                Ok(None) => {}
            }
            if ready {
                continue;
            }
            if start.elapsed() >= STARTUP_TIMEOUT {
                return Some("桌面后端启动超时，健康检查未通过".into());
            }
            ready = client
                .get(format!("{}/api/health", config.base_url))
                .send()
                .and_then(|response| response.error_for_status()?.json::<serde_json::Value>())
                .is_ok_and(|health| health["status"] == "ok");
            if ready {
                state.lock().unwrap().status = "ready";
            }
        }
    }

    fn wait_grace(&mut self) -> bool {
        let deadline = Instant::now() + EXIT_GRACE;
        loop {
            let exited = matches!(self.child.try_wait(), Ok(Some(_)));
            #[cfg(unix)]
            let exited = exited && unsafe { libc::kill(-(self.child.id() as i32), 0) == -1 };
            if exited || Instant::now() >= deadline {
                return exited;
            }
            thread::sleep(Duration::from_millis(30));
        }
    }

    fn finish(&mut self) {
        drop(self.stdin.lock().unwrap().take());
        #[cfg(unix)]
        if !self.wait_grace() {
            let pgid = -(self.child.id() as i32);
            unsafe {
                libc::kill(pgid, libc::SIGTERM);
            }
            if !self.wait_grace() {
                unsafe {
                    libc::kill(pgid, libc::SIGKILL);
                }
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::System::JobObjects::TerminateJobObject;
            let exited = self.wait_grace();
            // 即使 Python 已退出，Job 也可能还包含 FFmpeg 等后代。
            if unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) } == 0 && !exited {
                windows::taskkill(self.child.id());
                let _ = self.child.kill();
            }
        }
        let _ = self.child.wait();
    }
}

#[cfg(windows)]
mod windows {
    use std::{
        io, mem,
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::CommandExt,
        },
        process::{Command, Stdio},
        ptr,
    };
    use windows_sys::Win32::System::{
        JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
        Threading::CREATE_NO_WINDOW,
    };

    pub(super) fn new_job() -> io::Result<OwnedHandle> {
        unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            // OwnedHandle 在释放时调用 CloseHandle，包括后续初始化失败的路径。
            let job = OwnedHandle::from_raw_handle(job);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                mem::size_of_val(&limits) as u32,
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }
    }

    pub(super) fn taskkill(pid: u32) {
        let _ = Command::new("taskkill")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["/T", "/F", "/PID"])
            .arg(pid.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_models_prefer_populated_resources_over_empty_placeholders() {
        let root = env::temp_dir().join(format!("bsc-models-{}", OsRng.next_u64()));
        let primary = root.join("models");
        let fallback = root.join("resources/models");
        fs::create_dir_all(&primary).unwrap();
        fs::write(primary.join(".gitkeep"), []).unwrap();
        fs::create_dir_all(fallback.join("model")).unwrap();
        assert_eq!(bundled_models_dir(&root), Some(fallback));
        fs::create_dir_all(primary.join("model")).unwrap();
        assert_eq!(bundled_models_dir(&root), Some(primary));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ephemeral_port_can_be_bound_on_loopback() {
        let port = available_port().unwrap();
        assert_ne!(port, 0);
        assert!(TcpListener::bind(("127.0.0.1", port)).is_ok());
    }

    #[test]
    fn stderr_tail_survives_stdout_flood_and_redacts_token() {
        let logs = Arc::default();
        let token = "secret".to_owned();
        let stderr = (0..12).map(|i| format!("{i} secret\n")).collect::<String>();
        capture(
            io::Cursor::new(stderr),
            "stderr",
            token.clone(),
            Arc::clone(&logs),
        )
        .join()
        .unwrap();
        capture(
            io::Cursor::new("stdout secret\n".repeat(501)),
            "stdout",
            token,
            Arc::clone(&logs),
        )
        .join()
        .unwrap();
        let saved = logs.lock().unwrap();
        assert_eq!(saved.lines.len(), 500);
        assert!(saved
            .lines
            .iter()
            .all(|line| line == "[stdout] stdout [已隐藏]"));
        assert_eq!(saved.stderr_tail.len(), 10);
        assert_eq!(saved.stderr_tail.front().unwrap(), "2 [已隐藏]");
        assert_eq!(saved.stderr_tail.back().unwrap(), "11 [已隐藏]");
    }

    fn fixture_command(role: &str) -> Command {
        let mut cmd = Command::new(env::current_exe().unwrap());
        cmd.args(["--exact", "sidecar::tests::process_fixture", "--nocapture"])
            .env("BSC_PROCESS_TREE_TEST_ROLE", role);
        cmd
    }

    // 复用本测试二进制，验证真实进程树，Windows 上也无需外部 Shell。
    #[test]
    fn process_fixture() {
        match env::var("BSC_PROCESS_TREE_TEST_ROLE").as_deref() {
            Ok("parent") => {
                use std::io::Write;
                let listener = TcpListener::bind(env::var("BSC_FIXTURE_ADDRESS").unwrap()).unwrap();
                let mut descendant = fixture_command("grandchild")
                    .stdin(Stdio::null())
                    .spawn()
                    .unwrap();
                for request in listener.incoming() {
                    let mut stream = request.unwrap();
                    let headers: Vec<_> = BufReader::new(&stream)
                        .lines()
                        .map_while(Result::ok)
                        .take_while(|line| !line.is_empty())
                        .collect();
                    if headers
                        .first()
                        .is_some_and(|line| line.starts_with("POST /api/system/shutdown "))
                    {
                        assert!(headers
                            .iter()
                            .any(|line| line
                                .eq_ignore_ascii_case("Authorization: Bearer fixture-token")));
                        assert_eq!(io::stdin().read(&mut [0u8; 1]).unwrap(), 0);
                        println!("BSC_AUTHENTICATED_SHUTDOWN_AFTER_EOF");
                        stream
                            .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                            .unwrap();
                        break;
                    }
                    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 15\r\nConnection: close\r\n\r\n{\"status\":\"ok\"}").unwrap();
                }
                let _ = descendant.try_wait();
            }
            Ok("grandchild") => {
                let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
                println!("\nBSC_CHILD_PORT={}", listener.local_addr().unwrap().port());
                let _ = listener.accept();
            }
            _ => {}
        }
    }

    #[test]
    fn stop_reaps_sidecar_and_releases_grandchild_listener() {
        let addr = format!("127.0.0.1:{}", available_port().unwrap());
        let mut cmd = fixture_command("parent");
        cmd.env("BSC_FIXTURE_ADDRESS", &addr)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let tree = ProcessTree::spawn(&mut cmd).unwrap();
        let mut manager = SidecarManager::new(env::temp_dir(), env::temp_dir());
        let mut config = manager.config();
        config.base_url = format!("http://{addr}");
        config.token = "fixture-token".into();
        config.status = "starting";
        manager.supervise(tree, config);

        let deadline = Instant::now() + Duration::from_secs(10);
        let port = loop {
            let config = manager.config();
            assert_ne!(config.status, "error", "{:?}", config.error);
            if config.status == "ready" {
                if let Some(port) = manager.logs().iter().find_map(|line| {
                    line.strip_prefix("[stdout] BSC_CHILD_PORT=")?
                        .parse::<u16>()
                        .ok()
                }) {
                    break port;
                }
            }
            assert!(Instant::now() < deadline, "测试后端没有就绪");
            thread::sleep(Duration::from_millis(20));
        };
        #[cfg(unix)]
        let pid = manager.config().pid.unwrap() as i32;
        assert!(TcpListener::bind(("127.0.0.1", port)).is_err());
        manager.stop();
        assert_eq!(manager.config().status, "stopped");
        assert!(manager.config().pid.is_none());
        assert!(manager
            .logs()
            .iter()
            .any(|line| line.contains("BSC_AUTHENTICATED_SHUTDOWN_AFTER_EOF")));
        #[cfg(unix)]
        {
            assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
            assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        while TcpListener::bind(("127.0.0.1", port)).is_err() {
            assert!(Instant::now() < deadline, "后代进程仍占用端口 {port}");
            thread::sleep(Duration::from_millis(20));
        }
    }
}
