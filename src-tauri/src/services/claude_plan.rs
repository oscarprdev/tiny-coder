//! The subscription's limits as Claude Code reports them to a `get_usage` control request.
//! The shape is undocumented and may change: every field is optional here, and what cannot
//! be read is skipped. Plain Rust, no Tauri types.

use serde_json::Value;

use crate::models::{ModelShare, PlanLimit, PlanLimitKind, PlanUsage};

/// Reads the CLI's answer to `get_usage`. `None` for any other line; `Some(None)` when the
/// CLI answered and there is nothing to show (an error, or a shape that cannot be read).
pub fn parse_plan_usage(line: &str) -> Option<Option<PlanUsage>> {
    let value: Value = serde_json::from_str(line.trim()).ok()?;
    if value["type"] != "control_response" {
        return None;
    }
    let response = &value["response"];
    if response["subtype"] == "error" {
        return Some(None);
    }
    Some(plan_usage(&response["response"]))
}

fn plan_usage(body: &Value) -> Option<PlanUsage> {
    let rate_limits = &body["rate_limits"];
    let mut limits: Vec<PlanLimit> = rate_limits["limits"]
        .as_array()
        .map(|entries| entries.iter().filter_map(listed_limit).collect())
        .unwrap_or_default();
    // The same answer also has the two main windows on their own.
    if limits.is_empty() {
        limits.extend(window(&rate_limits["five_hour"], PlanLimitKind::Session));
        limits.extend(window(&rate_limits["seven_day"], PlanLimitKind::Weekly));
    }
    // No limits is only true when the CLI says so; otherwise the shape was not understood.
    if limits.is_empty() && body["rate_limits_available"] != false {
        return None;
    }
    let models = body["behaviors"]["week"]["models"]
        .as_array()
        .map(|entries| entries.iter().filter_map(model_share).collect())
        .unwrap_or_default();
    Some(PlanUsage {
        plan: text(&body["subscription_type"]),
        limits,
        models,
    })
}

/// One entry of `rate_limits.limits`. Unknown kinds are skipped.
fn listed_limit(entry: &Value) -> Option<PlanLimit> {
    let (kind, model) = match entry["kind"].as_str()? {
        "session" => (PlanLimitKind::Session, None),
        "weekly_all" => (PlanLimitKind::Weekly, None),
        "weekly_scoped" => (
            PlanLimitKind::WeeklyModel,
            Some(text(&entry["scope"]["model"]["display_name"])?),
        ),
        _ => return None,
    };
    Some(PlanLimit {
        kind,
        model,
        percent: percent(&entry["percent_precise"]).or_else(|| percent(&entry["percent"]))?,
        resets_at: text(&entry["resets_at"]),
    })
}

/// `rate_limits.five_hour` or `seven_day`, for an answer without a readable `limits` list.
fn window(entry: &Value, kind: PlanLimitKind) -> Option<PlanLimit> {
    Some(PlanLimit {
        kind,
        model: None,
        percent: percent(&entry["utilization_precise"])
            .or_else(|| percent(&entry["utilization"]))?,
        resets_at: text(&entry["resets_at"]),
    })
}

fn model_share(entry: &Value) -> Option<ModelShare> {
    Some(ModelShare {
        model: text(&entry["name"])?,
        share: percent(&entry["pct"])?,
    })
}

fn percent(value: &Value) -> Option<f64> {
    value.as_f64().map(|n| n.clamp(0.0, 100.0))
}

