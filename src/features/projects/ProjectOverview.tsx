import type {ReportSelection} from "../analytics/model";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CalendarDays, ClipboardCheck, Coins, MapPin, Users } from "lucide-react";
import { db, rpc } from "../../lib/supabase/client";
import type { Database } from "../../lib/supabase/database.types";
import { geographyPath, type Geo } from "../geography/model";
import { Badge, human } from "../../shared/ui/FormFields";
import { fundingPresentation } from "../finance/financialPresentation";
import { dashboardScopeLabel, dashboardSections, hasDashboardSection } from "../dashboards/roleDashboardModel";
import styles from "./ProjectWorkspace.module.css";
import {friendlyError} from "../../lib/observability";


type Project = Database["public"]["Tables"]["survey_projects"]["Row"];
type StaffRow = { id: string; user_id: string; name: string | null; role: string; status: string };
type FundingAssurance = { reserved_balance: number; pending_offer_commitment: number; active_assignment_commitment: number; coverage_available: number; shortfall: number; paid_offer_gate: boolean; funding_state: string; project_closure_state: string };
type Summary = {
  project: Project | null;
  submitted: number;
  approved: number;
  correction: number;
  rejected: number;
  activeAssignments: number | null;
  openOpportunities: number | null;
  applications: number | null;
  cases: number | null;
  staff: StaffRow[];
  funding: FundingAssurance | null;
};

const empty: Summary = { project: null, submitted: 0, approved: 0, correction: 0, rejected: 0, activeAssignments: null, openOpportunities: null, applications: null, cases: null, staff: [], funding: null };

