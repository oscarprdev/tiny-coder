//! Skills a provider's CLI can run: `<folder>/<skills dir>/*/SKILL.md`, in the project and in the
//! home folder, and those the CLI ships with (`services::builtin_skills`), which have no file.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::models::{Provider, Skill, SkillScope};
use crate::services::builtin_skills::BuiltinSkill;

/// The folders of a provider's config that hold its skills, project and home alike; of two skills
/// with one name, the first folder's is used. The one place to change them.
pub fn config_dirs(provider: Provider) -> &'static [&'static str] {
    match provider {
        Provider::Claude => &[".claude"],
        Provider::OpenAi => &[".agents", ".codex"],
        Provider::Cursor => &[".cursor", ".agents"],
    }
}

const SKILL_FILE: &str = "SKILL.md";
/// Only the frontmatter is needed; skill files can be long.
const READ_LIMIT: u64 = 16 * 1024;
const DESCRIPTION_LIMIT: usize = 240;
/// Longest skill body read, in bytes, to preview it or to send it with a prompt.
const BODY_LIMIT: usize = 64 * 1024;

/// A skill and where it comes from.
struct Found<'a> {
    skill: Skill,
    source: Source<'a>,
}

enum Source<'a> {
    Folder(PathBuf),
    /// Shipped with the CLI, with its whole description.
    Builtin(&'a str),
}

impl Found<'_> {
    fn folder(&self) -> Option<&Path> {
        match &self.source {
            Source::Folder(dir) => Some(dir),
            Source::Builtin(_) => None,
        }
    }

    /// Whether `name` is its folder's, which is what the `Skill` tool is called with.
    fn is_in(&self, name: &str) -> bool {
        self.folder()
            .and_then(Path::file_name)
            .is_some_and(|folder| folder == name)
    }
}

/// A skill the user typed in a message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Requested {
    /// Its name as listed and typed.
    pub name: String,
    /// The CLI's own name for it: its folder's, or a built-in one's name.
    pub id: String,
    /// `None` for a built-in skill.
    pub dir: Option<PathBuf>,
    /// Its body, when it goes in the prompt instead of being loaded (see `needs_inlining`). With Codex
    /// it always does: nothing in its output says that it loaded one.
    pub inline: Option<String>,
}

/// The skills of a provider: the home folder's (global), then the folder's (project), then
/// `builtins`, each sorted by name. A name in both disk scopes is listed in both; a built-in one
/// a disk skill already names (listed or folder name) is left out. Missing or unreadable folders
/// and files are skipped.
pub fn list(
    provider: Provider,
    project_root: &Path,
    home: Option<&Path>,
    builtins: &[BuiltinSkill],
) -> Vec<Skill> {
    find_all(provider, project_root, home, builtins)
        .into_iter()
        .map(|f| f.skill)
        .collect()
}

/// `list` with each skill's source. The first of a name is the global one, as Claude Code picks it.
fn find_all<'a>(
    provider: Provider,
    project_root: &Path,
    home: Option<&Path>,
    builtins: &'a [BuiltinSkill],
) -> Vec<Found<'a>> {
    // A project that is the home folder would list its skills twice.
    let home = home.filter(|h| match (h.canonicalize(), project_root.canonicalize()) {
        (Ok(a), Ok(b)) => a != b,
        _ => true,
    });
    let mut skills = Vec::new();
    for (root, scope) in home
        .map(|h| (h, SkillScope::Global))
        .into_iter()
        .chain(std::iter::once((project_root, SkillScope::Project)))
    {
        let mut found: BTreeMap<String, Found> = BTreeMap::new();
        for dir in config_dirs(provider) {
            for one in read_dir(&root.join(dir).join("skills"), scope) {
                found.entry(one.skill.name.clone()).or_insert(one);
            }
        }
        let mut scoped: Vec<Found> = found.into_values().collect();
        scoped.sort_by_key(|f| f.skill.name.to_lowercase());
        skills.extend(scoped);
    }
    let mut shipped: BTreeMap<&str, Found> = BTreeMap::new();
    for builtin in builtins {
        let name = builtin.name.as_str();
        if skills.iter().any(|f| f.skill.name == name || f.is_in(name)) {
            continue;
        }
        let one_line = builtin.description.split_whitespace().collect::<Vec<_>>().join(" ");
        shipped.insert(
            name,
            Found {
                skill: Skill {
                    name: name.to_string(),
                    scope: SkillScope::Builtin,
                    description: truncate(&one_line, DESCRIPTION_LIMIT),
                },
                source: Source::Builtin(&builtin.description),
            },
        );
    }
    skills.extend(shipped.into_values());
    skills
}

