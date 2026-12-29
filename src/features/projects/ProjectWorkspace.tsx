import type { FieldMapViewStore } from "../maps/fieldMapViewState";
import type {ReportSelection} from "../analytics/model";
import type {RouteEntityKind} from "../../app/routes";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ProjectTeamWorkspace } from "./ProjectTeamWorkspace";
import { ProjectOverview } from "./ProjectOverview";
import { ProjectDocuments } from "./ProjectDocuments";
import { ProjectActivity } from "./ProjectActivity";
import { MobileSectionPicker, SectionNav } from "../../components/ui/FieldLanceUI";
import { ProjectWorkspaceHeader, deriveProjectLifecycleStage, type ProjectWorkspaceIdentity } from "./ProjectWorkspaceHeader";
import styles from "./ProjectWorkspace.module.css";
const WorkforceMarketplace = lazy(() => import("../workforce/WorkforceMarketplace").then(m => ({default: m.WorkforceMarketplace})));
const ProjectFundingWorkspace = lazy(() => import("../finance/ProjectFundingWorkspace").then(m => ({default: m.ProjectFundingWorkspace})));
const SurveyProjects = lazy(() => import("../surveys/SurveyProjects").then(m => ({default: m.SurveyProjects})));
const ProjectGovernance = lazy(() => import("../governance/ProjectGovernance").then(m => ({default: m.ProjectGovernance})));
import { db } from "../../lib/supabase/client";
import type { Geo } from "../geography/model";

const ReportsWorkspace = lazy(()=>import("../analytics/ReportsWorkspace").then(m=>({default:m.ReportsWorkspace})));
const AttendanceWorkspace = lazy(()=>import("../workforce/AttendanceWorkspace").then(m=>({default:m.AttendanceWorkspace})));
const FieldOperationsMap = lazy(()=>import("../maps/FieldOperationsMap").then(m=>({default:m.FieldOperationsMap})));
const BeneficiaryCasesWorkspace = lazy(() =>
  import("../cases/BeneficiaryCasesWorkspace").then((module) => ({ default: module.BeneficiaryCasesWorkspace })),
);

import { protectProjectNavigation } from "./projectNavigation";
import {friendlyError} from "../../lib/observability";
import type {ProjectWorkspaceTabId} from "../../app/capabilityContract";


type Org = { id: string; name: string; status: string; logo_path?: string | null; logo_updated_at?: string | null };
export type ProjectWorkspaceTab = ProjectWorkspaceTabId;
type Tab = ProjectWorkspaceTab;
type TabItem = { id: Tab; label: string; hint: string };

const allTabs: TabItem[] = [
  {id:"reports",label:"Reports",hint:"Filtered totals, trends and operational records"},
  { id: "overview", label: "Overview", hint: "Project health, targets, delivery signals, and next actions" },
  { id: "team", label: "Team", hint: "Project staff, roles, area scope, and operating plans" },
  { id: "recruitment", label: "Recruitment", hint: "Opportunities, applications, offers, invitations, and assignments" },
  { id: "field-work", label: "Field Work", hint: "Assignments, collection controls, and active field operations" },
  { id: "map", label: "Map", hint: "Explicit field evidence, assigned geography, GPS quality, and review signals" },
  { id: "responses", label: "Responses", hint: "Submitted responses, review queues, and registry outcomes" },
  { id: "cases", label: "Cases", hint: "Beneficiary cases, assistance requests, delivery, and follow-up" },
  { id: "finance", label: "Finance", hint: "Funding coverage, commitments, payables, and closure readiness" },
  { id: "governance", label: "Governance", hint: "Project policy versions and collection controls" },
  { id: "documents", label: "Documents", hint: "Project-scoped evidence, instructions, reports, and working files" },
  { id: "activity", label: "Activity", hint: "Project-scoped management audit trail" },
 ];

