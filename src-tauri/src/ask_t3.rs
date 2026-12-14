use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use shakmaty::{
    fen::Fen,
    san::{San, SanPlus},
    uci::UciMove,
    CastlingMode, Chess, Color, EnPassantMode, Position,
};
use specta::Type;
use tauri::Manager;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::engine::parse_fen_to_position;
use crate::error::Error;

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickEvalLine {
    pub multipv: u32,
    pub depth: u32,
    pub score_text: String,
    pub san_pv: String,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CandidateMoveEval {
    pub move_label: String,
    pub context: String,
    pub score_text: String,
    pub depth: u32,
    pub reply_lines: Vec<QuickEvalLine>,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoachHistoryTurn {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AskCoachRequest {
    pub provider: String,
    pub question: String,
    pub fen: String,
    pub parent_fen: Option<String>,
    pub move_sequence: String,
    pub current_move_label: String,
    pub opening_name: Option<String>,
    pub file_name: Option<String>,
    pub current_note: Option<String>,
    pub covered_branches: Vec<String>,
    pub history: Vec<CoachHistoryTurn>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoachAnswer {
    pub provider_used: String,
    pub answer_markdown: String,
    pub position_evals: Vec<QuickEvalLine>,
    pub candidate_evals: Vec<CandidateMoveEval>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CopyPromptResult {
    pub copied: bool,
    pub opened_app: Option<String>,
    pub snapshot_path: Option<String>,
}

fn enriched_path_env() -> String {
    let mut dirs: Vec<String> = Vec::new();
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(format!("{}/.local/bin", home));
        dirs.push(format!("{}/.cargo/bin", home));
    }
    dirs.push("/opt/homebrew/bin".to_string());
    dirs.push("/usr/local/bin".to_string());
    dirs.push("/usr/bin".to_string());
    dirs.push("/bin".to_string());
    if let Ok(existing) = std::env::var("PATH") {
        if !existing.is_empty() {
            dirs.push(existing);
        }
    }
    dirs.join(":")
}

fn find_binary_named(name: &str, extra_candidates: &[String]) -> Option<PathBuf> {
    for path in extra_candidates {
        let p = Path::new(path);
        if p.is_file() {
            return Some(p.to_path_buf());
        }
    }
    for dir in std::env::split_paths(&enriched_path_env()) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn find_stockfish_binary() -> Option<PathBuf> {
    let extra = vec![
        "/opt/homebrew/bin/stockfish".to_string(),
        "/usr/local/bin/stockfish".to_string(),
        "/usr/bin/stockfish".to_string(),
    ];
    find_binary_named("stockfish", &extra)
}

fn find_provider_binary(provider: &str) -> Option<(String, PathBuf)> {
    let home = std::env::var("HOME").unwrap_or_default();
    let specs: Vec<(&str, &str, Vec<String>)> = vec![
        (
            "agy",
            "agy",
            vec![
                format!("{}/.local/bin/agy", home),
                "/opt/homebrew/bin/agy".to_string(),
                "/usr/local/bin/agy".to_string(),
            ],
        ),
        (
            "claude",
            "claude",
            vec![
                "/opt/homebrew/bin/claude".to_string(),
                "/usr/local/bin/claude".to_string(),
                format!("{}/.local/bin/claude", home),
            ],
        ),
        (
            "codex",
            "codex",
            vec![
                "/opt/homebrew/bin/codex".to_string(),
                "/usr/local/bin/codex".to_string(),
                format!("{}/.local/bin/codex", home),
            ],
        ),
    ];

    if provider == "auto" {
        for (id, bin, extra) in specs {
            if let Some(path) = find_binary_named(bin, &extra) {
                return Some((id.to_string(), path));
            }
        }
        return None;
    }

    for (id, bin, extra) in specs {
        if id == provider {
            return find_binary_named(bin, &extra).map(|p| (id.to_string(), p));
        }
    }
    None
}

fn format_white_pov_score(turn: Color, score_type: &str, raw_value: i32) -> String {
    if score_type == "mate" {
        if raw_value == 0 {
            return match turn {
                Color::White => "-M0".to_string(),
                Color::Black => "+M0".to_string(),
            };
        }
        let white_val = match turn {
            Color::White => raw_value,
            Color::Black => raw_value.saturating_neg(),
        };
        return if white_val > 0 {
            format!("+M{}", white_val)
        } else {
            format!("-M{}", white_val.unsigned_abs())
        };
    }

    let white_val = match turn {
        Color::White => raw_value,
        Color::Black => raw_value.saturating_neg(),
    };
    let pawns = (white_val as f64) / 100.0;
    if white_val >= 0 {
        format!("+{:.2}", pawns)
    } else {
        format!("{:.2}", pawns)
    }
}

fn format_pv_as_san(start_pos: &Chess, uci_moves: &[&str], max_plies: usize) -> String {
    let mut pos = start_pos.clone();
    let mut parts: Vec<String> = Vec::new();

    for (idx, uci_str) in uci_moves.iter().take(max_plies).enumerate() {
        let Ok(uci) = UciMove::from_ascii(uci_str.as_bytes()) else {
            break;
        };
        let Ok(mv) = uci.to_move(&pos) else {
            break;
        };
        let move_num = pos.fullmoves().get();
        let turn = pos.turn();
        let san = SanPlus::from_move_and_play_unchecked(&mut pos, mv).to_string();

        match turn {
            Color::White => parts.push(format!("{}. {}", move_num, san)),
            Color::Black if idx == 0 => parts.push(format!("{}... {}", move_num, san)),
            Color::Black => parts.push(san),
        }
    }

    parts.join(" ")
}

fn parse_uci_info_line(line: &str, start_pos: &Chess) -> Option<QuickEvalLine> {
    if !line.starts_with("info ") {
        return None;
    }
    let tokens: Vec<&str> = line.split_whitespace().collect();
    if tokens.get(1) == Some(&"string") {
        return None;
    }

    let pv_idx = tokens.iter().position(|&t| t == "pv")?;
    let depth_idx = tokens.iter().position(|&t| t == "depth")?;
    let score_idx = tokens.iter().position(|&t| t == "score")?;
    if depth_idx >= pv_idx || score_idx >= pv_idx {
        return None;
    }

    let score_type = *tokens.get(score_idx + 1)?;
    if !matches!(score_type, "cp" | "mate") {
        return None;
    }

    // Reject aspiration-window bound lines (inexact score + truncated PV)
    if let Some(&bound) = tokens.get(score_idx + 3) {
        if matches!(bound, "lowerbound" | "upperbound") {
            return None;
        }
    }

    let depth: u32 = tokens.get(depth_idx + 1)?.parse().ok()?;
    let multipv: u32 = tokens[..pv_idx]
        .iter()
        .position(|&t| t == "multipv")
        .and_then(|i| tokens.get(i + 1))
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);

    let raw_score: i32 = tokens.get(score_idx + 2)?.parse().ok()?;
    let uci_moves = tokens.get(pv_idx + 1..)?;
    if uci_moves.is_empty() {
        return None;
    }

    let san_pv = format_pv_as_san(start_pos, uci_moves, 8);
    if san_pv.is_empty() {
        return None;
    }

    Some(QuickEvalLine {
        multipv,
        depth,
        score_text: format_white_pov_score(start_pos.turn(), score_type, raw_score),
        san_pv,
    })
}

fn parse_move_token(raw: &str) -> (Option<Color>, &str) {
    let trimmed = raw.trim_matches(|c: char| {
        matches!(
            c,
            ',' | ';' | ':' | '?' | '!' | '"' | '\'' | '`' | '(' | ')' | '[' | ']' | '{' | '}'
        )
    });

    let mut side_hint: Option<Color> = None;
    let mut body = trimmed;

    // Detect leading move number prefix only when followed by '.' or '…' (preserves 0-0 / 0-0-0!)
    let digit_len = body.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digit_len > 0 {
        let after_digits = &body[digit_len..];
        if let Some(rest) = after_digits.strip_prefix("...") {
            side_hint = Some(Color::Black);
            body = rest;
        } else if let Some(rest) = after_digits.strip_prefix('…') {
            side_hint = Some(Color::Black);
            body = rest;
        } else if let Some(rest) = after_digits.strip_prefix('.') {
            side_hint = Some(Color::White);
            body = rest;
        }
    } else if let Some(rest) = body.strip_prefix("...") {
        side_hint = Some(Color::Black);
        body = rest;
    } else if let Some(rest) = body.strip_prefix('…') {
        side_hint = Some(Color::Black);
        body = rest;
    }

    let cleaned = body.trim_end_matches(|c: char| matches!(c, '!' | '?' | '+' | '#' | '.' | ','));
    (side_hint, cleaned)
}

fn position_identity_key(pos: &Chess) -> String {
    let fen = Fen::from_position(pos, EnPassantMode::Legal).to_string();
    fen.split_whitespace().take(4).collect::<Vec<_>>().join(" ")
}

fn extract_legal_moves_from_question(
    question: &str,
    pos: &Chess,
    limit: usize,
    skip_resulting_key: Option<&str>,
) -> Vec<(String, Chess)> {
    let mut results = Vec::new();
    let mut seen_uci = HashSet::new();
    let mut pending_side_hint: Option<Color> = None;

    for raw_token in question.split_whitespace() {
        if results.len() >= limit {
            break;
        }
        let (token_hint, cleaned) = parse_move_token(raw_token);
        if cleaned.is_empty() {
            pending_side_hint = token_hint;
            continue;
        }
        let side_hint = token_hint.or(pending_side_hint.take());
        if let Some(hint) = side_hint {
            if hint != pos.turn() {
                continue;
            }
        }
        if cleaned.len() < 2 || cleaned.len() > 7 {
            continue;
        }

        let normalized = if cleaned.eq_ignore_ascii_case("o-o") || cleaned == "0-0" {
            "O-O".to_string()
        } else if cleaned.eq_ignore_ascii_case("o-o-o") || cleaned == "0-0-0" {
            "O-O-O".to_string()
        } else {
            cleaned.to_string()
        };

        let Ok(san) = San::from_ascii(normalized.as_bytes()) else {
            continue;
        };
        let Ok(mv) = san.to_move(pos) else {
            continue;
        };

        let uci_key = mv.to_uci(CastlingMode::Chess960).to_string();
        if !seen_uci.insert(uci_key) {
            continue;
        }

        let move_num = pos.fullmoves().get();
        let turn = pos.turn();
        let mut next_pos = pos.clone();
        let san_str = SanPlus::from_move_and_play_unchecked(&mut next_pos, mv).to_string();

        if let Some(skip_key) = skip_resulting_key {
            if position_identity_key(&next_pos) == skip_key {
                continue;
            }
        }

        let label = match turn {
            Color::White => format!("{}. {}", move_num, san_str),
            Color::Black => format!("{}... {}", move_num, san_str),
        };
        results.push((label, next_pos));
    }

    results
}

fn terminal_candidate_eval(move_label: String, context: String, next_pos: &Chess) -> CandidateMoveEval {
    let (score_text, note) = if next_pos.is_checkmate() {
        let winner_score = match next_pos.turn() {
            Color::White => "-M0",
            Color::Black => "+M0",
        };
        (winner_score.to_string(), "(Checkmate)".to_string())
    } else if next_pos.is_stalemate() {
        ("0.00".to_string(), "(Stalemate)".to_string())
    } else {
        ("0.00".to_string(), "(Draw)".to_string())
    };

    CandidateMoveEval {
        move_label,
        context,
        score_text: score_text.clone(),
        depth: 0,
        reply_lines: vec![QuickEvalLine {
            multipv: 1,
            depth: 0,
            score_text,
            san_pv: note,
        }],
    }
}

async fn run_stockfish_on_position(
    start_pos: &Chess,
    depth: u32,
    multipv: u32,
    timeout_secs: u64,
) -> Result<Vec<QuickEvalLine>, Error> {
    if start_pos.is_game_over() {
        return Ok(Vec::new());
    }

    let binary = find_stockfish_binary().ok_or_else(|| {
        Error::Io(Box::new(io::Error::new(
            io::ErrorKind::NotFound,
            "Local Stockfish binary not found (checked /opt/homebrew/bin/stockfish, /usr/local/bin/stockfish, PATH).",
        )))
    })?;

    let canonical_fen = Fen::from_position(start_pos, EnPassantMode::Legal).to_string();
    let clamped_depth = depth.clamp(8, 22);
    let clamped_multipv = multipv.clamp(1, 5);

    let mut cmd = Command::new(&binary);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let mut child = cmd.spawn()?;
    let mut stdin = child.stdin.take().ok_or(Error::NoStdin)?;
    let stdout = child.stdout.take().ok_or(Error::NoStdout)?;

    let mut reader = BufReader::new(stdout).lines();
    let mut best_lines: BTreeMap<u32, QuickEvalLine> = BTreeMap::new();

    let run_result = tokio::time::timeout(Duration::from_secs(timeout_secs), async {
        stdin.write_all(b"uci\n").await?;
        stdin.flush().await?;
        while let Some(line) = reader.next_line().await? {
            if line.trim() == "uciok" {
                break;
            }
        }

        let setup_cmds = format!(
            "setoption name Threads value 2\nsetoption name Hash value 64\nsetoption name MultiPV value {}\nisready\n",
            clamped_multipv
        );
        stdin.write_all(setup_cmds.as_bytes()).await?;
        stdin.flush().await?;
        while let Some(line) = reader.next_line().await? {
            if line.trim() == "readyok" {
                break;
            }
        }

        let go_cmds = format!("position fen {}\ngo depth {}\n", canonical_fen, clamped_depth);
        stdin.write_all(go_cmds.as_bytes()).await?;
        stdin.flush().await?;

        while let Some(line) = reader.next_line().await? {
            if let Some(parsed) = parse_uci_info_line(&line, start_pos) {
                best_lines.insert(parsed.multipv, parsed);
            } else if line.starts_with("bestmove ") {
                break;
            }
        }
        Ok::<(), io::Error>(())
    })
    .await;

    if run_result.is_err() {
        drop(stdin);
        drop(reader);
        let _ = child.kill().await;
    } else {
        let _ = tokio::time::timeout(Duration::from_secs(1), async {
            let _ = stdin.write_all(b"quit\n").await;
            let _ = stdin.flush().await;
        })
        .await;
        drop(stdin);
        let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
    }

    if let Ok(Err(io_err)) = run_result {
        return Err(Error::Io(Box::new(io_err)));
    }

    Ok(best_lines.into_values().collect())
}

fn parse_chess_fen(fen: &str) -> Result<Chess, Error> {
    parse_fen_to_position(fen.trim())
}

fn build_coach_cli_prompt(
    req: &AskCoachRequest,
    position_evals: &[QuickEvalLine],
    candidate_evals: &[CandidateMoveEval],
) -> String {
    let mut out = String::new();
    out.push_str(
        "You are a Grandmaster chess coach answering a 1500-2000 Lichess student inside En Croissant.\n\
The student ALREADY has an eval bar — they are NOT looking for superficial 'this blunders a pawn' remarks unless there is a hidden tactical refutation.\n\
They specifically want the SUBTLE, concrete chess understanding: prophylaxis, pawn structure, square control, piece harmony, bishop pair vs doubled pawns, move-order nuances, and why a 0.2-0.5 eval difference actually matters practically.\n\
\n\
STRICT RULES:\n\
1. Ground EVERY concrete move, evaluation, and tactical line strictly in the verified Stockfish 19 data below. NEVER invent illegal moves or unverified tactics.\n\
2. Answer the student's exact question directly (compare the specific moves they asked about).\n\
3. Explain the concrete positional/tactical mechanism AND give a crisp 1-sentence takeaway principle they can apply in future games.\n\
4. Keep the answer tight, clear, and scannable in Markdown (bold SAN moves, short bullets, no filler intro).\n\n",
    );

    out.push_str("=== POSITION CONTEXT ===\n");
    if let Some(opening) = &req.opening_name {
        if !opening.trim().is_empty() {
            out.push_str(&format!("Opening: {}\n", opening.trim()));
        }
    }
    if let Some(file_name) = &req.file_name {
        if !file_name.trim().is_empty() {
            out.push_str(&format!("Repertoire File: {}\n", file_name.trim()));
        }
    }
    out.push_str(&format!("Current Move: {}\n", req.current_move_label));
    out.push_str(&format!("Line Played: {}\n", req.move_sequence));
    out.push_str(&format!("FEN: {}\n", req.fen.trim()));

    if let Some(note) = &req.current_note {
        if !note.trim().is_empty() {
            out.push_str(&format!("Current Repertoire Note: {}\n", note.trim()));
        }
    }
    if !req.covered_branches.is_empty() {
        out.push_str("Covered Next Moves in Repertoire:\n");
        for b in &req.covered_branches {
            out.push_str(&format!("- {}\n", b));
        }
    }

    if !position_evals.is_empty() {
        out.push_str("\n=== VERIFIED STOCKFISH 19 LINES (CURRENT POSITION, WHITE POV) ===\n");
        for line in position_evals {
            out.push_str(&format!(
                "#{} ({}, depth {}): {}\n",
                line.multipv, line.score_text, line.depth, line.san_pv
            ));
        }
    }

    if !candidate_evals.is_empty() {
        out.push_str("\n=== VERIFIED STOCKFISH 19 CANDIDATE MOVES MENTIONED BY STUDENT ===\n");
        for cand in candidate_evals {
            out.push_str(&format!(
                "- {} [{}] -> {} (depth {})\n",
                cand.move_label, cand.context, cand.score_text, cand.depth
            ));
            for reply in &cand.reply_lines {
                out.push_str(&format!(
                    "    Reply #{} ({}): {}\n",
                    reply.multipv, reply.score_text, reply.san_pv
                ));
            }
        }
    }

    if !req.history.is_empty() {
        out.push_str("\n=== PRIOR CONVERSATION ON THIS POSITION ===\n");
        for turn in req.history.iter().rev().take(6).rev() {
            let speaker = if turn.role == "assistant" {
                "Coach"
            } else {
                "Student"
            };
            out.push_str(&format!("{}: {}\n", speaker, turn.content.trim()));
        }
    }

    out.push_str("\n=== STUDENT'S QUESTION ===\n");
    out.push_str(req.question.trim());
    out.push('\n');
    out
}

async fn run_child_with_stdin_timeout(
    mut child: tokio::process::Child,
    stdin_payload: Option<&[u8]>,
    timeout: Duration,
    label: &str,
) -> Result<std::process::Output, Error> {
    let stdin_opt = child.stdin.take();
    let payload_owned = stdin_payload.map(|b| b.to_vec());

    let run = tokio::time::timeout(timeout, async {
        let write_fut = async move {
            if let (Some(mut stdin), Some(bytes)) = (stdin_opt, payload_owned) {
                if let Err(err) = stdin.write_all(&bytes).await {
                    if err.kind() != io::ErrorKind::BrokenPipe {
                        return Err(err);
                    }
                }
                let _ = stdin.flush().await;
                drop(stdin);
            }
            Ok::<(), io::Error>(())
        };

        let (write_res, output_res) = tokio::join!(write_fut, child.wait_with_output());
        let output = output_res?;
        if output.status.success() {
            write_res?;
        }
        Ok::<std::process::Output, io::Error>(output)
    })
    .await;

    match run {
        Ok(Ok(output)) => Ok(output),
        Ok(Err(io_err)) => Err(Error::Io(Box::new(io_err))),
        Err(_) => Err(Error::Io(Box::new(io::Error::new(
            io::ErrorKind::TimedOut,
            format!("{} timed out after {}s", label, timeout.as_secs()),
        )))),
    }
}

async fn run_local_ai_cli(provider: &str, prompt: &str) -> Result<(String, String), Error> {
    let (resolved_provider, binary) = find_provider_binary(provider).ok_or_else(|| {
        Error::Io(Box::new(io::Error::new(
            io::ErrorKind::NotFound,
            format!(
                "AI CLI provider '{}' not found locally (checked agy, claude, codex in ~/.local/bin and /opt/homebrew/bin).",
                provider
            ),
        )))
    })?;

    let path_env = enriched_path_env();
    let timeout = Duration::from_secs(90);

    match resolved_provider.as_str() {
        "agy" => {
            let mut cmd = Command::new(&binary);
            cmd.env("PATH", &path_env)
                .args([
                    "--disable-slash-commands",
                    "--output-format",
                    "text",
                    "--sandbox",
                ])
                .arg(format!("--print={}", prompt))
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);

            let child = cmd.spawn()?;
            let output = run_child_with_stdin_timeout(child, None, timeout, "Antigravity CLI").await?;

            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if !output.status.success() || stdout.is_empty() {
                return Err(Error::Io(Box::new(io::Error::other(format!(
                    "Antigravity CLI failed (status {}): {}",
                    output.status,
                    if stderr.is_empty() {
                        "empty output"
                    } else {
                        &stderr
                    }
                )))));
            }
            Ok((resolved_provider, stdout))
        }
        "claude" => {
            let mut cmd = Command::new(&binary);
            cmd.env("PATH", &path_env)
                .args([
                    "-p",
                    "--output-format",
                    "text",
                    "--tools",
                    "",
                    "--no-session-persistence",
                    "--restricted",
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);

            let child = cmd.spawn()?;
            let output = run_child_with_stdin_timeout(
                child,
                Some(prompt.as_bytes()),
                timeout,
                "Claude CLI",
            )
            .await?;

            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if !output.status.success() || stdout.is_empty() {
                return Err(Error::Io(Box::new(io::Error::other(format!(
                    "Claude CLI failed (status {}): {}",
                    output.status,
                    if stderr.is_empty() {
                        "empty output"
                    } else {
                        &stderr
                    }
                )))));
            }
            Ok((resolved_provider, stdout))
        }
        "codex" => {
            let temp_out = tempfile::NamedTempFile::new()?;
            let temp_path = temp_out.path().to_path_buf();

            let mut cmd = Command::new(&binary);
            cmd.env("PATH", &path_env)
                .args([
                    "exec",
                    "--sandbox",
                    "read-only",
                    "--skip-git-repo-check",
                    "--ephemeral",
                    "--color",
                    "never",
                    "-o",
                ])
                .arg(&temp_path)
                .arg("-")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);

            let child = cmd.spawn()?;
            let output = run_child_with_stdin_timeout(
                child,
                Some(prompt.as_bytes()),
                timeout,
                "Codex CLI",
            )
            .await?;

            let from_file = tokio::fs::read_to_string(&temp_path)
                .await
                .unwrap_or_default()
                .trim()
                .to_string();
            let stdout = if !from_file.is_empty() {
                from_file
            } else {
                String::from_utf8_lossy(&output.stdout).trim().to_string()
            };
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if !output.status.success() || stdout.is_empty() {
                return Err(Error::Io(Box::new(io::Error::other(format!(
                    "Codex CLI failed (status {}): {}",
                    output.status,
                    if stderr.is_empty() {
                        "empty output"
                    } else {
                        &stderr
                    }
                )))));
            }
            Ok((resolved_provider, stdout))
        }
        other => Err(Error::Io(Box::new(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("Unsupported AI provider: {}", other),
        )))),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn quick_stockfish_eval(
    fen: String,
    depth: Option<u32>,
    multipv: Option<u32>,
) -> Result<Vec<QuickEvalLine>, Error> {
    let start_pos = parse_chess_fen(&fen)?;
    run_stockfish_on_position(&start_pos, depth.unwrap_or(18), multipv.unwrap_or(3), 10).await
}

#[tauri::command]
#[specta::specta]
pub async fn get_spar_move(
    fen: String,
    elo: u32,
    movetime_ms: Option<u32>,
) -> Result<Option<String>, Error> {
    let start_pos = parse_chess_fen(&fen)?;
    if start_pos.is_game_over() {
        return Ok(None);
    }

    let binary = find_stockfish_binary().ok_or_else(|| {
        Error::Io(Box::new(io::Error::new(
            io::ErrorKind::NotFound,
            "Local Stockfish binary not found (checked /opt/homebrew/bin/stockfish, /usr/local/bin/stockfish, PATH).",
        )))
    })?;

    let canonical_fen = Fen::from_position(&start_pos, EnPassantMode::Legal).to_string();
    let clamped_elo = elo.clamp(1320, 3190);
    let clamped_ms = movetime_ms.unwrap_or(350).clamp(100, 3000);

    let mut cmd = Command::new(&binary);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let mut child = cmd.spawn()?;
    let mut stdin = child.stdin.take().ok_or(Error::NoStdin)?;
    let stdout = child.stdout.take().ok_or(Error::NoStdout)?;

    let mut reader = BufReader::new(stdout).lines();
    let mut best_move_uci: Option<String> = None;

    let run_result = tokio::time::timeout(Duration::from_secs(8), async {
        stdin.write_all(b"uci\n").await?;
        stdin.flush().await?;
        while let Some(line) = reader.next_line().await? {
            if line.trim() == "uciok" {
                break;
            }
        }

        let setup_cmds = format!(
            "setoption name Threads value 1\nsetoption name Hash value 32\nsetoption name UCI_LimitStrength value true\nsetoption name UCI_Elo value {}\nisready\n",
            clamped_elo
        );
        stdin.write_all(setup_cmds.as_bytes()).await?;
        stdin.flush().await?;
        while let Some(line) = reader.next_line().await? {
            if line.trim() == "readyok" {
                break;
            }
        }

        let go_cmds = format!(
            "position fen {}\ngo movetime {}\n",
            canonical_fen, clamped_ms
        );
        stdin.write_all(go_cmds.as_bytes()).await?;
        stdin.flush().await?;

        while let Some(line) = reader.next_line().await? {
            if let Some(rest) = line.strip_prefix("bestmove ") {
                if let Some(token) = rest.split_whitespace().next() {
                    if token != "(none)" {
                        best_move_uci = Some(token.to_string());
                    }
                }
                break;
            }
        }
        Ok::<(), io::Error>(())
    })
    .await;

    if matches!(run_result, Err(_) | Ok(Err(_))) {
        drop(stdin);
        drop(reader);
        let _ = child.kill().await;
    } else {
        let _ = tokio::time::timeout(Duration::from_secs(1), async {
            let _ = stdin.write_all(b"quit\n").await;
            let _ = stdin.flush().await;
        })
        .await;
        drop(stdin);
        drop(reader);
        if tokio::time::timeout(Duration::from_secs(1), child.wait())
            .await
            .is_err()
        {
            let _ = child.kill().await;
        }
    }

    match run_result {
        Err(_) => {
            return Err(Error::Io(Box::new(io::Error::new(
                io::ErrorKind::TimedOut,
                "Stockfish timed out while computing a spar move.",
            ))));
        }
        Ok(Err(io_err)) => {
            return Err(Error::Io(Box::new(io_err)));
        }
        Ok(Ok(())) => {}
    }

    let uci_str = best_move_uci.ok_or_else(|| {
        Error::Io(Box::new(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "Stockfish exited without returning a bestmove.",
        )))
    })?;

    let parsed = UciMove::from_ascii(uci_str.as_bytes()).map_err(|_| {
        Error::Io(Box::new(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Engine returned invalid UCI move: {}", uci_str),
        )))
    })?;
    parsed.to_move(&start_pos).map_err(|_| {
        Error::Io(Box::new(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Engine returned illegal move for position: {}", uci_str),
        )))
    })?;
    Ok(Some(uci_str))
}

#[tauri::command]
#[specta::specta]
pub async fn list_coach_providers() -> Result<Vec<String>, Error> {
    let mut available = Vec::new();
    for id in ["agy", "claude", "codex"] {
        if find_provider_binary(id).is_some() {
            available.push(id.to_string());
        }
    }
    Ok(available)
}

#[tauri::command]
#[specta::specta]
pub async fn ask_chess_coach(request: AskCoachRequest) -> Result<CoachAnswer, Error> {
    if request.question.trim().is_empty() {
        return Err(Error::Io(Box::new(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Please enter a chess question first.",
        ))));
    }

    let current_pos = parse_chess_fen(&request.fen)?;
    let current_key = position_identity_key(&current_pos);

    let position_evals = run_stockfish_on_position(&current_pos, 18, 4, 10)
        .await
        .unwrap_or_default();

    let mut candidate_evals: Vec<CandidateMoveEval> = Vec::new();
    let max_candidates = 4usize;

    for (move_label, next_pos) in
        extract_legal_moves_from_question(&request.question, &current_pos, max_candidates, None)
    {
        if next_pos.is_game_over() {
            candidate_evals.push(terminal_candidate_eval(
                move_label,
                "from current position".to_string(),
                &next_pos,
            ));
        } else if let Ok(reply_lines) = run_stockfish_on_position(&next_pos, 16, 2, 6).await {
            if let Some(best) = reply_lines.first() {
                candidate_evals.push(CandidateMoveEval {
                    move_label,
                    context: "from current position".to_string(),
                    score_text: best.score_text.clone(),
                    depth: best.depth,
                    reply_lines,
                });
            }
        }
    }

    if candidate_evals.len() < max_candidates {
        if let Some(parent_fen_str) = &request.parent_fen {
            if let Ok(parent_pos) = parse_chess_fen(parent_fen_str) {
                let remaining = max_candidates - candidate_evals.len();
                for (move_label, next_pos) in extract_legal_moves_from_question(
                    &request.question,
                    &parent_pos,
                    remaining,
                    Some(&current_key),
                ) {
                    if next_pos.is_game_over() {
                        candidate_evals.push(terminal_candidate_eval(
                            move_label,
                            "alternative on previous move".to_string(),
                            &next_pos,
                        ));
                    } else if let Ok(reply_lines) =
                        run_stockfish_on_position(&next_pos, 16, 2, 6).await
                    {
                        if let Some(best) = reply_lines.first() {
                            candidate_evals.push(CandidateMoveEval {
                                move_label,
                                context: "alternative on previous move".to_string(),
                                score_text: best.score_text.clone(),
                                depth: best.depth,
                                reply_lines,
                            });
                        }
                    }
                }
            }
        }
    }

    let prompt = build_coach_cli_prompt(&request, &position_evals, &candidate_evals);
    let (provider_used, answer_markdown) = run_local_ai_cli(&request.provider, &prompt).await?;

    Ok(CoachAnswer {
        provider_used,
        answer_markdown,
        position_evals,
        candidate_evals,
    })
}

