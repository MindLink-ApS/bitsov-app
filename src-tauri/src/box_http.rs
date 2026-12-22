//! The one sender to the box.
//!
//! Everything this app sends to its box carries something that is only for that box: a token,
//! a pairing proof, recovery words, a message or a payment. On the owner's own computer the box
//! is found by a loopback port, and a port can be anybody's the moment the box has ended. So a
//! request can only be made here, and [`BoxRequest::send`] asks right before it goes out whether
//! this app's own box still stands behind the port ([`BoxProof`]). If not, nothing is sent.
//! How closely it asks depends on what the request is ([`looks_again`]), never on the caller.
//!
//! What does not go through here is listed, with its reason, in the source test below.

use std::sync::Arc;
use std::time::Duration;

/// Whether the box this app trusts is the one that answers at the box's address now.
pub trait BoxProof: Send + Sync {
    /// `afresh`: look again who listens, instead of trusting the same live box as last time.
    fn stands(&self, afresh: bool) -> bool;
}

/// A box elsewhere: its own pinned transport proves it, not the loopback port.
pub struct Elsewhere;
impl BoxProof for Elsewhere {
    fn stands(&self, _: bool) -> bool { true }
}

/// Whether to look again who listens, right before this request, instead of trusting that the
/// process last seen to listen still lives. That look takes about 0.15 s, so a read or a minute of a
/// call goes without it. Everything else gets it, also a request nobody has thought of here:
/// recovery words, proofs of who this app is, new tokens and device keys above all.
fn looks_again(method: &reqwest::Method, path: &str) -> bool {
    /// Also when they only ask. (`/pair/grant` and the like are ordinary reads.)
    const WHO_WE_ARE: [&str; 4] = ["/identity/", "/auth/", "/bootstrap", "/pair/challenge"];
    /// Sent once a minute during a call, and per message.
    const MANY: [&str; 2] = ["/messages/", "/calls/"];
    let route = path.split_once("/api/v1").map_or(path, |(_, route)| route);
    WHO_WE_ARE.iter().any(|kind| route.starts_with(kind))
        || (method != reqwest::Method::GET && !MANY.iter().any(|kind| route.starts_with(kind)))
}

/// Said when nothing was sent.
pub const NOT_PROVEN: &str = "Your own box is not running here right now. Nothing was sent.";

#[derive(Debug)]
pub enum SendError {
    /// Refused here. Nothing left this app.
    NotProven,
    /// The request may have gone out.
    Http(reqwest::Error),
}

impl std::fmt::Display for SendError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotProven => f.write_str(NOT_PROVEN),
            Self::Http(error) => error.fmt(f),
        }
    }
}
impl std::error::Error for SendError {}

/// The two questions anybody at the address may be asked: they carry nothing at all.
#[derive(Clone, Copy, Debug)]
pub enum Open { Health, FirstRun }

#[derive(Clone)]
pub struct BoxHttp {
    client: reqwest::Client,
    /// Without this process's own proxy credential.
    bare: reqwest::Client,
    proof: Arc<dyn BoxProof>,
}

impl BoxHttp {
    pub fn new(client: reqwest::Client, bare: reqwest::Client, proof: Arc<dyn BoxProof>) -> Self {
        Self { client, bare, proof }
    }

    pub fn proof(&self) -> Arc<dyn BoxProof> { self.proof.clone() }

    pub fn request(&self, method: reqwest::Method, url: impl reqwest::IntoUrl) -> BoxRequest {
        BoxRequest { request: self.client.request(method, url), proof: self.proof.clone() }
    }
    pub fn get(&self, url: impl reqwest::IntoUrl) -> BoxRequest { self.request(reqwest::Method::GET, url) }
    pub fn post(&self, url: impl reqwest::IntoUrl) -> BoxRequest { self.request(reqwest::Method::POST, url) }

    /// The address of a socket that opens with a token: made only if the box stands, and used at
    /// once. `None`: not now, nothing was opened.
    pub fn socket(&self, address: impl FnOnce() -> Result<String, String>) -> Result<Option<String>, String> {
        if self.proof.stands(false) { address().map(Some) } else { Ok(None) }
    }

    /// Asks whoever is at `api_base` an open question.
    pub async fn ask(&self, api_base: &str, question: Open) -> Result<reqwest::Response, reqwest::Error> {
        let path = match question { Open::Health => "/health", Open::FirstRun => "/bootstrap/state" };
        self.bare.get(format!("{api_base}{path}")).timeout(Duration::from_secs(5)).send().await
    }

