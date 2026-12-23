//! The models the local Claude Code offers: reads its answer to `initialize`, and knows a few before
//! it is asked. Plain Rust, no Tauri types.

use serde_json::Value;

use crate::services::model_catalog::{description_of, is_known_effort, CatalogModel};

/// The CLI's aliases, which it always knows.
const FALLBACK: &[(&str, &str)] = &[("sonnet", "Sonnet"), ("opus", "Opus"), ("haiku", "Haiku")];

/// The CLI's entry that only repeats one of the others.
const DEFAULT_ENTRY: &str = "default";

/// Reads the CLI's answer to `initialize`. `None` for any other line, or a list with nothing in it.
pub fn parse_models(line: &str) -> Option<Vec<CatalogModel>> {
    let value: Value = serde_json::from_str(line.trim()).ok()?;
    if value["type"] != "control_response" {
        return None;
    }
    let entries = value["response"]["response"]["models"].as_array()?;
    // An older CLI says nothing about effort: that is unknown, not "takes none".
    let knows_effort = entries.iter().any(|e| e["supportsEffort"] == true);
    let models: Vec<CatalogModel> = entries
        .iter()
        .filter_map(|entry| {
            let id = entry["value"].as_str()?;
            if id.is_empty() || id == DEFAULT_ENTRY {
                return None;
            }
            let efforts = if !knows_effort {
                None
            } else if entry["supportsEffort"] != true {
                Some(Vec::new())
            } else {
                entry["supportedEffortLevels"].as_array().map(|levels| {
                    levels
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|level| is_known_effort(level))
                        .map(String::from)
                        .collect()
                })
            };
            Some(CatalogModel {
                id: id.to_string(),
                name: entry["displayName"].as_str().unwrap_or(id).to_string(),
                description: description_of(&entry["description"]),
                efforts,
                overflow: entry["overflow"] == true,
            })
        })
        .collect();
    (!models.is_empty()).then_some(models)
}

/// What it offers until a list is synced.
pub fn fallback() -> Vec<CatalogModel> {
    FALLBACK
        .iter()
        .map(|(id, name)| CatalogModel {
            id: (*id).to_string(),
            name: (*name).to_string(),
            description: None,
            efforts: None,
            overflow: false,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const RESPONSE: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"1","response":{"models":[
        {"value":"default","resolvedModel":"claude-opus-5-6","displayName":"Default (recommended)","supportsEffort":true,"supportedEffortLevels":["low"]},
        {"value":"opus","resolvedModel":"claude-opus-5-6","displayName":"Opus 5.6","description":"For complex work","supportsEffort":true,"supportedEffortLevels":["low","medium","high","xhigh","max"]},
        {"value":"claude-opus-4-6","displayName":"Opus 4.6","overflow":true,"supportsEffort":true,"supportedEffortLevels":["low","high","turbo","max"]},
        {"value":"claude-haiku-4-5-20251001","displayName":"Haiku 4.5","overflow":true}
    ]}}}"#;

    #[test]
    fn parses_the_models_without_the_default_entry() {
        let models = parse_models(RESPONSE).expect("a list");
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["opus", "claude-opus-4-6", "claude-haiku-4-5-20251001"]);
        assert_eq!(models[0].name, "Opus 5.6");
        assert_eq!(models[0].description.as_deref(), Some("For complex work"));
        assert_eq!(models[1].description, None);
        assert!(!models[0].overflow);
        assert!(models[1].overflow);
    }

    #[test]
    fn parses_the_effort_levels_each_model_takes() {
        let models = parse_models(RESPONSE).expect("a list");
        // Levels the app does not know are left out.
        assert_eq!(
            models[1].efforts.as_deref(),
            Some(&["low".to_string(), "high".into(), "max".into()][..])
        );
        assert_eq!(models[2].efforts.as_deref(), Some(&[][..]));
    }

    #[test]
    fn effort_support_is_unknown_when_no_model_mentions_it() {
        let line = r#"{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"opus","displayName":"Opus"}]}}}"#;
        assert_eq!(parse_models(line).expect("a list")[0].efforts, None);
    }

    #[test]
    fn other_lines_are_not_a_model_list() {
        for line in [
            "garbage",
            r#"{"type":"system","subtype":"hook_started"}"#,
            r#"{"type":"control_response","response":{"subtype":"error"}}"#,
            r#"{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"default"}]}}}"#,
        ] {
            assert_eq!(parse_models(line), None, "{line}");
        }
    }
}
