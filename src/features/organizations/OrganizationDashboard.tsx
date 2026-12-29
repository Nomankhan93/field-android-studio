import {countReadyForOffer} from '../workforce/recruitmentState';
import {useOperationalSummary} from "../analytics/useOperationalSummary";
import type {ReportSelection} from "../analytics/model";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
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
  Send,
  ShieldCheck,
  Users,
} from "lucide-react";
import { db, rpc } from "../../lib/supabase/client";
import { dashboardScopeLabel, dashboardSections, hasDashboardSection } from "../dashboards/roleDashboardModel";
import type { Database } from "../../lib/supabase/database.types";
import { Badge, human } from "../../shared/ui/FormFields";
import { Alert, MetricCard, StatusBadge, type SemanticTone } from "../../components/ui/FieldLanceUI";
import styles from "./OrganizationDashboard.module.css";
import { OrganizationLogoImage } from "./OrganizationLogo";
import {friendlyError} from "../../lib/observability";


type Tables = Database["public"]["Tables"];
type Organization = Tables["organizations"]["Row"];
type Project = Tables["survey_projects"]["Row"];
type Opportunity = Tables["work_opportunities"]["Row"];
type Application = Tables["work_applications"]["Row"];
type Assignment = Tables["work_assignments"]["Row"];
type CaseRow = Tables["beneficiary_cases"]["Row"];
type Response = Tables["survey_responses"]["Row"];
type Assistance = Tables["assistance_entries"]["Row"];
type Payable = Tables["work_payable_units"]["Row"];

type OrganizationDashboardProps = {
  organization: Organization;
  unread: number;
  onNavigate: (page: string) => void;
  onReport: (selection: ReportSelection) => void;
};

const dateLabel = (value: string | null | undefined) => {
  if (!value) return "—";
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value;
  return new Intl.DateTimeFormat("en-PK", { day: "numeric", month: "short", year: "numeric" }).format(new Date(normalized));
};

function Metric({ icon, label, value, detail, onClick }: { icon: ReactNode; label: string; value: string | number; detail: string; onClick:()=>void }) {
  return <MetricCard className="organization-metric" icon={icon} label={label} value={value} detail={detail} onClick={onClick} />;
}

function CompactState({ value }: { value: string }) {
  const tone: SemanticTone = ["active", "completed", "approved", "recorded", "published"].includes(value)
    ? "success"
    : ["pending", "submitted", "shortlisted", "selected", "offered"].includes(value) ? "warning" : "neutral";
  return <StatusBadge className="organization-state" tone={tone}>{human(value)}</StatusBadge>;
}

type OrgExtras = {
  activeMembers: number;
  organizationAdmins: number;
  areaFocalPersons: number;
  projectManagers: number;
  focalScopeCapped: boolean;
  pendingInvitations: number;
  pendingIdentityChanges: number;
  compliance: { total: number; accepted: number; pendingReview: number; quarantined: number; expired: number };
  financeMoney: { currency: string; state: string; amount: string }[];
};