    /// Tests: the same proof over another client.
    #[cfg(test)]
    pub fn with_client(&self, client: reqwest::Client) -> Self {
        Self { bare: client.clone(), client, proof: self.proof.clone() }
    }
}

/// Tests of what is sent, not of to whom.
#[cfg(test)]
impl From<reqwest::Client> for BoxHttp {
    fn from(client: reqwest::Client) -> Self { Self::new(client.clone(), client, Arc::new(Elsewhere)) }
}

/// A request that has not been sent. There is no way to the wire but [`BoxRequest::send`].
#[must_use]
pub struct BoxRequest {
    request: reqwest::RequestBuilder,
    proof: Arc<dyn BoxProof>,
}

impl BoxRequest {
    fn with(self, change: impl FnOnce(reqwest::RequestBuilder) -> reqwest::RequestBuilder) -> Self {
        Self { request: change(self.request), ..self }
    }
    pub fn bearer_auth(self, token: impl std::fmt::Display) -> Self { self.with(|r| r.bearer_auth(token)) }
    pub fn json(self, body: &impl serde::Serialize) -> Self { self.with(|r| r.json(body)) }
    pub fn body(self, body: String) -> Self { self.with(|r| r.body(body)) }
    pub fn query(self, query: &impl serde::Serialize) -> Self { self.with(|r| r.query(query)) }
    pub fn timeout(self, timeout: Duration) -> Self { self.with(|r| r.timeout(timeout)) }
    pub fn header(self, name: reqwest::header::HeaderName, value: reqwest::header::HeaderValue) -> Self {
        self.with(|r| r.header(name, value))
    }

    /// Asks for the box, then sends, with nothing awaited in between.
    pub async fn send(self) -> Result<reqwest::Response, SendError> {
        let (client, request) = self.request.build_split();
        let request = request.map_err(SendError::Http)?;
        if !self.proof.stands(looks_again(request.method(), request.url().path())) { return Err(SendError::NotProven); }
        client.execute(request).await.map_err(SendError::Http)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    struct Never;
    impl BoxProof for Never {
        fn stands(&self, _: bool) -> bool { false }
    }

    #[tokio::test]
    async fn nothing_goes_out_when_the_box_does_not_stand() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://127.0.0.1:{}/api/v1", listener.local_addr().unwrap().port());
        let client = crate::remote_access::http_client_builder().build().unwrap();
        let http = BoxHttp::new(client.clone(), client, Arc::new(Never));
        for request in [http.get(format!("{base}/status")).bearer_auth("t"), http.post(format!("{base}/x"))] {
            assert!(matches!(request.send().await, Err(SendError::NotProven)));
        }
        assert_eq!(http.socket(|| panic!("no address is made")), Ok(None));
        assert_eq!(listener.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock, "not even a connection");
    }

    /// Nobody stands there; remembers how it was asked.
    #[derive(Default)]
    struct Asked(std::sync::Mutex<Vec<bool>>);
    impl BoxProof for Asked {
        fn stands(&self, afresh: bool) -> bool { self.0.lock().unwrap().push(afresh); false }
    }

    #[tokio::test]
    async fn what_a_request_is_decides_how_closely_it_looks_who_listens() {
        let asked = Arc::new(Asked::default());
        let client = crate::remote_access::http_client_builder().build().unwrap();
        let http = BoxHttp::new(client.clone(), client, asked.clone());
        let (get, post, delete) = (reqwest::Method::GET, reqwest::Method::POST, reqwest::Method::DELETE);
        for (method, path, again) in [
            (&post, "/identity/restore", true), (&post, "/identity/init", true), (&post, "/identity/finalize", true),
            (&get, "/identity/pending/current", true), (&get, "/bootstrap/state", true), (&post, "/auth/local", true),
            (&get, "/pair/challenge?client_id=x", true), (&post, "/pair/token", true), (&post, "/pair/device-key", true), (&get, "/pair/grant", false),
            (&post, "/payments/pay", true), (&delete, "/peers/x", true), (&post, "/something/new", true),
            (&get, "/status", false), (&get, "/identity", false), (&get, "/payments/balance", false),
            (&post, "/messages/compose", false), (&post, "/calls/renew", false),
        ] {
            let sent = http.request(method.clone(), format!("http://127.0.0.1:9/api/v1{path}")).bearer_auth("t").send().await;
            assert!(matches!(sent, Err(SendError::NotProven)));
            assert_eq!(asked.0.lock().unwrap().pop(), Some(again), "{method} {path}");
        }
    }

