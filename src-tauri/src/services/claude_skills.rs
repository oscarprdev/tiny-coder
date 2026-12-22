//! Reads the CLI's answer to `reload_skills`: the skills Claude Code ships with. Plain Rust.

use serde_json::Value;

use crate::services::builtin_skills::BuiltinSkill;

/// The built-in skills of a `reload_skills` answer, sorted by name. `None` for any other line,
/// `Some(None)` when the CLI refused the request. Skills of the user, a project, a plugin or
/// the account are not built-in: only entries the CLI marks `builtin` are kept.
pub fn parse_skills(line: &str) -> Option<Option<Vec<BuiltinSkill>>> {
    let value: Value = serde_json::from_str(line.trim()).ok()?;
    if value["type"] != "control_response" {
        return None;
    }
    let Some(entries) = value["response"]["response"]["skills"].as_array() else {
        return Some(None);
    };
    let mut skills: Vec<BuiltinSkill> = entries
        .iter()
        .filter(|entry| entry["builtin"] == true)
        .filter_map(|entry| {
            let name = entry["name"].as_str()?;
            // A skill is written as one `/name` token.
            if name.is_empty() || name.contains(char::is_whitespace) {
                return None;
            }
            Some(BuiltinSkill {
                name: name.to_string(),
                description: entry["description"].as_str().unwrap_or_default().to_string(),
            })
        })
        .collect();
    skills.sort_by(|a, b| a.name.cmp(&b.name));
    Some(Some(skills))
}

#[cfg(test)]
mod tests {
    use super::*;

    const RESPONSE: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"1","response":{"skills":[
        {"name":"verify","description":"Try your change","argumentHint":"","builtin":true},
        {"name":"mine","description":"A user skill","source":"user"},
        {"name":"xlsx","description":"Sheets","source":"synced"},
        {"name":"vercel:deploy","description":"Plugin"},
        {"name":"has space","builtin":true},
        {"name":"","builtin":true},
        {"name":"dataviz","builtin":true}
    ]}}}"#;

    fn names(line: &str) -> Vec<String> {
        parse_skills(line)
            .flatten()
            .expect("a list")
            .into_iter()
            .map(|s| s.name)
            .collect()
    }

    #[test]
    fn keeps_only_the_built_in_skills_sorted_by_name() {
        assert_eq!(names(RESPONSE), ["dataviz", "verify"]);
        let skills = parse_skills(RESPONSE).flatten().expect("a list");
        assert_eq!(skills[0].description, "");
        assert_eq!(skills[1].description, "Try your change");
    }

    #[test]
    fn a_cli_with_no_skills_answers_an_empty_list() {
        let line = r#"{"type":"control_response","response":{"subtype":"success","response":{"skills":[]}}}"#;
        assert_eq!(parse_skills(line), Some(Some(Vec::new())));
    }

    #[test]
    fn a_refusal_is_an_answer_without_a_list() {
        let line = r#"{"type":"control_response","response":{"subtype":"error","error":"Unsupported"}}"#;
        assert_eq!(parse_skills(line), Some(None));
    }

    #[test]
    fn other_lines_are_not_the_answer() {
        for line in ["garbage", r#"{"type":"system","subtype":"init","skills":["verify"]}"#] {
            assert_eq!(parse_skills(line), None, "{line}");
        }
    }
}
