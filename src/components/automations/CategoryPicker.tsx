import { Tag } from "lucide-react";
import type { AutomationCategory } from "../../lib/types";
import { MenuItem } from "../ui/Menu";
import { Picker } from "./Picker";

/** The categories, in the order of the gallery's tabs. They have no icon: that is the automation's. */
export const CATEGORIES: Record<AutomationCategory, string> = {
  featured: "Featured",
  quality: "Quality",
  maintenance: "Maintenance",
  reports: "Reports",
  security: "Security",
};
export const CATEGORY_IDS = Object.keys(CATEGORIES) as AutomationCategory[];

interface CategoryPickerProps {
  category: AutomationCategory;
  onPick: (category: AutomationCategory) => void;
}

/** What an automation is about, which is where the gallery shows it. Its icon is the picker's, whatever is picked. */
export function CategoryPicker({ category, onPick }: CategoryPickerProps) {
  return (
    <Picker label="Category" className="composer-effort model-trigger" width={160} icon={<Tag size={14} />} value={CATEGORIES[category]}>
      {(close) =>
        CATEGORY_IDS.map((id) => (
          <MenuItem
            key={id}
            label={CATEGORIES[id]}
            checked={id === category}
            onSelect={() => {
              close();
              onPick(id);
            }}
          />
        ))
      }
    </Picker>
  );
}