fn text(value: &Value) -> Option<String> {
    value.as_str().filter(|s| !s.is_empty()).map(String::from)
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::models::{ModelShare, PlanLimit, PlanLimitKind};

    fn answer(body: Value) -> String {
        json!({"type":"control_response","response":{"subtype":"success","request_id":"1","response":body}})
            .to_string()
    }

    fn read(body: Value) -> PlanUsage {
        parse_plan_usage(&answer(body))
            .expect("the answer")
            .expect("a readable one")
    }

    fn limit(
        kind: PlanLimitKind,
        model: Option<&str>,
        percent: f64,
        resets_at: Option<&str>,
    ) -> PlanLimit {
        PlanLimit {
            kind,
            model: model.map(String::from),
            percent,
            resets_at: resets_at.map(String::from),
        }
    }

    fn share(model: &str, share: f64) -> ModelShare {
        ModelShare {
            model: model.into(),
            share,
        }
    }

    #[test]
    fn reads_plan_limits_and_model_shares() {
        let usage = read(json!({
            "subscription_type": "max",
            "rate_limits_available": true,
            "rate_limits": {"limits": [
                {"kind":"session","percent":4,"percent_precise":3.5,"resets_at":"2026-01-02T16:40:00+00:00","scope":null},
                {"kind":"weekly_all","percent":20,"scope":null},
                {"kind":"weekly_scoped","percent":8,"scope":{"model":{"id":null,"display_name":"Fable"}}},
            ]},
            "behaviors": {"week": {"models": [
                {"name":"claude-sonnet-5-5","pct":62},
                {"name":"claude-opus-5-6","pct":11},
            ]}},
        }));
        assert_eq!(usage.plan.as_deref(), Some("max"));
        assert_eq!(
            usage.limits,
            [
                limit(
                    PlanLimitKind::Session,
                    None,
                    3.5,
                    Some("2026-01-02T16:40:00+00:00")
                ),
                limit(PlanLimitKind::Weekly, None, 20.0, None),
                limit(PlanLimitKind::WeeklyModel, Some("Fable"), 8.0, None),
            ]
        );
        assert_eq!(
            usage.models,
            [
                share("claude-sonnet-5-5", 62.0),
                share("claude-opus-5-6", 11.0)
            ]
        );
    }

    #[test]
    fn skips_what_it_cannot_read_and_clamps_percents() {
        let usage = read(json!({
            "rate_limits": {"limits": [
                {"kind":"monthly_something","percent":5},
                {"kind":"session"},
                {"kind":"weekly_scoped","percent":5,"scope":{"surface":"x"}},
                {"kind":"weekly_all","percent":140},
                "nonsense",
            ]},
            "behaviors": {"week": {"models": [{"pct":5}, {"name":"a"}, {"name":"b","pct":-3}]}},
        }));
        assert_eq!(usage.plan, None);
        assert_eq!(
            usage.limits,
            [limit(PlanLimitKind::Weekly, None, 100.0, None)]
        );
        assert_eq!(usage.models, [share("b", 0.0)]);
    }

    #[test]
    fn falls_back_to_the_two_windows_without_a_limits_list() {
        let usage = read(json!({"rate_limits": {
            "five_hour": {"utilization":4,"utilization_precise":3.5,"resets_at":"soon"},
            "seven_day": {"utilization":20},
        }}));
        assert_eq!(
            usage.limits,
            [
                limit(PlanLimitKind::Session, None, 3.5, Some("soon")),
                limit(PlanLimitKind::Weekly, None, 20.0, None),
            ]
        );
    }

    #[test]
    fn falls_back_to_the_two_windows_when_no_listed_limit_can_be_read() {
        for limits in [json!([]), json!([{"kind":"renamed","percent":5}])] {
            let usage = read(json!({"rate_limits": {
                "limits": limits,
                "seven_day": {"utilization":20},
            }}));
            assert_eq!(
                usage.limits,
                [limit(PlanLimitKind::Weekly, None, 20.0, None)]
            );
        }
    }

    #[test]
    fn an_account_without_plan_limits_has_none() {
        let usage = read(json!({"subscription_type": null, "rate_limits_available": false}));
        assert_eq!(usage, PlanUsage::default());
    }

    #[test]
    fn an_error_or_an_unreadable_answer_gives_nothing() {
        let error = r#"{"type":"control_response","response":{"subtype":"error","request_id":"1","error":"no"}}"#;
        assert_eq!(parse_plan_usage(error), Some(None));
        assert_eq!(
            parse_plan_usage(&answer(json!({"something": "else"}))),
            Some(None)
        );
    }

    #[test]
    fn other_lines_are_not_the_answer() {
        assert_eq!(
            parse_plan_usage(r#"{"type":"system","subtype":"hook_started"}"#),
            None
        );
        assert_eq!(parse_plan_usage("garbage"), None);
    }
}