export function ProjectOverview({
  projectId,
  geographies,
  canManageProject,
  canManageFinance,
  projectRole = null,
  allowedTabs,
  onOpenTab,
  onReport,
}: {
  projectId: string;
  geographies: Geo[];
  canManageProject: boolean;
  canManageFinance: boolean;
  /** Project-scoped assignment role; focal persons/managers never see finance. */
  projectRole?: string | null;
  allowedTabs: readonly string[];
  onReport: (selection:ReportSelection)=>void;
  onOpenTab: (tab: "team" | "recruitment" | "field-work" | "responses" | "cases" | "finance" | "governance" | "documents" | "activity") => void;
}) {
  const [summary, setSummary] = useState<Summary>(empty);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [delegatedCases, setDelegatedCases] = useState<{ total: number; dueToday: number; overdue: number } | null>(null);
  const [projectTasks, setProjectTasks] = useState<{ open: number; overdue: number; capped: boolean } | null>(null);
  const sections = dashboardSections({ kind: "project", projectRole, canManageProjectFinance: canManageFinance });
  const showFinance = hasDashboardSection(sections, "finance");
  const isAreaFocal = projectRole === "area_focal_person";

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError("");
    (async () => {
      const project = await db!.from("survey_projects").select("*").eq("id", projectId).single();
      if (project.error) throw project.error;
      const responseCounts = await Promise.all(["submitted", "approved", "correction_required", "rejected"].map((status) =>
        db!.from("survey_responses").select("id", { count: "exact", head: true }).eq("project_id", projectId).eq("status", status),
      ));
      for (const result of responseCounts) if (result.error) throw result.error;
      const staff = await rpc("project_staff_roster", { p_project: projectId }) as unknown as StaffRow[];

      let activeAssignments: number | null = null;
      let openOpportunities: number | null = null;
      let applications: number | null = null;
      let cases: number | null = null;
      if (canManageProject) {
        const managed = await Promise.all([
          db!.from("work_assignments").select("id", { count: "exact", head: true }).eq("survey_project_id", projectId).in("status", ["offered", "active"]),
          db!.from("work_opportunities").select("id", { count: "exact", head: true }).eq("survey_project_id", projectId).eq("status", "open").eq("publication_state","published").eq("applications_open",true),
          db!.from("work_applications").select("id", { count: "exact", head: true }).eq("survey_project_id", projectId).in("status", ["pending", "shortlisted"]),
          db!.from("beneficiary_cases").select("id", { count: "exact", head: true }).eq("project_id", projectId).not("status", "in", "(closed,cancelled)"),
        ]);
        for (const result of managed) if (result.error) throw result.error;
        activeAssignments = managed[0].count || 0;
        openOpportunities = managed[1].count || 0;
        applications = managed[2].count || 0;
        cases = managed[3].count || 0;
      }

      let funding: FundingAssurance | null = null;
      if (showFinance) {
        funding = await rpc("project_funding_assurance", { p_project: projectId, p_currency: project.data.compensation_currency }) as unknown as FundingAssurance;
      }

      if (!live) return;
      setSummary({
        project: project.data,
        submitted: responseCounts[0].count || 0,
        approved: responseCounts[1].count || 0,
        correction: responseCounts[2].count || 0,
        rejected: responseCounts[3].count || 0,
        activeAssignments,
        openOpportunities,
        applications,
        cases,
        staff: staff || [],
        funding,
      });
    })().catch((e) => live && setError(friendlyError(e))).finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [projectId, canManageProject, showFinance]);

  // Step 2 focal sections. Each read is server-scoped (delegated case queue
  // is redaction-tiered; the task queue only returns tasks this caller may
  // read) and fails independently so one queue cannot blank the overview.
  useEffect(() => {
    let live = true;
    setDelegatedCases(null);
    setProjectTasks(null);
    const call = rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<unknown>;
    if (isAreaFocal) {
      void call("my_delegated_case_queue", { p_view: "all", p_project: projectId, p_limit: 1 })
        .then((result) => {
          if (!live) return;
          const summaryCounts = (result as { summary?: Record<string, number> })?.summary || {};
          setDelegatedCases({
            total: Number(summaryCounts.total || 0),
            dueToday: Number(summaryCounts.due_today || 0),
            overdue: Number(summaryCounts.overdue || 0),
          });
        })
        .catch(() => { if (live) setDelegatedCases(null); });
    }
    void call("operational_task_queue", { p_view: "team", p_organization: null, p_project: projectId, p_limit: 200 })
      .then((result) => {
        if (!live) return;
        const rows = ((result as { rows?: { status: string; overdue?: boolean }[] })?.rows || []);
        const open = rows.filter((row) => ["open", "in_progress"].includes(row.status));
        setProjectTasks({ open: open.length, overdue: open.filter((row) => row.overdue).length, capped: rows.length >= 200 });
      })
      .catch(() => { if (live) setProjectTasks(null); });
    return () => { live = false; };
  }, [projectId, isAreaFocal]);

  const project = summary.project;
  const completion = project?.target ? Math.min(100, Math.round((summary.approved / project.target) * 100)) : 0;
  const area = useMemo(() => project ? geographyPath(project.geography_id, geographies).map((item) => item.name).join(" / ") : "", [project, geographies]);
  const nextAction = summary.submitted > 0
    ? { title: `${summary.submitted} response${summary.submitted === 1 ? "" : "s"} awaiting review`, copy: "Clear the review queue before it becomes a delivery bottleneck.", tab: "responses" as const, label: "Review responses" }
    : project?.recruitment_status === "open" && canManageProject && (project.required_volunteers || 0) > (summary.activeAssignments || 0)
      ? { title: "Recruitment is open", copy: "Review applications and convert suitable candidates into formal assignments.", tab: "recruitment" as const, label: "Open recruitment" }
      : project?.status === "active" && summary.approved < (project?.target || 0)
        ? { title: "Field collection remains active", copy: "Continue collection and monitor assigned Field Workers against the response target.", tab: "field-work" as const, label: "Open field work" }
        : { title: "Review project controls", copy: "Check governance, documents and closure readiness before the project is finalized.", tab: "governance" as const, label: "Review governance" };

  return (
    <section className={styles.projectOverview} aria-label="Project overview">
      {error && <p className="notice error" role="alert">{error}</p>}
      {busy && <p role="status">Loading project overview…</p>}
      {project && <>
        <section className={styles.projectCommandCard}>
          <div>
            <span className="eyebrow">DELIVERY STATUS</span>
            <div className={styles.projectCommandTitle}><h2>{project.title}</h2><Badge value={project.status} /></div>
            <p>{project.purpose}</p>
            <div className={styles.projectCommandMeta}>
              <span><CalendarDays size={15}/>{project.start_date} → {project.end_date}</span>
              <span><MapPin size={15}/>{area || "Project area"}</span>
              <span><Users size={15}/>{human(project.work_mode)} · {human(project.compensation_type)}</span>
            </div>
          </div>
          <div className={styles.projectProgressCard}>
            <span>{completion}%</span>
            <strong>{summary.approved.toLocaleString()} / {project.target.toLocaleString()}</strong>
            <small>approved responses</small>
            <progress max={project.target || 1} value={summary.approved}/>
          </div>
        </section>

        <div className={styles.projectMetricGrid}>
          {allowedTabs.includes("reports") && <button type="button" className={styles.projectMetric} onClick={() => onReport({kind:"responses",status:"submitted"})}><ClipboardCheck/><span><small>Pending review</small><strong>{summary.submitted}</strong><em>{summary.correction} need correction</em></span></button>}
          {allowedTabs.includes("team") && <button type="button" className={styles.projectMetric} onClick={() => onOpenTab("team")}><Users/><span><small>Project staff</small><strong>{summary.staff.filter((row) => row.status === "active").length}</strong><em>current visible roster</em></span></button>}
          {canManageProject && <button type="button" className={styles.projectMetric} onClick={() => onOpenTab("field-work")}><MapPin/><span><small>Field assignments</small><strong>{summary.activeAssignments ?? 0}</strong><em>offered or active</em></span></button>}
          {canManageProject && <button type="button" className={styles.projectMetric} onClick={() => onOpenTab("recruitment")}><Users/><span><small>Recruitment</small><strong>{summary.applications ?? 0}</strong><em>{summary.openOpportunities ?? 0} open opportunities</em></span></button>}
          {canManageProject && <button type="button" className={styles.projectMetric} onClick={() => onReport({kind:"cases",status:"__active"})}><ClipboardCheck/><span><small>Open cases</small><strong>{summary.cases ?? 0}</strong><em>project-scoped impact work</em></span></button>}
          {showFinance && <button type="button" className={styles.projectMetric} onClick={() => onOpenTab("finance")}><Coins/><span><small>Funding coverage</small><strong>{summary.funding ? fundingPresentation(summary.funding.funding_state).label : "Loading"}</strong><em>{summary.funding ? `${project.compensation_currency} ${Number(summary.funding.coverage_available || 0).toLocaleString()} free reserve · ${summary.funding.shortfall ? `${project.compensation_currency} ${Number(summary.funding.shortfall).toLocaleString()} shortfall` : "no current shortfall"}` : "Loading finance"}</em></span></button>}
        </div>

        {allowedTabs.includes(nextAction.tab) && <section className={styles.projectNextAction}>
          <div><span className="eyebrow">NEXT ACTION</span><h3>{nextAction.title}</h3><p>{nextAction.copy}</p></div>
          <button type="button" className="primary" onClick={() => onOpenTab(nextAction.tab)}>{nextAction.label}<ArrowRight size={16}/></button>
        </section>}

        <div className={styles.projectOverviewColumns}>
          <section className={styles.projectOverviewCard}><h3>Response health</h3><dl><div><dt>Approved</dt><dd>{summary.approved}</dd></div><div><dt>Pending review</dt><dd>{summary.submitted}</dd></div><div><dt>Correction required</dt><dd>{summary.correction}</dd></div><div><dt>Rejected</dt><dd>{summary.rejected}</dd></div></dl>{allowedTabs.includes("responses") && <button className="link" type="button" onClick={() => onOpenTab("responses")}>Open response queue →</button>}</section>
          <section className={styles.projectOverviewCard} aria-labelledby="project-dashboard-tasks"><h3 id="project-dashboard-tasks">{isAreaFocal ? "Your area tasks & cases" : "Project tasks & cases"}</h3><p>{dashboardScopeLabel("project", project.title)}{projectRole ? ` · ${human(projectRole)}` : ""}. Counts are exact server totals for your scope.</p><dl>
            <div><dt>Open project tasks</dt><dd>{projectTasks ? `${projectTasks.open}${projectTasks.capped ? "+" : ""}` : "—"}</dd></div>
            <div><dt>Overdue tasks</dt><dd>{projectTasks ? projectTasks.overdue : "—"}</dd></div>
            {isAreaFocal
              ? <><div><dt>Delegated cases in your area</dt><dd>{delegatedCases ? delegatedCases.total : "—"}</dd></div><div><dt>Cases due today / overdue</dt><dd>{delegatedCases ? `${delegatedCases.dueToday} / ${delegatedCases.overdue}` : "—"}</dd></div></>
              : <div><dt>Open cases</dt><dd>{summary.cases ?? "—"}</dd></div>}
          </dl>{isAreaFocal && <p>Case details follow your redaction tier; finance stays with the organization.</p>}{!projectTasks && !busy && <p>Task totals unavailable — open Task Center for the current queue.</p>}</section>
          <section className={styles.projectOverviewCard} aria-labelledby="project-dashboard-team"><h3 id="project-dashboard-team">Team in this project</h3><dl>
            <div><dt>Project managers</dt><dd>{summary.staff.filter((row) => row.status === "active" && row.role === "project_manager").length}</dd></div>
            <div><dt>Area focal persons</dt><dd>{summary.staff.filter((row) => row.status === "active" && row.role === "area_focal_person").length}</dd></div>
            <div><dt>Other active staff</dt><dd>{summary.staff.filter((row) => row.status === "active" && !["project_manager", "area_focal_person"].includes(row.role)).length}</dd></div>
            <div><dt>Survey progress</dt><dd>{summary.approved} approved · {summary.submitted} in review · {summary.correction} correction</dd></div>
          </dl>{allowedTabs.includes("team") && <button className="link" type="button" onClick={() => onOpenTab("team")}>Open team roster →</button>}</section>
          <section className={styles.projectOverviewCard}><h3>Project controls</h3><dl><div><dt>Recruitment</dt><dd>{human(project.recruitment_status)}</dd></div><div><dt>Required Field Workers</dt><dd>{project.required_volunteers ?? "Not set"}</dd></div><div><dt>Governance</dt><dd>Policy v{project.governance_version}</dd></div><div><dt>Closure</dt><dd>{human(project.project_closure_state)}</dd></div></dl><div className={styles.projectCardLinks}>{allowedTabs.includes("governance") && <button className="link" type="button" onClick={() => onOpenTab("governance")}>Governance</button>}{allowedTabs.includes("documents") && <button className="link" type="button" onClick={() => onOpenTab("documents")}>Documents</button>}{canManageProject && allowedTabs.includes("activity") && <button className="link" type="button" onClick={() => onOpenTab("activity")}>Activity</button>}</div></section>
        </div>
      </>}
    </section>
  );
}
