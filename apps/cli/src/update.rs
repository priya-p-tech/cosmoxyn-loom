use serde::Serialize;

use crate::{OutputFormat, write_json};

const MESSAGE: &str = "Download the new installer from the releases page";

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct UpdateReport {
    started: bool,
    completed: bool,
    releases_url: &'static str,
    message: &'static str,
}

fn report() -> UpdateReport {
    UpdateReport {
        started: false,
        completed: false,
        releases_url: loom_core::config::releases_url(),
        message: MESSAGE,
    }
}

pub fn run(format: OutputFormat) -> Result<(), String> {
    let report = report();
    match format {
        OutputFormat::Json => write_json(&report),
        OutputFormat::Text => {
            println!("{MESSAGE}: {}", report.releases_url);
            if let Err(error) = open::that(report.releases_url) {
                eprintln!("Could not open the releases page: {error}");
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_reports_releases_url_without_downloading() {
        let json = serde_json::to_value(report()).unwrap();
        assert_eq!(json["started"], false);
        assert_eq!(json["completed"], false);
        assert_eq!(json["releasesUrl"], loom_core::config::releases_url());
        assert_eq!(json["message"], MESSAGE);
        assert!(json.get("installer").is_none());
        let text = json.to_string();
        assert!(!text.contains(concat!("cap", ".so")));
        assert!(!text.contains("install-cli"));
        assert!(
            json["releasesUrl"]
                .as_str()
                .unwrap()
                .starts_with("https://")
        );
    }
}
