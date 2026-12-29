import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, CircleDot, ClipboardList, Clock3, Plus, RefreshCw, UserCheck } from "lucide-react";
import { rpc } from "../../lib/supabase/client";
import { human } from "../../shared/ui/FormFields";
import styles from "./TaskCenter.module.css";
import {friendlyError} from "../../lib/observability";


type Call = (name: string, args?: Record<string, unknown>) => Promise<unknown>;
const call = rpc as unknown as Call;

type TaskRow = {
  id: string;
  task_type: string;
  title: string;
  description: string;
  source_kind: string;
  source_ref: string;
  source_page: string;
  organization_id: string | null;
  project_id: string | null;
  assigned_to: string | null;
  created_by?: string | null;
  assigned_role: string | null;
  priority: "low" | "normal" | "high" | "urgent";
  status: "open" | "in_progress" | "completed" | "cancelled";
  due_at: string;
  escalation_level: number;
  version: number;
  created_at: string;
  updated_at: string;
  overdue: boolean;
  assignee_name: string | null;
  organization_name: string | null;
  project_title: string | null;
  sla_label: string;
};

type QueuePayload = { rows?: TaskRow[]; count?: number };
type View = "all" | "mine" | "team" | "due_today" | "overdue" | "escalated" | "completed";
type Mode = "personal" | "organization" | "staff" | "project";

type Props = {
  mode: Mode;
  organizationId?: string | null;
  projectId?: string | null;
  onNavigate: (page: string) => void;
  canCreate: boolean;
  /** Pages authorized in this workspace; source links outside it are hidden. */
  allowedPages?: readonly string[];
  currentUserId?: string;
  /** Auditor: server task access is read-only except own assigned/created tasks. */
  readOnlyUnlessOwn?: boolean;
  initialTaskId?: string | null;
};

