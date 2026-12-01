//! Read-only access to Proton Mail Bridge over local IMAP.
//!
//! Folders are opened with EXAMINE (read-only) and everything is read with
//! BODY.PEEK, so nothing is marked as read. The list only needs headers; a
//! whole email is read only when you open its next step.
//!
//! The writes are moves, and nothing else: `move_messages` between the
//! inbox, Archive and your own folders (Sort and Archive), `trash_messages`
//! into the bin and `restore_messages` back out of it (Delete and its Undo).
//! Nothing is ever deleted for good: Proton empties its own bin.
//! Parsing happens in TypeScript (src/core/headers.ts), where it's tested.
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

use chrono::{Duration as Days, Utc};
use native_tls::{TlsConnector, TlsStream};
use serde::Serialize;

use crate::settings::Settings;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RawMessage {
    pub uid: u32,
    pub headers: String,
    pub internal_date: String,
}

#[derive(Serialize)]
pub struct MailBatch {
    pub inbox: Vec<RawMessage>,
    pub sent: Vec<RawMessage>,
}

type Session = imap::Session<TlsStream<TcpStream>>;

const TIMEOUT: Duration = Duration::from_secs(20);
/// More than this in one folder is not "emails you're avoiding", it's an archive.
const MAX_PER_FOLDER: usize = 2000;

/// Bridge only ever listens on this PC. Refusing anything else keeps mail
/// (and the relaxed certificate check below) off the network.
fn is_local(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
}

fn connect(s: &Settings, password: &str) -> Result<Session, String> {
    if !is_local(&s.host) {
        return Err("Next Step only connects to Bridge on this PC (127.0.0.1 or localhost).".into());
    }
    if s.bridge_user.is_empty() {
        return Err("Add your Bridge username in Settings.".into());
    }
    let addr = (s.host.as_str(), s.port)
        .to_socket_addrs()
        .map_err(|e| format!("Couldn't find Bridge at {}:{}: {e}", s.host, s.port))?
        .next()
        .ok_or("Couldn't find Bridge's address.")?;
    let stream = TcpStream::connect_timeout(&addr, TIMEOUT).map_err(|_| "Couldn't reach Bridge. Is Proton Mail Bridge running?".to_string())?;
    stream.set_read_timeout(Some(TIMEOUT)).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(TIMEOUT)).map_err(|e| e.to_string())?;

    // Bridge uses its own self-signed certificate. The connection never leaves
    // this PC (checked above), so the certificate isn't checked.
    let tls = TlsConnector::builder()
        .danger_accept_invalid_certs(true)
        .danger_accept_invalid_hostnames(true)
        .build()
        .map_err(|e| e.to_string())?;
    let mut client = imap::Client::new(stream);
    client.read_greeting().map_err(|e| format!("Bridge didn't answer: {e}"))?;
    let client = client.secure(&s.host, &tls).map_err(|e| format!("Couldn't start a secure connection to Bridge: {e}"))?;
    client
        .login(&s.bridge_user, password)
        .map_err(|(e, _)| format!("Bridge didn't accept the login. Check the username and the Bridge password (not your Proton password). ({e})"))
}

/// IMAP's date format for SEARCH SINCE, e.g. `21-Oct-2026`.
fn since(days: u32) -> String {
    (Utc::now() - Days::days(i64::from(days))).format("%d-%b-%Y").to_string()
}

fn headers_in(session: &mut Session, folder: &str, days: u32, max: usize) -> Result<Vec<RawMessage>, String> {
    session.examine(folder).map_err(|e| format!("Couldn't open the {folder} folder: {e}"))?;
    let mut uids: Vec<u32> = session
        .uid_search(format!("SINCE {}", since(days)))
        .map_err(|e| format!("Couldn't search {folder}: {e}"))?
        .into_iter()
        .collect();
    if uids.is_empty() {
        return Ok(vec![]);
    }
    uids.sort_unstable();
    let start = uids.len().saturating_sub(max);
    let set = uids[start..].iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let fetched = session
        .uid_fetch(set, "(UID INTERNALDATE BODY.PEEK[HEADER])")
        .map_err(|e| format!("Couldn't read {folder}: {e}"))?;
    Ok(fetched
        .iter()
        .filter_map(|f| {
            Some(RawMessage {
                uid: f.uid?,
                headers: String::from_utf8_lossy(f.header()?).into_owned(),
                internal_date: f.internal_date().map(|d| d.to_rfc3339()).unwrap_or_default(),
            })
        })
        .collect())
}