    /// Setup, restore and pairing send words, backup answers, device keys and proofs. Every route
    /// they name looks again whatever the method, but for plain reads under `/pair/`, and so does
    /// each such route named elsewhere whenever something is sent to it.
    #[test]
    fn every_route_that_carries_words_a_key_or_a_proof_looks_again() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        sources(&root, &mut files);
        let mut routes = std::collections::BTreeSet::new();
        for file in files {
            let name = file.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
            let all = name == "local_owner.rs" || name.starts_with("pairing/");
            for text in shipped(&std::fs::read_to_string(&file).unwrap()).split('"') {
                let named = ["/identity/", "/pair/", "/auth/", "/bootstrap/"].iter().find_map(|kind| text.find(kind))
                    .or((all && text.starts_with('/') && text.len() > 1).then_some(0));
                if let Some(at) = named { routes.insert((text[at..].to_string(), all)); }
            }
        }
        for known in ["/identity/restore", "/identity/create-pending", "/identity/finalize", "/pair/token", "/pair/device-key", "/auth/local"] {
            assert!(routes.iter().any(|(route, _)| route == known), "{known}: {routes:?}");
        }
        for (route, all) in &routes {
            let path = format!("/api/v1{route}");
            assert!(looks_again(&reqwest::Method::POST, &path), "{route}");
            // Plain reads under `/pair/` (a grant, a request to look at) are asked for often and
            // carry only the token; the challenge, which starts a proof, looks again.
            let plain_read = route.starts_with("/pair/") && !route.starts_with("/pair/challenge");
            assert!(!all || plain_read || looks_again(&reqwest::Method::GET, &path), "{route}");
        }
    }

    /// The source with the inside of strings, characters and comments blanked, line by line.
    fn code(source: &str) -> String {
        let c: Vec<char> = source.chars().collect();
        let mut out = String::with_capacity(source.len());
        let mut at = 0;
        let blank = |out: &mut String, from: usize, to: usize| out.extend(c[from..to].iter().map(|c| if *c == '\n' { '\n' } else { ' ' }));
        let find = |from: usize, end: &[char]| (from..c.len()).find(|i| c[*i..].starts_with(end)).map_or(c.len(), |i| i + end.len());
        while at < c.len() {
            let word = at > 0 && (c[at - 1].is_alphanumeric() || c[at - 1] == '_');
            let hashes = c[(at + 1).min(c.len())..].iter().take_while(|c| **c == '#').count();
            let end = if c[at..].starts_with(&['/', '/']) {
                (at..c.len()).find(|i| c[*i] == '\n').unwrap_or(c.len())
            } else if c[at..].starts_with(&['/', '*']) {
                find(at + 2, &['*', '/'])
            } else if c[at] == 'r' && c.get(at + 1 + hashes) == Some(&'"') && (!word || c[at - 1] == 'b') {
                let close: Vec<char> = std::iter::once('"').chain(std::iter::repeat_n('#', hashes)).collect();
                find(at + 2 + hashes, &close)
            } else if c[at] == '"' {
                let mut i = at + 1;
                while i < c.len() && c[i] != '"' { i += if c[i] == '\\' { 2 } else { 1 }; }
                (i + 1).min(c.len())
            } else if c[at] == '\'' && c.get(at + 1) == Some(&'\\') {
                find(at + 3, &['\''])
            } else if c[at] == '\'' && c.get(at + 2) == Some(&'\'') {
                at + 3
            } else {
                out.push(c[at]);
                at += 1;
                continue;
            };
            blank(&mut out, at, end);
            at = end;
        }
        out
    }

    /// The source as it ships: without comment lines and without items that are for tests only.
    pub(crate) fn shipped(source: &str) -> String {
        let code = code(source);
        let mut out = String::new();
        let mut lines = source.lines().zip(code.lines());
        while let Some((line, plain)) = lines.next() {
            let attr = plain.trim_start();
            // `any(windows, test)` ships on Windows: only what always needs `test` is left out.
            if !(attr.starts_with("#[cfg(test)]") || attr.starts_with("#[cfg(all(test,")) {
                if !(plain.trim().is_empty() && !line.trim().is_empty()) { out.push_str(line); out.push('\n'); }
                continue;
            }
            if attr.trim_end().ends_with(';') { continue; }
            // The item the attribute is on: to the end of its block, or of its line if it has none.
            let mut depth = 0i32;
            for (_, plain) in lines.by_ref() {
                let item = plain.trim();
                if depth == 0 && (item.is_empty() || item.starts_with("#[")) { continue; }
                depth += plain.chars().map(|c| match c { '{' | '(' | '[' => 1, '}' | ')' | ']' => -1, _ => 0 }).sum::<i32>();
                if depth <= 0 && item.ends_with(['}', ';', ',', ')']) { break; }
            }
        }
        out
    }

    #[test]
    fn shipped_source_has_no_test_item_and_keeps_what_follows_one() {
        let source = "fn a() {}\n#[cfg(test)]\nmod t {\n    const S: &str = r#\"\n}\n\"#;\n    fn hidden(\n) {\n let _ = '{'; }\nfn at_the_edge() {\n}\n}\n// said\nstruct B {\n    #[cfg(test)]\n    gone: u8,\n    kept: u8,\n}\n#[cfg(all(test, unix))] gone();\n#[cfg(any(windows, test))]\nfn c() {}\n";
        assert_eq!(shipped(source), "fn a() {}\nstruct B {\n    kept: u8,\n}\n#[cfg(any(windows, test))]\nfn c() {}\n");
    }

    fn sources(dir: &Path, found: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() { sources(&path, found); }
            else if path.extension().is_some_and(|e| e == "rs") { found.push(path); }
        }
    }

    /// Every way out of this app that is not [`BoxRequest::send`]. A new one fails here: send it
    /// through [`BoxHttp`], or list it with the reason it cannot reach the box's port.
    const OTHER_WAYS_OUT: [(&str, &str, usize, &str); 16] = [
        ("box_http.rs", "reqwest::Client", 4, "this sender"),
        ("box_http.rs", "Elsewhere", 2, "the proof of a box elsewhere"),
        ("app.rs", "BoxHttp::new(", 1, "the one sender of the app"),
        ("app.rs", "Elsewhere", 1, "a phone, which has no box of its own"),
        ("remote_access.rs", "reqwest::Client", 2, "builds the clients of this sender; sends nothing"),
        ("remote_access.rs", "TcpSocket::new", 1, "holds the port this app's own proxy will listen on"),
        ("remote_access.rs", "TcpStream::connect", 1, "the pinned transport to a box elsewhere"),
        ("tailscale_mac.rs", "TcpStream::connect", 1, "a contact's address on a shared private network, never loopback; opened and closed, nothing is sent"),
        ("control.rs", "connect_async", 1, "the live feed; its address comes from BoxHttp::socket"),
        ("control/media.rs", "connect_async", 1, "call media; its address comes from BoxHttp::socket"),
        ("jarvis/broker/local_read.rs", "TcpStream::connect", 1, "a read whose BearerToken carries the proof, asked right before"),
        ("jarvis/sandbox/model_stub.rs", "TcpStream::connect", 1, "a model on this computer, never the box"),
        ("ai.rs", "reqwest::Client", 1, "an AI service the owner chose, never the box"),
        ("ai/local.rs", "reqwest::Client", 3, "a model on this computer, never the box"),
        ("box_restart.rs", "TcpStream::connect", 1, "one bare health question to whoever took the port"),
        ("app.rs", "TcpStream::connect", 1, "opens and closes a connection to see whose it is; sends nothing"),
    ];

    #[test]
    fn a_new_sender_cannot_go_around_the_proof() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        sources(&root, &mut files);
        assert!(files.len() > 40, "the sources are read");
        let mut found = std::collections::BTreeMap::new();
        for path in files {
            let name = path.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
            if name.contains("test") { continue; }
            let source = shipped(&std::fs::read_to_string(&path).unwrap());
            for way in ["reqwest::Client", "reqwest::get(", "reqwest::blocking", "TcpStream::connect", "TcpSocket::new", "connect_async", "hyper::", "BoxHttp::new(", "Elsewhere"] {
                let count = source.matches(way).count();
                if count > 0 { found.insert((name.clone(), way), count); }
            }
            // A socket's address holds the token: only made where the proof is asked.
            for line in source.lines().filter(|l| l.contains("ws_url(") || l.contains("media_url(")) {
                assert!(line.contains(".socket(||") || line.contains("pub fn "), "{name}: {line}");
            }
            // The broker's token is never made for the box without its proof.
            for line in source.lines().filter(|l| l.contains("BearerToken::new(")) {
                assert!(line.contains(".proven_by("), "{name}: {line}");
            }
        }
        let listed: std::collections::BTreeMap<_, _> =
            OTHER_WAYS_OUT.iter().map(|(file, way, count, _)| ((file.to_string(), *way), *count)).collect();
        assert_eq!(found, listed);
    }
}