const dateTime = (value: string) => new Intl.DateTimeFormat("en-PK", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value));
const priorityOrder: Record<TaskRow["priority"], number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export function TaskCenter({ mode, organizationId = null, projectId = null, onNavigate, canCreate, allowedPages, currentUserId, readOnlyUnlessOwn = false, initialTaskId = null }: Props) {
  const [view, setView] = useState<View>(mode === "personal" ? "mine" : "team");
  const [rows, setRows] = useState<TaskRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [linkedTask, setLinkedTask] = useState<TaskRow | null>(null);
  const [linkedError, setLinkedError] = useState("");
  const [linkedLoading, setLinkedLoading] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    setRows([]);
    void (async () => {
      await call("refresh_operational_task_escalations", {});
      const payload = await call("operational_task_queue", {
        p_view: view,
        p_organization: organizationId,
        p_project: projectId,
        p_limit: 200,
      }) as QueuePayload;
      if (live) setRows(Array.isArray(payload?.rows) ? payload.rows : []);
    })().catch((cause) => {
      if (live) setError(cause instanceof Error ? friendlyError(cause) : "Task Center could not be loaded.");
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, [organizationId, projectId, revision, view, initialTaskId]);

  useEffect(() => {
    let live = true;
    setLinkedTask(null); setLinkedError(""); setLinkedLoading(Boolean(initialTaskId));
    if (initialTaskId) {
      void call("operational_task_detail", { p_task: initialTaskId, p_organization: organizationId, p_project: projectId }).then(value => {
        if (!live) return;
        if (value) setLinkedTask(value as TaskRow);
        else setLinkedError("This task is no longer available, or your access has changed.");
      }).catch(() => { if (live) setLinkedError("The linked task could not be loaded. Refresh to retry."); })
        .finally(() => { if (live) setLinkedLoading(false); });
    }
    return () => { live = false; };
  }, [initialTaskId, organizationId, projectId, revision]);

  const metrics = useMemo(() => {
    const active = rows.filter((task) => ["open", "in_progress"].includes(task.status));
    return {
      active: active.length,
      overdue: active.filter((task) => task.overdue).length,
      escalated: active.filter((task) => task.escalation_level > 0).length,
      urgent: active.filter((task) => task.priority === "urgent").length,
    };
  }, [rows]);

  const ordered = useMemo(() => [...rows.filter(task => task.id !== initialTaskId)].sort((a, b) => {
    if (priorityOrder[a.priority] !== priorityOrder[b.priority]) return priorityOrder[a.priority] - priorityOrder[b.priority];
    return new Date(a.due_at).getTime() - new Date(b.due_at).getTime();
  }), [rows, initialTaskId]);
  const displayRows = linkedTask && linkedTask.id === initialTaskId ? [linkedTask, ...ordered] : ordered;

  const canActOnTask = (task: TaskRow) => !readOnlyUnlessOwn || task.assigned_to === currentUserId || task.created_by === currentUserId;
  const canOpenSource = (task: TaskRow) => task.source_page !== "Task Center" && (!allowedPages || allowedPages.includes(task.source_page));

  const act = async (task: TaskRow, action: string) => {
    setBusy(task.id + action);
    setError("");
    setNotice("");
    try {
      await call("update_operational_task", {
        p_id: task.id,
        p_version: task.version,
        p_action: action,
        p_priority: null,
        p_due_at: null,
        p_note: action === "complete" ? "Task marked complete in Task Center. Source workflow remains authoritative." : "",
      });
      setNotice(action === "complete" ? "Task completed. No source workflow decision was changed." : "Task updated.");
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? friendlyError(cause) : "Task update failed.");
    } finally {
      setBusy("");
    }
  };

  const createTask = async (form: HTMLFormElement) => {
    const data = new FormData(form);
    setBusy("create");
    setError("");
    setNotice("");
    try {
      await call("create_operational_task", {
        p_title: String(data.get("title") || ""),
        p_description: String(data.get("description") || ""),
        p_task_type: "manual",
        p_organization: organizationId,
        p_project: projectId,
        p_priority: String(data.get("priority") || "normal"),
        p_due_at: data.get("due_at") ? new Date(String(data.get("due_at"))).toISOString() : null,
        p_source_page: "Task Center",
        p_assign_to_me: Boolean(data.get("assign_to_me")),
      });
      form.reset();
      setCreateOpen(false);
      setNotice("Operational task created.");
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? friendlyError(cause) : "Task creation failed.");
    } finally {
      setBusy("");
    }
  };

  const tabs: Array<[View, string]> = mode === "personal"
    ? [["mine", "My Tasks"], ["due_today", "Due Today"], ["overdue", "Overdue"], ["escalated", "Escalated"], ["completed", "Completed"]]
    : [["team", "Team Tasks"], ["mine", "My Tasks"], ["due_today", "Due Today"], ["overdue", "Overdue"], ["escalated", "Escalated"], ["completed", "Completed"]];

  return <section className={styles.taskCenter} data-personal={mode==="personal"} aria-label="Tasks, SLA and Escalation Center">
    <section className={styles.taskCenterHero}>
      <div>{mode==="personal"?<><h2>Your tasks</h2><p>Open a task to see what needs your attention.</p></>:<><span className="eyebrow">TASKS · SLA · ESCALATIONS</span><h2>Turn operational queues into accountable action.</h2><p>Tasks point back to the authoritative workflow. Completing a task never approves a survey, organization, application, case or withdrawal by itself.</p></>}</div>
      <div className={styles.taskCenterHeroActions}>
        {canCreate && <button className="primary" onClick={() => setCreateOpen((value) => !value)}><Plus size={15} /> {createOpen ? "Close" : "Create task"}</button>}
        <button className="secondary" disabled={loading} onClick={() => setRevision((value) => value + 1)}><RefreshCw size={15} className={loading ? styles.taskCenterSpin : ""} /> Refresh</button>
      </div>
    </section>

    {error && <div className="notice error" role="alert">{error}</div>}
    {notice && <div className="notice success" role="status">{notice}</div>}
    {linkedLoading && <p role="status">Loading linked task…</p>}
    {linkedError && <p role="alert" className="notice error">{linkedError}</p>}

    <section className={styles.taskCenterMetrics}>
      <Metric icon={<ClipboardList size={18} />} label="Active tasks" value={metrics.active} />
      <Metric icon={<Clock3 size={18} />} label="Overdue" value={metrics.overdue} />
      <Metric icon={<AlertTriangle size={18} />} label="Escalated" value={metrics.escalated} />
      <Metric icon={<CircleDot size={18} />} label="Urgent" value={metrics.urgent} />
    </section>

    {createOpen && canCreate && <form className={styles.taskCenterCreate} onSubmit={(event) => { event.preventDefault(); void createTask(event.currentTarget); }}>
      <div className={styles.taskCenterSectionHeading}><div><span className="eyebrow">MANUAL TASK</span><h3>Create operational follow-up</h3><p>Use manual tasks for coordination only. Source workflow decisions stay in their original module.</p></div></div>
      <div className={styles.taskCenterFormGrid}>
        <label className="field">Title<input name="title" minLength={3} maxLength={180} required /></label>
        <label className="field">Priority<select name="priority" defaultValue="normal"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></label>
        <label className="field">Due date & time<input name="due_at" type="datetime-local" /></label>
        <label className={`field ${styles.taskCenterCheckbox}`}><span>Assignment</span><span><input name="assign_to_me" type="checkbox" /> Assign to me</span></label>
      </div>
      <label className="field">Description<textarea name="description" maxLength={4000} /></label>
      <button className="primary" disabled={busy === "create"}>{busy === "create" ? "Creating…" : "Create task"}</button>
    </form>}

    <nav className={styles.taskCenterTabs} aria-label="Task queue views">
      {tabs.map(([key, label]) => <button key={key} className={view === key ? "active" : ""} onClick={() => setView(key)}>{label}</button>)}
    </nav>

    <section className={styles.taskCenterList}>
      {loading && <p className={styles.taskCenterLoading}>Loading authorized tasks…</p>}
      {!loading && displayRows.map((task) => <article id={`task-${task.id}`} className={`${styles.taskCenterCard} ${task.overdue ? "overdue" : ""} ${initialTaskId===task.id ? styles.routeFocus : ""}`} key={task.id}>
        {initialTaskId===task.id && <p className="notice">Linked task · shown independently of queue filters</p>}
        <div className={styles.taskCenterCardTop}>
          <div><span className="eyebrow">{task.sla_label || human(task.task_type)}</span><h3>{task.title || human(task.task_type)}</h3><p>{task.description || "Task details withheld for your access tier (metadata view)."}</p></div>
          <div className={styles.taskCenterBadges}><span className={`${styles.taskPriority} ${task.priority}`}>{human(task.priority)}</span><span className={`${styles.taskStatus} ${task.status}`}>{human(task.status)}</span>{task.escalation_level > 0 && <span className={styles.taskEscalation}>Escalation L{task.escalation_level}</span>}</div>
        </div>
        <div className={styles.taskCenterMetaGrid}>
          <Meta icon={<CalendarClock size={14} />} label={task.overdue ? "Overdue since" : "Due"} value={dateTime(task.due_at)} />
          <Meta icon={<UserCheck size={14} />} label="Assigned" value={task.assignee_name || task.assigned_role || "Unassigned team queue"} />
          <Meta icon={<CircleDot size={14} />} label="Organization" value={task.organization_name || "FieldLance"} />
          <Meta icon={<ClipboardList size={14} />} label="Project" value={task.project_title || "—"} />
        </div>
        <div className={styles.taskCenterCardActions}>
          {canOpenSource(task) && <button className="secondary" onClick={() => onNavigate(task.source_page)}>Open source <ArrowRight size={13} /></button>}
          {canActOnTask(task) && !task.assigned_to && ["open", "in_progress"].includes(task.status) && <button className="secondary" disabled={Boolean(busy)} onClick={() => void act(task, "assign_to_me")}>Assign to me</button>}
          {canActOnTask(task) && task.status === "open" && <button className="secondary" disabled={Boolean(busy)} onClick={() => void act(task, "start")}>Start</button>}
          {canActOnTask(task) && ["open", "in_progress"].includes(task.status) && <button className="primary" disabled={Boolean(busy)} onClick={() => void act(task, "complete")}><CheckCircle2 size={14} /> Complete task</button>}
          {canActOnTask(task) && task.status === "completed" && mode !== "personal" && <button className="secondary" disabled={Boolean(busy)} onClick={() => void act(task, "reopen")}>Reopen</button>}
        </div>
      </article>)}
      {!loading && !error && !displayRows.length && <div className={styles.taskCenterEmpty}><CheckCircle2 size={24} /><h3>{mode==="personal"&&view==="mine"?"No active tasks":"No tasks in this view"}</h3><p>{mode==="personal"?(view==="mine"?"You’re all caught up. New tasks will appear here when you need to act.":"No tasks match this view."):"When an authorized workflow needs action, FieldLance will surface it here with its SLA and source link."}</p></div>}
    </section>
  </section>;
}

function Metric({ icon, label, value }: { icon: ReactNode; label: string; value: number }) {
  return <article className={styles.taskCenterMetric}><span>{icon}</span><div><strong>{value}</strong><small>{label}</small></div></article>;
}

function Meta({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return <div className={styles.taskCenterMeta}><span>{icon}</span><div><small>{label}</small><strong>{value}</strong></div></div>;
}
