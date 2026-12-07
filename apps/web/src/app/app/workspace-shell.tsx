'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useClerk } from '@clerk/nextjs';
import {
  ClipboardCheck,
  CreditCard,
  Ellipsis,
  Flag,
  History,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Search,
  Sun,
  Users,
  Webhook,
} from 'lucide-react';
import {
  Badge,
  Button,
  buttonClass,
  CommandPalette,
  Dialog,
  Field,
  Input,
  Kbd,
  Select,
  Skeleton,
  useHotkeys,
  useTheme,
  useToast,
  type Command,
} from '@x1991/ui';
import { apiFetch, apiGet, clearApiCache, prefetchApi } from '@/lib/client-api';
import { prefetchPage, Q } from '@/lib/workspace-queries';
import { BrandMark } from '@/components/site-header';
import { identifyPostHogWorkspace, resetPostHogWorkspace } from '@/components/posthog-provider';

export interface WorkspaceAuth {
  authenticated: boolean;
  mode: 'clerk' | 'local';
  user: { id: string; email: string; name: string };
  org: {
    id: string;
    slug: string;
    name: string;
    plan: { id: 'free' | 'pro' | 'team'; name: string };
  } | null;
  role: 'admin' | 'member' | 'viewer' | null;
}

export interface ProjectItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  flag_count: number;
  env_count: number;
}

interface ArchivedProjectItem extends ProjectItem {
  archived_at: number;
}

/** The integrations list, shared by the Integrations page and the sidebar prefetch. */
export const integrationsUrl = (org: string) => `/api/orgs/${org}/integrations`;

/** The first page of Reviews; its `counts.waiting` drives the sidebar badge. */
export const reviewsWaitingUrl = (org: string) => `/api/orgs/${org}/change-requests?view=waiting&limit=30`;

interface WorkspaceContextValue {
  auth: WorkspaceAuth;
  projects: ProjectItem[];
  activeProject: ProjectItem | null;
  setActiveProjectSlug: (slug: string) => void;
  reloadProjects: () => Promise<void>;
  /** Change requests the signed-in person can approve or reject now. */
  reviewCount: number;
  refreshReviewCount: () => void;
}

const WorkspaceCtx = createContext<WorkspaceContextValue | null>(null);

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceCtx);
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceShell');
  return ctx;
}

