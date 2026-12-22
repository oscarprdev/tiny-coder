//! The font families installed on this machine, for the pickers in Settings > Appearance.

use std::collections::{BTreeMap, HashSet};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use crate::models::FontFamily;

/// One face of a family, as the system lists it.
pub struct FontFace {
    pub family: String,
    pub monospace: bool,
}

/// The families a picker offers: one per name (CSS ignores case), sorted, without the hidden
/// ones (".SF NS Mono") and any name CSS cannot hold.
pub fn families(faces: impl IntoIterator<Item = FontFace>) -> Vec<FontFamily> {
    let mut found = BTreeMap::<String, FontFamily>::new();
    for face in faces {
        let name = face.family;
        if name.trim().is_empty() || name.starts_with('.') || name.chars().any(char::is_control) {
            continue;
        }
        let family = found.entry(name.to_lowercase()).or_insert(FontFamily {
            name,
            monospace: false,
        });
        // Not every face of a monospace family carries the flag.
        family.monospace |= face.monospace;
    }
    found.into_values().collect()
}

/// Whether all these advance widths are one and the same.
fn fixed_pitch(widths: impl IntoIterator<Item = Option<u16>>) -> bool {
    let mut widths = widths.into_iter();
    match widths.next() {
        Some(Some(first)) if first > 0 => widths.all(|width| width == Some(first)),
        _ => false,
    }
}

/// Characters whose widths differ the most in a proportional font.
const PITCH_SAMPLE: [char; 7] = ['i', 'l', 'M', 'W', '.', '0', ' '];

/// Measures a face, for the many monospace fonts that do not say they are one (Monaco, Geist
/// Mono, Dank Mono).
fn draws_at_one_width(data: &[u8], index: u32) -> bool {
    let Ok(face) = ttf_parser::Face::parse(data, index) else {
        return false;
    };
    fixed_pitch(PITCH_SAMPLE.map(|c| face.glyph_index(c).and_then(|g| face.glyph_hor_advance(g))))
}

/// Every family's faces in the system's and the user's font folders. Reads many files: blocking.
fn installed_faces() -> Vec<FontFace> {
    let mut database = fontdb::Database::new();
    database.load_system_fonts();
    let mut measured = HashSet::new();
    database
        .faces()
        .filter_map(|face| {
            // The first name is the English one, which CSS matches.
            let (family, _) = face.families.first()?;
            // One upright face per family is enough to measure.
            let monospace = face.monospaced
                || (face.style == fontdb::Style::Normal
                    && measured.insert(family.clone())
                    && database
                        .with_face_data(face.id, draws_at_one_width)
                        .unwrap_or(false));
            Some(FontFace {
                family: family.clone(),
                monospace,
            })
        })
        .collect()
}

/// The last list read, so opening a picker again does not scan the disk again. It is read anew
/// once it is old, so a font installed meanwhile shows up.
pub struct FontCatalog {
    max_age: Duration,
    cache: Mutex<Option<(Instant, Vec<FontFamily>)>>,
}

impl FontCatalog {
    pub fn new(max_age: Duration) -> Self {
        Self {
            max_age,
            cache: Mutex::new(None),
        }
    }

    pub fn list(&self) -> Vec<FontFamily> {
        self.list_at(Instant::now(), installed_faces)
    }

    fn list_at(&self, now: Instant, scan: impl FnOnce() -> Vec<FontFace>) -> Vec<FontFamily> {
        // Held while scanning, so two callers never read the folders at once.
        let mut cache = self.cache.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((read, list)) = cache.as_ref() {
            if now.saturating_duration_since(*read) < self.max_age {
                return list.clone();
            }
        }
        let list = families(scan());
        *cache = Some((now, list.clone()));
        list
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn face(family: &str, monospace: bool) -> FontFace {
        FontFace {
            family: family.to_string(),
            monospace,
        }
    }

    fn names(list: &[FontFamily]) -> Vec<&str> {
        list.iter().map(|f| f.name.as_str()).collect()
    }

    #[test]
    fn glyphs_of_one_width_make_a_fixed_pitch() {
        assert!(fixed_pitch([Some(600), Some(600), Some(600)]));
        assert!(!fixed_pitch([Some(250), Some(800), Some(600)]));
        // A symbol font has no letters to compare, and one without widths says nothing.
        assert!(!fixed_pitch([Some(600), None, Some(600)]));
        assert!(!fixed_pitch([Some(0), Some(0)]));
        assert!(!fixed_pitch([]));
    }

    #[test]
    fn hidden_and_blank_families_are_left_out() {
        let list = families([
            face(".SF NS Mono", true),
            face("  ", false),
            face("Menlo", true),
        ]);
        assert_eq!(names(&list), ["Menlo"]);
    }

    #[test]
    fn faces_of_a_family_are_one_entry() {
        let list = families([
            face("Geist", false),
            face("Geist", false),
            face("geist", false),
        ]);
        assert_eq!(names(&list), ["Geist"]);
    }

    #[test]
    fn a_family_is_monospace_when_any_face_is() {
        let list = families([
            face("Dank Mono", false),
            face("Dank Mono", true),
            face("Arial", false),
        ]);
        assert_eq!(
            list.iter().map(|f| f.monospace).collect::<Vec<_>>(),
            [false, true]
        );
    }

    #[test]
    fn families_are_sorted_ignoring_case() {
        let list = families([
            face("menlo", true),
            face("Zapfino", false),
            face("Arial", false),
        ]);
        assert_eq!(names(&list), ["Arial", "menlo", "Zapfino"]);
    }

    #[test]
    fn a_name_css_cannot_hold_is_left_out() {
        let list = families([face("Bad\nFont", false), face("O'Neil \"Sans\"", false)]);
        assert_eq!(names(&list), ["O'Neil \"Sans\""]);
    }

    #[test]
    fn the_catalog_scans_again_only_once_the_list_is_old() {
        let catalog = FontCatalog::new(Duration::from_secs(60));
        let start = Instant::now();
        let scan = |name: &'static str| move || vec![face(name, true)];
        assert_eq!(names(&catalog.list_at(start, scan("A"))), ["A"]);
        let soon = start + Duration::from_secs(59);
        assert_eq!(names(&catalog.list_at(soon, scan("B"))), ["A"]);
        let late = start + Duration::from_secs(61);
        assert_eq!(names(&catalog.list_at(late, scan("B"))), ["B"]);
    }

    /// Run by hand: `cargo test --lib prints_this_machines_fonts -- --ignored --nocapture`.
    #[test]
    #[ignore = "reads this machine's fonts"]
    fn prints_this_machines_fonts() {
        let start = Instant::now();
        let list = families(installed_faces());
        let mono: Vec<&str> = list
            .iter()
            .filter(|f| f.monospace)
            .map(|f| f.name.as_str())
            .collect();
        println!("{} families in {:?}", list.len(), start.elapsed());
        println!("{} monospace: {mono:?}", mono.len());
    }
}
