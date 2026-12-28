'use client';

import { Link } from "@/components/link";
import { WithDashboardUserTeam } from "@/components/with-dashboard-user-team";
import { ProjectCard } from "@/components/project-card";
import { useRouter } from "@/components/router";
import { SearchBar } from "@/components/search-bar";
import { DesignAlert, DesignBadge, DesignButton, DesignCard, DesignDialog, DesignInput } from "@/components/design-components";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue, Skeleton, Typography, toast } from "@/components/ui";
import { getPublicEnvVar } from "@/lib/env";
import { hexclaveAppInternalsSymbol } from "@/lib/hexclave-app-internals";
import { ArrowSquareOutIcon, FileCode, GearIcon, UserPlusIcon } from "@phosphor-icons/react";
import { AdminOwnedProject, Team, useStackApp, useUser } from "@hexclave/next";
import { projectOnboardingStatusValues, strictEmailSchema, yupObject, type ProjectOnboardingStatus } from "@hexclave/shared/dist/schema-fields";
import { groupBy } from "@hexclave/shared/dist/utils/arrays";
import { captureError, throwErr } from "@hexclave/shared/dist/utils/errors";
import type { ReadonlyJson } from "@hexclave/shared/dist/utils/json";
import { runAsynchronously, runAsynchronouslyWithAlert, wait } from "@hexclave/shared/dist/utils/promises";
import { useQueryState } from "@hexclave/shared/dist/utils/react";
import { stringCompare } from "@hexclave/shared/dist/utils/strings";
import { urlString } from "@hexclave/shared/dist/utils/urls";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as yup from "yup";
import { inviteUser, revokeInvitation } from "./actions";
import { formatAdminSeatUsage } from "./admin-seat-usage";
import Footer from "./footer";
import PreviewProjectRedirect from "./preview-project-redirect";
import { loadTeamDialogData } from "./team-dialog-data";
import { TeamMemberManagement } from "./team-member-management";

type HexclaveAppInternals = {
  sendRequest: (path: string, requestOptions: RequestInit, requestType?: "client" | "server" | "admin") => Promise<Response>,
  refreshOwnedProjects: () => Promise<void>,
};

const PROJECT_ONBOARDING_STATUSES = projectOnboardingStatusValues;
const NEW_DASHBOARD_URL = "https://hexclave.com/projects";
// Owned projects are exactly the projects owned by the user's teams, so the internal project shows up in them
// iff the user is a member of a team that owns it. Only those users see the new dashboard banner.
function shouldShowNewDashboardBanner(ownedProjects: readonly AdminOwnedProject[]) {
  return ownedProjects.some((project) => project.id === "internal");
}

function isStackAppInternals(value: unknown): value is HexclaveAppInternals {
  return (
    value != null &&
    typeof value === "object" &&
    "sendRequest" in value &&
    typeof value.sendRequest === "function" &&
    "refreshOwnedProjects" in value &&
    typeof value.refreshOwnedProjects === "function"
  );
}

function getStackAppInternals(appValue: unknown): HexclaveAppInternals {
  if (appValue == null || typeof appValue !== "object") {
    throw new Error("The Stack app instance is unavailable.");
  }

  const internals = Reflect.get(appValue, hexclaveAppInternalsSymbol);
  if (!isStackAppInternals(internals)) {
    throw new Error("The Stack client app cannot send internal requests.");
  }

  return internals;
}

function isProjectOnboardingStatus(value: unknown): value is ProjectOnboardingStatus {
  return typeof value === "string" && PROJECT_ONBOARDING_STATUSES.some((status) => status === value);
}

type ReadonlyJsonObject = { readonly [key: string]: ReadonlyJson };

