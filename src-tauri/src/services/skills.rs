//! Skills a provider's CLI can run: `<folder>/<skills dir>/*/SKILL.md`, in the project and in the home folder.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::Path;

use crate::models::{Provider, Skill, SkillScope};

/// The folder of a provider's config that holds its skills, project and home alike. The one place to change it.
pub fn config_dir(provider: Provider) -> &'static str {
    match provider {
        Provider::Claude => ".claude",
        Provider::Grok => ".cursor",
    }
}

const SKILL_FILE: &str = "SKILL.md";
/// Only the frontmatter is needed; skill files can be long.
const READ_LIMIT: u64 = 16 * 1024;
const DESCRIPTION_LIMIT: usize = 240;

/// The skills of a provider: the home folder's (global), then the folder's (project), each
/// sorted by name. A name in both scopes is listed in both. Missing or unreadable folders
/// and files are skipped.
pub fn list(provider: Provider, project_root: &Path, home: Option<&Path>) -> Vec<Skill> {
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
        let mut found: BTreeMap<String, Skill> = BTreeMap::new();
        for skill in read_dir(&root.join(config_dir(provider)).join("skills"), scope) {
            found.entry(skill.name.clone()).or_insert(skill);
        }
        let mut scoped: Vec<Skill> = found.into_values().collect();
        scoped.sort_by_key(|s| s.name.to_lowercase());
        skills.extend(scoped);
    }
    skills
}

fn read_dir(dir: &Path, scope: SkillScope) -> Vec<Skill> {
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
            Some(Skill {
                name,
                scope,
                description: truncate(&description.unwrap_or_default(), DESCRIPTION_LIMIT),
            })
        })
        .collect()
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
        assert_eq!(config_dir(Provider::Claude), ".claude");
        assert_eq!(config_dir(Provider::Grok), ".cursor");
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
        let skills = list(Provider::Claude, &project.0, None);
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
        let skills = list(Provider::Claude, &project.0, Some(&home.0));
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
        let skills = list(Provider::Claude, &home.0, Some(&home.0));
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].scope, SkillScope::Project);
    }

    #[test]
    fn scope_follows_where_the_skill_lives() {
        let project = TempDir::new();
        let home = TempDir::new();
        write_skill(&project.0, ".claude", "local", "---\nname: local\n---\n");
        write_skill(&home.0, ".claude", "shared", "---\nname: shared\n---\n");
        let skills = list(Provider::Claude, &project.0, Some(&home.0));
        let scopes: Vec<(&str, SkillScope)> = skills.iter().map(|s| (s.name.as_str(), s.scope)).collect();
        assert_eq!(scopes, [("shared", SkillScope::Global), ("local", SkillScope::Project)]);
    }

    #[test]
    fn each_provider_reads_its_own_folder() {
        let project = TempDir::new();
        write_skill(&project.0, ".claude", "for-claude", "---\nname: for-claude\n---\n");
        write_skill(&project.0, ".cursor", "for-grok", "---\nname: for-grok\n---\n");
        let claude = list(Provider::Claude, &project.0, None);
        let grok = list(Provider::Grok, &project.0, None);
        assert_eq!(claude.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["for-claude"]);
        assert_eq!(grok.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["for-grok"]);
    }

    #[test]
    fn missing_folders_and_stray_entries_are_empty() {
        let project = TempDir::new();
        assert!(list(Provider::Claude, &project.0, Some(&project.0.join("nowhere"))).is_empty());
        let skills_dir = project.0.join(".claude").join("skills");
        fs::create_dir_all(skills_dir.join("empty-folder")).expect("dir");
        fs::write(skills_dir.join("loose-file.md"), "x").expect("file");
        assert!(list(Provider::Claude, &project.0, None).is_empty());
    }
}
