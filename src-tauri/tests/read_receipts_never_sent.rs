//! The app promises it never tells anyone when you read a message. Read
//! receipts are kind 901 on the wire: neither the web app nor the host may
//! name that kind or a read-receipt sender. Pins that promise.

fn scan(root: &std::path::Path, exts: &[&str], found: &mut Vec<String>) -> usize {
    let mut scanned = 0;
    let mut dirs = vec![root.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let file = path.file_name().unwrap().to_string_lossy().to_string();
            if path.is_dir() {
                if file != "node_modules" && file != "tests" && file != "__tests__" {
                    dirs.push(path);
                }
                continue;
            }
            let is_test = file.contains(".test.") || file.contains(".spec.") || file.ends_with("_tests.rs");
            if is_test || !exts.iter().any(|e| file.ends_with(e)) {
                continue;
            }
            scanned += 1;
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            for (n, line) in text.lines().enumerate() {
                let lower = line.to_ascii_lowercase();
                let literal = line.split(|c: char| !c.is_ascii_digit()).any(|w| w == "901") && lower.contains("kind");
                let named = lower.contains("read_receipt") || lower.contains("readreceipt") || lower.contains("read-receipt");
                if literal || named {
                    found.push(format!("{}:{}: {}", path.display(), n + 1, line.trim()));
                }
            }
        }
    }
    scanned
}

#[test]
fn neither_the_web_app_nor_the_host_sends_a_read_receipt() {
    let host = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut found = Vec::new();
    let web = scan(&host.parent().unwrap().join("src"), &[".ts", ".tsx"], &mut found);
    let native = scan(&host.join("src"), &[".rs"], &mut found);
    assert!(web > 20 && native > 20, "the scan found the app's sources (web {web}, host {native})");
    assert!(found.is_empty(), "the app must never send a read receipt: {found:#?}");
}
