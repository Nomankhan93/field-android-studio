import { type ReactNode } from "react";
// Canonical role labels — see docs/USER-TYPES.md. Every known platform,
// organization-membership and project role must have an entry here so the UI
// never falls back to raw snake_case for a role. In particular
// survey_manager is platform FieldLance Staff ("Platform Survey Ops"),
// never an organization focal-person title.
export const publicRoleLabels: Record<string,string> = {
  volunteer: 'Field Worker',
  volunteer_manager: 'FieldLance Staff — Field Worker Review',
  ngo: 'Organization',
  ngo_admin: 'Organization Admin',
  member: 'Organization Member',
  ngo_manager: 'FieldLance Staff — Organization Review',
  survey_manager: 'Platform Survey Ops',
  auditor: 'FieldLance Auditor',
  admin: 'FieldLance Admin',
  super_admin: 'FieldLance Super Admin',
  project_manager: 'Project Manager',
  area_focal_person: 'Area Focal Person',
  project_staff: 'Project Staff',
};
export const human = (s: string) => publicRoleLabels[s] || s.replaceAll("_", " ");
export function Badge({ value }: { value: string }) {
  return <span className={"badge " + value}>{human(value)}</span>;
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
export function Select({
  value,
  onChange,
  values,
  label,
}: {
  value: string;
  onChange: (s: string) => void;
  values: string[];
  label: string;
}) {
  return (
    <Field label={label}>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {values.map((v) => (
          <option key={v} value={v}>
            {human(v)}
          </option>
        ))}
      </select>
    </Field>
  );
}
