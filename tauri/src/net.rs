//! Downloads. Everything that comes in is untrusted: only https, a size limit, and never this computer or its network.
use serde_json::{json, Value};
use std::{sync::LazyLock, time::Duration};
use tauri::Url;
use ureq::{
    http::Request,
    tls::{RootCerts, TlsConfig, TlsProvider},
    Agent,
};

pub type Res<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub const UA: &str = "spicytop";
const FETCH_HOSTS: [&str; 2] = ["raw.githubusercontent.com", "cdn.jsdelivr.net"];
pub const MAX_BYTES: u64 = 2 * 1024 * 1024;

fn agent(redirects: u32) -> Agent {
    Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(15)))
        .http_status_as_error(false)
        .max_redirects(redirects)
        .tls_config(TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build())
        .build()
        .into()
}
static FOLLOW: LazyLock<Agent> = LazyLock::new(|| agent(5));
static DIRECT: LazyLock<Agent> = LazyLock::new(|| agent(0));

/// Loopback, LAN, link-local, IPv6 literals, *.local and the like
pub fn is_private_host(host: &str) -> bool {
    let h = host.to_lowercase();
    if h.starts_with('[') || h.contains(':') {
        return true;
    }
    if let Ok(ip) = h.parse::<std::net::Ipv4Addr>() {
        let [a, b, ..] = ip.octets();
        return ip.is_private() || ip.is_loopback() || ip.is_link_local() || a == 0 || (a == 100 && (64..128).contains(&b)) || a >= 224;
    }
    let ends = [".localhost", ".local", ".internal", ".lan", ".home", ".home.arpa", ".corp", ".intranet"];
    !h.contains('.') || ends.iter().any(|e| h.ends_with(e))
}

