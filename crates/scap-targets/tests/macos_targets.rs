#![cfg(target_os = "macos")]

use std::{process::Command, sync::Barrier, thread};

use scap_targets::{Display, Window};

const CHILD_ENV: &str = "SCAP_TARGETS_COLD_SCREEN_CHILD";
const CHILD_TEST: &str = "display_lookups_from_many_threads_at_a_cold_start_do_not_crash";

// What each child process does: 12 threads start together on a cold AppKit and
// look up every display's name, scale, notch and sizes while others list windows.
fn cold_start_lookups() {
    const THREADS: usize = 12;
    let barrier = Barrier::new(THREADS);
    thread::scope(|scope| {
        for index in 0..THREADS {
            let barrier = &barrier;
            scope.spawn(move || {
                barrier.wait();
                for _ in 0..3 {
                    if index % 3 == 2 {
                        let _ = Window::list().len();
                        continue;
                    }
                    for display in Display::list() {
                        let _ = display.name();
                        let _ = display.refresh_rate();
                        let _ = display.logical_size();
                        let _ = display.physical_size();
                        let _ = display.notch();
                    }
                }
            });
        }
    });
}

// On macOS 27, NSScreen's localizedName and deviceDescription run Swift code that
// is not thread-safe while AppKit builds its screen list, so threads that ask at
// the same time on a cold start crash the process (SIGSEGV/SIGTRAP in
// _DictionaryStorage.deinit). The desktop test suite died this way. The crash
// needs a fresh process and hit about 1 in 15 before the fix, so this test runs
// the lookups in 80 fresh child processes.
#[test]
fn display_lookups_from_many_threads_at_a_cold_start_do_not_crash() {
    if std::env::var_os(CHILD_ENV).is_some() {
        cold_start_lookups();
        return;
    }

    const CHILDREN: usize = 80;
    const PARALLEL: usize = 8;
    let exe = std::env::current_exe().expect("test binary path");
    let mut failures = Vec::new();
    for batch in 0..CHILDREN / PARALLEL {
        let children: Vec<_> = (0..PARALLEL)
            .map(|_| {
                Command::new(&exe)
                    .args([CHILD_TEST, "--exact", "--test-threads=1"])
                    .env(CHILD_ENV, "1")
                    .output()
                    .expect("spawn child test process")
            })
            .collect();
        for (index, output) in children.into_iter().enumerate() {
            if !output.status.success() {
                failures.push(format!(
                    "child {} exited with {:?}",
                    batch * PARALLEL + index,
                    output.status
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

// Names and sizes read from many threads agree with a lookup from one thread.
#[test]
fn display_lookups_from_many_threads_agree_with_one_thread() {
    let expected: Vec<_> = Display::list()
        .into_iter()
        .map(|display| (display.id(), display.name(), display.logical_size()))
        .collect();

    const THREADS: usize = 16;
    let barrier = Barrier::new(THREADS);
    thread::scope(|scope| {
        let handles: Vec<_> = (0..THREADS)
            .map(|_| {
                scope.spawn(|| {
                    barrier.wait();
                    Display::list()
                        .into_iter()
                        .map(|display| (display.id(), display.name(), display.logical_size()))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        for handle in handles {
            assert_eq!(handle.join().expect("lookup thread panicked"), expected);
        }
    });
}