const projectTabGroups: readonly { label: string; ids: readonly Tab[] }[] = [
  { label: "Overview", ids: ["overview", "reports"] },
  { label: "Delivery", ids: ["team", "recruitment", "field-work", "map", "responses"] },
  { label: "Impact", ids: ["cases"] },
  { label: "Administration", ids: ["finance", "governance", "documents", "activity"] },
];

export function ProjectWorkspace({
  userId,
  projectId,
  organization,
  project,
  projectRole,
  geographies,
  orgs,
  canManageTeam,
  canManageRecruitment,
  canManageProject,
  canManageFinance,
  canManageCases,
  allowedTabs,
  platformFinance,
  surveyManage,
  onNavigate,
  onOpenDelegatedCase,
  mapViewStore,
  mapViewKey,
  routeTab = null,
  routeEntityKind = null,
  routeEntityId = null,
  onRouteChange,
}: {
  userId: string;
  projectId: string;
  organization: string | null;
  project: ProjectWorkspaceIdentity;
  projectRole?: string | null;
  geographies: Geo[];
  orgs: Org[];
  canManageTeam: boolean;
  canManageRecruitment: boolean;
  canManageProject: boolean;
  canManageFinance: boolean;
  canManageCases: boolean;
  /** Tabs this relationship may open (capabilityContract.getAuthorizedProjectTabs). */
  allowedTabs: readonly ProjectWorkspaceTab[];
  platformFinance: boolean;
  surveyManage: boolean;
  onNavigate: (page: string) => void;
  onOpenDelegatedCase?: (caseId: string) => void;
  mapViewStore?: FieldMapViewStore;
  mapViewKey?: string;
  routeTab?: ProjectWorkspaceTab | null;
  routeEntityKind?: RouteEntityKind;
  routeEntityId?: string | null;
  onRouteChange?: (tab: ProjectWorkspaceTab, entityKind?: RouteEntityKind, entityId?: string | null) => void;
}) {
  const [reportSelection,setReportSelection]=useState<ReportSelection|null>(null);
  const [tab, setTab] = useState<Tab>(routeTab && allowedTabs.includes(routeTab) ? routeTab : "overview");
  const [navigationError, setNavigationError] = useState("");
  const [navigating, setNavigating] = useState(false);
  const navigationBusy = useRef(false);
  async function navigate(commit: () => void) {
    if (navigationBusy.current) return;
    navigationBusy.current = true;
    setNavigating(true);
    setNavigationError("");
    try { await protectProjectNavigation(commit); }
    catch (error) { setNavigationError("Could not protect device draft: " + friendlyError(error)); }
    finally { navigationBusy.current = false; setNavigating(false); }
  }
  function openTab(next: Tab) {
    if (next !== tab && tabs.some(item => item.id === next)) void navigate(() => {setTab(next);onRouteChange?.(next,null,null);});
    else if(next===tab) onRouteChange?.(next,null,null);
  }
  const [projectTitle, setProjectTitle] = useState(project.title || "Project workspace");
  // Tab visibility and content follow the authorized tab list; the
  // canManage* checks stay as a second, narrower gate on action tabs.
  const tabs = useMemo(() => allTabs.filter((item) => {
    if (!allowedTabs.includes(item.id)) return false;
    if (item.id === "recruitment") return canManageRecruitment;
    if (item.id === "cases") return canManageCases;
    if (item.id === "finance") return canManageFinance;
    if (item.id === "activity") return canManageProject;
    return true;
  }), [allowedTabs, canManageRecruitment, canManageCases, canManageFinance, canManageProject]);
  const canOpenTab = (id: Tab) => tabs.some((item) => item.id === id);

  useEffect(() => {
    if (!tabs.some((item) => item.id === tab)) {setTab("overview");onRouteChange?.("overview",null,null);}
  }, [tabs, tab]);

  useEffect(()=>{
    if(!routeTab || routeTab===tab || !tabs.some(item=>item.id===routeTab))return;
    setTab(routeTab);
  },[routeTab,tabs,tab]);

  useEffect(() => {
    let live = true;
    void db!.from("survey_projects").select("title").eq("id", projectId).maybeSingle().then(({ data }) => {
      if (live && data?.title) setProjectTitle(data.title);
    });
    return () => { live = false; };
  }, [projectId]);

  useEffect(() => {
    if (project.title) setProjectTitle(project.title);
  }, [project.title]);

  const current = tabs.find((item) => item.id === tab) || tabs[0];
  const groupedTabs = projectTabGroups.map(group => ({
    label: group.label,
    items: group.ids.map(id => tabs.find(item => item.id === id)).filter((item): item is TabItem => Boolean(item)).map(item => ({ id: item.id, label: item.label, disabled: navigating })),
  })).filter(group => group.items.length > 0);
  const projectOrg = organization;
  const organizationName = orgs.find((item) => item.id === (project.organizationId || projectOrg))?.name || null;
  const lifecycleStage = deriveProjectLifecycleStage(project);

  return <section className={`panel detail ${styles.projectWorkspace}`} aria-label="Project workspace">
    <ProjectWorkspaceHeader
      project={{...project, title: projectTitle}}
      organizationName={organizationName}
      projectRole={projectRole}
      lifecycleStage={lifecycleStage}
      navigating={navigating}
      onBack={() => void navigate(() => onNavigate("Survey projects"))}
    />

    <div className={styles.projectWorkspaceNavigation}>
      <SectionNav groups={groupedTabs} activeId={tab} onChange={openTab} label="Project workspace sections" className={styles.projectWorkspaceGroupedNav} />
    </div>
    <div className={styles.projectWorkspaceMobileNavigation}>
      <MobileSectionPicker groups={groupedTabs.map(group => ({label:group.label,items:group.items.map(item => ({id:item.id,label:String(item.label),disabled:item.disabled}))}))} activeId={tab} onChange={openTab} label="Project section" disabled={navigating} presentation="sheet" />
    </div>
    <p className={styles.projectWorkspaceTabHint}>{current?.hint}</p>
    {!tabs.length && <p className="notice" role="status">Your current workspace has no project relationship that can open this project. Switch to the organization or project workspace that carries your access.</p>}

    {navigationError && <p className="notice error" role="alert">{navigationError}</p>}
    <Suspense fallback={<p role="status">Loading project section…</p>}>
    {tab === "reports" && canOpenTab("reports") && <ReportsWorkspace key={`${projectId}-${reportSelection?.kind}-${reportSelection?.status}`} organization={projectOrg} projectId={projectId} geographies={geographies} initial={reportSelection}/>}
    {tab === "overview" && canOpenTab("overview") && <ProjectOverview
      projectId={projectId}
      geographies={geographies}
      canManageProject={canManageProject}
      canManageFinance={canManageFinance}
      projectRole={projectRole}
      allowedTabs={tabs.map((item) => item.id)}
      onOpenTab={openTab}
      onReport={selection=>{setReportSelection(selection);openTab("reports")}}
    />}

    {tab === "team" && canOpenTab("team") && <ProjectTeamWorkspace
      userId={userId}
      organization={projectOrg}
      projectId={projectId}
      geographies={geographies}
      canManageTeam={canManageTeam}
      openOperations={() => openTab("responses")}
      openNotifications={() => void navigate(() => onNavigate("Notifications"))}
    />}

    {tab === "recruitment" && canOpenTab("recruitment") && canManageRecruitment && <section className={styles.projectWorkspaceSection}>
      <div className={styles.projectWorkspaceSubnav}>
        <strong>Recruitment pipeline</strong>
        <span>Opportunities · Applications · Shortlisted · Offers · Direct Invitations · Assignments</span>
      </div>
      <WorkforceMarketplace userId={userId} organization={projectOrg} mode="project" projectScopeId={projectId} personalView="all" geographies={geographies} orgs={orgs} focusKind={routeEntityKind === "application" || routeEntityKind === "assignment" ? routeEntityKind : null} focusId={routeEntityKind==="opportunity"?null:routeEntityId} initialOpportunityId={routeEntityKind==="opportunity"?routeEntityId:null} onOpportunityChange={id=>onRouteChange?.("recruitment",id?"opportunity":null,id)} onFocusChange={(kind,id)=>onRouteChange?.("recruitment",kind,id)} />
    </section>}

    {tab === "field-work" && canOpenTab("field-work") && <section className={styles.projectWorkspaceSection}>
      <AttendanceWorkspace userId={userId} projectId={projectId} canManage={canManageProject} view="attendance" initialAssignmentId={routeEntityKind === "assignment" ? routeEntityId : null} />
      <SurveyProjects
        userId={userId}
        organization={null}
        projectId={projectId}
        manage={surveyManage}
        review={canOpenTab("responses")}
        manageAssignments={canManageRecruitment}
        orgs={orgs as any}
        geographies={geographies}
        workspaceMode="field-work"
        openRecruitment={canManageRecruitment ? () => openTab("recruitment") : undefined}
        onBackToWorkspace={() => openTab("overview")}
      />
    </section>}

    {tab === "map" && canOpenTab("map") && <FieldOperationsMap key={mapViewKey || projectId} viewStateStore={mapViewStore} viewStateKey={mapViewKey || projectId} projectId={projectId} geographies={geographies} onOpenSource={(row) => {
      if (!row.source_context_id) return;
      if (row.source_kind === "response" && canOpenTab("responses")) void navigate(() => { setTab("responses"); onRouteChange?.("responses","response",row.source_context_id); });
      else if (row.source_kind === "attendance" && canOpenTab("field-work")) void navigate(() => { setTab("field-work"); onRouteChange?.("field-work","assignment",row.source_context_id); });
      else if (row.source_kind === "case" && canOpenTab("cases") && canManageCases) void navigate(() => { setTab("cases"); onRouteChange?.("cases","case",row.source_context_id); });
      else if (row.source_kind === "case") void navigate(() => onOpenDelegatedCase?.(row.source_context_id));
    }} />}

    {tab === "responses" && canOpenTab("responses") && <SurveyProjects
      userId={userId}
      organization={null}
      projectId={projectId}
      manage={surveyManage}
      review={canOpenTab("responses")}
      manageAssignments={canManageRecruitment}
      orgs={orgs as any}
      geographies={geographies}
      workspaceMode="responses"
      initialResponseId={routeEntityKind === "response" ? routeEntityId : null}
      openRecruitment={canManageRecruitment ? () => openTab("recruitment") : undefined}
      onBackToWorkspace={() => openTab("overview")}
    />}

    {tab === "cases" && canOpenTab("cases") && canManageCases && <Suspense fallback={<p role="status">Loading beneficiary cases…</p>}>
      <BeneficiaryCasesWorkspace key={`project-cases-${projectId}`} organization={null} projectId={projectId} initialCaseId={routeEntityKind === "case" ? routeEntityId : null} onSelectedCaseChange={(caseId)=>onRouteChange?.("cases",caseId?"case":null,caseId)} />
    </Suspense>}

    {tab === "finance" && canOpenTab("finance") && canManageFinance && <ProjectFundingWorkspace userId={userId} organization={projectOrg} platform={platformFinance} orgs={orgs as any} projectId={projectId} />}
    {tab === "governance" && canOpenTab("governance") && <ProjectGovernance manage={surveyManage} organization={projectOrg} projectId={projectId} />}
    {tab === "documents" && canOpenTab("documents") && <ProjectDocuments projectId={projectId} canManage={canManageProject} />}
    {tab === "activity" && canOpenTab("activity") && canManageProject && <ProjectActivity projectId={projectId} />}
    </Suspense>
  </section>;
}