/// Spotify's own hosts
pub fn is_spotify(host: &str) -> bool {
    ["spotify.com", "spotifycdn.com", "scdn.co", "spotilocal.com"].iter().any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

#[derive(Default, Clone, Copy)]
pub struct Opts {
    pub github: bool,
    /// Some authors keep their theme's CSS on their own site and point to it from the manifest. Any public https host is fine
    /// for that, without redirects.
    pub any_host: bool,
    pub max: Option<u64>,
}

pub fn text(url: &str, o: Opts) -> Res<String> {
    let u = Url::parse(url)?;
    let host = u.host_str().unwrap_or("");
    let listed = u.port().is_none() && (FETCH_HOSTS.contains(&host) || (o.github && host == "api.github.com"));
    if u.scheme() != "https" || !(listed || (o.any_host && u.port().is_none() && !is_private_host(host))) {
        return Err(format!("Blocked host: {host}").into());
    }
    let accept = if o.github { "application/vnd.github+json" } else { "*/*" };
    let mut res = (if listed { &FOLLOW } else { &DIRECT }).get(url).header("User-Agent", UA).header("Accept", accept).call()?;
    let status = res.status().as_u16();
    if !res.status().is_success() {
        let out = res.headers().get("x-ratelimit-remaining").is_some_and(|v| v == "0");
        return Err(if out && (status == 403 || status == 429) {
            "GitHub rate limit hit (10 searches/min). Wait a minute and retry.".into()
        } else {
            format!("HTTP {status} for {}", u.path()).into()
        });
    }
    let bytes = res.body_mut().with_config().limit(o.max.unwrap_or(MAX_BYTES)).read_to_vec().map_err(|e| match e {
        ureq::Error::BodyExceedsLimit(_) => "File too large".into(),
        e => e.to_string(),
    })?;
    Ok(String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}').to_string())
}

/// A JSON API: None for 404
pub fn json(url: &str, headers: &[(&str, &str)]) -> Res<Option<Value>> {
    let mut req = FOLLOW.get(url);
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let mut res = req.call()?;
    match res.status().as_u16() {
        404 => Ok(None),
        200..=299 => Ok(Some(serde_json::from_reader(res.body_mut().with_config().limit(MAX_BYTES).reader())?)),
        s => Err(format!("HTTP {s}").into()),
    }
}

/// A big file, straight to the disk. `progress` gets the bytes so far.
pub fn download(url: &str, to: &std::path::Path, size: u64, mut progress: impl FnMut(u64)) -> Res<()> {
    use std::io::{Read, Write};
    let mut res = FOLLOW.get(url).config().timeout_global(Some(Duration::from_secs(20 * 60))).build().header("User-Agent", UA).call()?;
    if !res.status().is_success() {
        return Err(format!("GitHub answered HTTP {}", res.status().as_u16()).into());
    }
    let (mut from, mut file) = (res.body_mut().with_config().limit(size + 1).reader(), std::fs::File::create(to)?);
    let (mut part, mut done) = (vec![0; 1 << 16], 0);
    loop {
        let n = from.read(&mut part)?;
        if n == 0 {
            return Ok(file.sync_all()?);
        }
        file.write_all(&part[..n])?;
        done += n as u64;
        progress(done);
    }
}

/// Is there a way to this site right now? What it answers doesn't matter.
pub fn reachable(url: &str) -> bool {
    DIRECT.head(url).call().is_ok()
}

/// A request an extension made to somebody else's server and that the browser refused: these usually only allow Spotify's desktop app.
/// Without cookies, and not to Spotify itself or a private host, also not after a redirect.
pub fn for_extension(req: &Value) -> Res<Value> {
    use base64::{prelude::BASE64_STANDARD, Engine};
    let mut url = Url::parse(req["url"].as_str().unwrap_or(""))?;
    let mut method = req["method"].as_str().unwrap_or("GET").to_string();
    let mut body = BASE64_STANDARD.decode(req["body"].as_str().unwrap_or(""))?;
    for _ in 0..6 {
        let host = url.host_str().unwrap_or("").to_string();
        if url.scheme() != "https" || is_private_host(&host) || is_spotify(&host) {
            return Err(format!("Blocked host: {host}").into());
        }
        let mut r = Request::builder().method(method.as_str()).uri(url.as_str()).header("Origin", "https://open.spotify.com");
        for h in req["headers"].as_array().into_iter().flatten() {
            if let (Some(k), Some(v)) = (h[0].as_str(), h[1].as_str()) {
                r = r.header(k, v);
            }
        }
        let mut res = if body.is_empty() { DIRECT.run(r.body(())?)? } else { DIRECT.run(r.body(&body[..])?)? };
        let status = res.status().as_u16();
        let to = res.headers().get("location").and_then(|l| l.to_str().ok()).map(|l| url.join(l));
        if let (301..=303 | 307 | 308, Some(to)) = (status, to) {
            url = to?;
            if status < 307 && method != "HEAD" {
                method = "GET".into();
                body.clear();
            }
            continue;
        }
        let headers: Vec<_> = res.headers().iter().filter_map(|(k, v)| Some([k.as_str().to_string(), v.to_str().ok()?.to_string()])).collect();
        let bytes = res.body_mut().with_config().limit(32 * 1024 * 1024).read_to_vec()?;
        return Ok(json!({ "url": url.as_str(), "status": status, "headers": headers, "body": BASE64_STANDARD.encode(bytes) }));
    }
    Err("Too many redirects".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts() {
        for h in ["localhost", "router.lan", "127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.1", "100.64.0.1", "169.254.1.1", "0.0.0.0", "[::1]", "nas", "x.home.arpa"] {
            assert!(is_private_host(h), "{h}");
        }
        for h in ["example.com", "8.8.8.8", "172.32.0.1", "local.example.com"] {
            assert!(!is_private_host(h), "{h}");
        }
        assert!(is_spotify("api.spotify.com") && is_spotify("i.scdn.co") && !is_spotify("evilspotify.com"));
        assert!(text("http://raw.githubusercontent.com/x", Opts::default()).is_err());
        assert!(text("https://example.com/x", Opts::default()).unwrap_err().to_string().contains("Blocked"));
        assert!(for_extension(&json!({ "url": "https://api.spotify.com/v1/me" })).unwrap_err().to_string().contains("Blocked"));
        assert!(for_extension(&json!({ "url": "https://192.168.0.1/" })).unwrap_err().to_string().contains("Blocked"));
    }
}
