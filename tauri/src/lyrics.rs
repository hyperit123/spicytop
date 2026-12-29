//! Synced lyrics from LRCLIB (https://lrclib.net): a free, open lyrics database, no account or key. Same as lyrics.js.
use crate::net::{self, Res};
use regex::Regex;
use serde_json::{json, Value};
use std::{cmp::Ordering, collections::HashMap, sync::LazyLock, sync::Mutex};
use tauri::Url;

const API: &str = "https://lrclib.net/api";
const UA: &str = "spicytop/0.0.1 (Spotify web player wrapper)";

macro_rules! re {
    ($name:ident, $re:literal) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($re).unwrap());
    };
}
re!(STAMP, r"\[(\d+):(\d+(?:\.\d+)?)\]");
re!(TAGS, r"\[[^\]]*\]");
re!(BRACKETS, r"\s*[(\[].*?[)\]]\s*");
re!(NOT_WORD, r"[^\p{L}\p{N}]+");
re!(ARTISTS, r"(?i),\s*|\s+&\s+|\s+feat\.?\s+");

fn get(path: &str, params: &[(&str, &str)]) -> Res<Option<Value>> {
    let url = Url::parse_with_params(&format!("{API}/{path}"), params)?;
    net::json(url.as_str(), &[("User-Agent", UA), ("Lrclib-Client", UA)]).map_err(|e| format!("LRCLIB: {e}").into())
}

/// "[01:02.34] text" -> { t: ms, text }, sorted. A line can carry several timestamps.
fn parse_lrc(lrc: &str) -> Vec<Value> {
    let mut out: Vec<(i64, String)> = vec![];
    for raw in lrc.lines() {
        let text = TAGS.replace_all(raw, "").trim().to_string();
        for m in STAMP.captures_iter(raw) {
            let (min, sec): (f64, f64) = (m[1].parse().unwrap_or(0.0), m[2].parse().unwrap_or(0.0));
            out.push((((min * 60.0 + sec) * 1000.0).round() as i64, text.clone()));
        }
    }
    out.sort_by_key(|l| l.0);
    out.into_iter().map(|(t, text)| json!({ "t": t, "text": text })).collect()
}

fn norm(s: &str) -> String {
    let s = s.to_lowercase();
    NOT_WORD.replace_all(&BRACKETS.replace_all(&s, " "), " ").trim().to_string()
}

fn shape(r: &Value) -> Option<Value> {
    if r["instrumental"] == true {
        return Some(json!({ "kind": "instrumental" }));
    }
    let lines = parse_lrc(r["syncedLyrics"].as_str().unwrap_or(""));
    if !lines.is_empty() {
        return Some(json!({ "kind": "synced", "lines": lines }));
    }
    let plain = r["plainLyrics"].as_str().filter(|p| !p.is_empty())?;
    Some(json!({ "kind": "plain", "lines": plain.lines().map(|l| json!({ "text": l.trim() })).collect::<Vec<_>>() }))
}

/// The search result that fits best: the same title and artist, synced before plain, then the closest duration
fn best<'a>(found: &'a [Value], title: &str, artist: &str, secs: Option<f64>) -> Option<&'a Value> {
    let (t, a) = (norm(title), norm(artist));
    let mut scored: Vec<(bool, f64, &Value)> = found
        .iter()
        .filter(|r| {
            let (rt, ra) = (norm(r["trackName"].as_str().unwrap_or("")), norm(r["artistName"].as_str().unwrap_or("")));
            (rt.starts_with(&t) || t.starts_with(&rt)) && (a.is_empty() || ra.contains(&a) || a.contains(&ra))
        })
        .map(|r| {
            let plain = r["syncedLyrics"].as_str().unwrap_or("").is_empty();
            (plain, secs.map_or(0.0, |s| (r["duration"].as_f64().unwrap_or(0.0) - s).abs()), r)
        })
        .filter(|x| x.1 <= 5.0)
        .collect();
    scored.sort_by(|x, y| x.0.cmp(&y.0).then(x.1.partial_cmp(&y.1).unwrap_or(Ordering::Equal)));
    scored.first().map(|x| x.2)
}

fn lookup(track: &Value) -> Res<Value> {
    let field = |k: &str| track[k].as_str().unwrap_or("").trim().to_string();
    let (title, artist, album) = (field("title"), field("artist"), field("album"));
    let none = json!({ "kind": "none" });
    if title.is_empty() {
        return Ok(none);
    }
    let artist = ARTISTS.split(&artist).next().unwrap_or("").to_string();
    let secs = track["durationMs"].as_f64().map(|ms| (ms / 1000.0).round()).filter(|s| *s > 0.0);

    // 1. exact match (LRCLIB allows ±2 s on duration)
    if let Some(s) = secs {
        let exact = get("get", &[("track_name", &title), ("artist_name", &artist), ("album_name", &album), ("duration", &s.to_string())])?;
        if let Some(got) = exact.as_ref().and_then(shape) {
            return Ok(got);
        }
    }
    // 2. search
    let found = get("search", &[("track_name", &title), ("artist_name", &artist)])?;
    let found = found.as_ref().and_then(Value::as_array).cloned().unwrap_or_default();
    Ok(best(&found, &title, &artist, secs).and_then(shape).unwrap_or(none))
}

static CACHE: LazyLock<Mutex<HashMap<String, Value>>> = LazyLock::new(Default::default); // also "not found"

pub fn for_track(track: &Value) -> Value {
    let key = json!([track["title"], track["artist"], track["album"], track["durationMs"].as_f64().map(|d| (d / 1000.0).round())]).to_string();
    if let Some(hit) = CACHE.lock().unwrap().get(&key) {
        return hit.clone();
    }
    match lookup(track) {
        Ok(v) => {
            let mut cache = CACHE.lock().unwrap();
            if cache.len() > 300 {
                cache.clear();
            }
            cache.insert(key, v.clone());
            v
        }
        Err(e) => json!({ "kind": "error", "message": e.to_string() }), // not cached: retry next time
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lrc() {
        let got = parse_lrc("[ar:Someone]\n[00:12.50][01:02.34] La la \r\n[00:01]First\n[00:20.00]\nno stamp");
        assert_eq!(json!(got), json!([{"t":1000,"text":"First"},{"t":12500,"text":"La la"},{"t":20000,"text":""},{"t":62340,"text":"La la"}]));
        assert_eq!(norm("Héllo (feat. X) - World [Live]!"), "héllo world");
    }

    #[test]
    fn picks_the_right_song() {
        let r = |title: &str, d: f64, synced: &str| json!({ "trackName": title, "artistName": "The Band", "duration": d, "syncedLyrics": synced, "plainLyrics": "x" });
        let found = [r("Other", 100.0, "[00:01]a"), r("Song", 100.0, ""), r("Song (Remastered)", 103.0, "[00:01]b"), r("Song", 120.0, "[00:01]c")];
        assert_eq!(best(&found, "Song", "The Band", Some(100.0)).unwrap()["duration"], 103.0);
        assert!(best(&found, "Song", "Someone Else", Some(100.0)).is_none());
        assert_eq!(shape(&json!({ "instrumental": true })).unwrap()["kind"], "instrumental");
        assert_eq!(shape(&found[1]).unwrap()["kind"], "plain");
    }
}
