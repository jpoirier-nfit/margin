//! Read-only search: fuzzy file names and file contents under a root.

use crate::fs_ops::walker;
use crate::hidden::Matcher;
use regex::RegexBuilder;
use serde::Serialize;
use std::{fs, io::Read, path::Path};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8 * 1024;
const DEFAULT_CONTENT_LIMIT: usize = 300;
const MAX_HITS_PER_FILE: usize = 20;
const SNIPPET_CHARS: usize = 200;
const SNIPPET_LEAD: usize = 60;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct NameHit {
    pub path: String,
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub score: i32,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct ContentHit {
    pub path: String,
    pub rel_path: String,
    /// 1-based.
    pub line: usize,
    /// Byte offsets of the match within `snippet`.
    pub col_start: usize,
    pub col_end: usize,
    pub snippet: String,
}

fn is_separator(c: char) -> bool {
    !c.is_alphanumeric()
}

/// Scores `query` as a case-insensitive subsequence of `text`; `None` when it is not one.
fn subsequence_score(query: &[char], text: &[char]) -> Option<i32> {
    let mut score = 0;
    let mut qi = 0;
    let mut last: Option<usize> = None;
    for (ti, &tc) in text.iter().enumerate() {
        if qi == query.len() {
            break;
        }
        if tc.to_lowercase().ne(query[qi].to_lowercase()) {
            continue;
        }
        score += 1;
        if last.is_some_and(|l| l + 1 == ti) {
            score += 8;
        }
        let word_start = ti == 0
            || is_separator(text[ti - 1])
            || (tc.is_uppercase() && text[ti - 1].is_lowercase());
        if word_start {
            score += 6;
        }
        if let Some(l) = last {
            score -= (ti - l - 1).min(5) as i32;
        }
        last = Some(ti);
        qi += 1;
    }
    (qi == query.len()).then_some(score)
}

/// Fuzzy score of `query` against a relative path. Matches in the basename rank above matches
/// spread across directories; shorter paths rank above longer ones.
pub fn score_path(query: &str, rel_path: &str) -> Option<i32> {
    let q: Vec<char> = query.chars().filter(|c| !c.is_whitespace()).collect();
    if q.is_empty() {
        return None;
    }
    let full: Vec<char> = rel_path.chars().collect();
    let base_start = rel_path.rfind('/').map_or(0, |i| rel_path[..=i].chars().count());
    let in_path = subsequence_score(&q, &full);
    let in_base = subsequence_score(&q, &full[base_start..]).map(|s| s + 40);
    let best = in_path.into_iter().chain(in_base).max()?;
    Some(best * 4 - (full.len() as i32 / 8))
}

pub fn search_names(
    root: &str,
    query: &str,
    limit: usize,
    respect_ignore: bool,
    hide: &Matcher,
) -> Result<Vec<NameHit>, String> {
    let root_path = Path::new(root);
    if !root_path.is_dir() {
        return Err(format!("{root}: not a directory"));
    }
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }
    let mut hits: Vec<NameHit> = walker(root_path, respect_ignore)
        .filter_entry(|e| e.file_name() != ".git" && e.file_name() != "node_modules")
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.depth() > 0)
        .filter_map(|e| {
            let rel = e.path().strip_prefix(root_path).ok()?.to_string_lossy().into_owned();
            if hide.is_hidden_rel(&rel, e.file_type().is_some_and(|t| t.is_dir())) {
                return None;
            }
            let score = score_path(query, &rel)?;
            Some(NameHit {
                path: e.path().to_string_lossy().into_owned(),
                name: e.file_name().to_string_lossy().into_owned(),
                rel_path: rel,
                is_dir: e.file_type().is_some_and(|t| t.is_dir()),
                score,
            })
        })
        .collect();
    hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.rel_path.cmp(&b.rel_path)));
    hits.truncate(limit);
    Ok(hits)
}