fn read_dir<'a>(dir: &Path, scope: SkillScope) -> Vec<Found<'a>> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let folder = entry.file_name().to_string_lossy().into_owned();
            let file = fs::File::open(entry.path().join(SKILL_FILE)).ok()?;
            let mut bytes = Vec::new();
            file.take(READ_LIMIT).read_to_end(&mut bytes).ok()?;
            let text = String::from_utf8_lossy(&bytes);
            let (name, description) = parse_frontmatter(&text);
            let name = name.unwrap_or(folder);
            if name.is_empty() || name.contains(char::is_whitespace) {
                return None;
            }
            let skill = Skill {
                name,
                scope,
                description: truncate(&description.unwrap_or_default(), DESCRIPTION_LIMIT),
            };
            Some(Found {
                skill,
                source: Source::Folder(entry.path()),
            })
        })
        .collect()
}

/// The names among `names` written as a whole `/name` in `text` (with `@` as `mark`, `@name`), in the order they first appear:
/// at the start or after whitespace, and followed by the end, whitespace or sentence punctuation.
/// `skillSpans` in `lib/skillTokens.ts` follows the same rule.
pub fn mentioned<'a>(text: &str, mark: char, names: &[&'a str]) -> Vec<&'a str> {
    let mut found = Vec::new();
    for word in text.split_whitespace() {
        let Some(mut rest) = word.strip_prefix(mark) else {
            continue;
        };
        loop {
            if let Some(name) = names.iter().find(|n| **n == rest) {
                if !found.contains(name) {
                    found.push(*name);
                }
                break;
            }
            match rest.strip_suffix(['.', ',', ';', ':', '!', '?', ')']) {
                Some(shorter) => rest = shorter,
                None => break,
            }
        }
    }
    found
}

/// The skills a message asks for by name. Paths and unknown `/commands` are not requests.
pub fn requested(
    text: &str,
    provider: Provider,
    project_root: &Path,
    home: Option<&Path>,
    builtins: &[BuiltinSkill],
) -> Vec<Requested> {
    if !text.contains('/') {
        return Vec::new();
    }
    let skills = find_all(provider, project_root, home, builtins);
    let names: Vec<&str> = skills.iter().map(|f| f.skill.name.as_str()).collect();
    mentioned(text, '/', &names)
        .into_iter()
        .filter_map(|name| {
            let found = skills.iter().find(|f| f.skill.name == name)?;
            let Some(dir) = found.folder() else {
                return Some(Requested {
                    name: name.to_string(),
                    id: name.to_string(),
                    dir: None,
                    inline: None,
                });
            };
            let (body, inline) = read_file(dir)?;
            // Only Claude Code says when it loads one.
            let inline = inline || provider != Provider::Claude;
            Some(Requested {
                name: name.to_string(),
                id: dir.file_name()?.to_string_lossy().into_owned(),
                dir: Some(dir.to_path_buf()),
                inline: inline.then_some(body),
            })
        })
        .collect()
}

