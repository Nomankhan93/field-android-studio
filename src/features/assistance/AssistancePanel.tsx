import { useEffect, useState } from "react";
import { db, rpc } from "../../lib/supabase/client";
import type { Database } from "../../lib/supabase/database.types";
import {friendlyError} from "../../lib/observability";

type Entry = Database["public"]["Tables"]["assistance_entries"]["Row"];
const text = (f: FormData, k: string) => String(f.get(k) || "").trim();
export function AssistancePanel({
  personId,
  changed,
  refreshKey,
}: {
  personId: string;
  changed: () => void;
  refreshKey: number;
}) {
  const [entries, setEntries] = useState<Entry[]>([]),
    [page, setPage] = useState(0),
    [more, setMore] = useState(false),
    [rev, setRev] = useState(0),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  useEffect(() => {
    let live = true;
    setBusy(true);
    db!
      .from("assistance_entries")
      .select("*")
      .eq("person_id", personId)
      .order("delivered_on", { ascending: false })
      .order("id")
      .range(page * 50, page * 50 + 50)
      .then((r) => {
        if (!live) return;
        if (r.error) setError(friendlyError(r.error));
        else {
          setEntries((r.data || []).slice(0, 50));
          setMore((r.data || []).length > 50);
        }
        setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [personId, page, rev, refreshKey]);
  async function act(
    task: () => Promise<unknown>,
    msg: string,
    done?: () => void,
  ) {
    setBusy(true);
    setError("");
    try {
      await task();
      done?.();
      setMessage(msg);
      setRev((n) => n + 1);
      changed();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Assistance">
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>} <h3>Assistance timeline</h3>
      <p>
        Recorded deliveries for this person in this project. Voided entries
        remain in history. Direct assistance recording is retired: new support
        is recorded only through Beneficiary cases (case, assessed need,
        approved assistance request, distribution plan, then delivery) so
        approval and duplicate-support review are preserved. Historical
        entries below remain visible and can still be voided if incorrect.
      </p>
      {!busy && !entries.length && <p>No assistance entries on this page.</p>}
      {entries.map((a) => (
        <article className="document-row" key={a.id}>
          <h4>{a.description}</h4>
          <p>
            <strong>
              {a.kind === "cash"
                ? `PKR ${Number(a.amount_pkr).toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                : `${a.quantity} ${a.unit}`}
            </strong>{" "}
            · {a.category} · {a.status}
          </p>
          <p>
            {a.delivered_on} · {a.program} · Funded by {a.funding_source}
          </p>
          <p>Evidence reference: {a.evidence_reference}</p>
          {a.next_eligible_on && (
            <p>
              Next eligibility date: {a.next_eligible_on} (recorded guidance)
            </p>
          )}
          <details>
            <summary>Record and identity snapshot</summary>
            <p>
              Recorded by {a.created_by} ·{" "}
              {new Date(a.created_at).toLocaleString()} · Reference {a.id}
            </p>
            <pre className="survey-json">
              {JSON.stringify(a.identity_snapshot, null, 2)}
            </pre>
          </details>
          {a.status === "void" ? (
            <p>
              Voided: {a.void_reason} ·{" "}
              {a.voided_at && new Date(a.voided_at).toLocaleString()} ·{" "}
              {a.voided_by}
            </p>
          ) : (
            <details>
              <summary>Void incorrect entry</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void act(
                    () =>
                      rpc("void_assistance", {
                        p_id: a.id,
                        p_reason: text(f, "reason"),
                        p_version: a.version,
                      }),
                    "Entry voided. Its original details remain in history.",
                  );
                }}
              >
                <label className="field">
                  Reason
                  <textarea
                    name="reason"
                    required
                    minLength={5}
                    maxLength={1000}
                  />
                </label>
                <button className="secondary" disabled={busy}>
                  Void entry
                </button>
              </form>
            </details>
          )}
        </article>
      ))}
      <div className="actions">
        <button
          className="secondary"
          disabled={busy || page === 0}
          onClick={() => setPage((n) => n - 1)}
        >
          Previous
        </button>
        <span>Page {page + 1}</span>
        <button
          className="secondary"
          disabled={busy || !more}
          onClick={() => setPage((n) => n + 1)}
        >
          Next 50
        </button>
      </div>
    </section>
  );
}