export function WorkspaceShell({ children, clerkEnabled = false }: { children: ReactNode; clerkEnabled?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const { choice, cycle } = useTheme();

  const [auth, setAuth] = useState<WorkspaceAuth | null>(null);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [activeSlug, setActiveSlug] = useState<string>('default');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [projName, setProjName] = useState('');
  const [projDesc, setProjDesc] = useState('');
  const [creatingProj, setCreatingProj] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameName, setRenameName] = useState('');
  const [renameDesc, setRenameDesc] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archivedProjects, setArchivedProjects] = useState<ArchivedProjectItem[] | null>(null);
  const [projectBusy, setProjectBusy] = useState<string | null>(null);
  const [reviewCount, setReviewCount] = useState(0);

  // Loaded once per visit, not on every page change: the pages fetch their own data.
  const loadWorkspace = useCallback(async () => {
    try {
      const me = await apiGet<WorkspaceAuth>(Q.me, 0);
      if (!me.authenticated) {
        router.replace('/sign-in');
        return;
      }
      setAuth(me);
      identifyPostHogWorkspace(me);
      if (me.org) {
        const res = await apiGet<{ projects: ProjectItem[] }>(Q.projects(me.org.slug), 0);
        setProjects(res.projects);
        if (res.projects[0]) {
          setActiveSlug((prev) => (res.projects.some((p) => p.slug === prev) ? prev : res.projects[0]!.slug));
        }
      }
    } catch {
      router.replace('/sign-in');
    }
  }, [router]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // Follow the project in the URL when the user moves between projects.
  useEffect(() => {
    const fromUrl = pathname.match(/\/app\/projects\/([^/]+)/)?.[1];
    if (fromUrl && projects.some((p) => p.slug === fromUrl || p.id === fromUrl)) setActiveSlug(fromUrl);
  }, [pathname, projects]);

  // Keep the Reviews badge current as people move around; writes clear the API cache.
  const orgSlugForReviews = auth?.org?.slug;
  const refreshReviewCount = useCallback(() => {
    if (!orgSlugForReviews) return;
    apiGet<{ counts: { waiting: number } }>(reviewsWaitingUrl(orgSlugForReviews), 10_000)
      .then((res) => setReviewCount(res.counts.waiting))
      .catch(() => {});
  }, [orgSlugForReviews]);

  useEffect(() => {
    refreshReviewCount();
  }, [refreshReviewCount, pathname]);

  const activeProject = useMemo(
    () => projects.find((p) => p.slug === activeSlug || p.id === activeSlug) ?? projects[0] ?? null,
    [projects, activeSlug],
  );

  // Once the workspace is open, fetch every sidebar page's data in the background
  // so the first visit to each one is as quick as a revisit.
  const orgSlugForPrefetch = auth?.org?.slug;
  const projectSlugForPrefetch = activeProject?.slug;
  const isAdminForPrefetch = auth?.role === 'admin';
  useEffect(() => {
    if (!orgSlugForPrefetch || !projectSlugForPrefetch) return;
    const run = () => {
      for (const href of [
        '/app',
        `/app/projects/${projectSlugForPrefetch}/segments`,
        `/app/projects/${projectSlugForPrefetch}/environments`,
        '/app/reviews',
        '/app/audit',
        '/app/integrations',
        '/app/settings',
      ]) {
        prefetchPage(href, orgSlugForPrefetch, projectSlugForPrefetch);
        router.prefetch(href);
      }
      // Integrations are admin-only, so only admins warm that list.
      if (isAdminForPrefetch) prefetchApi([integrationsUrl(orgSlugForPrefetch)]);
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(run);
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(run, 300);
    return () => window.clearTimeout(t);
  }, [orgSlugForPrefetch, projectSlugForPrefetch, isAdminForPrefetch, router]);

  const commands: Command[] = useMemo(() => {
    const projectSlug = activeProject?.slug ?? 'default';
    return [
      { id: 'nav-flags', title: 'Flags', group: 'Navigate', shortcut: ['g', 'f'], run: () => router.push('/app') },
      {
        id: 'nav-segments',
        title: 'Segments',
        group: 'Navigate',
        shortcut: ['g', 's'],
        run: () => router.push(`/app/projects/${projectSlug}/segments`),
      },
      {
        id: 'nav-envs',
        title: 'Environments & keys',
        group: 'Navigate',
        shortcut: ['g', 'e'],
        run: () => router.push(`/app/projects/${projectSlug}/environments`),
      },
      { id: 'nav-reviews', title: 'Reviews: changes waiting for approval', group: 'Navigate', shortcut: ['g', 'r'], run: () => router.push('/app/reviews') },
      { id: 'nav-audit', title: 'Audit log', group: 'Navigate', shortcut: ['g', 'a'], run: () => router.push('/app/audit') },
      {
        id: 'nav-integrations',
        title: 'Integrations',
        group: 'Navigate',
        shortcut: ['g', 'i'],
        run: () => router.push('/app/integrations'),
      },
      { id: 'nav-settings', title: 'Settings: usage, billing, members, API tokens', group: 'Navigate', shortcut: ['g', 'b'], run: () => router.push('/app/settings') },
      { id: 'nav-cleanup', title: 'Flags ready to clean up', group: 'Navigate', run: () => router.push('/app?view=cleanup') },
      { id: 'act-new-project', title: 'Create project', group: 'Actions', run: () => setNewProjectOpen(true) },
      { id: 'act-archived-projects', title: 'Archived projects', group: 'Actions', run: () => setArchivedOpen(true) },
      { id: 'act-theme', title: `Cycle theme (${choice})`, group: 'Preferences', run: cycle },
    ];
  }, [activeProject, choice, cycle, router]);

  useHotkeys([
    { keys: 'mod+k', inInputs: true, handler: () => setPaletteOpen((o) => !o) },
    { keys: 'g f', handler: () => router.push('/app') },
    { keys: 'g s', handler: () => router.push(`/app/projects/${activeProject?.slug ?? 'default'}/segments`) },
    { keys: 'g e', handler: () => router.push(`/app/projects/${activeProject?.slug ?? 'default'}/environments`) },
    { keys: 'g r', handler: () => router.push('/app/reviews') },
    { keys: 'g a', handler: () => router.push('/app/audit') },
    { keys: 'g i', handler: () => router.push('/app/integrations') },
    { keys: 'g b', handler: () => router.push('/app/settings') },
  ]);

  const handleCreateProject = async () => {
    if (!auth?.org || !projName.trim()) return;
    setCreatingProj(true);
    try {
      const res = await apiFetch<{ project: ProjectItem }>(`/api/orgs/${auth.org.slug}/projects`, {
        method: 'POST',
        body: JSON.stringify({ name: projName.trim(), description: projDesc.trim() }),
      });
      await loadWorkspace();
      setActiveSlug(res.project.slug);
      setNewProjectOpen(false);
      setProjName('');
      setProjDesc('');
      toast(`Project "${res.project.name}" created`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create project', 'bad');
    } finally {
      setCreatingProj(false);
    }
  };

  const openRename = () => {
    if (!activeProject) return;
    setRenameName(activeProject.name);
    setRenameDesc(activeProject.description ?? '');
    setRenameOpen(true);
  };

  const handleRenameProject = async () => {
    if (!auth?.org || !activeProject || !renameName.trim()) return;
    setProjectBusy('rename');
    try {
      await apiFetch(`/api/orgs/${auth.org.slug}/projects/${activeProject.slug}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: renameName.trim(), description: renameDesc.trim() }),
      });
      await loadWorkspace();
      setRenameOpen(false);
      toast('Project updated');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not update the project', 'bad');
    } finally {
      setProjectBusy(null);
    }
  };

  const handleArchiveProject = async () => {
    if (!auth?.org || !activeProject) return;
    setProjectBusy('archive');
    try {
      await apiFetch(`/api/orgs/${auth.org.slug}/projects/${activeProject.slug}`, { method: 'DELETE' });
      const next = projects.find((p) => p.id !== activeProject.id);
      if (next) setActiveSlug(next.slug);
      setArchivedProjects(null);
      await loadWorkspace();
      setArchiveOpen(false);
      toast(`Archived "${activeProject.name}". Restore it from Archived projects.`);
      router.push('/app');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not archive the project', 'bad');
    } finally {
      setProjectBusy(null);
    }
  };

  const orgSlugForArchive = auth?.org?.slug;
  const loadArchivedProjects = useCallback(async () => {
    if (!orgSlugForArchive) return;
    try {
      const res = await apiGet<{ projects: ArchivedProjectItem[] }>(`${Q.projects(orgSlugForArchive)}?archived=true`, 0);
      setArchivedProjects(res.projects);
    } catch (err) {
      setArchivedProjects([]);
      toast(err instanceof Error ? err.message : 'Could not load archived projects', 'bad');
    }
  }, [orgSlugForArchive, toast]);

  useEffect(() => {
    if (archivedOpen) void loadArchivedProjects();
  }, [archivedOpen, loadArchivedProjects]);

  const handleRestoreProject = async (project: ArchivedProjectItem) => {
    if (!auth?.org) return;
    setProjectBusy(project.id);
    try {
      await apiFetch(`/api/orgs/${auth.org.slug}/projects/${project.id}/restore`, { method: 'POST' });
      await loadWorkspace();
      setActiveSlug(project.slug);
      setArchivedProjects((list) => list?.filter((p) => p.id !== project.id) ?? null);
      toast(`Restored "${project.name}"`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not restore the project', 'bad');
    } finally {
      setProjectBusy(null);
    }
  };

  const handleSignOut = async () => {
    resetPostHogWorkspace();
    clearApiCache();
    if (auth?.mode === 'local') {
      await apiFetch('/api/dev/session', { method: 'DELETE' }).catch(() => {});
    }
    router.push('/sign-in');
  };

  if (!auth) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg text-sm font-medium text-fg-3">
        Loading workspace…
      </div>
    );
  }

  if (!auth.org) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 px-6">
        <h1 className="text-lg font-semibold">Workspace required</h1>
        <p className="text-sm text-fg-2">Select or create an organisation to continue.</p>
        {clerkEnabled && auth.mode === 'clerk' ? (
          <ClerkExitButton label="Switch account" variant="primary" />
        ) : (
          <Button onClick={handleSignOut}>Switch account</Button>
        )}
      </div>
    );
  }

  const projectSlug = activeProject?.slug ?? 'default';
  const navItems = [
    { href: '/app', label: 'Flags', Icon: Flag, exact: true },
    { href: `/app/projects/${projectSlug}/segments`, label: 'Segments', Icon: Users },
    { href: `/app/projects/${projectSlug}/environments`, label: 'Environments & keys', Icon: KeyRound },
    { href: '/app/reviews', label: 'Reviews', Icon: ClipboardCheck, count: reviewCount },
    { href: '/app/audit', label: 'Audit log', Icon: History },
    { href: '/app/integrations', label: 'Integrations', Icon: Webhook },
    { href: '/app/settings', label: 'Settings', Icon: CreditCard },
  ];
  const isAdmin = auth.role === 'admin';
  const projectMenu: MenuItem[] = [
    { label: 'New project', onSelect: () => setNewProjectOpen(true), hidden: auth.role === 'viewer' },
    { label: 'Rename project…', onSelect: openRename, hidden: !isAdmin || !activeProject },
    {
      label: 'Archive project…',
      onSelect: () => setArchiveOpen(true),
      hidden: !isAdmin || !activeProject,
      disabled: projects.length <= 1,
      hint: projects.length <= 1 ? 'Your only project' : undefined,
    },
    { label: 'Archived projects…', onSelect: () => setArchivedOpen(true) },
  ];

  const ThemeIcon = choice === 'light' ? Sun : choice === 'dark' ? Moon : Monitor;

  return (
    <WorkspaceCtx.Provider
      value={{
        auth,
        projects,
        activeProject,
        setActiveProjectSlug: (slug) => {
          setActiveSlug(slug);
          if (pathname.includes('/app/projects/')) {
            router.push('/app');
          }
        },
        reloadProjects: loadWorkspace,
        reviewCount,
        refreshReviewCount,
      }}
    >
      <div className="flex min-h-dvh flex-col bg-bg md:flex-row">
        <aside className="flex w-full shrink-0 flex-col justify-between border-b border-line bg-surface md:w-60 md:border-r md:border-b-0">
          <div className="p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Link href="/app" className="text-md">
                  <BrandMark />
                </Link>
                <Badge outline>
                  {auth.org.plan.name}
                </Badge>
              </div>
              <div className="flex items-center gap-1 md:hidden">
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  aria-label="Quick jump"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--x-radius)] text-fg-2 hover:bg-hover hover:text-fg"
                >
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={cycle}
                  aria-label={`Switch theme (${choice})`}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--x-radius)] text-fg-2 hover:bg-hover hover:text-fg"
                >
                  <ThemeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {clerkEnabled && auth.mode === 'clerk' ? (
                  <ClerkExitButton label="" iconOnly variant="ghost" />
                ) : (
                  <Button size="sm" variant="ghost" aria-label="Sign out" onClick={handleSignOut} className="h-8 w-8 px-0">
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>

            <div className="mt-4">
              {projects.length === 0 ? (
                <Skeleton className="h-8 w-full" />
              ) : (
                <div className="flex gap-1.5">
                  <Select
                    id="ws-project"
                    aria-label="Active project"
                    value={activeProject?.slug ?? ''}
                    onChange={(e) => {
                      setActiveSlug(e.target.value);
                      router.push('/app');
                    }}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.slug}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                  <MenuButton label="Project options" items={projectMenu} />
                </div>
              )}
            </div>

            <nav className="mt-4 flex flex-row flex-wrap gap-1 md:mt-5 md:flex-col md:flex-nowrap" aria-label="Workspace">
              {navItems.map(({ href, label, Icon, exact, count }) => {
                const active = exact ? pathname === href || pathname.includes('/flags/') : pathname.startsWith(href);
                return (
                  <Link
                    key={href}
                    href={href}
                    prefetch
                    onMouseEnter={() => prefetchPage(href, auth.org?.slug, activeProject?.slug)}
                    onFocus={() => prefetchPage(href, auth.org?.slug, activeProject?.slug)}
                    onTouchStart={() => prefetchPage(href, auth.org?.slug, activeProject?.slug)}
                    aria-current={active ? 'page' : undefined}
                    className={`flex items-center gap-2 rounded-[var(--x-radius)] px-2.5 py-1.5 text-sm whitespace-nowrap transition-colors ${
                      active ? 'bg-selected font-medium text-fg' : 'text-fg-2 hover:bg-hover hover:text-fg'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                    <span>{label}</span>
                    {count ? (
                      <span
                        className="ml-auto min-w-[18px] rounded-full bg-fg px-1.5 text-center font-mono text-2xs leading-[18px] text-bg"
                        aria-label={`${count} waiting for you`}
                      >
                        {count > 99 ? '99+' : count}
                      </span>
                    ) : null}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="hidden border-t border-line p-4 md:block">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="mb-3 flex w-full items-center justify-between rounded-[var(--x-radius)] border border-line bg-raised px-2.5 py-1.5 text-xs text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
            >
              <span className="flex items-center gap-1.5">
                <Search className="h-3.5 w-3.5 text-fg-3" aria-hidden="true" />
                <span>Quick jump</span>
              </span>
              <span className="flex gap-0.5">
                <Kbd>⌘</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>
            <div className="flex items-center justify-between gap-1.5">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-fg">{auth.user.name || auth.user.email}</p>
                <p className="truncate text-2xs text-fg-3">
                  {auth.org.name} · {auth.role}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={cycle}
                  title={`Theme: ${choice}`}
                  aria-label={`Switch theme (${choice})`}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--x-radius)] text-fg-2 hover:bg-hover hover:text-fg"
                >
                  <ThemeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {clerkEnabled && auth.mode === 'clerk' ? (
                  <ClerkExitButton label="" iconOnly variant="ghost" />
                ) : (
                  <Button size="sm" variant="ghost" title="Sign out" aria-label="Sign out" onClick={handleSignOut} className="px-2">
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </div>
          </div>
        </aside>

        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 md:px-8 md:py-8">{children}</main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />

      <Dialog
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        title="Create project"
        description="Each project owns its flags, environments, and SDK keys."
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewProjectOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!projName.trim() || creatingProj} onClick={handleCreateProject}>
              {creatingProj ? 'Creating…' : 'Create project'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Project name" htmlFor="new-proj-name">
            <Input
              id="new-proj-name"
              placeholder="Storefront web"
              value={projName}
              onChange={(e) => setProjName(e.target.value)}
            />
          </Field>
          <Field label="Description" htmlFor="new-proj-desc">
            <Input
              id="new-proj-desc"
              placeholder="Optional summary"
              value={projDesc}
              onChange={(e) => setProjDesc(e.target.value)}
            />
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="Rename project"
        description={activeProject ? <>The slug stays <code className="font-mono text-fg">{activeProject.slug}</code>, so SDK setups and links keep working.</> : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!renameName.trim() || projectBusy === 'rename'}
              onClick={handleRenameProject}
            >
              {projectBusy === 'rename' ? 'Saving…' : 'Save'}
            </Button>
          </>
        }
      >
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleRenameProject();
          }}
        >
          <Field label="Project name" htmlFor="rename-proj-name">
            <Input id="rename-proj-name" value={renameName} maxLength={80} onChange={(e) => setRenameName(e.target.value)} />
          </Field>
          <Field label="Description" htmlFor="rename-proj-desc">
            <Input
              id="rename-proj-desc"
              placeholder="Optional summary"
              value={renameDesc}
              maxLength={400}
              onChange={(e) => setRenameDesc(e.target.value)}
            />
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        title={activeProject ? `Archive ${activeProject.name}?` : 'Archive project?'}
        description="It leaves the project switcher. Nothing is deleted: you can restore it with its flags, environments and keys from Archived projects."
        footer={
          <>
            <Button variant="ghost" onClick={() => setArchiveOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={projectBusy === 'archive'} onClick={handleArchiveProject}>
              {projectBusy === 'archive' ? 'Archiving…' : 'Archive project'}
            </Button>
          </>
        }
      />

      <Dialog
        open={archivedOpen}
        onClose={() => setArchivedOpen(false)}
        title="Archived projects"
        description={isAdmin ? 'Restoring a project counts towards your plan’s project limit.' : 'Only workspace admins can restore projects.'}
        footer={
          <Button variant="ghost" onClick={() => setArchivedOpen(false)}>
            Close
          </Button>
        }
      >
        {archivedProjects === null ? (
          <div className="space-y-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : archivedProjects.length === 0 ? (
          <p className="text-sm text-fg-2">Nothing archived. Projects you archive show up here and can be restored.</p>
        ) : (
          <ul className="-mx-1 divide-y divide-line">
            {archivedProjects.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-1 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-fg">{p.name}</p>
                  <p className="truncate text-xs text-fg-3">
                    <span className="font-mono">{p.slug}</span> · {p.flag_count} flag{p.flag_count === 1 ? '' : 's'} · archived{' '}
                    {new Date(p.archived_at).toLocaleDateString()}
                  </p>
                </div>
                {isAdmin ? (
                  <Button size="sm" variant="secondary" disabled={projectBusy === p.id} onClick={() => handleRestoreProject(p)}>
                    {projectBusy === p.id ? 'Restoring…' : 'Restore'}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Dialog>
    </WorkspaceCtx.Provider>
  );
}

function ClerkExitButton({
  label,
  iconOnly = false,
  variant,
}: {
  label: string;
  iconOnly?: boolean;
  variant: 'primary' | 'ghost';
}) {
  const { signOut } = useClerk();
  const [busy, setBusy] = useState(false);

  return (
    <Button
      size="sm"
      variant={variant}
      disabled={busy}
      title="Sign out"
      aria-label="Sign out"
      className={iconOnly ? 'px-2' : undefined}
      onClick={() => {
        setBusy(true);
        resetPostHogWorkspace();
        void signOut({ redirectUrl: '/sign-in' }).finally(() => setBusy(false));
      }}
    >
      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
      {iconOnly ? null : <span>{busy ? 'Signing out…' : label}</span>}
    </Button>
  );
}

interface MenuItem {
  label: string;
  onSelect: () => void;
  hidden?: boolean;
  disabled?: boolean;
  hint?: string;
}

/** A small menu under an icon button; closes on Escape, outside clicks and selection. */
function MenuButton({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const visible = items.filter((i) => !i.hidden);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    // Focus the first item so the menu works from the keyboard.
    wrapRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus();
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      setOpen(false);
      buttonRef.current?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const nodes = [...(wrapRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])];
    const at = nodes.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % nodes.length : (at - 1 + nodes.length) % nodes.length;
    nodes[next]?.focus();
  };

  return (
    <div ref={wrapRef} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={buttonClass('secondary', 'sm', 'h-8 px-2')}
      >
        <Ellipsis className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={label}
          className="absolute right-0 z-30 mt-1 w-52 overflow-hidden rounded-[var(--x-radius)] border border-line bg-raised p-1 shadow-[var(--x-shadow-pop)]"
        >
          {visible.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className="flex w-full flex-col items-start rounded-[var(--x-radius-sm)] px-2 py-1.5 text-left text-sm text-fg hover:bg-hover focus:bg-hover focus:outline-none disabled:text-fg-3 disabled:hover:bg-transparent"
            >
              <span>{item.label}</span>
              {item.hint ? <span className="text-2xs whitespace-nowrap text-fg-3">{item.hint}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