/// The markdown of the skill `name`, without its frontmatter; a built-in one has no file, so its
/// description. It may be its listed name or its folder's, which is what the `Skill` tool is
/// called with; the listed name goes first. It is only compared with those, never made into a path.
pub fn read_body(
    provider: Provider,
    project_root: &Path,
    home: Option<&Path>,
    name: &str,
    builtins: &[BuiltinSkill],
) -> AppResult<String> {
    let skills = find_all(provider, project_root, home, builtins);
    skills
        .iter()
        .find(|f| f.skill.name == name)
        .or_else(|| skills.iter().find(|f| f.is_in(name)))
        .and_then(|f| match &f.source {
            Source::Folder(dir) => read_file(dir).map(|(body, _)| body),
            Source::Builtin(description) => Some(clip_body(description)),
        })
        .ok_or_else(|| AppError::NotFound("No file found for this skill".into()))
}

/// The prompt that gets the skills a message mentions to the agent, leaving to the message what
/// is done with them. It never starts with `/`: the CLI would expand that silently, with no sign
/// of the skill in its output.
pub fn with_skills(prompt: &str, skills: &[Requested], provider: Provider) -> String {
    if skills.is_empty() {
        return prompt.to_string();
    }
    let mut out = String::from(
        "The user's message mentions the skills below. The user's message decides what to do \
         with them, which may be not to run one at all.\n\n",
    );
    let named = |built_in: bool| -> Vec<String> {
        skills
            .iter()
            .filter(|s| s.inline.is_none() && s.dir.is_none() == built_in)
            .map(|s| format!("`{}`", s.id))
            .collect()
    };
    let loadable = named(false);
    if !loadable.is_empty() {
        out.push_str(&format!(
            "Before doing anything else, load each of these with the Skill tool: {}. \
             Loading one only gives you its instructions.\n\n",
            loadable.join(", ")
        ));
    }
    // A built-in skill may run as soon as it is loaded (a forked one does), so loading it
    // can't be asked for up front: that would run it however the message only names it.
    let built_in = named(true);
    if !built_in.is_empty() {
        out.push_str(&format!(
            "These skills are built in, and some run as soon as they are loaded, so call the \
             Skill tool for each only when the message asks for what it does: {}.\n\n",
            built_in.join(", ")
        ));
    }
    let load_it = match provider {
        Provider::OpenAi | Provider::Cursor => "read its SKILL.md",
        Provider::Claude => "call the Skill tool for it",
    };
    for skill in skills {
        let (Some(body), Some(dir)) = (&skill.inline, &skill.dir) else {
            continue;
        };
        out.push_str(&format!(
            "The instructions of `{name}` are already here, so do not {load_it}. \
             Its base directory is {dir}\n<skill name=\"{name}\">\n{body}\n</skill>\n\n",
            name = skill.name,
            dir = dir.display(),
        ));
    }
    out.push_str("The user's message:\n\n");
    out.push_str(prompt);
    out
}

/// A skill's text without its frontmatter, and whether it goes in the prompt.
fn read_file(dir: &Path) -> Option<(String, bool)> {
    let file = fs::File::open(dir.join(SKILL_FILE)).ok()?;
    let mut bytes = Vec::new();
    file.take(READ_LIMIT + BODY_LIMIT as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let (frontmatter, body) = split_frontmatter(&text);
    Some((clip_body(body.trim()), needs_inlining(frontmatter)))
}

/// Whether the agent can't be asked to load a skill: only the user may run it, or it brings
/// permissions or hooks, which it gets no rule for so as not to outgrow the thread's level.
fn needs_inlining(frontmatter: &str) -> bool {
    frontmatter
        .lines()
        .filter(|line| !line.starts_with([' ', '\t']))
        .filter_map(|line| line.split_once(':'))
        .any(|(key, value)| match unquote(key).as_str() {
            "allowed-tools" | "hooks" => true,
            "disable-model-invocation" => unquote(value).eq_ignore_ascii_case("true"),
            _ => false,
        })
}

/// The text of a leading `---` block and what follows it. Without a closed block, all is body.
fn split_frontmatter(text: &str) -> (&str, &str) {
    let text = text.trim_start_matches('\u{feff}');
    let mut lines = text.split_inclusive('\n');
    let Some(first) = lines.next().filter(|l| l.trim_end() == "---") else {
        return ("", text);
    };
    let mut end = first.len();
    for line in lines {
        if line.trim_end() == "---" {
            return (&text[first.len()..end], &text[end + line.len()..]);
        }
        end += line.len();
    }
    ("", text)
}

fn clip_body(body: &str) -> String {
    if body.len() <= BODY_LIMIT {
        return body.to_string();
    }
    let mut end = BODY_LIMIT;
    while !body.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &body[..end])
}

