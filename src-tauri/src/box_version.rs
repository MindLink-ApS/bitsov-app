// The box version this app bundles, and what that version takes in its config.
// build.rs includes this file to emit BITSOV_PINNED_NODE_TAG from
// scripts/fetch-node-sidecar.sh; the host reads it with option_env!.

/// The `TAG="..."` pin in scripts/fetch-node-sidecar.sh.
pub fn pinned_node_tag(script: &str) -> Option<&str> {
    script.lines().find_map(|line| line.strip_prefix("TAG=\"")?.strip_suffix('"'))
}

/// Whether a box of this tag loads a `[spend]` section. Boxes before
/// v0.3.0-rc28 refuse any unknown config key, so their config must not have it.
pub fn box_takes_spend_keys(tag: &str) -> bool {
    at_least_rc(tag, 28)
}

/// Whether a box of this tag loads `[calls] call_reply_free_v1` (since
/// v0.3.0-rc25); an older box refuses the key and would not start.
pub fn box_takes_free_replies(tag: &str) -> bool {
    at_least_rc(tag, 25)
}

/// A `vX.Y.Z[-rcN]` tag at or after v0.3.0-rc`rc`; anything else is not.
fn at_least_rc(tag: &str, rc: u64) -> bool {
    let Some(version) = tag.strip_prefix('v') else { return false };
    let (core, pre) = match version.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (version, None),
    };
    let parts: Vec<u64> = match core.split('.').map(str::parse).collect::<Result<_, _>>() {
        Ok(parts) => parts,
        Err(_) => return false,
    };
    let [major, minor, patch] = parts[..] else { return false };
    if (major, minor, patch) != (0, 3, 0) {
        return (major, minor, patch) > (0, 3, 0);
    }
    match pre {
        None => true,
        Some(pre) => pre.strip_prefix("rc").and_then(|n| n.parse::<u64>().ok()).is_some_and(|n| n >= rc),
    }
}