export function OrganizationDashboard({ organization, unread, onNavigate, onReport }: OrganizationDashboardProps) {
  const [extras, setExtras] = useState<OrgExtras | null>(null);
  const sections = dashboardSections({ kind: "organization" });
  const [readyForOffer,setReadyForOffer]=useState<number|null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [responses, setResponses] = useState<Response[]>([]);
  const [assistance, setAssistance] = useState<Assistance[]>([]);
  const [payables, setPayables] = useState<Payable[]>([]);
  const [programCount, setProgramCount] = useState(0);
  const [areaCount, setAreaCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const analytics=useOperationalSummary(organization.id,null,revision);
  const n=analytics.count;

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    setReadyForOffer(null);

    const loadBase = async () => {
      const results = await Promise.allSettled([
        db!.from("survey_projects").select("*").eq("organization_id", organization.id).order("created_at", { ascending: false }).limit(8),
        db!.from("work_opportunities").select("*").eq("organization_id", organization.id).order("created_at", { ascending: false }).limit(8),
        db!.from("work_applications").select("*").eq("organization_id", organization.id).order("created_at", { ascending: false }).limit(8),
        db!.from("work_assignments").select("*").eq("organization_id", organization.id).order("created_at", { ascending: false }).limit(8),
        db!.from("beneficiary_cases").select("id,case_no,organization_id,project_id,person_id,geography_id,title,priority,status,follow_up_on,version,created_at,updated_at").eq("organization_id", organization.id).order("updated_at", { ascending: false }).limit(8),
        db!.from("organization_programs").select("name", { count: "exact", head: true }).eq("organization_id", organization.id),
        db!.from("organization_areas").select("geography_id", { count: "exact", head: true }).eq("organization_id", organization.id),
        countReadyForOffer({organization:organization.id}),
        // Step 2 sections: exact counts / existing server aggregates only.
        (async (): Promise<OrgExtras> => {
          const today = new Date().toISOString().slice(0, 10);
          const count = async (query: PromiseLike<{ count: number | null; error: { message: string } | null }>) => {
            const result = await query;
            if (result.error) throw result.error;
            return result.count || 0;
          };
          const team = await rpc("organization_team", { p_org: organization.id }) as unknown as { role: string; status: string }[];
          const projectIds = await db!.from("survey_projects").select("id").eq("organization_id", organization.id).limit(1000);
          if (projectIds.error) throw projectIds.error;
          const ids = (projectIds.data || []).map((row) => row.id);
          const staffCount = (role: string) => ids.length
            ? count(db!.from("project_staff_assignments").select("id", { count: "exact", head: true }).in("project_id", ids).eq("role", role).eq("status", "active"))
            : Promise.resolve(0);
          const docCount = () => db!.from("organization_compliance_documents")
            .select("id", { count: "exact", head: true }).eq("organization_id", organization.id);
          const [areaFocalPersons, projectManagers, pendingInvitations, pendingIdentityChanges,
            docTotal, docAccepted, docPending, docQuarantined, docExpired, financeReport] = await Promise.all([
            staffCount("area_focal_person"),
            staffCount("project_manager"),
            count(db!.from("organization_invitations").select("id", { count: "exact", head: true }).eq("organization_id", organization.id).eq("status", "pending")),
            count(db!.from("organization_identity_change_requests").select("id", { count: "exact", head: true }).eq("organization_id", organization.id).eq("status", "pending")),
            count(docCount().neq("state", "deleted")),
            count(docCount().eq("state", "ready").eq("review_status", "accepted")),
            count(docCount().eq("state", "ready").eq("review_status", "pending")),
            count(docCount().eq("state", "quarantined")),
            count(docCount().eq("state", "ready").lt("expires_on", today)),
            rpc("operational_report", { p_org: organization.id, p_kind: "finance" }) as Promise<unknown>,
          ]);
          const members = Array.isArray(team) ? team : [];
          return {
            activeMembers: members.filter((m) => m.status === "active").length,
            organizationAdmins: members.filter((m) => m.status === "active" && m.role === "ngo_admin").length,
            areaFocalPersons,
            projectManagers,
            focalScopeCapped: ids.length >= 1000,
            pendingInvitations,
            pendingIdentityChanges,
            compliance: { total: docTotal, accepted: docAccepted, pendingReview: docPending, quarantined: docQuarantined, expired: docExpired },
            financeMoney: ((financeReport as { money?: OrgExtras["financeMoney"] })?.money || []).slice(0, 4),
          };
        })(),
      ]);
      if (!live) return;

      const issues: string[] = [];
      const readRows = <T,>(result: PromiseSettledResult<{ data: T[] | null; error: { message: string } | null }>, label: string): T[] => {
        if (result.status === "rejected" || result.value.error) {
          issues.push(label);
          return [];
        }
        return result.value.data || [];
      };

      const nextProjects = readRows<Project>(results[0] as never, "projects");
      const nextOpportunities = readRows<Opportunity>(results[1] as never, "opportunities");
      const nextApplications = readRows<Application>(results[2] as never, "applications");
      const nextAssignments = readRows<Assignment>(results[3] as never, "assignments");
      const nextCases = readRows<CaseRow>(results[4] as never, "cases");
      const exactCount = (result: PromiseSettledResult<unknown>, label: string): number => {
        const value = result.status === "fulfilled" ? result.value as { count: number | null; error: unknown } : null;
        if (!value || value.error) { issues.push(label); return 0; }
        return value.count || 0;
      };
      const ready=results[7];if(ready.status==="fulfilled")setReadyForOffer(ready.value as number);else issues.push("offer readiness");
      const extrasResult = results[8];
      if (extrasResult.status === "fulfilled") setExtras(extrasResult.value as OrgExtras);
      else { setExtras(null); issues.push("team, approvals, compliance and finance totals"); }
      setProjects(nextProjects);
      setOpportunities(nextOpportunities);
      setApplications(nextApplications);
      setAssignments(nextAssignments);
      setCases(nextCases);
      setProgramCount(exactCount(results[5], "programs"));
      setAreaCount(exactCount(results[6], "operating areas"));

      const projectIds = nextProjects.map((item) => item.id);
      const assignmentIds = nextAssignments.map((item) => item.id);
      const detailResults = await Promise.allSettled([
        projectIds.length
          ? db!.from("survey_responses").select("id,project_id,person_id,collector_id,status,version,review_note,reviewed_by,reviewed_at,created_at,updated_at,governance_version,collection_geography_id").in("project_id", projectIds).order("created_at", { ascending: false }).limit(8)
          : Promise.resolve({ data: [] as Response[], error: null }),
        projectIds.length
          ? db!.from("assistance_entries").select("id,project_id,person_id,kind,category,program,amount_pkr,quantity,unit,delivered_on,status,version,created_at").in("project_id", projectIds).order("created_at", { ascending: false }).limit(8)
          : Promise.resolve({ data: [] as Assistance[], error: null }),
        assignmentIds.length
          ? db!.from("work_payable_units").select("*").in("assignment_id", assignmentIds).order("created_at", { ascending: false }).limit(8)
          : Promise.resolve({ data: [] as Payable[], error: null }),
      ]);
      if (!live) return;
      setResponses(readRows<Response>(detailResults[0] as never, "survey responses"));
      setAssistance(readRows<Assistance>(detailResults[1] as never, "assistance ledger"));
      setPayables(readRows<Payable>(detailResults[2] as never, "payables"));
      if (issues.length) setError(`Some organization dashboard data could not be refreshed: ${[...new Set(issues)].join(", ")}. Open the related workspace for full details.`);
    };

    void loadBase().catch((cause) => {
      if (!live) return;
      setError(cause instanceof Error ? friendlyError(cause) : "Organization dashboard could not be loaded.");
    }).finally(() => {
      if (live) setLoading(false);
    });

    return () => {
      live = false;
    };
  }, [organization.id, revision]);

  const activeProjects = useMemo(() => projects.filter((item) => item.status === "active"), [projects]);
  const openOpportunities = useMemo(
    () => opportunities.filter((item) => item.publication_state === "published" && item.status === "open" && item.applications_open),
    [opportunities],
  );
  const pendingApplications = useMemo(() => applications.filter((item) => item.status === "pending"), [applications]);
  const selectedApplications = useMemo(() => applications.filter((item) => item.status === "selected"), [applications]);
  const offeredAssignments = useMemo(() => assignments.filter((item) => item.status === "offered"), [assignments]);
  const activeAssignments = useMemo(() => assignments.filter((item) => item.status === "active"), [assignments]);
  const activeWorkerCount = useMemo(() => new Set(activeAssignments.map((item) => item.user_id)).size, [activeAssignments]);
  const submittedSurveys = useMemo(() => responses.filter((item) => item.status === "submitted").length, [responses]);
  const approvedSurveys = useMemo(() => responses.filter((item) => item.status === "approved").length, [responses]);
  const activeCases = useMemo(() => cases.filter((item) => !["closed", "cancelled"].includes(item.status)), [cases]);
  const recordedAssistance = useMemo(() => assistance.filter((item) => item.status === "recorded").length, [assistance]);
  const eligiblePayables = useMemo(() => payables.filter((item) => item.eligible).length, [payables]);
  const dueFollowUps = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return activeCases.filter((item) => item.follow_up_on && item.follow_up_on <= today).length;
  }, [activeCases]);

  const nextAction = n("applications","pending")
    ? {
        eyebrow: "RECRUITMENT QUEUE",
        title: `${n("applications","pending")} new Field Worker application${n("applications","pending") === 1 ? "" : "s"} need review`,
        copy: "Review application-scoped profile snapshots, shortlist candidates and keep selection decisions moving.",
        button: "Review applications",
        page: "Workforce marketplace",
      }
    : readyForOffer
      ? {
          eyebrow: "SELECTION READY",
          title: `${readyForOffer} selected candidate${readyForOffer === 1 ? " is" : "s are"} ready for a formal offer`,
          copy: "Send assignment offers through the existing recruitment workflow. Survey access remains inactive until the Field Worker accepts.",
          button: "Send offers",
          page: "Workforce marketplace",
        }
      : (analytics.data?.due_cases||0)
        ? {
            eyebrow: "CASE FOLLOW-UP",
            title: `${(analytics.data?.due_cases||0)} beneficiary follow-up${(analytics.data?.due_cases||0) === 1 ? " is" : "s are"} due`,
            copy: "Open the case workspace to record follow-up outcomes and keep unresolved needs visible.",
            button: "Open cases",
            page: "Beneficiary cases",
          }
        : n("projects","active") && !n("opportunities","open")
          ? {
              eyebrow: "BUILD YOUR FIELD TEAM",
              title: "Your active projects have no open recruitment opportunities",
              copy: "Published projects appear automatically. Check the project recruitment plan, dates and publication status to understand why recruitment is closed.",
              button: "Review project recruitment",
              page: "Survey projects",
            }
          : !n("projects","active")
            ? {
                eyebrow: "START DELIVERY",
                title: "Create or activate a project to begin field operations",
                copy: "Projects connect recruitment, surveys, beneficiary operations, workforce assignments and project finance.",
                button: "Manage projects",
                page: "Survey projects",
              }
            : {
                eyebrow: "OPERATIONS HEALTHY",
                title: `${n("projects","active")} active project${n("projects","active") === 1 ? "" : "s"} are ready for coordinated delivery`,
                copy: "Use the organization workspace to keep recruitment, survey delivery, cases, assistance and payables aligned.",
                button: "Review projects",
                page: "Survey projects",
              };

  if (analytics.loading) return <section className="panel" role="status">Loading accurate operational totals…</section>;
  if (analytics.error) return <section className="panel"><p className="notice error" role="alert">{analytics.error}</p><button onClick={()=>setRevision(v=>v+1)}>Retry dashboard</button></section>;
  return (
    <section className={`${styles.root} organization-dashboard`} aria-label="Organization daily workspace">
      <section className="organization-hero">
        <div className="organization-hero-identity">
          <OrganizationLogoImage name={organization.name} path={organization.logo_path || null} updatedAt={organization.logo_updated_at || null} size="review" />
          <div>
            <span className="eyebrow">ORGANIZATION HOME</span>
            <div className="organization-title-row"><h2>{organization.name}</h2><Badge value={organization.status} /></div>
            <p>Coordinate projects, recruitment, Field Workers, surveys, beneficiary operations and finance from one accountable workspace.</p>
            <div className="organization-identity-meta">
              <span><strong>Registration</strong>{organization.registration_number || "Not recorded"}</span>
              <span><strong>Contact</strong>{organization.contact_person || organization.email || "Not recorded"}</span>
              <span><strong>Coverage</strong>{areaCount} operating area{areaCount === 1 ? "" : "s"} · {programCount} program{programCount === 1 ? "" : "s"}</span>
            </div>
          </div>
        </div>
        <div className="organization-hero-actions">
          <button className="primary" onClick={() => onNavigate("Survey projects")}><BriefcaseBusiness size={16} /> Manage projects</button>
          <button className="secondary" onClick={() => onNavigate("Workforce marketplace")}><Users size={16} /> Recruitment</button>
          <button className="organization-refresh" disabled={loading} onClick={() => setRevision((value) => value + 1)} aria-label="Refresh organization dashboard"><RefreshCw size={15} className={loading ? "organization-spin" : ""} /> Refresh</button>
        </div>
      </section>

      {error && <Alert tone="danger" title="Dashboard refresh incomplete">{error}</Alert>}

      <div className="organization-metric-grid" aria-label="Organization workspace metrics">
        <Metric onClick={()=>onReport({kind:"projects",status:"active"})} icon={<BriefcaseBusiness size={18} />} label="Active projects" value={n("projects","active")} detail={`${n("projects")} projects visible`} />
        <Metric onClick={()=>onReport({kind:"opportunities",status:"open"})} icon={<Send size={18} />} label="Open opportunities" value={n("opportunities","open")} detail={`${n("applications")} total applications`} />
        <Metric onClick={()=>onReport({kind:"applications",status:"pending"})} icon={<FileCheck2 size={18} />} label="New applications" value={n("applications","pending")} detail={`${readyForOffer??"—"} ready for offer`} />
        <Metric onClick={()=>onReport({kind:"assignments",status:"active"})} icon={<Users size={18} />} label="Active assignments" value={n("assignments","active")} detail={`${analytics.data?.active_workers||0} distinct Field Workers`} />
        <Metric onClick={()=>onReport({kind:"responses",status:"submitted"})} icon={<ClipboardCheck size={18} />} label="Submitted surveys" value={n("responses","submitted")} detail={`${n("responses","approved")} approved responses`} />
        <Metric onClick={()=>onReport({kind:"cases",status:"__active"})} icon={<HeartHandshake size={18} />} label="Active cases" value={(n("cases")-n("cases","closed")-n("cases","cancelled"))} detail={`${(analytics.data?.due_cases||0)} follow-ups due`} />
      </div>

      <section className="organization-next-action">
        <div><span className="eyebrow">{nextAction.eyebrow}</span><h3>{nextAction.title}</h3><p>{nextAction.copy}</p></div>
        <button className="primary" onClick={() => onNavigate(nextAction.page)}>{nextAction.button} <ArrowRight size={14} /></button>
      </section>

      <div className="organization-dashboard-grid">
        <section className="organization-card">
          <div className="organization-card-heading"><div><span className="eyebrow">PROJECT DELIVERY</span><h3>Latest projects</h3></div><button className="link" onClick={() => onNavigate("Survey projects")}>View all</button></div>
          <div className="organization-compact-list">
            {projects.slice(0, 4).map((project) => (
              <article key={project.id}>
                <div><strong>{project.title}</strong><p>{dateLabel(project.start_date)} – {dateLabel(project.end_date)} · target {project.target}</p></div>
                <CompactState value={project.status} />
              </article>
            ))}
            {!n("projects") && <div className="organization-empty"><BriefcaseBusiness size={20} /><div><strong>No projects yet</strong><p>Create a project to connect recruitment and field delivery.</p></div></div>}
          </div>
        </section>

        <section className="organization-card">
          <div className="organization-card-heading"><div><span className="eyebrow">RECRUITMENT PIPELINE</span><h3>Recent applications</h3></div><button className="link" onClick={() => onNavigate("Workforce marketplace")}>Open recruitment</button></div>
          <div className="organization-compact-list">
            {applications.slice(0, 4).map((application) => (
              <article key={application.id}>
                <div><strong>{application.volunteer_name}</strong><p>{application.project_title} · {dateLabel(application.created_at)}</p></div>
                <CompactState value={application.status} />
              </article>
            ))}
            {!n("applications") && <div className="organization-empty"><Users size={20} /><div><strong>No applications yet</strong><p>Published opportunities will feed the organization recruitment pipeline.</p></div></div>}
          </div>
        </section>

        <section className="organization-card">
          <div className="organization-card-heading"><div><span className="eyebrow">BENEFICIARY OPERATIONS</span><h3>Cases & assistance</h3></div><HeartHandshake size={20} /></div>
          <div className="organization-fact-grid">
            <div><small>Active cases</small><strong>{(n("cases")-n("cases","closed")-n("cases","cancelled"))}</strong><span>{(analytics.data?.due_cases||0)} follow-ups due</span></div>
            <div><small>Assistance delivered</small><strong>{n("assistance","recorded")}</strong><span>Recorded ledger entries</span></div>
            <div><small>Approved surveys</small><strong>{n("responses","approved")}</strong><span>{responses.length} recent response previews loaded</span></div>
            <div><small>Coverage</small><strong>{areaCount}</strong><span>{programCount} active program areas</span></div>
          </div>
          <div className="organization-card-actions"><button className="secondary" onClick={() => onNavigate("Beneficiary cases")}>Open cases</button><button className="secondary" onClick={() => onNavigate("Assistance ledger")}>Assistance ledger</button></div>
        </section>

        <section className="organization-card">
          <div className="organization-card-heading"><div><span className="eyebrow">WORKFORCE FINANCE</span><h3>Assignments & payables</h3></div><CircleDollarSign size={20} /></div>
          <div className="organization-fact-grid">
            <div><small>Active assignments</small><strong>{n("assignments","active")}</strong><span>{(analytics.data?.active_workers||0)} active Field Workers</span></div>
            <div><small>Offers waiting</small><strong>{n("assignments","offered")}</strong><span>Pending Field Worker response</span></div>
            <div><small>Eligible payable units</small><strong>{n("payables","eligible")}</strong><span>Open payables for authorized review</span></div>
            <div><small>Unread updates</small><strong>{unread}</strong><span>Organization/account notifications</span></div>
          </div>
          <div className="organization-card-actions"><button className="secondary" onClick={() => onNavigate("Workforce payables")}>Open payables</button><button className="secondary" onClick={() => onNavigate("Project funding")}>Project finance</button></div>
        </section>

        {hasDashboardSection(sections, "team-focal") && (
        <section className="organization-card" aria-labelledby="org-dashboard-team">
          <div className="organization-card-heading"><div><span className="eyebrow">TEAM & FOCAL PERSONS</span><h3 id="org-dashboard-team">Who delivers for this organization</h3></div><Users size={20} /></div>
          <p>{dashboardScopeLabel("organization", organization.name)} · exact totals{extras?.focalScopeCapped ? " (focal counts cover the first 1,000 projects)" : ""}.</p>
          {extras ? (
            <div className="organization-fact-grid">
              <div><small>Active members</small><strong>{extras.activeMembers}</strong><span>{extras.organizationAdmins} Organization Admin{extras.organizationAdmins === 1 ? "" : "s"}</span></div>
              <div><small>Area focal persons</small><strong>{extras.areaFocalPersons}</strong><span>Active area assignments</span></div>
              <div><small>Project managers</small><strong>{extras.projectManagers}</strong><span>Active project assignments</span></div>
              <div><small>Operating areas</small><strong>{areaCount}</strong><span>{programCount} program{programCount === 1 ? "" : "s"} recorded</span></div>
            </div>
          ) : <div className="organization-empty"><Users size={20} /><div><strong>{loading ? "Loading team totals…" : "Team totals unavailable"}</strong><p>Open Team &amp; access for the current roster.</p></div></div>}
          <div className="organization-card-actions"><button className="secondary" onClick={() => onNavigate("Organization Settings")}>Operating areas & settings</button><button className="secondary" onClick={() => onNavigate("Project team")}>Team & access</button></div>
        </section>
        )}

        {hasDashboardSection(sections, "approvals") && (
        <section className="organization-card" aria-labelledby="org-dashboard-approvals">
          <div className="organization-card-heading"><div><span className="eyebrow">APPROVALS PENDING</span><h3 id="org-dashboard-approvals">Decisions waiting on this organization</h3></div><FileCheck2 size={20} /></div>
          <div className="organization-fact-grid">
            <div><small>New applications</small><strong>{n("applications","pending")}</strong><span>{readyForOffer ?? "—"} ready for a formal offer</span></div>
            <div><small>Surveys to review</small><strong>{n("responses","submitted")}</strong><span>{n("responses","correction_required")} awaiting correction</span></div>
            <div><small>Member invitations</small><strong>{extras ? extras.pendingInvitations : "—"}</strong><span>Pending acceptance</span></div>
            <div><small>Identity changes</small><strong>{extras ? extras.pendingIdentityChanges : "—"}</strong><span>Awaiting platform re-verification</span></div>
          </div>
          <div className="organization-card-actions"><button className="secondary" onClick={() => onNavigate("Survey projects")}>Review surveys</button><button className="secondary" onClick={() => onNavigate("Workforce marketplace")}>Review applications</button></div>
        </section>
        )}

        {hasDashboardSection(sections, "finance") && (
        <section className="organization-card" aria-labelledby="org-dashboard-finance">
          <div className="organization-card-heading"><div><span className="eyebrow">FINANCE SUMMARY</span><h3 id="org-dashboard-finance">Payables and journal movements</h3></div><CircleDollarSign size={20} /></div>
          <div className="organization-fact-grid">
            <div><small>Eligible payable units</small><strong>{n("payables","eligible")}</strong><span>{n("payables","ineligible")} not yet eligible</span></div>
            <div><small>Journal events</small><strong>{n("finance")}</strong><span>Recorded payable movements</span></div>
            {(extras?.financeMoney || []).map((row) => (
              <div key={`${row.currency}-${row.state}`}><small>{human(row.state)} ({row.currency})</small><strong>{Number(row.amount).toLocaleString("en-PK")}</strong><span>Journal total, not a wallet balance</span></div>
            ))}
          </div>
          {extras && !extras.financeMoney.length && <p>No payable journal movements recorded yet. Real-money payout rails are not live; amounts here are accounting records.</p>}
          {!extras && <p>{loading ? "Loading finance totals…" : "Finance journal totals unavailable. Open Project finance for the recorded totals."}</p>}
          <div className="organization-card-actions"><button className="secondary" onClick={() => onNavigate("Workforce payables")}>Open payables</button><button className="secondary" onClick={() => onNavigate("Project funding")}>Project finance</button></div>
        </section>
        )}

        {hasDashboardSection(sections, "compliance-documents") && (
        <section className="organization-card" aria-labelledby="org-dashboard-compliance">
          <div className="organization-card-heading"><div><span className="eyebrow">COMPLIANCE DOCUMENTS</span><h3 id="org-dashboard-compliance">Evidence status</h3></div><ShieldCheck size={20} /></div>
          {extras ? (
            <div className="organization-fact-grid">
              <div><small>Documents</small><strong>{extras.compliance.total}</strong><span>{extras.compliance.accepted} accepted</span></div>
              <div><small>Awaiting review</small><strong>{extras.compliance.pendingReview}</strong><span>Uploaded, not yet decided</span></div>
              <div><small>Quarantined</small><strong>{extras.compliance.quarantined}</strong><span>Pending scan or reviewer release</span></div>
              <div><small>Expired</small><strong>{extras.compliance.expired}</strong><span>Renewal required</span></div>
            </div>
          ) : <div className="organization-empty"><ShieldCheck size={20} /><div><strong>{loading ? "Loading document status…" : "Document status unavailable"}</strong><p>Open Organization Settings for compliance documents.</p></div></div>}
          {extras && extras.compliance.total === 0 && <p>No compliance documents uploaded yet.</p>}
          <div className="organization-card-actions"><button className="secondary" onClick={() => onNavigate("Organization Settings")}>Documents & compliance</button></div>
        </section>
        )}

        <section className="organization-card organization-quick-access">
          <div className="organization-card-heading"><div><span className="eyebrow">QUICK ACCESS</span><h3>Run daily operations</h3></div><ShieldCheck size={20} /></div>
          <div className="organization-action-grid">
            <button onClick={() => onNavigate("Task Center")}><ClipboardList size={17} /><span><strong>Tasks & SLA</strong><small>Team work, due dates and escalations</small></span><ArrowRight size={14} /></button>
            <button onClick={() => onNavigate("Workforce marketplace")}><Users size={17} /><span><strong>Recruitment</strong><small>Opportunities, applications and assignments</small></span><ArrowRight size={14} /></button>
            <button onClick={() => onNavigate("Project team")}><Users size={17} /><span><strong>Team & access</strong><small>Project staff and operational roles</small></span><ArrowRight size={14} /></button>
            <button onClick={() => onNavigate("Survey projects")}><ClipboardCheck size={17} /><span><strong>Projects & surveys</strong><small>Delivery, collection and review</small></span><ArrowRight size={14} /></button>
            <button onClick={() => onNavigate("Beneficiary cases")}><HeartHandshake size={17} /><span><strong>Cases</strong><small>Needs, follow-up and closure</small></span><ArrowRight size={14} /></button>
            <button onClick={() => onNavigate("Data sharing")}><ShieldCheck size={17} /><span><strong>Controlled sharing</strong><small>Consent-bound coordination</small></span><ArrowRight size={14} /></button>
            <button onClick={() => onNavigate("Notifications")}><CheckCircle2 size={17} /><span><strong>Updates</strong><small>{unread ? `${unread} unread notifications` : "No unread notifications"}</small></span><ArrowRight size={14} /></button>
          </div>
        </section>
      </div>
    </section>
  );
}
