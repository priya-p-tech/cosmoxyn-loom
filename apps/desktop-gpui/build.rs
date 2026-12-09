#[path = "../../scripts/diagnostic-build.rs"]
mod diagnostic_build;
#[path = "loom_server_url.rs"]
mod loom_server_url;

fn main() {
    check_loom_server_url();
    diagnostic_build::emit();
    cap_i18n_build::build("locales");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native/exception_guard.m");
        cc::Build::new()
            .file("native/exception_guard.m")
            .flag("-fobjc-exceptions")
            .flag("-fno-objc-arc")
            .compile("cap_exception_guard");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        // Export dispatch constructs media futures on the UI thread before Tokio can poll them.
        println!("cargo:rustc-link-arg-bin=cap-gpui=/STACK:16777216");
    }

    let icon = "icons/icon.ico";
    println!("cargo:rerun-if-changed={icon}");
    tauri_winres::WindowsResource::new()
        .set_icon_with_id(icon, "1")
        .set("ProductName", "Cosmoxyn Loom")
        .set("FileDescription", "Cosmoxyn Loom")
        .set("OriginalFilename", "CosmoxynLoom.exe")
        .compile()
        .expect("failed to compile the Windows icon resource");
}

fn check_loom_server_url() {
    println!("cargo:rerun-if-changed=loom_server_url.rs");
    println!("cargo:rerun-if-env-changed=LOOM_SERVER_URL");
    let release = std::env::var("PROFILE").as_deref() == Ok("release");
    match std::env::var("LOOM_SERVER_URL") {
        Ok(url) => {
            if let Err(error) = loom_server_url::check(&url, release) {
                panic!("{error}");
            }
        }
        Err(std::env::VarError::NotUnicode(url)) => {
            panic!(
                "LOOM_SERVER_URL must be an http(s) origin with no path or trailing slash, got {url:?}"
            );
        }
        Err(std::env::VarError::NotPresent) if release => {
            println!(
                "cargo:warning=LOOM_SERVER_URL is not set; this release build signs in against http://localhost:8080"
            );
        }
        Err(std::env::VarError::NotPresent) => {}
    }
}