function isReadonlyJsonObject(value: ReadonlyJson): value is ReadonlyJsonObject {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function getClientMetadataWithNewDashboardPreference(clientMetadata: ReadonlyJson | undefined): ReadonlyJsonObject {
  if (clientMetadata == null) {
    return { prefersNewDashboard: true };
  }
  if (!isReadonlyJsonObject(clientMetadata)) {
    throw new Error("The current user's client metadata must be a JSON object before setting the dashboard preference.");
  }
  return {
    ...clientMetadata,
    prefersNewDashboard: true,
  };
}

async function setNewDashboardPreference(
  clientMetadata: ReadonlyJson | undefined,
  updateClientMetadata: (clientMetadata: ReadonlyJsonObject) => Promise<void>,
) {
  await updateClientMetadata(getClientMetadataWithNewDashboardPreference(clientMetadata));
}

export default function PageClient() {
  const isPreview = getPublicEnvVar("NEXT_PUBLIC_STACK_IS_PREVIEW") === "true";
  const isRemoteDevelopmentEnvironment = getPublicEnvVar("NEXT_PUBLIC_STACK_IS_REMOTE_DEVELOPMENT_ENVIRONMENT") === "true";

  return (
    <>
      <DottedBackground />
      {isPreview ? <PreviewProjectRedirect /> : isRemoteDevelopmentEnvironment ? <RdeProjectsListPage /> : <ProjectsListPage />}
      <Footer />
    </>
  );
}

function DottedBackground() {
  return (
    <div
      inert
      style={{
        position: 'absolute',
        inset: 0,
        background: 'radial-gradient(circle, rgba(127, 127, 127, 0.15) 1px, transparent 1px)',
        backgroundSize: '10px 10px',
      }}
    />
  );
}

function RdeProjectsListPage() {
  const user = useUser({
    or: "anonymous-if-exists[deprecated]",
    projectIdMustMatch: "internal",
  }) ?? throwErr("RDE projects page expected a user because useUser was called with an explicit required user mode.");
  const rawProjects = user.useOwnedProjects();
  const [projectConfigPaths, setProjectConfigPaths] = useState<Map<string, string>>(new Map());
  const [loadingConfigPaths, setLoadingConfigPaths] = useState(true);
  const [projectStatuses, setProjectStatuses] = useState<Map<string, ProjectOnboardingStatus>>(new Map());
  const [loadingProjectStatuses, setLoadingProjectStatuses] = useState(true);
  const app = useStackApp();
  const appInternals = useMemo(() => getStackAppInternals(app), [app]);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let cancelled = false;
    runAsynchronously(async () => {
      try {
        const response = await fetch("/api/development-environment/projects");
        if (!response.ok) {
          throw new Error(`Failed to load project config paths: ${response.status}`);
        }
        const body = await response.json() as { project_config_paths?: unknown };
        if (body.project_config_paths == null || typeof body.project_config_paths !== "object" || Array.isArray(body.project_config_paths)) {
          throw new Error("Invalid project config paths response.");
        }
        if (!cancelled) {
          const paths = new Map<string, string>();
          for (const [projectId, configPath] of Object.entries(body.project_config_paths)) {
            if (typeof configPath === "string") {
              paths.set(projectId, configPath);
            }
          }
          setProjectConfigPaths(paths);
        }
      } catch (error) {
        captureError("rde-projects-page-load-config-paths", error);
      } finally {
        if (!cancelled) {
          setLoadingConfigPaths(false);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [rawProjects.length]);

  useEffect(() => {
    let cancelled = false;
    runAsynchronouslyWithAlert(async () => {
      setLoadingProjectStatuses(true);
      try {
        const response = await appInternals.sendRequest("/internal/projects", {}, "client");
        if (!response.ok) {
          throw new Error(`Failed to load projects: ${response.status} ${await response.text()}`);
        }
        const body = await response.json();
        if (body == null || typeof body !== "object" || !("items" in body) || !Array.isArray(body.items)) {
          throw new Error("Project list endpoint returned an invalid response.");
        }
        const statusMap = new Map<string, ProjectOnboardingStatus>();
        for (const item of body.items) {
          if (item == null || typeof item !== "object" || !("id" in item) || typeof item.id !== "string") {
            continue;
          }
          const onboardingStatus = "onboarding_status" in item ? item.onboarding_status : undefined;
          if (!isProjectOnboardingStatus(onboardingStatus)) {
            throw new Error(`Project ${item.id} returned an invalid onboarding status.`);
          }
          statusMap.set(item.id, onboardingStatus);
        }
        if (!cancelled) {
          setProjectStatuses(statusMap);
        }
      } finally {
        if (!cancelled) {
          setLoadingProjectStatuses(false);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [appInternals, rawProjects.length]);

  const sortedProjects = useMemo(() => {
    let projects = [...rawProjects];
    if (search) {
      projects = projects.filter((project) => {
        const configPath = projectConfigPaths.get(project.id);
        const searchTarget = configPath ?? project.id;
        return searchTarget.toLowerCase().includes(search.toLowerCase());
      });
    }
    return projects.sort((a, b) => a.createdAt > b.createdAt ? -1 : 1);
  }, [rawProjects, search, projectConfigPaths]);

  const loading = loadingConfigPaths || loadingProjectStatuses;

  return (
    <div className="flex-grow p-4">
      {shouldShowNewDashboardBanner(rawProjects) && (
        <NewDashboardBanner
          onTryNewDashboard={() => setNewDashboardPreference(
            user.clientMetadata,
            async (clientMetadata) => await user.update({ clientMetadata }),
          )}
        />
      )}

      <div className="mb-5 space-y-2">
        <Typography type="h2" className="text-xl font-semibold tracking-tight">
          Local config files
        </Typography>
        <Typography variant="secondary" className="text-sm">
          You&apos;re running the local Hexclave dashboard. Open any of these config files to manage that local project.
        </Typography>
        <Typography variant="secondary" className="text-sm">
          To open a new config file, run <code>npx @hexclave/cli dev --config-file &lt;config-path&gt; -- &lt;your-dev-command&gt;</code>.
        </Typography>
        <Typography variant="secondary" className="text-sm">
          Once you are ready to go to production, you can deploy your config file to Hexclave&apos;s <Link className="underline" target="_blank" href="https://app.hexclave.com">cloud dashboard</Link>.
        </Typography>
      </div>

      <div className="mb-4">
        <SearchBar
          placeholder="Search config file path"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-xl" />
          ))}
        </div>
      ) : sortedProjects.length === 0 ? (
        <Typography variant="secondary" className="py-8 text-center">
          {search ? "No projects match your search." : "No projects connected yet. Run `stack dev` to connect a project."}
        </Typography>
      ) : (
        <div className="space-y-1">
          {sortedProjects.map((project) => {
            const configPath = projectConfigPaths.get(project.id);
            const onboardingStatus = projectStatuses.get(project.id);
            const projectHref = onboardingStatus === "completed"
              ? urlString`/projects/${project.id}`
              : urlString`/new-project?project_id=${project.id}`;

            return (
              <Link key={project.id} href={projectHref}>
                <div className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors duration-150 hover:transition-none hover:bg-foreground/[0.04] group">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.06] ring-1 ring-black/[0.04] dark:ring-white/[0.04]">
                    <FileCode className="h-4 w-4 text-muted-foreground" weight="duotone" />
                  </div>
                  <span className="min-w-0 flex-1 truncate font-mono text-sm text-foreground">
                    {configPath ?? project.id}
                  </span>
                  {onboardingStatus != null && onboardingStatus !== "completed" && (
                    <span className="shrink-0 rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-medium text-orange-700 dark:bg-orange-900/30 dark:text-orange-400">
                      Setup incomplete
                    </span>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ProjectsListPage() {
  const app = useStackApp();
  const appInternals = useMemo(() => getStackAppInternals(app), [app]);
  const isRemoteDevelopmentEnvironment = getPublicEnvVar("NEXT_PUBLIC_STACK_IS_REMOTE_DEVELOPMENT_ENVIRONMENT") === "true";
  const user = useUser({
    or: isRemoteDevelopmentEnvironment ? "anonymous-if-exists[deprecated]" : "redirect",
    projectIdMustMatch: "internal",
  }) ?? throwErr("Projects page expected a user because useUser was called with an explicit required user mode.");
  const rawProjects = user.useOwnedProjects();
  const [sort, setSort] = useState<"recency" | "name">("recency");
  const [search, setSearch] = useState<string>("");
  const [projectStatuses, setProjectStatuses] = useState<Map<string, ProjectOnboardingStatus>>(new Map());
  const [loadingProjectStatuses, setLoadingProjectStatuses] = useState(true);
  const [projectTotalUsers, setProjectTotalUsers] = useState<Map<string, number>>(new Map());
  const [projectDailySignups, setProjectDailySignups] = useState<Map<string, { date: string, activity: number }[]>>(new Map());
  const [loadingProjectMetrics, setLoadingProjectMetrics] = useState(true);
  const [projectMetricsError, setProjectMetricsError] = useState(false);
  const router = useRouter();

  const saveNewDashboardPreference = async () => {
    await setNewDashboardPreference(
      user.clientMetadata,
      async (clientMetadata) => await user.update({ clientMetadata }),
    );
  };

  useEffect(() => {
    if (rawProjects.length === 0 && !isRemoteDevelopmentEnvironment) {
      // Replace instead of push, so that the back button doesn't bounce between the two pages.
      router.replace('/new-project');
    }
  }, [isRemoteDevelopmentEnvironment, router, rawProjects]);

  useEffect(() => {
    let cancelled = false;
    runAsynchronouslyWithAlert(async () => {
      setLoadingProjectStatuses(true);
      try {
        const response = await appInternals.sendRequest("/internal/projects", {}, "client");
        if (!response.ok) {
          throw new Error(`Failed to load projects: ${response.status} ${await response.text()}`);
        }

        const body = await response.json();
        if (body == null || typeof body !== "object" || !("items" in body) || !Array.isArray(body.items)) {
          throw new Error("Project list endpoint returned an invalid response.");
        }

        const statusMap = new Map<string, ProjectOnboardingStatus>();
        for (const item of body.items) {
          if (item == null || typeof item !== "object" || !("id" in item) || typeof item.id !== "string") {
            continue;
          }

          const onboardingStatus = "onboarding_status" in item ? item.onboarding_status : undefined;
          if (!isProjectOnboardingStatus(onboardingStatus)) {
            throw new Error(`Project ${item.id} returned an invalid onboarding status.`);
          }
          statusMap.set(item.id, onboardingStatus);
        }

        if (!cancelled) {
          setProjectStatuses(statusMap);
        }
      } finally {
        if (!cancelled) {
          setLoadingProjectStatuses(false);
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [appInternals, rawProjects.length]);

  useEffect(() => {
    let cancelled = false;
    runAsynchronously(async () => {
      if (!cancelled) {
        setLoadingProjectMetrics(true);
        setProjectMetricsError(false);
      }
      try {
        const response = await appInternals.sendRequest("/internal/projects-metrics", {}, "client");
        if (!response.ok) {
          throw new Error(`Failed to load project metrics: ${response.status} ${await response.text()}`);
        }
        const body = await response.json();
        if (
          body == null ||
          typeof body !== "object" ||
          !("projects" in body) ||
          body.projects == null ||
          typeof body.projects !== "object" ||
          Array.isArray(body.projects)
        ) {
          throw new Error("Failed to load project metrics: response body did not include a projects object.");
        }
        const totalUsersMap = new Map<string, number>();
        const dailySignupsMap = new Map<string, { date: string, activity: number }[]>();
        for (const [projectId, value] of Object.entries(body.projects)) {
          if (value == null || typeof value !== "object") {
            continue;
          }
          const totalUsers = "total_users" in value ? value.total_users : undefined;
          if (typeof totalUsers === "number") {
            totalUsersMap.set(projectId, totalUsers);
          }
          const dailySignups = "daily_signups" in value ? value.daily_signups : undefined;
          if (!Array.isArray(dailySignups)) {
            continue;
          }
          const points: { date: string, activity: number }[] = [];
          for (const point of dailySignups) {
            if (point != null && typeof point === "object" && "date" in point && "activity" in point) {
              const date = point.date;
              const activity = point.activity;
              if (typeof date === "string" && typeof activity === "number") {
                points.push({ date, activity });
              }
            }
          }
          dailySignupsMap.set(projectId, points);
        }

        if (!cancelled) {
          setProjectTotalUsers(totalUsersMap);
          setProjectDailySignups(dailySignupsMap);
        }
      } catch (error) {
        if (cancelled) return;
        setProjectMetricsError(true);
        captureError("projects-page-load-metrics", error);
      } finally {
        if (!cancelled) {
          setLoadingProjectMetrics(false);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [appInternals, rawProjects.length]);

  const projectsByTeam = useMemo(() => {
    let newProjects = [...rawProjects];
    if (search) {
      newProjects = newProjects.filter((project) => project.displayName.toLowerCase().includes(search.toLowerCase()));
    }

    const projectSort = (a: AdminOwnedProject, b: AdminOwnedProject) => {
      if (sort === "recency") {
        return a.createdAt > b.createdAt ? -1 : 1;
      } else {
        return stringCompare(a.displayName, b.displayName);
      }
    };

    const grouped = groupBy(newProjects, (project) => project.ownerTeamId);
    return [...grouped.entries()].sort((a, b) => {
      if (a[0] === null) return -1;
      if (b[0] === null) return 1;
      if (sort === "recency") {
        return a[1][0].createdAt > b[1][0].createdAt ? -1 : 1;
      } else {
        return stringCompare(a[1][0].displayName, b[1][0].displayName);
      }
    }).map(([teamId, projects]) => {
      return {
        teamId,
        projects: projects.sort(projectSort),
      };
    });
  }, [rawProjects, sort, search]);

  return (
    <div className="flex-grow p-4">
      {shouldShowNewDashboardBanner(rawProjects) && <NewDashboardBanner onTryNewDashboard={saveNewDashboardPreference} />}

      <div className="flex justify-between gap-4 mb-4 flex-col sm:flex-row">
        <SearchBar
          placeholder="Search project name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="flex gap-4">
          <Select value={sort} onValueChange={(n) => setSort(n === 'recency' ? 'recency' : 'name')}>
            <SelectTrigger>
              <SelectValue>Sort by {sort === "recency" ? "recency" : "name"}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="recency">Recency</SelectItem>
                <SelectItem value="name">Name</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>

          {!isRemoteDevelopmentEnvironment && (
            <Button
              className="rounded-xl"
              onClick={async () => {
                router.push("/new-project");
                return await wait(2000);
              }}
            >Create Project
            </Button>
          )}
        </div>
      </div>

      {projectsByTeam.map(({ teamId, projects }) => {
        return (
          <div key={teamId} className="mb-4">
            <div className="mb-2 flex items-center gap-1">
              {/* Looked up by ID: `user.useTeams()` only holds the user's first 200 teams. */}
              <WithDashboardUserTeam teamId={teamId}>
                {(team) => (
                  <>
                    <Typography>
                      {teamId == null ? "No Team" : team?.displayName}
                    </Typography>
                    {team && (
                      <TeamAddUserDialog team={team} />
                    )}
                  </>
                )}
              </WithDashboardUserTeam>
            </div>
            <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 bg">
              {projects.map((project) => {
                const onboardingStatus = projectStatuses.get(project.id);
                if (!loadingProjectStatuses && onboardingStatus == null) {
                  throw new Error(`Missing onboarding status for project ${project.id}.`);
                }
                const projectHref = onboardingStatus === "completed"
                  ? `/projects/${encodeURIComponent(project.id)}`
                  : `/new-project?project_id=${encodeURIComponent(project.id)}`;

                return (
                  <ProjectCard
                    key={project.id}
                    project={project}
                    href={projectHref}
                    showIncompleteBadge={!loadingProjectStatuses && onboardingStatus !== "completed"}
                    totalUsers={projectTotalUsers.get(project.id)}
                    dailySignups={projectDailySignups.get(project.id)}
                    metricsLoading={loadingProjectMetrics}
                    metricsError={projectMetricsError}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function NewDashboardBanner(props: { onTryNewDashboard: () => Promise<void> }) {
  return (
    <DesignCard
      glassmorphic={false}
      contentClassName="p-0"
      className="relative mb-4 overflow-hidden rounded-2xl border border-cyan-300/25 bg-[#071326] text-white shadow-[0_20px_70px_-35px_rgba(14,165,233,0.75)] dark:border-blue-200/70 dark:bg-[#dbeafe] dark:text-slate-950 dark:shadow-[0_16px_60px_-25px_rgba(56,189,248,0.85)]"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-80 dark:hidden"
        style={{
          backgroundImage: [
            "radial-gradient(circle at 78% 28%, rgba(14, 165, 233, 0.38), transparent 18%)",
            "radial-gradient(circle at 58% 110%, rgba(37, 99, 235, 0.34), transparent 38%)",
            "radial-gradient(circle, rgba(255, 255, 255, 0.65) 1px, transparent 1px)",
          ].join(", "),
          backgroundSize: "auto, auto, 37px 37px",
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 hidden dark:block"
        style={{
          backgroundImage: [
            "radial-gradient(circle at 78% 28%, rgba(14, 165, 233, 0.32), transparent 20%)",
            "radial-gradient(circle at 58% 115%, rgba(37, 99, 235, 0.22), transparent 42%)",
            "radial-gradient(circle, rgba(15, 23, 42, 0.2) 1px, transparent 1px)",
          ].join(", "),
          backgroundSize: "auto, auto, 37px 37px",
        }}
      />
      <div aria-hidden="true" className="pointer-events-none absolute -right-10 top-1/2 hidden h-56 w-80 -translate-y-1/2 opacity-70 sm:block">
        <svg viewBox="0 0 320 224" className="h-full w-full" fill="none">
          <path d="M159 31 194 51v40l-35 20-35-20V51l35-20Z" stroke="rgb(34 211 238 / 0.45)" />
          <path d="m235 78 26 15v30l-26 15-26-15V93l26-15Z" stroke="rgb(96 165 250 / 0.35)" />
          <path d="m83 101 25 14v29l-25 15-25-15v-29l25-14Z" stroke="rgb(96 165 250 / 0.3)" />
          <path d="m159 111 43 25v49l-43 25-43-25v-49l43-25Z" stroke="rgb(34 211 238 / 0.3)" />
          <path d="M108 130h8M202 151h33M194 71h41" stroke="rgb(34 211 238 / 0.45)" strokeDasharray="2 5" />
          <circle cx="159" cy="71" r="4" fill="rgb(34 211 238)" />
          <circle cx="235" cy="108" r="3" fill="rgb(96 165 250)" />
          <circle cx="159" cy="160" r="5" fill="rgb(34 211 238 / 0.8)" />
        </svg>
      </div>

      <div className="relative flex flex-col items-start gap-4 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-8 sm:px-6">
        <div className="max-w-2xl">
          <Typography type="h2" className="text-xl font-semibold tracking-tight text-white dark:text-slate-950 sm:text-2xl">
            Meet the new Hexclave dashboard
          </Typography>
          <Typography className="mt-1.5 max-w-xl text-sm leading-relaxed text-slate-300 dark:text-slate-700">
            The dashboard you&apos;re using will remain available at{" "}
            <a
              href="https://app.hexclave.com"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-white underline decoration-white/40 underline-offset-2 transition-colors duration-150 hover:text-cyan-200 hover:transition-none dark:text-slate-950 dark:decoration-slate-950/40 dark:hover:text-blue-700"
            >
              app.hexclave.com
            </a>
            .
          </Typography>
        </div>

        <DesignButton
          asChild
          variant="plain"
          className="z-10 shrink-0 rounded-full bg-white px-5 text-slate-950 shadow-[0_0_28px_-8px_rgba(125,211,252,0.9)] transition-colors duration-150 hover:bg-cyan-50 hover:transition-none dark:bg-slate-950 dark:text-white dark:hover:bg-blue-950"
          onClick={props.onTryNewDashboard}
        >
          <a
            href={NEW_DASHBOARD_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2"
          >
            Try the new dashboard
            <ArrowSquareOutIcon className="h-4 w-4" weight="bold" />
          </a>
        </DesignButton>
      </div>
    </DesignCard>
  );
}

const inviteFormSchema = yupObject({
  email: strictEmailSchema("Please enter a valid email address").defined(),
});

type TeamAddUserDialogData = Awaited<ReturnType<typeof loadTeamDialogData>>;


function TeamAddUserDialog(props: { team: Team }) {
  const user = useUser({ or: "redirect" });
  // Everything in the dialog builds on the member list, which can't be loaded without this permission.
  const canReadMembers = user.usePermission(props.team, "$read_members") != null;
  return canReadMembers ? <TeamAddUserDialogInner team={props.team} /> : null;
}

function TeamAddUserDialogInner(props: { team: Team }) {
  const user = useUser({ or: "redirect" });
  const removeMembersPermission = user.usePermission(props.team, "$remove_members");
  const canManageBilling = user.usePermission(props.team, "team_admin") != null;
  const [teamSettingsId, setTeamSettingsId] = useQueryState("team_settings");
  const [dialogData, setDialogData] = useState<TeamAddUserDialogData | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const open = teamSettingsId === props.team.id;
  const setOpen = (isOpen: boolean) => {
    if (isOpen) {
      setTeamSettingsId(props.team.id);
    } else {
      setTeamSettingsId(null);
    }
  };

  const fetchDialogData = useCallback(async (isCanceled: () => boolean = () => false) => {
    setLoadingData(true);
    setLoadError(null);
    try {
      const data = await loadTeamDialogData(props.team, canManageBilling);
      if (!isCanceled()) {
        setDialogData(data);
      }
    } catch (error) {
      captureError("team-admin-invite-dialog-load", error);
      if (!isCanceled()) {
        setLoadError("Failed to load team data. Please try again.");
      }
    } finally {
      if (!isCanceled()) {
        setLoadingData(false);
      }
    }
  }, [props.team, canManageBilling]);

  useEffect(() => {
    if (!open) {
      setFormError(null);
      setDialogData(null);
      setLoadError(null);
      return;
    }

    setDialogData(null);
    let canceled = false;
    runAsynchronously(fetchDialogData(() => canceled));
    return () => {
      canceled = true;
    };
  }, [fetchDialogData, open]);

  const refreshTeamData = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await loadTeamDialogData(props.team, canManageBilling);
      setDialogData(data);
    } catch (error) {
      captureError("team-admin-invite-dialog-refresh-team", error);
      setLoadError("Failed to refresh team members and pending invitations. Please try again.");
    }
  }, [props.team, canManageBilling]);

  const management = dialogData?.management;
  const activeSeats = dialogData == null || management == null ? null : dialogData.users.length + management.invitations.length;
  const atCapacity = management != null && management.arePlanLimitsEnforced && activeSeats != null && activeSeats >= management.seatLimit;

  const handleInvite = async () => {
    if (management == null || atCapacity) {
      return;
    }

    try {
      setFormError(null);
      const values = await inviteFormSchema.validate({ email: email.trim() });
      await inviteUser(props.team.id, values.email, window.location.origin);
      toast({ variant: "success", title: "Team invitation sent" });
      setEmail("");
      await refreshTeamData();
    } catch (error) {
      if (error instanceof yup.ValidationError) {
        setFormError(error.errors[0] ?? error.message);
      } else {
        const message = error instanceof Error ? error.message : "Unknown error";
        toast({ variant: "destructive", title: "Failed to send invitation", description: message });
      }
    }
  };

  const handleAddSeat = async () => {
    const checkoutUrl = await props.team.createCheckoutUrl({
      productId: "extra-seats",
      returnUrl: window.location.href,
    });
    window.location.assign(checkoutUrl);
  };

  const handleUpgrade = async () => {
    const checkoutUrl = await props.team.createCheckoutUrl({
      productId: "team",
      returnUrl: window.location.href,
    });
    window.location.assign(checkoutUrl);
  };

  const footer = (
    <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <DesignButton variant="secondary" size="sm" type="button" onClick={() => setOpen(false)}>
        Close
      </DesignButton>
      {canManageBilling && (atCapacity ? (
        management.hasPaidPlan ? (
          <DesignButton size="sm" type="button" onClick={handleAddSeat}>
            Add seat ($29/mo)
          </DesignButton>
        ) : (
          <DesignButton size="sm" type="button" onClick={handleUpgrade}>
            Upgrade plan
          </DesignButton>
        )
      ) : (
        <DesignButton
          size="sm"
          type="button"
          onClick={handleInvite}
          disabled={dialogData == null || loadingData}
        >
          Invite
        </DesignButton>
      ))}
    </div>
  );

  return (
    <DesignDialog
      open={open}
      onOpenChange={setOpen}
      size="lg"
      icon={UserPlusIcon}
      title={`Manage ${props.team.displayName}`}
      description="Manage dashboard members and pending invitations."
      trigger={(
        <DesignButton
          variant="ghost"
          size="icon"
          className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground"
          aria-label={`Manage members of ${props.team.displayName}`}
          title={`Manage members of ${props.team.displayName}`}
        >
          <GearIcon className="h-4 w-4" />
        </DesignButton>
      )}
      footer={footer}
    >
      <div className="space-y-4">
        {canManageBilling && <div className="rounded-2xl border border-foreground/[0.08] bg-foreground/[0.02] p-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Typography className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Dashboard admin seats
              </Typography>
              <Typography variant="secondary" className="text-xs">
                {dialogData == null || management == null
                  ? "Checking seats and pending invitations..."
                  : `${dialogData.users.length} active admin${dialogData.users.length === 1 ? "" : "s"} plus ${management.invitations.length} pending invitation${management.invitations.length === 1 ? "" : "s"}.`}
              </Typography>
            </div>
            {activeSeats == null || management == null ? (
              <Skeleton className="h-5 w-14 rounded-full" />
            ) : (
              <DesignBadge
                label={formatAdminSeatUsage({ activeSeats, seatLimit: management.seatLimit, arePlanLimitsEnforced: management.arePlanLimitsEnforced })}
                color={atCapacity ? "orange" : "green"}
                size="sm"
              />
            )}
          </div>
        </div>}

        {loadError != null && (
          <DesignAlert
            variant="error"
            title="Could not load team data"
            description={loadError}
            className="p-3"
          >
            <DesignButton
              variant="ghost"
              size="sm"
              className="mt-2 h-7 px-2"
              type="button"
              onClick={() => fetchDialogData()}
            >
              Retry
            </DesignButton>
          </DesignAlert>
        )}

        {atCapacity && (
          <DesignAlert
            variant="warning"
            title="No admin seats available"
            description={management.hasPaidPlan
              ? "Add an extra seat for $29/month to invite another dashboard admin."
              : "Upgrade your plan to invite more dashboard admins."}
            className="p-3"
          />
        )}

        {dialogData == null && loadingData && <Skeleton className="h-20 w-full rounded-xl" />}

        {dialogData != null && <TeamMemberManagement
          team={props.team}
          members={dialogData.users}
          currentUserId={user.id}
          canRemoveMembers={removeMembersPermission != null}
          onRemoved={refreshTeamData}
        />}

        {!canManageBilling && <DesignAlert
          variant="info"
          title="Team members"
          description="Your role can view team members. Invitation and billing controls require team admin access."
          className="p-3"
        />}

        {canManageBilling && <div className="space-y-2">
          <Typography className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            New admin
          </Typography>
          <DesignInput
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (formError != null) {
                setFormError(null);
              }
            }}
            placeholder="admin@example.com"
            type="email"
            disabled={dialogData == null || loadingData || atCapacity}
            autoFocus
          />
          {formError != null && (
            <Typography type="label" className="text-xs text-destructive">
              {formError}
            </Typography>
          )}
        </div>}

        {canManageBilling && <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Typography className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Pending invitations
            </Typography>
            {management != null && management.invitations.length > 0 && (
              <Typography variant="secondary" className="text-xs">
                {management.invitations.length} pending
              </Typography>
            )}
          </div>

          {management == null && loadingData ? (
            <Skeleton className="h-10 w-full rounded-xl" />
          ) : management == null ? (
            null
          ) : management.invitations.length === 0 ? (
            <div className="rounded-xl border border-dashed border-foreground/[0.12] bg-foreground/[0.02] px-3 py-3">
              <Typography variant="secondary" className="text-sm">
                No pending invitations
              </Typography>
            </div>
          ) : (
            <div className="max-h-44 space-y-2 overflow-y-auto pr-1">
              {management.invitations.map((invitation) => (
                <div
                  key={invitation.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-foreground/[0.08] bg-white/60 px-3 py-2 dark:bg-foreground/[0.03]"
                >
                  <Typography className="min-w-0 truncate text-sm">
                    {invitation.recipientEmail ?? "Pending invitation"}
                  </Typography>
                  <DesignButton
                    variant="ghost"
                    size="sm"
                    type="button"
                    className="h-7 px-2"
                    onClick={async () => {
                      await revokeInvitation(props.team.id, invitation.id);
                      await refreshTeamData();
                    }}
                  >
                    Revoke
                  </DesignButton>
                </div>
              ))}
            </div>
          )}
        </div>}
      </div>
    </DesignDialog>
  );
}