fn floor_boundary(s: &str, mut i: usize) -> usize {
    while !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn ceil_boundary(s: &str, mut i: usize) -> usize {
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i.min(s.len())
}

/// The line trimmed to about `SNIPPET_CHARS` bytes around the match, with the match offsets
/// re-based onto the returned text.
fn snippet(line: &str, start: usize, end: usize) -> (String, usize, usize) {
    let line = line.trim_end_matches('\r');
    let from = if line.len() <= SNIPPET_CHARS {
        0
    } else {
        floor_boundary(line, start.saturating_sub(SNIPPET_LEAD))
    };
    let to = ceil_boundary(line, (from + SNIPPET_CHARS).min(line.len()));
    let text = &line[from..to];
    let lead = text.len() - text.trim_start().len();
    let text = text.trim();
    let rebase = |o: usize| o.saturating_sub(from).saturating_sub(lead).min(text.len());
    (text.to_string(), rebase(start), rebase(end))
}

fn looks_binary(head: &[u8]) -> bool {
    head.contains(&0)
}

fn read_searchable(path: &Path) -> Option<String> {
    let md = fs::metadata(path).ok()?;
    if md.len() > MAX_FILE_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(md.len() as usize);
    fs::File::open(path).ok()?.read_to_end(&mut bytes).ok()?;
    if looks_binary(&bytes[..bytes.len().min(BINARY_SNIFF_BYTES)]) {
        return None;
    }
    Some(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

#[allow(clippy::too_many_arguments)]
pub fn search_contents(
    root: &str,
    query: &str,
    regex: bool,
    case_sensitive: bool,
    limit: usize,
    respect_ignore: bool,
    hide: &Matcher,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<ContentHit>, String> {
    let root_path = Path::new(root);
    if !root_path.is_dir() {
        return Err(format!("{root}: not a directory"));
    }
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let pattern = if regex { query.to_string() } else { regex::escape(query) };
    let re = RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| format!("invalid regex: {e}"))?;
    let limit = if limit == 0 { DEFAULT_CONTENT_LIMIT } else { limit };

    let mut hits = Vec::new();
    let files = walker(root_path, respect_ignore)
        .sort_by_file_path(|a, b| a.cmp(b))
        .filter_entry(|e| e.file_name() != ".git" && e.file_name() != "node_modules")
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()));
    for entry in files {
        if cancelled() {
            return Ok(hits);
        }
        if !hide.is_empty()
            && entry.path().strip_prefix(root_path).is_ok_and(|p| hide.is_hidden_rel(&p.to_string_lossy(), false))
        {
            continue;
        }
        let Some(text) = read_searchable(entry.path()) else { continue };
        // A literal has no anchors, so a file without it has no matching line: one scan rules it out.
        if !regex && !re.is_match(&text) {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(root_path)
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let mut in_file = 0;
        for (i, line) in text.lines().enumerate() {
            let Some(m) = re.find(line) else { continue };
            let (snip, col_start, col_end) = snippet(line, m.start(), m.end());
            hits.push(ContentHit {
                path: entry.path().to_string_lossy().into_owned(),
                rel_path: rel.clone(),
                line: i + 1,
                col_start,
                col_end,
                snippet: snip,
            });
            in_file += 1;
            if hits.len() >= limit {
                return Ok(hits);
            }
            if in_file >= MAX_HITS_PER_FILE {
                break;
            }
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn write(dir: &TempDir, rel: &str, content: &[u8]) {
        let p = dir.path().join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, content).unwrap();
    }

    fn root(dir: &TempDir) -> String {
        dir.path().to_string_lossy().into_owned()
    }

    fn rels(hits: &[NameHit]) -> Vec<&str> {
        hits.iter().map(|h| h.rel_path.as_str()).collect()
    }

    #[test]
    fn score_path_ranks_basename_match_above_scattered_deep_path() {
        let base = score_path("main", "src/main.rs").unwrap();
        let deep = score_path("main", "m/a/i/n/other.rs").unwrap();
        assert!(base > deep, "{base} vs {deep}");
    }

    #[test]
    fn score_path_rejects_non_subsequence_and_ignores_case() {
        assert_eq!(score_path("xyz", "src/main.rs"), None);
        assert!(score_path("HEADER", "src/components/header.tsx").is_some());
    }

    #[test]
    fn score_path_prefers_consecutive_and_word_start_matches() {
        let consecutive = score_path("head", "src/header.tsx").unwrap();
        let scattered = score_path("head", "src/hxexaxd.tsx").unwrap();
        assert!(consecutive > scattered);
        let word = score_path("ct", "src/card_table.rs").unwrap();
        let mid = score_path("ct", "src/axcxt.rs").unwrap();
        assert!(word > mid, "{word} vs {mid}");
    }

    #[test]
    fn search_names_orders_best_match_first_and_includes_dirs() {
        let d = TempDir::new().unwrap();
        write(&d, "src/components/Header.tsx", b"x");
        write(&d, "a/h/e/a/d/e/r/notes.txt", b"x");
        write(&d, "header/readme.md", b"x");
        let hits = search_names(&root(&d), "header", 10, true, &Matcher::none()).unwrap();
        let top: Vec<&str> = hits.iter().take(2).map(|h| h.name.as_str()).collect();
        assert!(top.contains(&"Header.tsx") && top.contains(&"header"), "{top:?}");
        assert!(hits.iter().any(|h| h.is_dir && h.name == "header"));
        assert_eq!(hits.last().unwrap().name, "notes.txt");
    }

    #[test]
    fn search_names_applies_limit() {
        let d = TempDir::new().unwrap();
        for i in 0..5 {
            write(&d, &format!("f{i}.txt"), b"x");
        }
        assert_eq!(search_names(&root(&d), "f", 3, true, &Matcher::none()).unwrap().len(), 3);
    }

    #[test]
    fn search_names_skips_git_and_node_modules_and_respects_gitignore() {
        let d = TempDir::new().unwrap();
        write(&d, ".git/config", b"x");
        write(&d, "node_modules/pkg/target.js", b"x");
        write(&d, ".gitignore", b"ignored.txt\n");
        write(&d, "ignored.txt", b"x");
        write(&d, "target.txt", b"x");
        let on = search_names(&root(&d), "target", 50, true, &Matcher::none()).unwrap();
        assert_eq!(rels(&on), vec!["target.txt"]);
        let off = search_names(&root(&d), "ignored", 50, false, &Matcher::none()).unwrap();
        assert_eq!(rels(&off), vec!["ignored.txt"]);
    }

    #[test]
    fn search_names_returns_nothing_for_blank_query() {
        let d = TempDir::new().unwrap();
        write(&d, "a.txt", b"x");
        assert!(search_names(&root(&d), "  ", 10, true, &Matcher::none()).unwrap().is_empty());
    }

    #[test]
    fn search_contents_skips_binary_files() {
        let d = TempDir::new().unwrap();
        write(&d, "bin.dat", b"needle\0needle");
        write(&d, "text.txt", b"a needle here\n");
        let hits = search_contents(&root(&d), "needle", false, false, 0, true, &Matcher::none(), &|| false).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].rel_path, "text.txt");
        assert_eq!(hits[0].line, 1);
    }

    #[test]
    fn search_contents_skips_files_over_size_cap() {
        let d = TempDir::new().unwrap();
        let mut big = vec![b'a'; (MAX_FILE_BYTES + 1) as usize];
        big.extend_from_slice(b"\nneedle\n");
        write(&d, "big.txt", &big);
        write(&d, "small.txt", b"needle\n");
        let hits = search_contents(&root(&d), "needle", false, false, 0, true, &Matcher::none(), &|| false).unwrap();
        assert_eq!(hits.iter().map(|h| h.rel_path.as_str()).collect::<Vec<_>>(), vec!["small.txt"]);
    }

    #[test]
    fn search_contents_respects_gitignore_and_skips_git_dir() {
        let d = TempDir::new().unwrap();
        write(&d, ".git/config", b"needle\n");
        write(&d, ".gitignore", b"out.txt\n");
        write(&d, "out.txt", b"needle\n");
        write(&d, "keep.txt", b"needle\n");
        let on = search_contents(&root(&d), "needle", false, false, 0, true, &Matcher::none(), &|| false).unwrap();
        assert_eq!(on.len(), 1);
        let off = search_contents(&root(&d), "needle", false, false, 0, false, &Matcher::none(), &|| false).unwrap();
        assert_eq!(off.len(), 2);
    }

    #[test]
    fn search_contents_treats_query_literally_unless_regex() {
        let d = TempDir::new().unwrap();
        write(&d, "a.txt", b"foo.bar\nfooXbar\n");
        let literal = search_contents(&root(&d), "foo.bar", false, false, 0, true, &Matcher::none(), &|| false).unwrap();
        assert_eq!(literal.len(), 1);
        assert_eq!(literal[0].line, 1);
        let re = search_contents(&root(&d), "foo.bar", true, false, 0, true, &Matcher::none(), &|| false).unwrap();
        assert_eq!(re.len(), 2);
    }

    #[test]
    fn search_contents_honours_case_sensitivity() {
        let d = TempDir::new().unwrap();
        write(&d, "a.txt", b"Needle\nneedle\n");
        let insensitive = search_contents(&root(&d), "needle", false, false, 0, true, &Matcher::none(), &|| false).unwrap();
        assert_eq!(insensitive.len(), 2);
        let sensitive = search_contents(&root(&d), "needle", false, true, 0, true, &Matcher::none(), &|| false).unwrap();
        assert_eq!(sensitive.len(), 1);
        assert_eq!(sensitive[0].line, 2);
    }

    #[test]
    fn search_contents_caps_hits_per_file() {
        let d = TempDir::new().unwrap();
        write(&d, "a.txt", "needle\n".repeat(50).as_bytes());
        write(&d, "b.txt", b"needle\n");
        let hits = search_contents(&root(&d), "needle", false, false, 0, true, &Matcher::none(), &|| false).unwrap();
        assert_eq!(hits.iter().filter(|h| h.rel_path == "a.txt").count(), MAX_HITS_PER_FILE);
        assert_eq!(hits.iter().filter(|h| h.rel_path == "b.txt").count(), 1);
    }

    #[test]
    fn search_contents_stops_at_limit() {
        let d = TempDir::new().unwrap();
        for i in 0..5 {
            write(&d, &format!("f{i}.txt"), b"needle\nneedle\n");
        }
        assert_eq!(search_contents(&root(&d), "needle", false, false, 4, true, &Matcher::none(), &|| false).unwrap().len(), 4);
    }

    #[test]
    fn search_contents_stops_walking_once_cancelled() {
        let d = TempDir::new().unwrap();
        for i in 0..5 {
            write(&d, &format!("f{i}.txt"), b"needle\n");
        }
        let seen = std::cell::Cell::new(0);
        let cancel_after_two = || {
            seen.set(seen.get() + 1);
            seen.get() > 2
        };
        let hits = search_contents(&root(&d), "needle", false, false, 0, true, &Matcher::none(), &cancel_after_two).unwrap();
        assert_eq!(hits.len(), 2);
    }

    #[test]
    fn search_contents_literal_query_matches_per_line_across_files() {
        let d = TempDir::new().unwrap();
        write(&d, "a.txt", b"first\nNeedle here\nlast\n");
        write(&d, "b.txt", b"nothing\n");
        let hits = search_contents(&root(&d), "needle", false, false, 0, true, &Matcher::none(), &|| false).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!((hits[0].rel_path.as_str(), hits[0].line), ("a.txt", 2));
    }

    #[test]
    fn search_contents_returns_clear_error_for_invalid_regex() {
        let d = TempDir::new().unwrap();
        let err = search_contents(&root(&d), "(unclosed", true, false, 0, true, &Matcher::none(), &|| false).unwrap_err();
        assert!(err.starts_with("invalid regex"), "{err}");
    }

    #[test]
    fn search_contents_reports_offsets_within_trimmed_snippet() {
        let d = TempDir::new().unwrap();
        write(&d, "a.txt", b"    let needle = 1;\n");
        let hit = &search_contents(&root(&d), "needle", false, false, 0, true, &Matcher::none(), &|| false).unwrap()[0];
        assert_eq!(hit.snippet, "let needle = 1;");
        assert_eq!(&hit.snippet[hit.col_start..hit.col_end], "needle");
    }

    #[test]
    fn search_contents_trims_long_lines_around_the_match() {
        let d = TempDir::new().unwrap();
        let line = format!("{}needle{}\n", "a".repeat(500), "b".repeat(500));
        write(&d, "a.txt", line.as_bytes());
        let hit = &search_contents(&root(&d), "needle", false, false, 0, true, &Matcher::none(), &|| false).unwrap()[0];
        assert!(hit.snippet.len() <= SNIPPET_CHARS);
        assert_eq!(&hit.snippet[hit.col_start..hit.col_end], "needle");
    }

    #[test]
    fn snippet_does_not_split_multibyte_characters() {
        let line = format!("{}needle{}", "é".repeat(300), "é".repeat(300));
        let start = line.find("needle").unwrap();
        let (s, a, b) = snippet(&line, start, start + 6);
        assert_eq!(&s[a..b], "needle");
    }

    #[test]
    fn search_omits_hidden_files_but_keeps_look_alikes() {
        let d = TempDir::new().unwrap();
        write(&d, ".DS_Store", b"needle");
        write(&d, "ds_store.md", b"needle");
        write(&d, "pkg/__pycache__/needle.pyc", b"needle");
        let hide = Matcher::from_spec(&crate::hidden::Spec::defaults());
        let names = search_names(&root(&d), "s_store", 10, true, &hide).unwrap();
        assert_eq!(rels(&names), vec!["ds_store.md"]);
        let hits = search_contents(&root(&d), "needle", false, false, 0, true, &hide, &|| false).unwrap();
        assert_eq!(hits.iter().map(|h| h.rel_path.as_str()).collect::<Vec<_>>(), vec!["ds_store.md"]);
    }
}
