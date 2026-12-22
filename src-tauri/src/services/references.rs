//! Code the user selected in the diff or the file viewer and sends with a message.
//! The webview gives a relative path, the lines and the code; the agent gets all of
//! it in the prompt, the saved message keeps only the path and lines.

use serde::Deserialize;

use crate::error::{AppError, AppResult};
use crate::models::CodeRef;
use crate::services::files::validate_relative;

/// References per message.
pub const MAX_REFERENCES: usize = 10;
/// Characters of code per reference.
const MAX_SNIPPET_LEN: usize = 20_000;

/// A reference as it comes from the webview: the span plus the selected code.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceInput {
    #[serde(flatten)]
    pub span: CodeRef,
    pub text: String,
}

/// Checks the references and returns them with clean paths, ready to save.
pub fn check(inputs: &[ReferenceInput]) -> AppResult<Vec<CodeRef>> {
    if inputs.len() > MAX_REFERENCES {
        return Err(AppError::InvalidInput(format!(
            "At most {MAX_REFERENCES} code references per message"
        )));
    }
    inputs
        .iter()
        .map(|input| {
            let span = &input.span;
            if span.start_line == 0 || span.end_line < span.start_line {
                return Err(AppError::InvalidInput("Invalid line range".into()));
            }
            if input.text.chars().count() > MAX_SNIPPET_LEN {
                return Err(AppError::InvalidInput("That selection is too long".into()));
            }
            let path = validate_relative(&span.path)?;
            if path.as_os_str().is_empty() {
                return Err(AppError::InvalidInput("Invalid path".into()));
            }
            Ok(CodeRef {
                path: path.to_string_lossy().replace('\\', "/"),
                ..span.clone()
            })
        })
        .collect()
}

/// What the agent is told about the references: the path, the lines and the code.
pub fn prompt_suffix(refs: &[CodeRef], inputs: &[ReferenceInput]) -> String {
    if refs.is_empty() {
        return String::new();
    }
    let blocks: Vec<String> = refs
        .iter()
        .zip(inputs)
        .map(|(r, input)| {
            let lines = if r.start_line == r.end_line {
                r.start_line.to_string()
            } else {
                format!("{}-{}", r.start_line, r.end_line)
            };
            let side = if r.removed { " (removed lines)" } else { "" };
            let fence = fence_for(&input.text);
            format!(
                "{}:{lines}{side}\n{fence}\n{}\n{fence}",
                r.path, input.text
            )
        })
        .collect();
    format!("\n\nReferenced code:\n\n{}", blocks.join("\n\n"))
}

/// A backtick fence longer than any run of backticks in the code.
pub fn fence_for(code: &str) -> String {
    let mut longest = 0;
    let mut run = 0;
    for c in code.chars() {
        if c == '`' {
            run += 1;
            longest = longest.max(run);
        } else {
            run = 0;
        }
    }
    "`".repeat(longest.max(2) + 1)
}
