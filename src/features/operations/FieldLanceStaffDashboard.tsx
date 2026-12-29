import {useOperationalSummary} from "../analytics/useOperationalSummary";
import type {ReportSelection} from "../analytics/model";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowRight,
  BriefcaseBusiness,
  Building2,
  CheckCircle2,
  CircleDollarSign,
  ClipboardCheck,
  ClipboardList,
  FileCheck2,
  HeartHandshake,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  Users,
  WalletCards,
  type LucideIcon,
} from "lucide-react";
import { db, rpc } from "../../lib/supabase/client";
import type { Database } from "../../lib/supabase/database.types";
import { human } from "../../shared/ui/FormFields";
import { Alert, MetricCard, StatusBadge, type SemanticTone } from "../../components/ui/FieldLanceUI";
import styles from "./FieldLanceStaffDashboard.module.css";
import {friendlyError} from "../../lib/observability";
import {isMissingOperationsRpc} from "../../lib/operationsRedaction";
import { dashboardScopeLabel, dashboardSections, hasDashboardSection } from "../dashboards/roleDashboardModel";
import { ORGANIZATION_DIRECTORY_COLUMNS } from "../../lib/organizationContact";


type Tables = Database["public"]["Tables"];
type Organization = Tables["organizations"]["Row"];
type OrganizationApplication = Tables["partner_ngo_applications"]["Row"];
type VolunteerProfile = Tables["volunteer_profiles"]["Row"];
type Project = Tables["survey_projects"]["Row"];
type WorkApplication = Tables["work_applications"]["Row"];
type WorkAssignment = Tables["work_assignments"]["Row"];
type SurveyResponse = Tables["survey_responses"]["Row"];
type CaseRow = Tables["beneficiary_cases"]["Row"];
type Assistance = Tables["assistance_entries"]["Row"];

type FinanceQueueRow = { id: string; status: string; amount: string; currency: string; provider: string; user_name: string; requested_at: string };
type FinanceQueue = { rows: FinanceQueueRow[]; count: number };
type FinanceReconciliation = { matched: number; needs_review: number };
type Call = (name: string, args?: Record<string, unknown>) => Promise<unknown>;
const call = rpc as unknown as Call;

type Props = {
  platformRole: string;
  unread: number;
  canReviewFieldWorkers: boolean;
  canReviewOrganizations: boolean;
  canManageSurveys: boolean;
  canManageFinance: boolean;
  superAdmin: boolean;
  onNavigate: (page: string) => void;
  onReport: (selection: ReportSelection) => void;
};

const dateLabel = (value: string | null | undefined) => value
  ? new Intl.DateTimeFormat("en-PK", { day: "numeric", month: "short", year: "numeric" }).format(new Date(value))
  : "—";

function Metric({ icon, label, value, detail, onClick }: { icon: ReactNode; label: string; value: string | number; detail: string; onClick:()=>void }) {
  return <MetricCard className="staff-ops-metric" icon={icon} label={label} value={value} detail={detail} onClick={onClick} />;
}

function State({ value }: { value: string }) {
  const tone: SemanticTone = ["active", "approved", "verified", "completed", "succeeded", "recorded"].includes(value)
    ? "success"
    : ["pending", "submitted", "requested", "processing", "offered"].includes(value) ? "warning" : "neutral";
  return <StatusBadge className="staff-ops-state" tone={tone}>{human(value)}</StatusBadge>;
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="staff-ops-empty"><ShieldCheck size={19} /><span>{children}</span></div>;
}

