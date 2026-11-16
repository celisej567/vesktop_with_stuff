// SPDX-License-Identifier: GPL-3.0-or-later
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::io::FromRawFd;

pub fn init() {
    let mut log_paths = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            log_paths.push(parent.join("vesktop-probe.log"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let cwd_log = cwd.join("vesktop-probe.log");
        if !log_paths.contains(&cwd_log) {
            log_paths.push(cwd_log);
        }
    }

    // Recreate/truncate all log paths on every startup
    let mut log_files: Vec<File> = Vec::new();
    for path in &log_paths {
        if let Ok(f) = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(path)
        {
            log_files.push(f);
        }
    }

    if log_files.is_empty() {
        return;
    }

    #[cfg(target_os = "linux")]
    unsafe {
        let orig_stderr_fd = libc::dup(2);
        let orig_stdout_fd = libc::dup(1);
        if orig_stderr_fd < 0 || orig_stdout_fd < 0 {
            return;
        }

        let mut pipe_fds = [0_i32; 2];
        if libc::pipe(pipe_fds.as_mut_ptr()) != 0 {
            return;
        }

        // Redirect stdout (1) and stderr (2) to pipe_fds[1]
        libc::dup2(pipe_fds[1], 1);
        libc::dup2(pipe_fds[1], 2);
        libc::close(pipe_fds[1]);

        let read_fd = pipe_fds[0];
        std::thread::spawn(move || {
            let mut pipe_reader = File::from_raw_fd(read_fd);
            let mut terminal_out = File::from_raw_fd(orig_stderr_fd);
            let mut buf = [0_u8; 4096];

            while let Ok(n) = pipe_reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let data = &buf[..n];
                // 1. Output to user terminal
                let _ = terminal_out.write_all(data);
                let _ = terminal_out.flush();

                // 2. Output to log files
                for f in &mut log_files {
                    let _ = f.write_all(data);
                    let _ = f.flush();
                }
            }
        });
    }
}
