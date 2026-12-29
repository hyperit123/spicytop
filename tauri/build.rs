fn main() {
    let app = tauri_build::AppManifest::new().commands(&["page", "store"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app)).expect("could not prepare the build");
}
