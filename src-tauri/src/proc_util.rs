use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

pub struct CmdResult {
    pub success: bool,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

/// Run a command with a wall-clock timeout and bounded stdout/stderr capture.
pub fn run_with_timeout(
    mut cmd: Command,
    timeout: Duration,
    max_stdout: usize,
) -> Result<CmdResult, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn process: {e}"))?;

    let stdout_handle = child.stdout.take().map(|out| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = out.take(max_stdout as u64).read_to_end(&mut buf);
            buf
        })
    });
    let stderr_handle = child.stderr.take().map(|err| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.take(65536).read_to_end(&mut buf);
            buf
        })
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Process timed out".to_string());
                }
                thread::sleep(Duration::from_millis(8));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed to wait for process: {e}"));
            }
        }
    };

    let stdout = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    Ok(CmdResult {
        success: status.success(),
        stdout,
        stderr,
    })
}

/// Run a command with stdin input and a wall-clock timeout, with stdout/stderr set to null
/// so forked Wayland/X11 clipboard daemons do not hold open pipes.
pub fn run_write_with_timeout(
    mut cmd: Command,
    input: &[u8],
    timeout: Duration,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    cmd.stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn process: {e}"))?;

    let write_handle = child.stdin.take().map(|mut stdin| {
        let data = input.to_vec();
        thread::spawn(move || {
            let res = stdin.write_all(&data);
            drop(stdin);
            res
        })
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Process timed out".to_string());
                }
                thread::sleep(Duration::from_millis(8));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed to wait for process: {e}"));
            }
        }
    };

    if let Some(handle) = write_handle {
        if let Ok(Err(e)) = handle.join() {
            return Err(format!("Failed to write process stdin: {e}"));
        }
    }

    if status.success() {
        Ok(())
    } else {
        Err("Process exited with error".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_with_timeout_captures_stdout_and_caps_max_bytes() {
        #[cfg(unix)]
        let mut cmd = {
            let mut c = Command::new("sh");
            c.args(["-c", "printf 'abcdefghij'"]);
            c
        };
        #[cfg(windows)]
        let mut cmd = {
            let mut c = Command::new("cmd");
            c.args(["/C", "echo|set /p=abcdefghij"]);
            c
        };
        let res = run_with_timeout(cmd, Duration::from_secs(2), 1024).unwrap();
        assert!(res.success);
        assert_eq!(res.stdout, b"abcdefghij");

        #[cfg(unix)]
        {
            cmd = Command::new("sh");
            cmd.args(["-c", "printf 'abcdefghij'"]);
        }
        #[cfg(windows)]
        {
            cmd = Command::new("cmd");
            cmd.args(["/C", "echo|set /p=abcdefghij"]);
        }
        let capped = run_with_timeout(cmd, Duration::from_secs(2), 4).unwrap();
        assert!(capped.success);
        assert_eq!(capped.stdout.len(), 4);
        assert_eq!(capped.stdout, b"abcd");
    }
}