#[cfg(target_os = "macos")]
async fn copy_to_system_clipboard(text: &str) -> Result<(), Error> {
    let child = Command::new("/usr/bin/pbcopy")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;

    let output = run_child_with_stdin_timeout(
        child,
        Some(text.as_bytes()),
        Duration::from_secs(5),
        "pbcopy",
    )
    .await?;

    if !output.status.success() {
        return Err(Error::Io(Box::new(io::Error::other(
            "pbcopy exited with non-zero status",
        ))));
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
async fn copy_to_system_clipboard(_text: &str) -> Result<(), Error> {
    Err(Error::Io(Box::new(io::Error::new(
        io::ErrorKind::Unsupported,
        "Native clipboard helper is only configured for macOS",
    ))))
}

#[cfg(target_os = "macos")]
async fn activate_t3_code_app() -> Option<String> {
    let candidates = [
        ("/Applications/T3 Code (Nightly).app", "T3 Code (Nightly)"),
        ("/Applications/T3 Code.app", "T3 Code"),
    ];

    for (app_path, label) in candidates {
        if Path::new(app_path).exists() {
            let status = Command::new("/usr/bin/open")
                .args(["-a", app_path])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
            if matches!(status, Ok(s) if s.success()) {
                return Some(label.to_string());
            }
        }
    }
    None
}

#[cfg(not(target_os = "macos"))]
async fn activate_t3_code_app() -> Option<String> {
    None
}

#[tauri::command]
#[specta::specta]
pub async fn copy_prompt_for_t3(
    app: tauri::AppHandle,
    prompt: String,
    open_t3: bool,
) -> Result<CopyPromptResult, Error> {
    copy_to_system_clipboard(&prompt).await?;

    let snapshot_path = match app.path().document_dir() {
        Ok(doc_dir) => {
            let dir = doc_dir.join("EnCroissant");
            let path = dir.join("latest-ask-context.md");
            if tokio::fs::create_dir_all(&dir).await.is_ok()
                && tokio::fs::write(&path, prompt.as_bytes()).await.is_ok()
            {
                Some(path.to_string_lossy().to_string())
            } else {
                None
            }
        }
        Err(_) => None,
    };

    let opened_app = if open_t3 {
        activate_t3_code_app().await
    } else {
        None
    };

    Ok(CopyPromptResult {
        copied: true,
        opened_app,
        snapshot_path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_score_to_white_pov_including_mate_zero() {
        assert_eq!(format_white_pov_score(Color::White, "cp", 38), "+0.38");
        assert_eq!(format_white_pov_score(Color::Black, "cp", -47), "+0.47");
        assert_eq!(format_white_pov_score(Color::Black, "cp", 120), "-1.20");
        assert_eq!(format_white_pov_score(Color::White, "mate", 3), "+M3");
        assert_eq!(format_white_pov_score(Color::Black, "mate", 2), "-M2");
        assert_eq!(format_white_pov_score(Color::Black, "mate", -4), "+M4");
        assert_eq!(format_white_pov_score(Color::White, "mate", 0), "-M0");
        assert_eq!(format_white_pov_score(Color::Black, "mate", 0), "+M0");
    }

    #[test]
    fn rejects_bound_and_info_string_uci_lines() {
        let pos = parse_chess_fen(
            "r1bqkbnr/pp2pp1p/2p3p1/2p5/4P3/3P1N2/PPP2PPP/RNBQK2R b KQkq - 0 5",
        )
        .unwrap();
        assert!(parse_uci_info_line(
            "info depth 18 multipv 1 score cp -38 lowerbound nodes 100 pv f8g7",
            &pos
        )
        .is_none());
        assert!(parse_uci_info_line("info string NNUE evaluation using ...", &pos).is_none());
        assert!(parse_uci_info_line(
            "info depth 18 multipv 1 score cp -38 nodes 100 pv f8g7 h2h3",
            &pos
        )
        .is_some());
    }

    #[test]
    fn extracts_moves_respecting_side_hints_castling_zeros_and_skip_played() {
        let parent_pos = parse_chess_fen(
            "r1bqkbnr/pp2pp1p/2p3p1/2p5/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 5",
        )
        .unwrap();
        let current_pos = parse_chess_fen(
            "r1bqkbnr/pp2pp1p/2p3p1/2p5/4P3/3P1N2/PPP2PPP/RNBQK2R b KQkq - 0 5",
        )
        .unwrap();
        let current_key = position_identity_key(&current_pos);

        // 5.O-O (White side hint) must NOT match Black's current_pos
        let black_found = extract_legal_moves_from_question(
            "Why 5.0-0 instead of 5.d3? And what about 5...Bg4?",
            &current_pos,
            4,
            None,
        );
        assert_eq!(
            black_found.into_iter().map(|(l, _)| l).collect::<Vec<_>>(),
            vec!["5... Bg4"]
        );

        // In parent_pos, 5.0-0 matches O-O, 5.d3 is skipped (equals current_pos), 5...Bg4 ignored
        let white_found = extract_legal_moves_from_question(
            "Why 5.0-0 instead of 5.d3? And what about 5...Bg4?",
            &parent_pos,
            4,
            Some(&current_key),
        );
        assert_eq!(
            white_found.into_iter().map(|(l, _)| l).collect::<Vec<_>>(),
            vec!["5. O-O"]
        );
    }
}