/// `name` and `description` from a leading `---` block. Values may be quoted, a block scalar
/// (`>`, `|`) or continue on indented lines; they come back as one line.
fn parse_frontmatter(text: &str) -> (Option<String>, Option<String>) {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return (None, None);
    }
    let block: Vec<&str> = lines.take_while(|l| l.trim_end() != "---").collect();

    let (mut name, mut description) = (None, None);
    let mut i = 0;
    while i < block.len() {
        let line = block[i];
        i += 1;
        let top_level = !line.starts_with([' ', '\t']);
        let Some((key, rest)) = line.split_once(':').filter(|_| top_level) else {
            continue;
        };
        let mut parts = vec![rest.trim()];
        while i < block.len() && (block[i].starts_with([' ', '\t']) || block[i].trim().is_empty()) {
            parts.push(block[i].trim());
            i += 1;
        }
        match key.trim() {
            "name" => name = Some(scalar(&parts)),
            "description" => description = Some(scalar(&parts)),
            _ => {}
        }
    }
    (name.filter(|n| !n.is_empty()), description.filter(|d| !d.is_empty()))
}

/// Joins a value's lines into one, dropping block scalar indicators and the quotes around it.
fn scalar(parts: &[&str]) -> String {
    let first = parts[0];
    let is_block = matches!(first.chars().next(), Some('>' | '|'))
        && first.chars().skip(1).all(|c| matches!(c, '+' | '-' | '0'..='9'));
    let rest = if is_block { &parts[1..] } else { parts };
    let joined = rest.iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join(" ");
    unquote(&joined)
}

fn unquote(value: &str) -> String {
    let value = value.trim();
    if let Some(inner) = value.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
        return inner.replace("\\\"", "\"").replace("\\\\", "\\");
    }
    if let Some(inner) = value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
        return inner.replace("''", "'");
    }
    value.to_string()
}

