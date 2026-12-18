use std::{
    env, fs,
    io::{self, Read},
    path::PathBuf,
};

pub fn script() -> io::Result<Option<String>> {
    let Some(path) = env::var_os("TH2_IMPORT_PREFS_JSON").map(PathBuf::from) else {
        return Ok(None);
    };
    if !path.is_absolute() || !path.symlink_metadata()?.is_file() {
        return Err(io::Error::other("設定ファイルの絶対パスを指定してください"));
    }
    let mut raw = String::new();
    const LIMIT: u64 = 4 << 20;
    fs::File::open(path)?
        .take(LIMIT + 1)
        .read_to_string(&mut raw)?;
    if raw.len() as u64 > LIMIT {
        return Err(io::Error::other("設定ファイルが大きすぎます"));
    }
    // Encode the complete input as a string literal. No file content is evaluated.
    let literal = serde_json::to_string(&raw)?;
    let check = include_str!("../../scripts/validate-electron-preferences.js").replace(
        "export function validatePreferences",
        "function validatePreferences",
    );
    // import.js returns the migration functions without installing any window globals.
    let apply = include_str!("import.js");
    Ok(Some(format!(
        r#"(() => {{
      if (window.top !== window) return;
      {check}
      const preferences = {apply}
      preferences.importAndNotify({literal});
    }})();"#
    )))
}
