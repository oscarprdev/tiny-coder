import type { Permission } from "./types";

/** Permission levels, safest first. Each provider maps the ones it takes to flags of its CLI. */
export const PERMISSIONS: { id: Permission; name: string }[] = [
  { id: "readOnly", name: "Read only" },
  { id: "edit", name: "Edit" },
  { id: "editShell", name: "Edit + safe shell" },
  { id: "full", name: "Full access" },
];

export const DEFAULT_PERMISSION: Permission = "edit";

export const permissionName = (id: string) => PERMISSIONS.find((p) => p.id === id)?.name ?? id;

const rank = (id: Permission) => PERMISSIONS.findIndex((p) => p.id === id);

export const isBelow = (level: Permission, other: Permission) => rank(level) < rank(other);