fn truncate(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let cut: String = text.chars().take(max).collect();
    format!("{}…", cut.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("tiny-coder-skills-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).expect("temp dir");
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_skill(root: &Path, config: &str, folder: &str, content: &str) {
        let dir = root.join(config).join("skills").join(folder);
        fs::create_dir_all(&dir).expect("skill dir");
        fs::write(dir.join(SKILL_FILE), content).expect("skill file");
    }

    #[test]
    fn provider_maps_to_its_config_folder() {
        assert_eq!(config_dirs(Provider::Claude), [".claude"]);
        assert_eq!(config_dirs(Provider::OpenAi), [".agents", ".codex"]);
        assert_eq!(config_dirs(Provider::Cursor), [".cursor", ".agents"]);
    }

    #[test]
    fn reads_plain_and_quoted_values() {
        let (name, description) = parse_frontmatter("---\nname: deploy\ndescription: \"Ship it: now\"\n---\nbody");
        assert_eq!(name.as_deref(), Some("deploy"));
        assert_eq!(description.as_deref(), Some("Ship it: now"));
        let (name, description) = parse_frontmatter("---\nname: 'a'\ndescription: 'it''s fine'\n---\n");
        assert_eq!(name.as_deref(), Some("a"));
        assert_eq!(description.as_deref(), Some("it's fine"));
    }

    #[test]
    fn reads_multiline_and_block_values() {
        let (_, folded) = parse_frontmatter("---\nname: x\ndescription: >\n  first line\n  second line\nlicense: MIT\n---\n");
        assert_eq!(folded.as_deref(), Some("first line second line"));
        let (_, plain) = parse_frontmatter("---\nname: x\ndescription: starts here\n  and goes on\n---\n");
        assert_eq!(plain.as_deref(), Some("starts here and goes on"));
        let (_, literal) = parse_frontmatter("---\ndescription: |-\n  one\n  two\n---\n");
        assert_eq!(literal.as_deref(), Some("one two"));
    }

    #[test]
    fn ignores_nested_keys_and_missing_frontmatter() {
        let (name, description) = parse_frontmatter("---\nmetadata:\n  name: nested\n---\n");
        assert_eq!((name, description), (None, None));
        assert_eq!(parse_frontmatter("# Just a doc\nname: nope"), (None, None));
    }

    #[test]
    fn truncates_long_descriptions() {
        let long = "a".repeat(500);
        let out = truncate(&long, 10);
        assert_eq!(out.chars().count(), 11);
        assert!(out.ends_with('…'));
        assert_eq!(truncate("short", 10), "short");
    }

    #[test]
    fn name_falls_back_to_the_folder() {
        let project = TempDir::new();
        write_skill(&project.0, ".claude", "folder-name", "---\ndescription: No name here\n---\n");
        write_skill(&project.0, ".claude", "no-frontmatter", "just text");
        let skills = list(Provider::Claude, &project.0, None, &[]);
        let names: Vec<&str> = skills.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["folder-name", "no-frontmatter"]);
        assert_eq!(skills[0].description, "No name here");
        assert_eq!(skills[1].description, "");
    }

    #[test]
    fn both_scopes_are_listed_global_first_and_sorted() {
        let project = TempDir::new();
        let home = TempDir::new();
        write_skill(&project.0, ".claude", "zeta", "---\nname: zeta\ndescription: project zeta\n---\n");
        write_skill(&home.0, ".claude", "zeta", "---\nname: zeta\ndescription: home zeta\n---\n");
        write_skill(&home.0, ".claude", "alpha", "---\nname: alpha\ndescription: home alpha\n---\n");
        let skills = list(Provider::Claude, &project.0, Some(&home.0), &[]);
        let found: Vec<(&str, SkillScope, &str)> = skills
            .iter()
            .map(|s| (s.name.as_str(), s.scope, s.description.as_str()))
            .collect();
        assert_eq!(
            found,
            [
                ("alpha", SkillScope::Global, "home alpha"),
                ("zeta", SkillScope::Global, "home zeta"),
                ("zeta", SkillScope::Project, "project zeta"),
            ]
        );
    }

    #[test]
    fn a_project_that_is_the_home_folder_lists_its_skills_once() {
        let home = TempDir::new();
        write_skill(&home.0, ".claude", "solo", "---\nname: solo\n---\n");
        let skills = list(Provider::Claude, &home.0, Some(&home.0), &[]);
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].scope, SkillScope::Project);
    }

    #[test]
    fn scope_follows_where_the_skill_lives() {
        let project = TempDir::new();
        let home = TempDir::new();
        write_skill(&project.0, ".claude", "local", "---\nname: local\n---\n");
        write_skill(&home.0, ".claude", "shared", "---\nname: shared\n---\n");
        let skills = list(Provider::Claude, &project.0, Some(&home.0), &[]);
        let scopes: Vec<(&str, SkillScope)> = skills.iter().map(|s| (s.name.as_str(), s.scope)).collect();
        assert_eq!(scopes, [("shared", SkillScope::Global), ("local", SkillScope::Project)]);
    }

    #[test]
    fn each_provider_reads_its_own_folder() {
        let project = TempDir::new();
        write_skill(&project.0, ".claude", "for-claude", "---\nname: for-claude\n---\n");
        write_skill(&project.0, ".agents", "for-openai", "---\nname: for-openai\n---\n");
        let claude = list(Provider::Claude, &project.0, None, &[]);
        let openai = list(Provider::OpenAi, &project.0, None, &[]);
        assert_eq!(claude.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["for-claude"]);
        assert_eq!(openai.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["for-openai"]);
    }

    #[test]
    fn only_whole_known_tokens_are_requests() {
        let names = ["deploy", "tmp", "vercel:env"];
        assert_eq!(mentioned("please /deploy, then /vercel:env.", '/', &names), ["deploy", "vercel:env"]);
        assert_eq!(mentioned("/deploy", '/', &names), ["deploy"]);
        assert_eq!(mentioned("(see /deploy) now?\n/tmp?! /deploy;", '/', &names), ["deploy", "tmp"]);
        // Paths, longer words, unknown commands and glued slashes are left alone.
        let other = "/tmp/x a/deploy /deployment /compact /Deploy (/deploy /deploy.md / //deploy";
        assert!(mentioned(other, '/', &names).is_empty());
    }

    #[test]
    fn requested_skills_carry_their_folder_and_only_manual_ones_their_body() {
        let project = TempDir::new();
        write_skill(&project.0, ".claude", "auto", "---\nname: auto\n---\nAuto body");
        write_skill(
            &project.0,
            ".claude",
            "ship-folder",
            "---\nname: ship\ndisable-model-invocation: true\n---\n\n# Ship\nDo it.\n",
        );
        let found = requested("use /ship and /auto, then /ship", Provider::Claude, &project.0, None, &[]);
        let names: Vec<(&str, &str)> = found.iter().map(|s| (s.name.as_str(), s.id.as_str())).collect();
        assert_eq!(names, [("ship", "ship-folder"), ("auto", "auto")]);
        assert_eq!(found[0].dir, Some(project.0.join(".claude/skills/ship-folder")));
        assert_eq!(found[0].inline.as_deref(), Some("# Ship\nDo it."));
        assert_eq!(found[1].inline, None);
        assert!(requested("no skills here", Provider::Claude, &project.0, None, &[]).is_empty());
    }

    #[test]
    fn skills_that_bring_their_own_permissions_go_in_the_prompt() {
        let project = TempDir::new();
        for (name, frontmatter) in [
            ("tools", "allowed-tools: Bash"),
            ("list", "allowed-tools:\n  - Bash"),
            ("quoted", "\"allowed-tools\" : Bash"),
            ("hooked", "hooks:\n  PreToolUse: []"),
            ("manual", "disable-model-invocation: true"),
            ("open", "disable-model-invocation: false"),
            ("nested", "metadata:\n  allowed-tools: Bash\n  hooks: none"),
        ] {
            let text = format!("---\nname: {name}\n{frontmatter}\n---\nBody of {name}");
            write_skill(&project.0, ".claude", name, &text);
        }
        let asked = "/tools /list /quoted /hooked /manual /open /nested";
        let inlined: Vec<(String, bool)> = requested(asked, Provider::Claude, &project.0, None, &[])
            .into_iter()
            .map(|s| (s.name, s.inline.is_some()))
            .collect();
        let expected = [
            ("tools", true),
            ("list", true),
            ("quoted", true),
            ("hooked", true),
            ("manual", true),
            ("open", false),
            ("nested", false),
        ]
        .map(|(name, inline)| (name.to_string(), inline));
        assert_eq!(inlined, expected);
    }

    #[test]
    fn the_global_skill_wins_a_shared_name() {
        let project = TempDir::new();
        let home = TempDir::new();
        write_skill(&project.0, ".claude", "same", "---\nname: same\n---\nproject body");
        write_skill(&home.0, ".claude", "same", "---\nname: same\n---\nhome body");
        let body = read_body(Provider::Claude, &project.0, Some(&home.0), "same", &[]).expect("a body");
        assert_eq!(body, "home body");
        let found = requested("/same", Provider::Claude, &project.0, Some(&home.0), &[]);
        assert_eq!(found.len(), 1);
        assert!(found[0].dir.as_ref().is_some_and(|d| d.starts_with(&home.0)));
    }

    #[test]
    fn a_body_is_read_by_name_without_its_frontmatter_and_capped() {
        let project = TempDir::new();
        write_skill(&project.0, ".claude", "doc", "---\nname: doc\n---\n\n# Title\n\n---\n\nText\n");
        write_skill(&project.0, ".claude", "bare", "Just text");
        write_skill(&project.0, ".claude", "long", &format!("---\nname: long\n---\n{}", "é".repeat(BODY_LIMIT)));
        let read = |name: &str| read_body(Provider::Claude, &project.0, None, name, &[]);
        assert_eq!(read("doc").expect("doc"), "# Title\n\n---\n\nText");
        assert_eq!(read("bare").expect("bare"), "Just text");
        let long = read("long").expect("long");
        assert!(long.len() <= BODY_LIMIT + '…'.len_utf8());
        assert!(long.ends_with('…'));
        for unknown in ["nope", "../doc", "doc/SKILL.md", ""] {
            assert!(matches!(read(unknown), Err(AppError::NotFound(_))), "{unknown}");
        }
    }

    #[test]
    fn a_body_is_also_read_by_folder_name_after_the_listed_names() {
        let project = TempDir::new();
        let home = TempDir::new();
        write_skill(&project.0, ".claude", "write-prd", "---\nname: write-a-prd\n---\nPRD body");
        write_skill(&home.0, ".claude", "ship", "---\nname: release\n---\nfolder body");
        write_skill(&project.0, ".claude", "other", "---\nname: ship\n---\nname body");
        let read = |name: &str| read_body(Provider::Claude, &project.0, Some(&home.0), name, &[]);
        assert_eq!(read("write-prd").expect("by folder"), "PRD body");
        assert_eq!(read("write-a-prd").expect("by name"), "PRD body");
        // A name wins over another skill's folder, even one of an earlier scope.
        assert_eq!(read("ship").expect("name first"), "name body");
        assert!(matches!(
            read("plugin:skill"),
            Err(AppError::NotFound(why)) if why == "No file found for this skill"
        ));
    }

    fn asked(name: &str, dir: &str, inline: Option<&str>) -> Requested {
        Requested {
            name: name.into(),
            id: name.into(),
            dir: Some(PathBuf::from(dir)),
            inline: inline.map(String::from),
        }
    }

    #[test]
    fn the_prompt_asks_to_load_skills_and_never_starts_with_a_slash() {
        let loadable = [asked("ship", "/s/ship", None), asked("test", "/s/test", None)];
        let out = with_skills("/ship it", &loadable, Provider::Claude);
        assert!(!out.starts_with('/'));
        assert!(out.contains(
            "Before doing anything else, load each of these with the Skill tool: `ship`, `test`."
        ));
        assert!(out.ends_with("/ship it"));

        let manual = [asked("plan", "/s/plan", Some("Plan body"))];
        let inlined = with_skills("/plan this", &manual, Provider::Claude);
        assert!(!inlined.starts_with('/'));
        assert!(inlined.contains("Plan body"));
        assert!(inlined.contains("/s/plan"));
        assert!(!inlined.contains("load each of these"));
        assert!(inlined.ends_with("/plan this"));

        // Naming a skill is not asking to run it.
        for told in [with_skills("Don't run /ship yet", &loadable, Provider::Claude), inlined] {
            assert!(told.starts_with("The user's message mentions"), "{told}");
            assert!(told.contains("The user's message decides what to do with them"), "{told}");
        }

        assert_eq!(with_skills("/compact", &[], Provider::Claude), "/compact");
    }

    #[test]
    fn missing_folders_and_stray_entries_are_empty() {
        let project = TempDir::new();
        assert!(list(Provider::Claude, &project.0, Some(&project.0.join("nowhere")), &[]).is_empty());
        let skills_dir = project.0.join(".claude").join("skills");
        fs::create_dir_all(skills_dir.join("empty-folder")).expect("dir");
        fs::write(skills_dir.join("loose-file.md"), "x").expect("file");
        assert!(list(Provider::Claude, &project.0, None, &[]).is_empty());
    }

    fn builtin(name: &str, description: &str) -> BuiltinSkill {
        BuiltinSkill {
            name: name.into(),
            description: description.into(),
        }
    }

    #[test]
    fn built_in_skills_follow_the_disk_ones_on_one_line() {
        let project = TempDir::new();
        write_skill(&project.0, ".claude", "local", "---\nname: local\n---\n");
        let long = format!("First line\n  {}", "a".repeat(500));
        let builtins = [builtin("verify", &long), builtin("dataviz", "Charts")];
        let skills = list(Provider::Claude, &project.0, None, &builtins);
        let found: Vec<(&str, SkillScope)> = skills.iter().map(|s| (s.name.as_str(), s.scope)).collect();
        assert_eq!(
            found,
            [
                ("local", SkillScope::Project),
                ("dataviz", SkillScope::Builtin),
                ("verify", SkillScope::Builtin),
            ]
        );
        assert!(skills[2].description.starts_with("First line a"));
        assert_eq!(skills[2].description.chars().count(), DESCRIPTION_LIMIT + 1);
    }

    #[test]
    fn a_disk_skill_hides_the_built_in_one_of_its_name_or_folder() {
        let project = TempDir::new();
        let home = TempDir::new();
        write_skill(&project.0, ".claude", "review", "---\nname: code-review\n---\n");
        write_skill(&home.0, ".claude", "loop", "---\nname: repeat\n---\n");
        write_skill(&home.0, ".claude", "init", "---\nname: init\n---\n");
        let builtins = ["code-review", "loop", "init", "run", "run"].map(|n| builtin(n, ""));
        let skills = list(Provider::Claude, &project.0, Some(&home.0), &builtins);
        let kept: Vec<&str> = skills
            .iter()
            .filter(|s| s.scope == SkillScope::Builtin)
            .map(|s| s.name.as_str())
            .collect();
        assert_eq!(kept, ["run"]);
    }

    #[test]
    fn a_built_in_skill_can_be_asked_for_and_has_no_folder() {
        let project = TempDir::new();
        write_skill(&project.0, ".claude", "mine", "---\nname: mine\n---\n");
        let builtins = [builtin("dataviz", "Charts"), builtin("mine", "Shadowed")];
        let found = requested("/dataviz and /mine", Provider::Claude, &project.0, None, &builtins);
        let got: Vec<(&str, &str, bool, bool)> = found
            .iter()
            .map(|s| (s.name.as_str(), s.id.as_str(), s.dir.is_some(), s.inline.is_some()))
            .collect();
        assert_eq!(got, [("dataviz", "dataviz", false, false), ("mine", "mine", true, false)]);
    }

    #[test]
    fn a_built_in_skill_reads_as_its_whole_description() {
        let project = TempDir::new();
        write_skill(&project.0, ".claude", "mine", "---\nname: mine\n---\nDisk body");
        let long = format!("Line one\nLine two {}", "a".repeat(500));
        let builtins = [builtin("dataviz", &long), builtin("mine", "Shadowed")];
        let read = |name: &str| read_body(Provider::Claude, &project.0, None, name, &builtins);
        assert_eq!(read("dataviz").expect("built-in"), long);
        assert_eq!(read("mine").expect("disk"), "Disk body");
        assert!(matches!(read("nope"), Err(AppError::NotFound(_))));
    }

    #[test]
    fn built_in_skills_are_only_run_when_the_message_asks_for_their_work() {
        let built_in = Requested {
            name: "code-review".into(),
            id: "code-review".into(),
            dir: None,
            inline: None,
        };
        // Some run as soon as they are loaded, so naming one must not load it.
        let alone = with_skills("is /code-review any good?", std::slice::from_ref(&built_in), Provider::Claude);
        assert!(alone.starts_with("The user's message mentions"));
        assert!(!alone.contains("load each of these"));
        assert!(alone.contains("only when the message asks for what it does: `code-review`."));
        assert!(alone.ends_with("is /code-review any good?"));

        let both = [asked("ship", "/s/ship", None), built_in];
        let mixed = with_skills("/ship, /code-review", &both, Provider::Claude);
        assert!(mixed.contains("load each of these with the Skill tool: `ship`."));
        assert!(mixed.contains("asks for what it does: `code-review`."));
    }
}
