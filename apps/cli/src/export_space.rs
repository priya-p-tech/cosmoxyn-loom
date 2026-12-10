use std::{
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::SystemTime,
};

use cap_utils::export_resources::{DiskBudget, ExportResources, is_resource_stop};

pub(crate) const DISK_SPACE_CODE: &str = "disk_space";
pub(crate) const EXPORT_DISK_RESERVE: u64 = 512 * 1024 * 1024;
const GIB: f64 = 1024.0 * 1024.0 * 1024.0;

pub(crate) type FreeBytes = fn(&Path) -> Option<u64>;

pub(crate) fn system_free_bytes(path: &Path) -> Option<u64> {
    cap_utils::disk_space::free_bytes_for_path(path).ok()
}

pub(crate) fn check_free_space(output: &Path, free_bytes: FreeBytes) -> Result<(), String> {
    let folder = output.parent().unwrap_or(output);
    match free_bytes(folder) {
        Some(free) if free <= EXPORT_DISK_RESERVE => Err(format!(
            "Not enough disk space to export: {} has only {:.2} GiB free and at least {:.2} GiB must stay free. Free up disk space and try again. Your recording has been kept.",
            folder.display(),
            free as f64 / GIB,
            EXPORT_DISK_RESERVE as f64 / GIB
        )),
        _ => Ok(()),
    }
}

pub(crate) fn error_code(error: &str) -> Option<&'static str> {
    let lower = error.to_ascii_lowercase();
    let disk = lower.starts_with("not enough disk space")
        || (is_resource_stop(error) && lower.contains("disk space"))
        || lower.contains("no space left on device")
        || lower.contains("os error 28")
        || lower.contains("not enough space on the disk")
        || lower.contains("os error 112");
    disk.then_some(DISK_SPACE_CODE)
}

type Stamp = Option<(u64, Option<SystemTime>)>;

fn stamp(path: &Path) -> Stamp {
    std::fs::symlink_metadata(path)
        .ok()
        .map(|metadata| (metadata.len(), metadata.modified().ok()))
}

pub(crate) struct OutputGuard {
    paths: Vec<(PathBuf, Stamp)>,
}

impl OutputGuard {
    pub(crate) fn new(paths: impl IntoIterator<Item = PathBuf>) -> Self {
        let mut unique: Vec<PathBuf> = Vec::new();
        for path in paths {
            if !unique.contains(&path) {
                unique.push(path);
            }
        }
        Self {
            paths: unique
                .into_iter()
                .map(|path| {
                    let before = stamp(&path);
                    (path, before)
                })
                .collect(),
        }
    }

    pub(crate) fn discard_partial(&self) {
        for (path, before) in &self.paths {
            let now = stamp(path);
            if now.is_some() && now != *before {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

pub(crate) fn supervise<'a>(
    output: &Path,
    stop: Arc<AtomicBool>,
    export: impl Future<Output = Result<PathBuf, String>> + Send + 'a,
) -> Pin<Box<dyn Future<Output = Result<PathBuf, String>> + Send + 'a>> {
    let resources = ExportResources::new(vec![DiskBudget {
        path: output.parent().unwrap_or(output).to_path_buf(),
        description: "your export drive",
        estimated_bytes: 0,
    }]);
    Box::pin(async move {
        resources
            .supervise(export, move || stop.store(true, Ordering::Relaxed))
            .await
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1024 * 1024;

    #[test]
    fn low_free_space_is_a_disk_space_error_before_anything_is_written() {
        let folder = tempfile::tempdir().unwrap();
        let output = folder.path().join("out/result.mp4");
        let error = check_free_space(&output, |_| Some(400 * MIB)).unwrap_err();
        assert!(error.contains("disk space"), "{error}");
        assert!(error.contains("0.39 GiB"), "{error}");
        assert_eq!(error_code(&error), Some(DISK_SPACE_CODE));
        assert!(!folder.path().join("out").exists());
    }

    #[test]
    fn enough_or_unknown_free_space_passes() {
        let output = Path::new("/tmp/result.mp4");
        assert!(check_free_space(output, |_| Some(EXPORT_DISK_RESERVE + 1)).is_ok());
        assert!(check_free_space(output, |_| Some(10 * 1024 * MIB)).is_ok());
        assert!(check_free_space(output, |_| None).is_ok());
        assert!(check_free_space(output, |_| Some(EXPORT_DISK_RESERVE)).is_err());
    }

    #[test]
    fn running_out_of_space_mid_export_is_a_disk_space_error() {
        for error in [
            "Exporter error: Encode: No space left on device (os error 28)",
            "Exporter error: write failed: os error 28",
            "Exporter error: There is not enough space on the disk. (os error 112)",
            "Export stopped to protect your computer: your export drive has only 0.40 GiB free. Free up disk space and try again. Your original recording has been kept.",
        ] {
            assert_eq!(error_code(error), Some(DISK_SPACE_CODE), "{error}");
        }
        for error in [
            "Exporter error: decoder failed",
            "Export stopped to protect your computer: memory pressure stayed critically high.",
            "Export cancelled",
        ] {
            assert_eq!(error_code(error), None, "{error}");
        }
    }

    #[test]
    fn a_failed_export_removes_a_new_or_rewritten_file_but_keeps_an_untouched_one() {
        let folder = tempfile::tempdir().unwrap();
        let new = folder.path().join("new.mp4");
        let rewritten = folder.path().join("rewritten.mp4");
        let untouched = folder.path().join("untouched.mp4");
        std::fs::write(&rewritten, b"an earlier export of this project").unwrap();
        std::fs::write(&untouched, b"the user's earlier export").unwrap();
        let guard = OutputGuard::new([new.clone(), rewritten.clone(), untouched.clone()]);
        std::fs::write(&new, b"half").unwrap();
        std::fs::write(&rewritten, b"half").unwrap();
        guard.discard_partial();
        assert!(!new.exists());
        assert!(!rewritten.exists());
        assert_eq!(
            std::fs::read(&untouched).unwrap(),
            b"the user's earlier export"
        );
    }

    #[test]
    fn a_missing_output_is_not_an_error_when_discarding() {
        let folder = tempfile::tempdir().unwrap();
        let guard = OutputGuard::new([folder.path().join("never.mp4")]);
        guard.discard_partial();
        assert!(!folder.path().join("never.mp4").exists());
    }
}