pub fn fetch(s: &Settings, password: &str, days: u32) -> Result<MailBatch, String> {
    let mut session = connect(s, password)?;
    let inbox = headers_in(&mut session, "INBOX", days, MAX_PER_FOLDER);
    let sent = inbox.as_ref().ok().map(|_| headers_in(&mut session, &s.sent_folder, days, MAX_PER_FOLDER));
    let _ = session.logout();
    Ok(MailBatch { inbox: inbox?, sent: sent.unwrap_or_else(|| Ok(vec![]))? })
}

/// The start of a raw email is plenty to write a step from.
const MAX_MESSAGE_BYTES: u32 = 256 * 1024;

/// Message-IDs go inside a quoted IMAP string, so anything that could break out of it is refused.
fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 512 && id.chars().all(|c| c.is_ascii_graphic() && c != '"' && c != '\\')
}

/// One email from the inbox by Message-ID, or None if it's gone.
pub fn message(s: &Settings, password: &str, message_id: &str) -> Result<Option<String>, String> {
    if !safe_id(message_id) {
        return Err("That email's ID looks odd, so it wasn't read.".into());
    }
    let mut session = connect(s, password)?;
    let found = (|| {
        session.examine("INBOX").map_err(|e| format!("Couldn't open the inbox: {e}"))?;
        let uid = match session
            .uid_search(format!("HEADER Message-ID \"{message_id}\""))
            .map_err(|e| format!("Couldn't search the inbox: {e}"))?
            .into_iter()
            .max()
        {
            Some(u) => u,
            None => return Ok(None),
        };
        let fetched = session
            .uid_fetch(uid.to_string(), format!("BODY.PEEK[]<0.{MAX_MESSAGE_BYTES}>"))
            .map_err(|e| format!("Couldn't read the email: {e}"))?;
        Ok(fetched.iter().find_map(|f| f.body()).map(|b| String::from_utf8_lossy(b).into_owned()))
    })();
    let _ = session.logout();
    found
}

/// Enough of each folder's recent mail to learn who gets filed where.
const MAX_HISTORY: usize = 500;

/// Every selectable folder Bridge shows, e.g. "INBOX", "Archive", "Folders/Receipts".
pub fn folders(s: &Settings, password: &str) -> Result<Vec<String>, String> {
    let mut session = connect(s, password)?;
    let names = session.list(Some(""), Some("*")).map_err(|e| format!("Couldn't list your folders: {e}"));
    let out = names.map(|names| {
        names
            .iter()
            .filter(|n| !n.attributes().iter().any(|a| matches!(a, imap::types::NameAttribute::NoSelect)))
            .map(|n| n.name().to_string())
            .collect::<Vec<_>>()
    });
    let _ = session.logout();
    out
}

fn safe_folder(name: &str) -> bool {
    !name.is_empty() && name.len() <= 200 && !name.chars().any(|c| c.is_control())
}

/// Moves only go between these, never to Trash, Spam or labels.
fn movable(name: &str) -> bool {
    safe_folder(name) && (name == "INBOX" || name == "Archive" || (name.starts_with("Folders/") && name.len() > "Folders/".len()))
}

/// Headers from one of your folders, read-only.
pub fn folder_headers(s: &Settings, password: &str, folder: &str, days: u32) -> Result<Vec<RawMessage>, String> {
    if !safe_folder(folder) {
        return Err("That folder name looks odd, so it wasn't read.".into());
    }
    let mut session = connect(s, password)?;
    let out = headers_in(&mut session, folder, days, MAX_HISTORY);
    let _ = session.logout();
    out
}

/// Proton Bridge's bin.
const TRASH: &str = "Trash";

