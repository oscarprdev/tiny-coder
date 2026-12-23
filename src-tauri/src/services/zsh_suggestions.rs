//! Fish-style suggestions from the history in zsh: a script of the app's own that zsh reads in
//! place of the user's `.zshenv`, which hands the shell back before anything of theirs runs.

use std::ffi::OsStr;
use std::path::Path;
use std::{fs, io};

use portable_pty::CommandBuilder;

/// Read by every zsh before the script, out of the app's hands.
pub(crate) const SYSTEM_ZSHENV: &str = "/etc/zshenv";
const SCRIPT: &str = include_str!("zsh_suggestions.zsh");
/// Carries the `ZDOTDIR` the shell would have had to the script, which puts it back.
const THEIRS: &str = "TINY_CODER_ZDOTDIR";

/// Makes `shell`, about to run as `cmd`, suggest from its history, if it is zsh, `system_zshenv`
/// leaves `ZDOTDIR` alone and the script can be written into `folder`. Otherwise `cmd` is left as
/// it was.
pub(crate) fn install(cmd: &mut CommandBuilder, shell: &str, folder: &Path, system_zshenv: &Path) {
    if Path::new(shell).file_name() != Some(OsStr::new("zsh")) {
        return;
    }
    if deals_with_zdotdir(system_zshenv) {
        log::warn!("terminal without suggestions: {system_zshenv:?} deals with ZDOTDIR");
        return;
    }
    if let Err(error) = write_script(folder) {
        log::warn!("terminal without suggestions: {error}");
        return;
    }
    // Never our own folder: the script would read itself.
    let theirs = cmd
        .get_env("ZDOTDIR")
        .filter(|dir| *dir != folder.as_os_str())
        .map(OsStr::to_owned);
    match theirs {
        Some(dir) => cmd.env(THEIRS, dir),
        None => cmd.env_remove(THEIRS),
    }
    cmd.env("ZDOTDIR", folder);
}

/// Whether zsh's `file` may set `ZDOTDIR`, or default it: with ours in the environment, the
/// user's startup files would then be looked for in the wrong folder. One that can't be read is
/// taken to.
fn deals_with_zdotdir(file: &Path) -> bool {
    match fs::read(file) {
        Ok(text) => text.windows(7).any(|word| word == b"ZDOTDIR"),
        Err(error) => error.kind() != io::ErrorKind::NotFound,
    }
}

