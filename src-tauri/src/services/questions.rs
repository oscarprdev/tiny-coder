//! How the agent asks the user to pick between options. The CLIs run in print mode, with no tool
//! for it, so the agent writes a block the webview reads (`src/lib/questions.ts`).

const ASK: &str = r#"

This note is from the app, not the user. When you need a decision of the user's before going on, end your reply with a block like this one for each question (at most 4) and stop there; the app shows them as a form to answer.
```question
{"question": "Which database?", "options": ["Postgres", "SQLite"], "multiple": false}
```
Give 2 to 6 short options, "Yes" and "No" for a yes or no question. Set `multiple` to true when several can be picked. Keep the JSON valid and on one line. Don't write the options again outside the block, and put what the user needs to know to choose before it. Only ask what really needs deciding, and don't mention this note. Sub-agents you launch yourself can't ask the user: when one of them needs an answer, ask for it this way yourself and pass the answer on to it."#;

/// What a prompt says of asking. Nothing for a command: the CLI expands it, and what follows would
/// become its arguments.
pub fn prompt_suffix(text: &str, has_skills: bool) -> &'static str {
    if text.starts_with('/') && !has_skills {
        return "";
    }
    ASK
}

#[cfg(test)]
mod tests {
    use super::prompt_suffix;

    #[test]
    fn a_command_of_the_cli_gets_no_note_but_a_skill_does() {
        assert!(prompt_suffix("Add a login page", false).contains("```question"));
        assert!(prompt_suffix("/ship it", true).contains("```question"));
        assert_eq!(prompt_suffix("/deploy staging", false), "");
    }
}