export function FieldLanceStaffDashboard({
  platformRole,
  unread,
  canReviewFieldWorkers,
  canReviewOrganizations,
  canManageSurveys,
  canManageFinance,
  superAdmin,
  onNavigate,
  onReport,
}: Props) {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationApplications, setOrganizationApplications] = useState<OrganizationApplication[]>([]);
  const [profiles, setProfiles] = useState<VolunteerProfile[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [workApplications, setWorkApplications] = useState<WorkApplication[]>([]);
  const [assignments, setAssignments] = useState<WorkAssignment[]>([]);
  const [responses, setResponses] = useState<SurveyResponse[]>([]);
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [assistance, setAssistance] = useState<Assistance[]>([]);
  const [financeQueue, setFinanceQueue] = useState<FinanceQueue | null>(null);
  const [financeReconciliation, setFinanceReconciliation] = useState<FinanceReconciliation | null>(null);
  const [auditRecent, setAuditRecent] = useState<{ id: string; action: string; created_at: string }[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const sections = dashboardSections({
    kind: "staff",
    platformRole,
    canReviewFieldWorkers,
    canReviewOrganizations,
    canManageSurveys,
    canManageFinance,
  });
  const showPlatformHealth = hasDashboardSection(sections, "platform-health");
  const showAuditRecent = hasDashboardSection(sections, "audit-recent");
  const analytics=useOperationalSummary(null,null,revision);
  const n=analytics.count;

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");

    const run = async () => {
      const results = await Promise.allSettled([
        canReviewOrganizations
          ? db!.from("organizations").select(ORGANIZATION_DIRECTORY_COLUMNS).order("created_at", { ascending: false }).limit(8)
          : Promise.resolve({ data: [] as Organization[], error: null }),
        canReviewOrganizations
          ? db!.from("partner_ngo_applications").select("*").order("submitted_at", { ascending: false, nullsFirst: false }).limit(8)
          : Promise.resolve({ data: [] as OrganizationApplication[], error: null }),
        canReviewFieldWorkers
          ? db!.from("volunteer_profiles").select("user_id,status,geography_id,version,updated_at").order("updated_at", { ascending: false }).limit(8)
          : Promise.resolve({ data: [] as VolunteerProfile[], error: null }),
        canManageSurveys
          ? db!.from("survey_projects").select("*").order("created_at", { ascending: false }).limit(8)
          : Promise.resolve({ data: [] as Project[], error: null }),
        canManageSurveys
          ? db!.from("work_applications").select("*").order("created_at", { ascending: false }).limit(8)
          : Promise.resolve({ data: [] as WorkApplication[], error: null }),
        canManageSurveys
          ? db!.from("work_assignments").select("*").order("created_at", { ascending: false }).limit(8)
          : Promise.resolve({ data: [] as WorkAssignment[], error: null }),
        canManageSurveys
          ? db!.from("survey_responses").select("id,project_id,person_id,collector_id,status,version,review_note,reviewed_by,reviewed_at,created_at,updated_at,governance_version,collection_geography_id").order("created_at", { ascending: false }).limit(8)
          : Promise.resolve({ data: [] as SurveyResponse[], error: null }),
        canManageSurveys
          ? call("beneficiary_case_queue", { p_organization: null, p_project: null, p_status: null, p_priority: null, p_limit: 8 })
              .then((result) => ({ data: ((result as { rows: CaseRow[] }).rows || []), error: null }))
              .catch((error) => ({ data: [] as CaseRow[], error }))
          : Promise.resolve({ data: [] as CaseRow[], error: null }),
        canManageSurveys
          ? call("operations_assistance_recent", { p_organization: null, p_project: null, p_limit: 8 })
              .then((result) => ({ data: ((result as { rows: Assistance[] }).rows || []), error: null }))
              .catch(async (error) => {
                if (!isMissingOperationsRpc(error)) return { data: [] as Assistance[], error };
                const r = await db!.from("assistance_entries").select("id,project_id,person_id,kind,category,program,amount_pkr,quantity,unit,delivered_on,status,version,created_at").order("created_at", { ascending: false }).limit(8);
                return { data: (r.data || []) as Assistance[], error: r.error };
              })
          : Promise.resolve({ data: [] as Assistance[], error: null }),
        canManageFinance ? call("admin_e_wallet_operations_queue", { p_status: null, p_provider: null, p_limit: 200 }) : Promise.resolve(null),
        canManageFinance ? call("admin_e_wallet_provider_reconciliation", { p_status: null, p_provider: null, p_limit: 200 }) : Promise.resolve(null),
        // Metadata only: action + time, never event detail or actor identity.
        showAuditRecent
          ? db!.from("audit_events").select("id,action,created_at").order("created_at", { ascending: false }).limit(5)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (!live) return;
      const issues: string[] = [];
      const rows = <T,>(result: PromiseSettledResult<{ data: T[] | null; error: { message: string } | null }>, label: string) => {
        if (result.status === "rejected" || result.value.error) {
          issues.push(label);
          return [] as T[];
        }
        return result.value.data || [];
      };
      setOrganizations(rows<Organization>(results[0] as never, "organizations"));
      setOrganizationApplications(rows<OrganizationApplication>(results[1] as never, "organization applications"));
      setProfiles(rows<VolunteerProfile>(results[2] as never, "Field Worker profiles"));
      setProjects(rows<Project>(results[3] as never, "projects"));
      setWorkApplications(rows<WorkApplication>(results[4] as never, "recruitment applications"));
      setAssignments(rows<WorkAssignment>(results[5] as never, "assignments"));
      setResponses(rows<SurveyResponse>(results[6] as never, "survey responses"));
      setCases(rows<CaseRow>(results[7] as never, "beneficiary cases"));
      setAssistance(rows<Assistance>(results[8] as never, "assistance"));
      const finance = results[9];
      const reconciliation = results[10];
      if (canManageFinance) {
        if (finance.status === "fulfilled") setFinanceQueue(finance.value as FinanceQueue);
        else issues.push("withdrawal queue");
        if (reconciliation.status === "fulfilled") setFinanceReconciliation(reconciliation.value as FinanceReconciliation);
        else issues.push("provider reconciliation");
      }
      if (showAuditRecent) {
        const audit = results[11] as PromiseSettledResult<{ data: { id: string; action: string; created_at: string }[] | null; error: unknown }>;
        if (audit.status === "fulfilled" && !audit.value.error) setAuditRecent(audit.value.data || []);
        else { setAuditRecent(null); issues.push("recent audit metadata"); }
      }
      if (issues.length) setError(`Some Staff Operations data could not be refreshed: ${[...new Set(issues)].join(", ")}. Existing workspace permissions remain authoritative.`);
    };

    void run().catch((cause) => {
      if (live) setError(cause instanceof Error ? friendlyError(cause) : "FieldLance Staff Operations could not be loaded.");
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => { live = false; };
  }, [canManageFinance, canManageSurveys, canReviewFieldWorkers, canReviewOrganizations, showAuditRecent, revision]);

  const activeOrganizations = useMemo(() => organizations.filter((row) => row.status === "active"), [organizations]);
  const organizationReviewQueue = useMemo(() => organizationApplications.filter((row) => row.status === "submitted"), [organizationApplications]);
  const workerReviewQueue = useMemo(() => profiles.filter((row) => row.status === "pending"), [profiles]);
  const activeProjects = useMemo(() => projects.filter((row) => row.status === "active"), [projects]);
  const recruitmentQueue = useMemo(() => workApplications.filter((row) => ["pending", "shortlisted", "selected"].includes(row.status)), [workApplications]);
  const activeAssignments = useMemo(() => assignments.filter((row) => row.status === "active"), [assignments]);
  const assignmentOffers = useMemo(() => assignments.filter((row) => row.status === "offered"), [assignments]);
  const surveyReviewQueue = useMemo(() => responses.filter((row) => ["submitted", "correction_required"].includes(row.status)), [responses]);
  const activeCases = useMemo(() => cases.filter((row) => !["closed", "cancelled"].includes(row.status)), [cases]);
  const overdueCases = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return activeCases.filter((row) => row.follow_up_on && row.follow_up_on <= today);
  }, [activeCases]);
  const recordedAssistance = useMemo(() => assistance.filter((row) => row.status === "recorded").length, [assistance]);
  const withdrawalAttention = useMemo(() => (financeQueue?.rows || []).filter((row) => ["requested", "approved", "processing", "failed"].includes(row.status)), [financeQueue]);

  const nextAction = canReviewOrganizations && n("organization_applications","submitted")
    ? { eyebrow: "ORGANIZATION APPROVALS", title: `${n("organization_applications","submitted")} organization application${n("organization_applications","submitted") === 1 ? "" : "s"} awaiting review`, copy: "Review identity, legal evidence and organization readiness before granting an Organization workspace.", page: "NGO applications", button: "Review applications" }
    : canReviewFieldWorkers && n("profiles","pending")
      ? { eyebrow: "FIELD WORKER REVIEW", title: `${n("profiles","pending")} Field Worker profile${n("profiles","pending") === 1 ? "" : "s"} awaiting review`, copy: "Use the existing verification workflow; Staff Operations does not bypass evidence or document requirements.", page: "Volunteers", button: "Open Field Workers" }
      : canManageSurveys && (n("responses","submitted")+n("responses","correction_required"))
        ? { eyebrow: "SURVEY REVIEW QUEUE", title: `${(n("responses","submitted")+n("responses","correction_required"))} survey response${(n("responses","submitted")+n("responses","correction_required")) === 1 ? "" : "s"} need operational attention`, copy: "Open the survey response queue to review submitted work and correction requests.", page: "Survey review", button: "Review survey responses" }
        : canManageSurveys && (n("applications","pending")+n("applications","shortlisted")+n("applications","selected"))
          ? { eyebrow: "RECRUITMENT OVERSIGHT", title: `${(n("applications","pending")+n("applications","shortlisted")+n("applications","selected"))} recruitment application${(n("applications","pending")+n("applications","shortlisted")+n("applications","selected")) === 1 ? "" : "s"} are still in progress`, copy: "Monitor organization recruitment without replacing the organization selection and offer workflow.", page: "Workforce marketplace", button: "Open recruitment" }
          : canManageFinance && (analytics.data?.withdrawal_attention||0)
            ? { eyebrow: "FINANCE OPERATIONS", title: `${(analytics.data?.withdrawal_attention||0)} withdrawal${(analytics.data?.withdrawal_attention||0) === 1 ? "" : "s"} need finance attention`, copy: "Review provider state, settlement controls and reconciliation in the existing guarded finance workspace.", page: "Withdrawal operations", button: "Open withdrawals" }
            : canManageFinance && (financeReconciliation?.needs_review || 0) > 0
              ? { eyebrow: "RECONCILIATION", title: `${financeReconciliation?.needs_review || 0} recent provider reconciliation item${financeReconciliation?.needs_review === 1 ? "" : "s"} need review`, copy: "Resolve provider ↔ payable ↔ finance drift without editing balances directly.", page: "Withdrawal operations", button: "Review reconciliation" }
              : canManageSurveys && (analytics.data?.due_cases||0)
                ? { eyebrow: "CASE FOLLOW-UP", title: `${(analytics.data?.due_cases||0)} beneficiary case follow-up${(analytics.data?.due_cases||0) === 1 ? "" : "s"} are due`, copy: "Keep unresolved needs visible and route follow-up work through the existing case workspace.", page: "Beneficiary cases", button: "Open cases" }
                : showPlatformHealth
                  ? { eyebrow: "NETWORK STATUS", title: "No urgent queue is dominating Staff Operations", copy: "Use this workspace to monitor partners, Field Workers, projects, recruitment, delivery and finance while keeping decisions in their authoritative modules.", page: "Activity", button: "Review audit trail" }
                  : { eyebrow: "YOUR QUEUE", title: "Your review queue is clear right now", copy: "New items for your capability area will appear here and in Task Center. Other queues stay with the staff roles that own them.", page: "Task Center", button: "Open Task Center" };

  const quickActions: Array<[string, string, string, LucideIcon]> = [];
  quickActions.push(["Task Center", "Tasks & escalations", "Cross-workspace SLA and overdue action", ClipboardList]);
  if (canReviewOrganizations) quickActions.push(["NGO applications", "Organization approvals", "Review onboarding and evidence", Building2]);
  if (canReviewFieldWorkers) quickActions.push(["Volunteers", "Field Worker review", "Profiles, evidence and verification", UserCheck]);
  if (canManageSurveys) quickActions.push(["Survey projects", "Project network", "Projects across active organizations", BriefcaseBusiness]);
  if (canManageSurveys) {
    quickActions.push(["Workforce marketplace", "Recruitment oversight", "Applications, offers and assignments", Users]);
    quickActions.push(["Survey review", "Survey review queue", "Survey work requiring review", ClipboardCheck]);
    quickActions.push(["Beneficiary cases", "Cases", "Follow-up and unresolved needs", HeartHandshake]);
  }
  if (canManageFinance) {
    quickActions.push(["Withdrawal operations", "Withdrawals", "Manual/mock provider operations", WalletCards]);
    quickActions.push(["Project funding", "Project finance", "Funding and reconciliation", CircleDollarSign]);
  }
  if (superAdmin) quickActions.push(["Accounts", "Accounts & roles", "Platform access administration", ShieldCheck]);
  if (showAuditRecent) quickActions.push(["Activity", "Audit trail", "Recent accountable platform activity", Activity]);

  if (analytics.loading) return <section className="panel" role="status">Loading accurate operational totals…</section>;
  if (analytics.error) return <section className="panel"><p className="notice error" role="alert">{analytics.error}</p><button onClick={()=>setRevision(v=>v+1)}>Retry dashboard</button></section>;
  return <section className={`${styles.root} staff-ops-dashboard`} aria-label="FieldLance Staff Operations dashboard">
    <section className="staff-ops-hero">
      <div><span className="eyebrow">FIELDLANCE STAFF OPERATIONS</span><h2>Keep the field network accountable.</h2><p>Review queues, monitor delivery and route action to the existing guarded workspaces. Dashboard visibility never replaces RLS, RPC authority or role-specific review controls.</p><div className="staff-ops-role"><ShieldCheck size={15} /><strong>{human(platformRole)}</strong><span>{unread} unread update{unread === 1 ? "" : "s"}</span></div></div>
      <div className="staff-ops-hero-actions"><button className="primary" onClick={() => onNavigate(nextAction.page)}>Open priority queue <ArrowRight size={14} /></button><button className="staff-ops-refresh" disabled={loading} onClick={() => setRevision((value) => value + 1)}><RefreshCw size={15} className={loading ? "staff-ops-spin" : ""} /> Refresh</button></div>
    </section>

    {error && <Alert tone="danger" title="Staff Operations refresh incomplete">{error}</Alert>}

    <div className="staff-ops-metric-grid" aria-label="FieldLance network metrics">
      {showPlatformHealth && <Metric onClick={()=>onReport({kind:"organizations",status:"active"})} icon={<Building2 size={18} />} label="Active organizations" value={n("organizations","active")} detail={`${n("organizations")} organizations visible`} />}
      {showPlatformHealth && <Metric onClick={()=>onReport({kind:"projects",status:"active"})} icon={<BriefcaseBusiness size={18} />} label="Active projects" value={n("projects","active")} detail={`${n("projects")} projects visible`} />}
      {hasDashboardSection(sections, "organization-review-queue") && <Metric onClick={()=>onNavigate("NGO applications")} icon={<Building2 size={18} />} label="Organization reviews" value={n("organization_applications","submitted")} detail="Submitted applications awaiting review" />}
      {hasDashboardSection(sections, "volunteer-review-queue") && <Metric onClick={()=>onNavigate("Volunteers")} icon={<UserCheck size={18} />} label="Field Worker reviews" value={n("profiles","pending")} detail="Profiles awaiting review" />}
      {canManageSurveys && analytics.data?.allowed_kinds.includes("applications") && <Metric onClick={()=>onReport({kind:"applications",status:"__progress"})} icon={<Users size={18} />} label="Recruitment in progress" value={(n("applications","pending")+n("applications","shortlisted")+n("applications","selected"))} detail={`${n("assignments","offered")} offers · ${n("assignments","active")} active assignments`} />}
      {canManageSurveys && analytics.data?.allowed_kinds.includes("responses") && <Metric onClick={()=>onReport({kind:"responses",status:"__review"})} icon={<ClipboardCheck size={18} />} label="Survey review queue" value={(n("responses","submitted")+n("responses","correction_required"))} detail={`${n("responses")} responses visible`} />}
      {canManageSurveys && analytics.data?.allowed_kinds.includes("cases") && <Metric onClick={()=>onReport({kind:"cases",status:"__active"})} icon={<HeartHandshake size={18} />} label="Active cases" value={(n("cases")-n("cases","closed")-n("cases","cancelled"))} detail={`${(analytics.data?.due_cases||0)} follow-ups due`} />}
      {canManageFinance && <Metric onClick={()=>onNavigate("Withdrawal operations")} icon={<CircleDollarSign size={18} />} label="Finance attention" value={canManageFinance ? (analytics.data?.withdrawal_attention||0) : "—"} detail={canManageFinance ? "All withdrawals needing attention; reconciliation in Finance" : "Role-scoped finance access"} />}
    </div>

    <section className="staff-ops-next-action"><div><span className="eyebrow">{nextAction.eyebrow}</span><h3>{nextAction.title}</h3><p>{nextAction.copy}</p></div><button className="primary" onClick={() => onNavigate(nextAction.page)}>{nextAction.button} <ArrowRight size={14} /></button></section>

    <div className="staff-ops-grid">
      {(canReviewOrganizations || canReviewFieldWorkers) && <section className="staff-ops-card"><div className="staff-ops-card-heading"><div><span className="eyebrow">GOVERNANCE QUEUES</span><h3>People & organizations</h3></div><ShieldCheck size={18} /></div>
        <div className="staff-ops-fact-grid">{canReviewOrganizations && <div><small>Organization reviews</small><strong>{n("organization_applications","submitted")}</strong><span>Submitted Partner Organization applications</span></div>}{canReviewFieldWorkers && <div><small>Field Worker reviews</small><strong>{n("profiles","pending")}</strong><span>Profiles awaiting review</span></div>}</div>
        <div className="staff-ops-compact-list">
          {organizationReviewQueue.slice(0, 2).map((row) => <article key={row.id}><div><strong>{row.organization_name || "Organization application"}</strong><p>{row.representative_name || "Representative not recorded"} · {dateLabel(row.submitted_at)}</p></div><State value={row.status} /></article>)}
          {workerReviewQueue.slice(0, 2).map((row) => <article key={row.user_id}><div><strong>{"Field Worker profile"}</strong><p>Profile updated {dateLabel(row.updated_at)}</p></div><State value={row.status} /></article>)}
          {!n("organization_applications","submitted") && !n("profiles","pending") && <Empty>No visible governance review queue.</Empty>}
        </div>
        <div className="staff-ops-card-actions">{canReviewOrganizations && <button className="secondary" onClick={() => onNavigate("NGO applications")}>Organization applications</button>}{canReviewOrganizations && <button className="secondary" onClick={() => onNavigate("Partner NGOs")}>Organizations</button>}{canReviewFieldWorkers && <button className="secondary" onClick={() => onNavigate("Volunteers")}>Field Workers</button>}</div>
      </section>}

      {canManageSurveys && <section className="staff-ops-card"><div className="staff-ops-card-heading"><div><span className="eyebrow">DELIVERY NETWORK</span><h3>Projects & field delivery</h3></div><BriefcaseBusiness size={18} /></div>
        <div className="staff-ops-fact-grid"><div><small>Active assignments</small><strong>{canManageSurveys ? n("assignments","active") : "—"}</strong><span>Accepted Field Worker assignments</span></div><div><small>Assistance recorded</small><strong>{canManageSurveys ? n("assistance","recorded") : "—"}</strong><span>Delivered assistance entries visible</span></div></div>
        <div className="staff-ops-compact-list">{projects.slice(0, 4).map((row) => <article key={row.id}><div><strong>{row.title}</strong><p>Organization {row.organization_id.slice(0, 8)} · target {row.target}</p></div><State value={row.status} /></article>)}{!n("projects") && <Empty>No projects visible in this Staff role.</Empty>}</div>
        <div className="staff-ops-card-actions"><button className="secondary" onClick={() => onNavigate("Survey projects")}>Projects</button><button className="secondary" onClick={() => onNavigate("Workforce marketplace")}>Recruitment</button></div>
      </section>}

      {(canManageSurveys || canManageFinance) && <section className="staff-ops-card"><div className="staff-ops-card-heading"><div><span className="eyebrow">OPERATIONS PRESSURE</span><h3>Recent queues needing attention</h3></div><FileCheck2 size={18} /></div>
        <div className="staff-ops-compact-list">
          {canManageSurveys && surveyReviewQueue.slice(0, 2).map((row) => <article key={row.id}><div><strong>Survey response {row.id.slice(0, 8)}</strong><p>Project {row.project_id.slice(0, 8)} · {dateLabel(row.updated_at)}</p></div><State value={row.status} /></article>)}
          {canManageSurveys && overdueCases.slice(0, 2).map((row) => <article key={row.id}><div><strong>{row.title || `CASE-${row.case_no ?? ''} (details withheld)`}</strong><p>Follow-up due {dateLabel(row.follow_up_on)}</p></div><State value={row.status} /></article>)}
          {canManageFinance && withdrawalAttention.slice(0, 2).map((row) => <article key={row.id}><div><strong>{row.amount === null || row.amount === undefined || row.amount === "" || !Number.isFinite(Number(row.amount)) ? "Amount unavailable" : `${row.currency} ${Number(row.amount).toLocaleString("en-PK")}`} · {human(row.provider)}</strong><p>{row.user_name || "Field Worker"} · {dateLabel(row.requested_at)}</p></div><State value={row.status} /></article>)}
          {!(canManageSurveys && ((n("responses","submitted")+n("responses","correction_required")) || (analytics.data?.due_cases||0))) && !(canManageFinance && (analytics.data?.withdrawal_attention||0)) && <Empty>No visible operational queue needs immediate attention.</Empty>}
        </div>
        <div className="staff-ops-card-actions">{canManageSurveys && <button className="secondary" onClick={() => onNavigate("Survey review")}>Survey review</button>}{canManageFinance && <button className="secondary" onClick={() => onNavigate("Withdrawal operations")}>Finance operations</button>}</div>
      </section>}

      {showPlatformHealth && <section className="staff-ops-card" aria-labelledby="staff-dashboard-health"><div className="staff-ops-card-heading"><div><span className="eyebrow">PLATFORM HEALTH</span><h3 id="staff-dashboard-health">Network totals</h3></div><Activity size={18} /></div>
        <p>{dashboardScopeLabel("staff")} · exact server totals as of {analytics.data?.as_of ? new Date(analytics.data.as_of).toLocaleString() : "—"}.</p>
        <div className="staff-ops-fact-grid">
          <div><small>Active organizations</small><strong>{n("organizations","active")}</strong><span>{n("organizations")} visible</span></div>
          <div><small>Active projects</small><strong>{n("projects","active")}</strong><span>{n("projects")} visible</span></div>
          {analytics.data?.allowed_kinds.includes("profiles") && <div><small>Field Worker profiles</small><strong>{n("profiles")}</strong><span>{n("profiles","pending")} awaiting review</span></div>}
          {analytics.data?.allowed_kinds.includes("organization_applications") && <div><small>Organization applications</small><strong>{n("organization_applications")}</strong><span>{n("organization_applications","submitted")} awaiting review</span></div>}
          {analytics.data?.allowed_kinds.includes("responses") && <div><small>Survey responses</small><strong>{n("responses")}</strong><span>{n("responses","approved")} approved</span></div>}
          {canManageFinance && <div><small>Finance attention</small><strong>{analytics.data?.withdrawal_attention || 0}</strong><span>Withdrawals needing attention</span></div>}
        </div>
        {platformRole === "auditor" && <p>Auditor view is metadata-only: totals and audit actions, with no identity, GPS or finance detail. Exact records stay behind the audited break-glass path.</p>}
        <div className="staff-ops-card-actions"><button className="secondary" onClick={() => onNavigate("Reports & Analytics")}>Open reports</button></div>
      </section>}

      {showAuditRecent && <section className="staff-ops-card" aria-labelledby="staff-dashboard-audit"><div className="staff-ops-card-heading"><div><span className="eyebrow">AUDIT RECENT</span><h3 id="staff-dashboard-audit">Latest accountable actions</h3></div><ShieldCheck size={18} /></div>
        <p>Metadata only — action and time. Event detail stays in the audit trail.</p>
        <div className="staff-ops-compact-list">
          {(auditRecent || []).map((row) => <article key={row.id}><div><strong>{human(row.action)}</strong><p>{new Date(row.created_at).toLocaleString()}</p></div></article>)}
          {auditRecent !== null && !auditRecent.length && <Empty>No audit events visible to your role yet.</Empty>}
          {auditRecent === null && <Empty>{loading ? "Loading recent audit metadata…" : "Recent audit metadata unavailable. Open the audit trail."}</Empty>}
        </div>
        <div className="staff-ops-card-actions"><button className="secondary" onClick={() => onNavigate("Activity")}>Open audit trail</button></div>
      </section>}

      <section className="staff-ops-card staff-ops-quick-access"><div className="staff-ops-card-heading"><div><span className="eyebrow">QUICK ACCESS</span><h3>FieldLance operations</h3></div><CheckCircle2 size={18} /></div><div className="staff-ops-action-grid">{quickActions.map(([page, title, description, Icon]) => <button key={page} onClick={() => onNavigate(page)}><Icon size={17} /><span><strong>{title}</strong><small>{description}</small></span><ArrowRight size={13} /></button>)}</div></section>
    </div>
  </section>;
}