fn write_script(folder: &Path) -> io::Result<()> {
    let path = folder.join(".zshenv");
    if fs::read_to_string(&path).is_ok_and(|text| text == SCRIPT) {
        return Ok(());
    }
    fs::create_dir_all(folder)?;
    // Written aside and moved in: a shell starting now must not read half of it.
    let part = folder.join(format!(".zshenv.{}", uuid::Uuid::new_v4()));
    fs::write(&part, SCRIPT)?;
    fs::rename(part, path)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::mpsc::{self, Receiver};
    use std::thread;
    use std::time::{Duration, Instant};

    use super::*;
    use crate::services::terminal::{TerminalManager, TerminalOutput};

    const ZSH: &str = "/bin/zsh";
    const PATIENCE: Duration = Duration::from_secs(20);
    const RIGHT: &str = "\x1b[C";
    const CLEAR_LINE: &str = "\x15";
    /// Binds ^Xq to write what the line editor holds, so a test reads it instead of the screen.
    const BASE_RC: &str = r#"
PROMPT='READY> '
bindkey -e
_dump() { emulate -L zsh; print -rn -- "$BUFFER"$'\x1f'"$CURSOR"$'\x1f'"$POSTDISPLAY"$'\x1f'"${(pj:\n:)region_highlight}"$'\x1e' >| $HOME/state }
zle -N _dump
bindkey '^Xq' _dump
bindkey -M viins '^Xq' _dump
bindkey -M vicmd '^Xq' _dump
"#;

    struct Temp(PathBuf);

    impl Temp {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("tiny-coder-zsh-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(dir.join("home")).expect("temp home");
            Self(dir)
        }

        fn home(&self) -> PathBuf {
            self.0.join("home")
        }

        fn write(&self, name: &str, text: &str) {
            let path = self.home().join(name);
            fs::create_dir_all(path.parent().expect("a parent")).expect("folder");
            fs::write(path, text).expect("write");
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    struct Setup<'a> {
        history: &'a [&'a str],
        /// Added after `BASE_RC`.
        rc: &'a str,
        zshenv: &'a str,
        /// The `ZDOTDIR` the app itself was started with, inside the home folder.
        zdotdir: Option<&'a str>,
        integrated: bool,
    }

    impl Default for Setup<'_> {
        fn default() -> Self {
            Self {
                history: &[],
                rc: "",
                zshenv: "",
                zdotdir: None,
                integrated: true,
            }
        }
    }

    struct Shell {
        temp: Temp,
        terminals: TerminalManager,
        id: u32,
        output: Receiver<Vec<u8>>,
        seen: Vec<u8>,
    }

    #[derive(Debug)]
    struct Line {
        buffer: String,
        cursor: usize,
        ghost: String,
        highlights: Vec<String>,
    }

    impl Shell {
        fn start(setup: Setup) -> Self {
            let temp = Temp::new();
            let home = temp.home();
            let history: String = setup.history.iter().map(|l| format!("{l}\n")).collect();
            let rc_dir = setup.zdotdir.map_or(String::new(), |d| format!("{d}/"));
            temp.write(&format!("{rc_dir}.zsh_history"), &history);
            temp.write(
                &format!("{rc_dir}.zshrc"),
                &format!("{BASE_RC}{}", setup.rc),
            );
            if !setup.zshenv.is_empty() {
                temp.write(&format!("{rc_dir}.zshenv"), setup.zshenv);
            }

            let terminals = if setup.integrated {
                TerminalManager::with_suggestions(temp.0.join("app data"))
            } else {
                TerminalManager::default()
            };
            let environment = |cmd: &mut CommandBuilder| {
                cmd.env("HOME", &home);
                cmd.env("SHELL", ZSH);
                for name in ["ZDOTDIR", "HISTFILE", "EDITOR", "VISUAL"] {
                    cmd.env_remove(name);
                }
                if let Some(dir) = setup.zdotdir {
                    cmd.env("ZDOTDIR", home.join(dir));
                }
            };
            let (tx, output) = mpsc::channel();
            let id = terminals
                .open_as(
                    ZSH,
                    environment,
                    &home,
                    200,
                    40,
                    None,
                    move |out| match out {
                        TerminalOutput::Data(bytes) => tx.send(bytes).is_ok(),
                        TerminalOutput::Exit => true,
                    },
                )
                .expect("a shell");
            let mut shell = Self {
                temp,
                terminals,
                id,
                output,
                seen: Vec::new(),
            };
            shell.wait_for_prompts(1);
            shell
        }

        fn wait_for_prompts(&mut self, count: usize) {
            let end = Instant::now() + PATIENCE;
            while screen(&self.seen).matches("READY>").count() < count {
                let left = end.saturating_duration_since(Instant::now());
                match self.output.recv_timeout(left) {
                    Ok(bytes) => self.seen.extend(bytes),
                    Err(_) => panic!("no prompt, the screen is:\n{}", screen(&self.seen)),
                }
            }
        }

        fn keys(&self, keys: &str) {
            self.terminals.write(self.id, keys).expect("typed");
        }

        fn read_file(&self, name: &str) -> String {
            let path = self.temp.home().join(name);
            let end = Instant::now() + PATIENCE;
            loop {
                if let Some(text) = fs::read_to_string(&path)
                    .ok()
                    .and_then(|t| t.strip_suffix('\x1e').map(String::from))
                {
                    let _ = fs::remove_file(&path);
                    return text;
                }
                assert!(Instant::now() < end, "{name} was never written");
                thread::sleep(Duration::from_millis(5));
            }
        }

        /// The line editor, after it took `keys`.
        fn line(&self, keys: &str) -> Line {
            self.keys(keys);
            // Apart from the keys, so a lone Escape is not read as the start of a sequence.
            thread::sleep(Duration::from_millis(60));
            self.keys("\x18q");
            let state = self.read_file("state");
            let mut parts = state.split('\x1f');
            let mut next = || parts.next().expect("a part").to_string();
            Line {
                buffer: next(),
                cursor: next().parse().expect("a cursor"),
                ghost: next(),
                highlights: next().lines().map(String::from).collect(),
            }
        }

        /// What `expression`, inside double quotes, is in the shell. The home folder reads `~`.
        fn value(&self, expression: &str) -> String {
            self.keys(&format!(
                "{CLEAR_LINE}print -rn -- \"{expression}\"$'\\x1e' >| $HOME/value\r"
            ));
            let home = self.temp.home();
            self.read_file("value")
                .replace(&*home.to_string_lossy(), "~")
        }

        /// The screen once `count` prompts were printed.
        fn screen_at_prompt(&mut self, count: usize) -> String {
            self.wait_for_prompts(count);
            screen(&self.seen)
        }
    }

    impl Drop for Shell {
        fn drop(&mut self) {
            self.terminals.close_all();
        }
    }

    /// What a terminal shows of `bytes`, with just the sequences zsh's line editor uses.
    fn screen(bytes: &[u8]) -> String {
        let mut rows: Vec<Vec<char>> = vec![Vec::new()];
        let (mut row, mut col) = (0usize, 0usize);
        let text = String::from_utf8_lossy(bytes);
        let mut chars = text.chars();
        while let Some(c) = chars.next() {
            match c {
                '\r' => col = 0,
                '\n' => row += 1,
                '\x08' => col = col.saturating_sub(1),
                '\x1b' => match chars.next() {
                    Some('[') => {
                        let mut params = String::new();
                        let mut last = ' ';
                        for c in chars.by_ref() {
                            if ('\x40'..='\x7e').contains(&c) {
                                last = c;
                                break;
                            }
                            params.push(c);
                        }
                        let n = params.parse::<usize>().unwrap_or(1).max(1);
                        match last {
                            'A' => row = row.saturating_sub(n),
                            'B' => row += n,
                            'C' => col += n,
                            'D' => col = col.saturating_sub(n),
                            'K' => rows[row].truncate(col),
                            'J' => {
                                rows[row].truncate(col);
                                rows.truncate(row + 1);
                            }
                            _ => {}
                        }
                    }
                    Some(']') => {
                        for c in chars.by_ref() {
                            if c == '\x07' {
                                break;
                            }
                        }
                    }
                    _ => {}
                },
                c if c.is_control() => {}
                c => {
                    while rows[row].len() <= col {
                        rows[row].push(' ');
                    }
                    rows[row][col] = c;
                    col += 1;
                }
            }
            while rows.len() <= row {
                rows.push(Vec::new());
            }
        }
        rows.iter()
            .map(|r| r.iter().collect::<String>().trim_end().to_string())
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn suggests_the_rest_of_the_latest_entry_that_starts_with_the_line() {
        let shell = Shell::start(Setup {
            history: &["echo older-one", "echo newer-two", "echo"],
            ..Setup::default()
        });
        assert_eq!(shell.line("").ghost, "");
        let line = shell.line("echo");
        // The last entry is the line itself, so it has nothing to add.
        assert_eq!(line.ghost, " newer-two");
        assert!(
            line.highlights.iter().any(|h| h.starts_with("4 14 fg=8")),
            "{line:?}"
        );
        assert_eq!(shell.line(" o").ghost, "lder-one");
        assert_eq!(shell.line("x").ghost, "");
        let empty = shell.line(CLEAR_LINE);
        assert_eq!((empty.ghost.as_str(), empty.highlights.len()), ("", 0));
    }

    #[test]
    fn glob_characters_in_the_line_are_taken_as_written() {
        let shell = Shell::start(Setup {
            history: &[r"ls [a]*(b)?<1-2>#^~|\end", "ls abx-tail"],
            ..Setup::default()
        });
        assert_eq!(shell.line("ls [a]*(").ghost, r"b)?<1-2>#^~|\end");
        assert_eq!(shell.line("b)?<1-2>#^~|\\").ghost, "end");
        assert_eq!(shell.line(&format!("{CLEAR_LINE}ls ?")).ghost, "");
        assert_eq!(shell.line(&format!("{CLEAR_LINE}ls *x")).ghost, "");
    }

    #[test]
    fn right_arrow_and_the_end_keys_accept_at_the_end_of_the_line() {
        let shell = Shell::start(Setup {
            history: &["echo accept-me"],
            ..Setup::default()
        });
        // ^F, ^E, and End as xterm.js sends it in either cursor mode.
        for key in [RIGHT, "\x1bOC", "\x06", "\x05", "\x1b[F", "\x1bOF"] {
            shell.line(&format!("{CLEAR_LINE}echo a"));
            let line = shell.line(key);
            assert_eq!(line.buffer, "echo accept-me", "{key:?}");
            assert_eq!((line.cursor, line.ghost.as_str()), (14, ""), "{key:?}");
            assert_eq!(line.highlights, Vec::<String>::new(), "{key:?}");
        }
    }

    #[test]
    fn away_from_the_end_those_keys_only_move() {
        let shell = Shell::start(Setup {
            history: &["echo accept-me"],
            ..Setup::default()
        });
        shell.line("echo acc");
        let line = shell.line("\x02\x02\x02");
        assert_eq!(line.cursor, 5);
        let line = shell.line(RIGHT);
        assert_eq!((line.buffer.as_str(), line.cursor), ("echo acc", 6));
        let line = shell.line("\x05");
        assert_eq!((line.buffer.as_str(), line.cursor), ("echo acc", 8));
        assert_eq!(line.ghost, "ept-me");
    }

    #[test]
    fn enter_and_tab_never_accept_and_no_ghost_stays_on_screen() {
        let mut shell = Shell::start(Setup {
            history: &["echo typed-and-more"],
            ..Setup::default()
        });
        assert_eq!(shell.line("echo typed").ghost, "-and-more");
        assert_eq!(shell.line("\t").buffer.trim_end(), "echo typed");
        shell.keys(&format!("{CLEAR_LINE}echo typed\r"));
        let screen = shell.screen_at_prompt(2);
        assert!(
            screen.contains("READY> echo typed\ntyped\nREADY>"),
            "{screen}"
        );
        assert!(!screen.contains("-and-more"), "{screen}");
    }

    #[test]
    fn no_ghost_stays_after_the_line_is_given_up() {
        let mut shell = Shell::start(Setup {
            history: &["echo typed-and-more"],
            ..Setup::default()
        });
        assert_eq!(shell.line("echo typed").ghost, "-and-more");
        shell.keys("\x03");
        let screen = shell.screen_at_prompt(2);
        assert!(!screen.contains("-and-more"), "{screen}");
        assert_eq!(shell.value("$?"), "130");
    }

    #[test]
    fn an_interrupt_trap_of_the_users_is_left_alone() {
        for rc in [
            "TRAPINT() { print caught >| $HOME/int; return $(( 128 + $1 )) }",
            "trap 'print caught >| $HOME/int' INT",
        ] {
            let shell = Shell::start(Setup {
                history: &["echo typed-and-more"],
                rc,
                ..Setup::default()
            });
            shell.line("echo typed");
            shell.keys("\x03");
            thread::sleep(Duration::from_millis(300));
            assert_eq!(shell.value("$(<$HOME/int)"), "caught", "{rc}");
        }
    }

    #[test]
    fn works_in_vi_mode() {
        let shell = Shell::start(Setup {
            history: &["echo accept-me"],
            rc: "bindkey -v",
            ..Setup::default()
        });
        // Insert mode, then command mode: there the end of the line is its last character.
        shell.line("echo a");
        assert_eq!(shell.line(RIGHT).buffer, "echo accept-me");
        for key in ["l", "$"] {
            shell.line("\x1b");
            shell.line("cc");
            shell.line("echo a");
            shell.line("\x1b");
            assert_eq!(shell.line(key).buffer, "echo accept-me", "{key}");
            shell.line("a");
        }
        // As what an operator works on, the same keys stay motions.
        shell.line("\x1b");
        shell.line("cc");
        shell.line("echo a");
        shell.line("\x1b");
        assert_eq!(shell.line("d$").buffer, "echo ");
    }

    /// What the integration must not change.
    const UNCHANGED: &str = "$ZSHENV_RAN $ZSHRC_RAN ${ZDOTDIR-unset} $HISTFILE \
        $(/bin/zsh -fc 'print ${ZDOTDIR-unset} ${TINY_CODER_ZDOTDIR-unset}') \
        ${TINY_CODER_ZDOTDIR-unset} ${(kv)options} ${(k)parameters[(I)*tiny*~_tiny_coder_*]}";

    fn same_as_without(zshenv: &str, zdotdir: Option<&str>) -> String {
        let values: Vec<String> = [true, false]
            .into_iter()
            .map(|integrated| {
                let shell = Shell::start(Setup {
                    history: &["echo accept-me"],
                    rc: "ZSHRC_RAN=rc",
                    zshenv,
                    zdotdir,
                    integrated,
                });
                if integrated {
                    assert_eq!(shell.line("echo a").ghost, "ccept-me");
                }
                shell.value(UNCHANGED)
            })
            .collect();
        assert_eq!(values[0], values[1]);
        values[0].clone()
    }

    #[test]
    fn the_users_startup_files_and_environment_are_what_they_were() {
        let values = same_as_without("ZSHENV_RAN=env", None);
        assert!(
            values.starts_with("env rc unset ~/.zsh_history unset unset unset "),
            "{values}"
        );
    }

    #[test]
    fn the_zdotdir_the_app_was_started_with_comes_back() {
        let values = same_as_without("ZSHENV_RAN=env", Some("dots"));
        assert!(
            values.starts_with("env rc ~/dots ~/dots/.zsh_history ~/dots unset unset "),
            "{values}"
        );
    }

    #[test]
    fn a_zdotdir_set_by_the_users_zshenv_is_followed() {
        let run = |integrated| {
            let temp_rc = "ZSHENV_RAN=env; export ZDOTDIR=$HOME/moved\n\
                print -r -- \"ZSHRC_RAN=moved; PROMPT='READY> '\" > /dev/null";
            let shell = Shell::start(Setup {
                zshenv: &format!(
                    "{temp_rc}\nmkdir -p $ZDOTDIR; [[ -f $ZDOTDIR/.zshrc ]] || \
                     {{ cp $HOME/.zshrc $ZDOTDIR/.zshrc; print ZSHRC_RAN=moved >> $ZDOTDIR/.zshrc }}"
                ),
                integrated,
                ..Setup::default()
            });
            shell.value("$ZSHENV_RAN $ZSHRC_RAN $ZDOTDIR $HISTFILE")
        };
        assert_eq!(run(true), "env moved ~/moved ~/moved/.zsh_history");
        assert_eq!(run(true), run(false));
    }

    #[test]
    fn stays_out_of_the_way_of_zsh_autosuggestions() {
        for rc in [
            "_zsh_autosuggest_start() { }",
            // Loaded late, as plugin managers do.
            "autoload -Uz add-zsh-hook\n\
             late() { _zsh_autosuggest_start() { } }\n\
             add-zsh-hook precmd late",
        ] {
            let shell = Shell::start(Setup {
                history: &["echo accept-me"],
                rc,
                ..Setup::default()
            });
            assert_eq!(shell.line("echo a").ghost, "", "{rc}");
            assert_eq!(shell.line(RIGHT).buffer, "echo a", "{rc}");
        }
    }

    #[test]
    fn keeps_the_wrappers_and_highlights_of_other_plugins() {
        let shell = Shell::start(Setup {
            history: &["echo accept-me"],
            rc: r#"
theirs() { print -rn -- "$WIDGET"$'\x1e' >| $HOME/wrapped; zle .forward-char }
zle -N forward-char theirs
paint() { region_highlight=("${(@)region_highlight:#*memo=theirs}" "0 4 bold memo=theirs") }
autoload -Uz add-zle-hook-widget
add-zle-hook-widget line-pre-redraw paint
"#,
            ..Setup::default()
        });
        let line = shell.line("echo a");
        assert_eq!(line.ghost, "ccept-me");
        assert_eq!(line.highlights.len(), 2, "{line:?}");
        assert!(line.highlights[0].starts_with("0 4 bold"), "{line:?}");
        shell.line("\x02");
        assert_eq!(shell.line(RIGHT).cursor, 6);
        assert_eq!(shell.read_file("wrapped"), "forward-char");
        assert_eq!(shell.line(RIGHT).buffer, "echo accept-me");
        assert_eq!(shell.line("").highlights.len(), 1);
    }

    #[test]
    fn the_users_options_do_not_break_it() {
        let mut shell = Shell::start(Setup {
            history: &["echo accept-me"],
            rc: "setopt ksh_arrays sh_word_split no_unset warn_create_global extended_glob \
                 glob_subst rc_expand_param err_return",
            ..Setup::default()
        });
        assert_eq!(shell.line("echo a").ghost, "ccept-me");
        assert_eq!(shell.line(RIGHT).buffer, "echo accept-me");
        shell.keys("\r");
        let screen = shell.screen_at_prompt(2);
        assert!(screen.contains("\naccept-me\nREADY>"), "{screen}");
        assert!(!screen.contains("_tiny_coder"), "{screen}");
    }

    #[test]
    fn a_widget_moving_to_the_end_of_a_new_line_takes_no_old_suggestion() {
        let shell = Shell::start(Setup {
            history: &["echo accept-me"],
            rc: "swap() { BUFFER=ls; CURSOR=2; zle end-of-line }\nzle -N swap\nbindkey '^X^W' swap",
            ..Setup::default()
        });
        shell.line("echo a");
        assert_eq!(shell.line("\x18\x17").buffer, "ls");
    }

    /// The line, typed with a suggestion on it, after `keys`.
    fn after(rc: &str, keys: &str) -> Line {
        let shell = Shell::start(Setup {
            history: &["echo typed-and-more"],
            rc,
            ..Setup::default()
        });
        assert_eq!(shell.line("echo typed").ghost, "-and-more", "{rc}");
        shell.line(keys)
    }

    #[test]
    fn enter_never_runs_a_suggestion_a_widget_of_the_users_moved_over() {
        for rc in [
            "enter() { zle end-of-line; zle .accept-line }\nzle -N accept-line enter",
            "enter() { zle forward-char; zle .accept-line }\nzle -N accept-line enter",
            // With -w the called widget takes its own name, so only the key tells.
            "enter() { zle end-of-line -w; zle .accept-line }\nzle -N accept-line enter",
        ] {
            let mut shell = Shell::start(Setup {
                history: &["echo typed-and-more"],
                rc,
                ..Setup::default()
            });
            assert_eq!(shell.line("echo typed").ghost, "-and-more", "{rc}");
            shell.keys("\r");
            let screen = shell.screen_at_prompt(2);
            assert!(screen.contains("\ntyped\nREADY>"), "{rc}\n{screen}");
            assert!(!screen.contains("-and-more"), "{rc}\n{screen}");
        }
    }

    #[test]
    fn only_the_users_own_key_takes_a_suggestion() {
        for (rc, key) in [
            // Another widget, on a key of its own.
            (
                "other() { zle end-of-line }\nzle -N other\nbindkey '^Xw' other",
                "\x18w",
            ),
            (
                "other() { zle forward-char }\nzle -N other\nbindkey '^Xw' other",
                "\x18w",
            ),
            // Enter and Tab, even bound straight to the widgets.
            ("bindkey '^M' end-of-line", "\r"),
            ("bindkey '^J' forward-char", "\n"),
            ("bindkey '^I' end-of-line", "\t"),
        ] {
            assert_eq!(after(rc, key).buffer, "echo typed", "{rc}");
        }
    }

    #[test]
    fn a_widget_of_the_users_takes_no_suggestion_even_with_w() {
        let mut taken = Vec::new();
        for map in ["emacs", "viins", "vicmd"] {
            for widget in [
                "forward-char",
                "end-of-line",
                "vi-forward-char",
                "vi-end-of-line",
            ] {
                let mode = if map == "emacs" { "-e" } else { "-v" };
                let rc = format!(
                    "bindkey {mode}\ngo() {{ zle {widget} -w }}\nzle -N go\nbindkey -M {map} '^O' go"
                );
                let shell = Shell::start(Setup {
                    history: &["echo typed-and-more"],
                    rc: &rc,
                    ..Setup::default()
                });
                assert_eq!(shell.line("echo typed").ghost, "-and-more", "{rc}");
                if map == "vicmd" {
                    shell.line("\x1b");
                }
                if shell.line("\x0f").buffer != "echo typed" {
                    taken.push(format!("{map} {widget}"));
                }
            }
        }
        assert_eq!(taken, Vec::<String>::new());
    }

    #[test]
    fn a_widget_of_the_users_that_accepts_the_line_runs_only_what_was_typed() {
        for rc in [
            "go() { zle end-of-line -w; zle .accept-line }".to_string(),
            "go() { zle forward-char -w; zle .accept-line }".to_string(),
            "go() { zle vi-end-of-line -w; zle .accept-line }".to_string(),
            // With another plugin's wrappers around ours.
            format!(
                "{HIGHLIGHTING}late() {{ highlighting; precmd_functions=(${{precmd_functions:#late}}) }}\n\
                 precmd_functions+=(late)\n\
                 go() {{ zle end-of-line -w; zle .accept-line }}"
            ),
        ] {
            let rc = format!("{rc}\nzle -N go\nbindkey '^O' go");
            let mut shell = Shell::start(Setup {
                history: &["echo typed-and-more"],
                rc: &rc,
                ..Setup::default()
            });
            assert_eq!(shell.line("echo typed").ghost, "-and-more", "{rc}");
            shell.keys("\x0f");
            let screen = shell.screen_at_prompt(2);
            assert!(screen.contains("\ntyped\nREADY>"), "{rc}\n{screen}");
            assert!(!screen.contains("-and-more"), "{rc}\n{screen}");
        }
    }

    #[test]
    fn wrappers_installed_before_ours_may_call_the_original_with_w() {
        let rc = r#"
for w in forward-char end-of-line; do
  zle -A $w orig-$w
  functions[_theirs_$w]="zle orig-$w -w -- \"\$@\""
  zle -N $w _theirs_$w
done
"#;
        for key in [RIGHT, "\x05"] {
            assert_eq!(after(rc, key).buffer, "echo typed-and-more", "{key:?}");
        }
    }

    /// Wrappers as zsh-syntax-highlighting makes them.
    const HIGHLIGHTING: &str = r#"
call() { builtin zle "$@" && : }
highlighting() {
  local w
  for w in forward-char end-of-line; do
    zle -A $w orig-$w
    functions[_hl_$w]="call orig-$w -- \"\$@\""
    zle -N $w _hl_$w
  done
}
"#;

    #[test]
    fn wrappers_around_the_widgets_still_let_the_keys_accept() {
        for rc in [
            format!("{HIGHLIGHTING}highlighting"),
            // Loaded late, so theirs go around ours.
            format!(
                "{HIGHLIGHTING}late() {{ highlighting; precmd_functions=(${{precmd_functions:#late}}) }}\n\
                 precmd_functions+=(late)"
            ),
        ] {
            for key in [RIGHT, "\x05"] {
                assert_eq!(after(&rc, key).buffer, "echo typed-and-more", "{rc} {key:?}");
            }
        }
    }

    #[test]
    fn a_negative_argument_moves_back_without_accepting() {
        // ESC - and ESC 0 give the next key its argument.
        for (argument, cursor) in [("\x1b-", 9), ("\x1b0", 10)] {
            for key in ["\x06", RIGHT] {
                let line = after("", &format!("{argument}{key}"));
                assert_eq!(
                    (line.buffer.as_str(), line.cursor),
                    ("echo typed", cursor),
                    "{argument:?} {key:?}"
                );
            }
        }
        assert_eq!(after("", "\x1b2\x06").buffer, "echo typed-and-more");
    }

    #[test]
    fn no_ghost_stays_after_a_send_break() {
        let status = |integrated| {
            let mut shell = Shell::start(Setup {
                history: &["echo typed-and-more"],
                integrated,
                ..Setup::default()
            });
            if integrated {
                assert_eq!(shell.line("echo typed").ghost, "-and-more");
            } else {
                shell.keys("echo typed");
            }
            shell.keys("\x07");
            let screen = shell.screen_at_prompt(2);
            assert!(!screen.contains("-and-more"), "{screen}");
            assert!(!screen.contains("\ntyped"), "{screen}");
            shell.value("$?")
        };
        assert_eq!(status(true), status(false));
    }

    #[test]
    fn a_system_zshenv_that_deals_with_zdotdir_keeps_the_shell_as_it_was() {
        let temp = Temp::new();
        let system = temp.home().join("zshenv");
        let zdotdir_with = |text: &str| {
            fs::write(&system, text).expect("write");
            let mut cmd = CommandBuilder::new(ZSH);
            cmd.env_remove("ZDOTDIR");
            install(&mut cmd, ZSH, &temp.0.join("zsh"), &system);
            cmd.get_env("ZDOTDIR").is_some()
        };
        for text in [
            "export ZDOTDIR=$HOME/.config/zsh\n",
            ": ${ZDOTDIR:=$HOME/.config/zsh}\n",
        ] {
            assert!(!zdotdir_with(text), "{text}");
        }
        assert!(zdotdir_with("export PATH=$PATH:/opt/bin\n"));
    }

    fn env_after(shell: &str, folder: &Path, zdotdir: Option<&str>) -> [Option<String>; 2] {
        let mut cmd = CommandBuilder::new(shell);
        cmd.env_remove("ZDOTDIR");
        cmd.env("TINY_CODER_ZDOTDIR", "left over");
        if let Some(dir) = zdotdir {
            cmd.env("ZDOTDIR", dir);
        }
        install(&mut cmd, shell, folder, Path::new("/no/such/zshenv"));
        ["ZDOTDIR", "TINY_CODER_ZDOTDIR"]
            .map(|name| cmd.get_env(name).map(|v| v.to_string_lossy().into_owned()))
    }

    #[test]
    fn only_zsh_is_pointed_at_the_script_and_only_once_it_is_written() {
        let temp = Temp::new();
        let folder = temp.0.join("app data");
        let ours = Some(folder.to_string_lossy().into_owned());
        let left = Some("left over".to_string());

        assert_eq!(env_after("/bin/bash", &folder, None), [None, left.clone()]);
        assert_eq!(env_after(ZSH, &folder, None), [ours.clone(), None]);
        assert!(folder.join(".zshenv").is_file());
        assert_eq!(
            env_after("/opt/homebrew/bin/zsh", &folder, Some("/theirs")),
            [ours, Some("/theirs".to_string())]
        );
        // A folder that can't be made leaves the shell as it was.
        temp.write("file", "");
        assert_eq!(
            env_after(ZSH, &temp.home().join("file/zsh"), Some("/theirs")),
            [Some("/theirs".to_string()), left]
        );
    }
}