/// Finds emails by Message-ID in `from` and UID MOVEs them to `to`. Callers check the folders.
fn move_by_id(s: &Settings, password: &str, ids: &[String], from: &str, to: &str) -> Result<usize, String> {
    if ids.is_empty() || ids.len() > 500 || !ids.iter().all(|i| safe_id(i)) {
        return Err("Those emails' IDs look odd, so nothing was moved.".into());
    }
    let mut session = connect(s, password)?;
    let result = (|| -> Result<usize, String> {
        session.select(from).map_err(|e| format!("Couldn't open {from}: {e}"))?;
        let mut uids = Vec::new();
        for id in ids {
            let found = session.uid_search(format!("HEADER Message-ID \"{id}\"")).map_err(|e| format!("Couldn't search {from}: {e}"))?;
            uids.extend(found);
        }
        uids.sort_unstable();
        uids.dedup();
        if uids.is_empty() {
            return Ok(0);
        }
        let set = uids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
        session.uid_mv(&set, to).map_err(|e| format!("Couldn't move to {to}: {e}"))?;
        Ok(uids.len())
    })();
    let _ = session.logout();
    result
}

/// Moves emails (by Message-ID) from one folder to another. Returns how many moved.
pub fn move_messages(s: &Settings, password: &str, ids: &[String], from: &str, to: &str) -> Result<usize, String> {
    if !movable(from) || !movable(to) || from == to {
        return Err("Next Step only moves mail between your inbox, Archive and your own folders.".into());
    }
    move_by_id(s, password, ids, from, to)
}

/// Delete: moves emails to the bin, where Proton keeps them until it empties it. Never deletes for good.
pub fn trash_messages(s: &Settings, password: &str, ids: &[String], from: &str) -> Result<usize, String> {
    if !movable(from) {
        return Err("Next Step only deletes from your inbox, Archive and your own folders.".into());
    }
    move_by_id(s, password, ids, from, TRASH)
}

/// Undo for Delete: takes emails back out of the bin.
pub fn restore_messages(s: &Settings, password: &str, ids: &[String], to: &str) -> Result<usize, String> {
    if !movable(to) {
        return Err("Next Step only puts mail back in your inbox, Archive or your own folders.".into());
    }
    move_by_id(s, password, ids, TRASH, to)
}

/// A quick check for Settings: logs in, opens the inbox read-only, logs out.
pub fn test(s: &Settings, password: &str) -> Result<String, String> {
    let mut session = connect(s, password)?;
    let inbox = session.examine("INBOX").map_err(|e| format!("Logged in, but couldn't open the inbox: {e}"))?;
    let sent = session.examine(&s.sent_folder).is_ok();
    let _ = session.logout();
    let mut msg = format!("Connected to Bridge. {} emails in your inbox.", inbox.exists);
    if !sent {
        msg.push_str(&format!(" Couldn't find a folder called \"{}\": check the Sent folder name.", s.sent_folder));
    }
    Ok(msg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_hosts() {
        for h in ["127.0.0.1", "localhost", "::1", "[::1]", "127.0.0.2"] {
            assert!(is_local(h), "{h}");
        }
        for h in ["imap.proton.me", "192.168.1.10", "10.0.0.1", ""] {
            assert!(!is_local(h), "{h}");
        }
    }

    #[test]
    fn message_ids_cant_escape_the_search() {
        assert!(safe_id("<m1@mock>"));
        for id in ["", "<a\"b>", "<a\\b>", "<a b>", "<a\r\nb>"] {
            assert!(!safe_id(id), "{id:?}");
        }
    }

    #[test]
    fn moves_only_between_inbox_archive_and_your_folders() {
        for f in ["INBOX", "Archive", "Folders/Receipts", "Folders/Job hunt"] {
            assert!(movable(f), "{f}");
        }
        for f in ["Trash", "Spam", "Sent", "Labels/Work", "Folders/", "All Mail", "Folders/a\r\nb", ""] {
            assert!(!movable(f), "{f:?}");
        }
    }

    #[test]
    fn delete_only_from_folders_you_can_move_between() {
        // The bin is only ever a destination for Delete, and a source for its Undo.
        assert!(!movable(TRASH));
        assert!(movable("INBOX") && movable("Archive"));
    }

    #[test]
    fn since_is_imap_format() {
        let s = since(3);
        assert_eq!(s.len(), 11, "{s}");
        assert_eq!(&s[2..3], "-");
    }
}
