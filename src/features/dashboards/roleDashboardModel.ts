// Step 2 role dashboards: which dashboard sections each workspace/group may
// see. Presentation only — PostgreSQL RLS and guarded RPCs remain the
// authority, and every count a dashboard shows comes from an exact count
// query or an existing server aggregate scoped to the caller. This module
// never widens capability: it only narrows what a dashboard renders, on top
// of the Step 1 navigation matrix in src/app/capabilityContract.ts.

export type DashboardWorkspaceKind = 'personal' | 'organization' | 'project' | 'staff';

export type DashboardSectionId =
  // FieldWorker (personal workspace)
  | 'assignments' | 'invitations' | 'attendance' | 'payables-wallet'
  | 'profile' | 'offline-sync' | 'certificates'
  // Organization Head (organization workspace)
  | 'projects' | 'team-focal' | 'approvals' | 'finance'
  | 'operating-areas' | 'compliance-documents'
  // Focal persons / project workspace
  | 'project-tasks' | 'survey-progress' | 'cases-area' | 'team-area'
  // FieldLance Staff (staff workspace)
  | 'volunteer-review-queue' | 'organization-review-queue'
  | 'survey-review-queue' | 'finance-queue'
  | 'platform-health' | 'audit-recent';

export type DashboardSectionInput = {
  kind: DashboardWorkspaceKind;
  /** Platform role, staff workspace only. */
  platformRole?: string | null;
  /** Project-scoped assignment role, project workspace only. */
  projectRole?: string | null;
  canReviewFieldWorkers?: boolean;
  canReviewOrganizations?: boolean;
  canManageSurveys?: boolean;
  canManageFinance?: boolean;
  /** Caller may open project finance (owning org admin / platform finance). */
  canManageProjectFinance?: boolean;
};

const platformHealthRoles = new Set(['admin', 'super_admin', 'auditor']);

/**
 * Ordered dashboard sections for one workspace. Switching workspace changes
 * the dashboard because the section set is derived from the workspace kind
 * (and, inside staff/project, from the caller's capability/assignment).
 *
 * Hard rules pinned by scripts/test-role-dashboards-step2.mjs:
 * - A focal person (area_focal_person) or project manager never gets a
 *   finance section, even if a finance flag is passed in by mistake.
 * - The auditor gets platform health + metadata-only audit, no review queue.
 * - A specialist staff role sees only its own review queue (no platform
 *   health, no audit card, no other queue).
 */
export function dashboardSections(input: DashboardSectionInput): DashboardSectionId[] {
  if (input.kind === 'personal') {
    return ['assignments', 'invitations', 'attendance', 'payables-wallet', 'profile', 'offline-sync', 'certificates'];
  }
  if (input.kind === 'organization') {
    return ['projects', 'team-focal', 'approvals', 'finance', 'operating-areas', 'compliance-documents'];
  }
  if (input.kind === 'project') {
    const sections: DashboardSectionId[] = ['project-tasks', 'survey-progress', 'cases-area', 'team-area'];
    const focalOrManager = input.projectRole === 'area_focal_person' || input.projectRole === 'project_manager';
    if (input.canManageProjectFinance && !focalOrManager) sections.push('finance');
    return sections;
  }
  // Staff: one queue per capability the caller actually holds.
  const sections: DashboardSectionId[] = [];
  if (input.canReviewFieldWorkers) sections.push('volunteer-review-queue');
  if (input.canReviewOrganizations) sections.push('organization-review-queue');
  if (input.canManageSurveys) sections.push('survey-review-queue');
  if (input.canManageFinance) sections.push('finance-queue');
  if (input.platformRole && platformHealthRoles.has(input.platformRole)) {
    sections.push('platform-health', 'audit-recent');
  }
  return sections;
}

export function hasDashboardSection(
  sections: readonly DashboardSectionId[],
  section: DashboardSectionId,
): boolean {
  return sections.includes(section);
}

/** Human scope label so every metric states what it counts. */
export function dashboardScopeLabel(kind: DashboardWorkspaceKind, subject?: string | null): string {
  if (kind === 'personal') return 'Your account only';
  if (kind === 'organization') return subject ? `Organization: ${subject}` : 'This organization only';
  if (kind === 'project') return subject ? `Project: ${subject}` : 'This project only';
  return 'Platform-wide, server-scoped to your staff role';
}
