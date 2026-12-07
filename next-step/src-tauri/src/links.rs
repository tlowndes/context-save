//! Unsubscribe: opens the link a newsletter gives in its `List-Unsubscribe`
//! header with your own browser (or mail app, for a `mailto:` link), where you
//! finish it. Next Step itself never fetches the link or sends anything.

/// Only web and mail links, and nothing that could be read as a command-line switch.
pub fn allowed(link: &str) -> bool {
    let lower = link.to_ascii_lowercase();
    let scheme_ok = lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:");
    scheme_ok && link.len() < 2048 && !link.chars().any(|c| c.is_control() || c == '"' || c == ' ' || c == '<' || c == '>')
}

#[tauri::command]
pub fn open_unsubscribe(link: String) -> Result<(), String> {
    if !allowed(&link) {
        return Err("That unsubscribe link looks odd, so it wasn't opened.".into());
    }
    #[cfg(windows)]
    let spawned = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &link])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
    };
    #[cfg(not(windows))]
    let spawned = std::process::Command::new("xdg-open").arg(&link).spawn();
    spawned.map(|_| ()).map_err(|e| format!("Couldn't open the unsubscribe link ({e})."))
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn only_web_and_mail_links_open() {
        assert!(allowed("https://designweekly.com/unsub?u=1&t=abc"));
        assert!(allowed("http://list.example.org/u/1"));
        assert!(allowed("mailto:unsub@designweekly.com?subject=unsubscribe"));
        assert!(!allowed("file:///C:/Windows/System32/calc.exe"));
        assert!(!allowed("javascript:alert(1)"));
        assert!(!allowed("flightdeck://print?task=x"));
        assert!(!allowed("https://x.com/a b"));
        assert!(!allowed("https://x.com/\"--x\""));
        assert!(!allowed("https://x.com/\r\nx"));
    }
}
