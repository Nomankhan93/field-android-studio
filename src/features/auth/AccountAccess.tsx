import { useState } from "react";
import { Row } from "../../shared/legacyTypes";
import { Select, human } from "../../shared/ui/FormFields";
import styles from "./Auth.module.css";
import { ConfirmDialog } from "../../components/ui/FieldLanceUI";
export function AccountAccess({
  account,
  busy,
  save,
}: {
  account: Row;
  busy: boolean;
  save: (r: string, s: string) => void;
}) {
  const [role, setRole] = useState(account.platform_role),
    [status, setStatus] = useState(account.status),
    [confirming, setConfirming] = useState(false);
  const changed = role !== account.platform_role || status !== account.status;
  return (
    <form
      className={styles.accountRow}
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) setConfirming(true);
      }}
    >
      <strong>{account.email}</strong>
      <Select
        label="Platform role"
        value={role}
        onChange={setRole}
        values={[
          "volunteer",
          "volunteer_manager",
          "ngo_manager",
          "auditor",
          "survey_manager",
          "admin",
          "super_admin",
        ]}
      />
      <Select
        label="Account status"
        value={status}
        onChange={setStatus}
        values={["active", "suspended"]}
      />
      <button className="secondary" disabled={busy || !changed}>
        Update access
      </button>
      <ConfirmDialog
        open={confirming}
        title="Update account access?"
        description={`${account.email}: platform role ${human(account.platform_role)} → ${human(role)}, account status ${human(account.status)} → ${human(status)}.${status === "suspended" ? " A suspended account cannot use FieldLance until restored." : ""}`}
        confirmLabel="Update access"
        danger={status === "suspended" || role === "super_admin" || role === "admin"}
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={() => { setConfirming(false); save(role, status); }}
      />
    </form>
  );
}
