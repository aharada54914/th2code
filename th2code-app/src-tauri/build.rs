fn main() {
    // Shared icons live outside the crate and are embedded by generate_context!.
    println!("cargo:rerun-if-changed=../build");
    // Cargo 1.100 splits the crate name and hash into separate directories.
    // tauri-build 2.6.3 still scans OUT_DIR/../../../build on Windows GNU.
    // scripts/tauri.mjs stages the verified loader from the actual output.
    if std::env::var("TARGET").unwrap().ends_with("-windows-gnu") {
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        if let Some(build) = out.ancestors().nth(3).filter(|p| p.ends_with("build")) {
            std::fs::create_dir_all(build.join("build")).unwrap();
        }
    }
    tauri_build::build()
}
