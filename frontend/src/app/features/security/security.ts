import { HttpClient } from '@angular/common/http';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { catchError, debounceTime, distinctUntilChanged, map, of, Subject, switchMap } from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmInput } from '@spartan-ng/helm/input';
import { Api } from '../../core/api';
import { Feedback } from '../../core/feedback';
import { RegistryStore } from '../../core/registry.store';
import { SessionStore } from '../../core/session';
import { SearchOption, SearchSelect } from '../../shared/search-select';
import { SecurityCatalog } from './security-catalog';
import { SecurityServices } from './security-services';
import {
  ago,
  CONFIDENCE,
  cronLabel,
  Finding,
  FindingStatus,
  ProjectCounts,
  RunSummary,
  SearchResult,
  SecurityStatus,
  SEVERITY_COLOUR,
  STATUS_LABEL,
} from './security.types';
import { VulnDetailDialog } from './vuln-detail';

type Tab = 'findings' | 'services' | 'catalog';

const TRIAGE: FindingStatus[] = ['OPEN', 'IN_PLAN', 'ACCEPTED_RISK', 'NOT_AFFECTED'];

/** SBOMs and vulnerabilities across projects: what is open, who owns it, and where a CVE is. */
@Component({
  selector: 'lime-security',
  imports: [HlmCardImports, HlmButton, HlmInput, SearchSelect, SecurityServices, SecurityCatalog, VulnDetailDialog],
  host: { class: 'block' },
  template: `
    <header class="mb-5 flex flex-wrap items-end justify-between gap-4">
      <div class="min-w-0">
        <h1 class="m-0 text-2xl font-semibold tracking-tight">
          Security{{ projectName() ? ' · ' + projectName() : '' }}
        </h1>
        <p class="m-0 mt-1 text-[13.5px] text-muted-foreground">
          Every npm package each PROD service runs (its SBOM), checked against OSV, NVD and CISA KEV.
        </p>
        @if (status(); as s) {
          <p class="m-0 mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
            <span [style.color]="s.github ? 'var(--color-good)' : 'var(--color-overdue)'">● GitHub App {{ s.github ? 'connected' : 'not set up' }}</span>
            <span [style.color]="s.nvdKey ? 'var(--color-good)' : 'var(--color-soon)'">● NVD key {{ s.nvdKey ? 'configured' : 'not set (slower)' }}</span>
            <span [style.color]="s.npmToken ? 'var(--color-good)' : 'var(--color-soon)'">● npm registry token {{ s.npmToken ? 'configured' : 'not set' }}</span>
            <span class="text-muted-foreground">Scan {{ cron(s.scanCron) }} · summary {{ cron(s.digestCron) }} · alerts from {{ s.alertMin.toLowerCase() }}</span>
            @if (s.lastRun; as r) {
              <span class="text-muted-foreground">Last run {{ ago(r.at) }}: {{ r.services }} services, {{ r.match.opened }} new, {{ r.match.closed }} fixed</span>
            }
          </p>
        }
      </div>
      <div class="flex flex-wrap items-center gap-2">
        @if (canAdmin()) {
          <button type="button" hlmBtn variant="outline" [disabled]="running()" (click)="scanAll()">
            {{ running() ? 'Scanning all…' : 'Scan all projects' }}
          </button>
        }
      </div>
    </header>

    <div class="mb-5 flex items-center gap-2">
      <input
        hlmInput
        type="search"
        class="max-w-[520px]"
        placeholder="Type to search every project: part of a CVE / GHSA id (e.g. 11023) or a package (e.g. lod)"
        [value]="query()"
        (input)="typed($any($event.target).value)"
        (keydown.escape)="typed('')"
        aria-label="Search by CVE or package"
      />
      @if (searching()) {
        <span class="text-[12.5px] text-muted-foreground">Searching…</span>
      } @else if (query()) {
        <button type="button" hlmBtn variant="ghost" size="sm" (click)="typed('')">Clear</button>
      }
    </div>

    @if (result(); as r) {
      <section hlmCard class="mb-5 gap-0 py-0">
        <header class="border-b px-5 py-3">
          <h2 class="m-0 text-base font-semibold">Results for "{{ r.query }}"</h2>
        </header>
        <div class="grid gap-4 px-5 py-3 text-[13px]">
          @if (!r.vulnerabilities.length && !r.packages.length) {
            <p class="m-0" style="color: var(--color-good)">No vulnerability or package in any scanned service matches.</p>
          }
          @if (r.vulnerabilities.length) {
            <div>
              <h3 class="m-0 mb-1 text-sm font-semibold">Vulnerabilities · {{ r.vulnerabilities.length }}</h3>
              <ul class="m-0 list-none p-0">
                @for (v of r.vulnerabilities; track v.id) {
                  <li class="border-t py-1.5 first:border-t-0">
                    <span class="flex flex-wrap items-center gap-1.5">
                      <span class="rounded px-1.5 py-0.5 text-[11.5px] font-semibold text-white" [style.background]="colour[v.severity]">
                        {{ v.severity }}{{ v.cvss != null ? ' ' + v.cvss : '' }}
                      </span>
                      @if (v.kev) {
                        <span class="rounded px-1.5 py-0.5 text-[11.5px] font-semibold text-white" style="background: var(--color-overdue)">KEV</span>
                      }
                      <button type="button" class="font-semibold text-primary hover:underline" (click)="openVuln(v.id)">{{ v.id }}</button>
                      @if (v.aliases.length) {
                        <span class="text-[12px] text-muted-foreground">{{ v.aliases.slice(0, 3).join(', ') }}</span>
                      }
                    </span>
                    @if (v.summary) {
                      <span class="block text-[12px] text-muted-foreground">{{ v.summary }}</span>
                    }
                    <span class="block text-[12.5px]">
                      @for (f of v.findings; track f.id; let last = $last) {
                        <button type="button" class="text-primary hover:underline" (click)="openProject(f.projectId)">{{ f.project }}</button>
                        · <b>{{ f.service }}</b> · {{ f.packageName }} {{ f.installedVersion }} · {{ statusLabel[f.status] }}{{ last ? '' : ' | ' }}
                      }
                    </span>
                  </li>
                }
              </ul>
            </div>
          }
          @if (r.packages.length) {
            <div>
              <h3 class="m-0 mb-1 text-sm font-semibold">Packages on PROD · {{ r.packages.length }}{{ r.packages.length === 300 ? '+' : '' }}</h3>
              <ul class="m-0 max-h-[320px] list-none overflow-y-auto p-0">
                @for (p of r.packages; track p.mappingId + p.name + p.version) {
                  <li class="py-0.5">
                    <button type="button" class="text-primary hover:underline" (click)="openProject(p.projectId, 'services')">{{ p.project }}</button>
                    · <b>{{ p.service }}</b> · {{ p.name }} <span class="tabular">{{ p.version }}</span>
                    <span class="text-muted-foreground">· {{ p.direct ? 'direct' : p.path }} · {{ confidence[p.confidence].label }}</span>
                  </li>
                }
              </ul>
            </div>
          }
        </div>
      </section>
    }

    <nav class="mb-4 flex gap-1 border-b" aria-label="Security sections">
      @for (t of tabs(); track t.key) {
        <button
          type="button"
          class="-mb-px border-b-2 px-3 py-2 text-[14px]"
          [class.border-primary]="tab() === t.key"
          [class.font-semibold]="tab() === t.key"
          [class.border-transparent]="tab() !== t.key"
          [class.text-muted-foreground]="tab() !== t.key"
          (click)="go({ tab: t.key })"
        >
          {{ t.label }}
        </button>
      }
    </nav>

    @switch (tab()) {
      @case ('services') {
        @if (projectId()) {
          <lime-security-services [projectId]="projectId()" [canEdit]="canAdmin()" [canScan]="canScan()" (vuln)="openVuln($event)" (changed)="reload()" />
        } @else {
          <p class="text-[13.5px] text-muted-foreground">Pick a project in the top bar to see and map its services.</p>
        }
      }
      @case ('catalog') {
        <lime-security-catalog />
      }
      @default {
        @if (!projectId()) {
          <section hlmCard class="mb-5 gap-0 py-0">
            <div class="overflow-x-auto">
              <table class="w-full border-collapse text-[13px]">
                <thead>
                  <tr class="text-left text-[12px] text-muted-foreground">
                    <th class="px-5 py-2 font-normal">Project</th>
                    <th class="px-3 py-2 font-normal">Critical</th>
                    <th class="px-3 py-2 font-normal">High</th>
                    <th class="px-3 py-2 font-normal">Medium / low</th>
                    <th class="px-3 py-2 font-normal">Exploited</th>
                    <th class="px-3 py-2 font-normal">Services (Exact)</th>
                    <th class="px-5 py-2 font-normal">Last scan</th>
                  </tr>
                </thead>
                <tbody>
                  @for (p of overview(); track p.projectId) {
                    <tr class="cursor-pointer border-t hover:bg-muted/40" (click)="openProject(p.projectId)">
                      <td class="px-5 py-2"><span class="font-medium">{{ p.name }}</span> <span class="text-[12px] text-muted-foreground">{{ p.code }}</span></td>
                      <td class="tabular px-3 py-2 font-semibold" [style.color]="p.critical ? colour.CRITICAL : null">{{ p.critical }}</td>
                      <td class="tabular px-3 py-2 font-semibold" [style.color]="p.high ? colour.HIGH : null">{{ p.high }}</td>
                      <td class="tabular px-3 py-2 text-muted-foreground">{{ p.medium + p.low }}</td>
                      <td class="tabular px-3 py-2 font-semibold" [style.color]="p.kev ? colour.CRITICAL : null">{{ p.kev }}</td>
                      <td class="tabular px-3 py-2">
                        {{ p.services ? p.services + ' (' + p.exact + ')' : 'not mapped' }}
                        @if (p.failing) {
                          <span class="text-[12px]" style="color: var(--color-overdue)"> · {{ p.failing }} failing</span>
                        }
                      </td>
                      <td class="px-5 py-2 text-muted-foreground">{{ ago(p.lastScanAt) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </section>
        }

        <section hlmCard class="gap-0 py-0">
          <header class="flex flex-wrap items-center gap-2 border-b px-5 py-3">
            <h2 class="m-0 mr-auto text-base font-semibold">Findings · {{ shown().length }}</h2>
            <select hlmInput class="h-8 w-auto py-0 text-[13px]" [value]="statusFilter()" (change)="statusFilter.set($any($event.target).value); loadFindings()" aria-label="Status">
              <option value="">Open and in plan</option>
              <option value="OPEN">Open</option>
              <option value="IN_PLAN">In plan</option>
              <option value="CLOSED">Closed</option>
              <option value="ALL">All</option>
            </select>
            <select hlmInput class="h-8 w-auto py-0 text-[13px]" [value]="severityFilter()" (change)="severityFilter.set($any($event.target).value)" aria-label="Severity">
              <option value="">Every severity</option>
              <option value="CRITICAL">Critical</option>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
            <input hlmInput class="h-8 w-[200px] text-[13px]" placeholder="Filter…" [value]="textFilter()" (input)="textFilter.set($any($event.target).value)" aria-label="Filter findings" />
          </header>
          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-[13px]">
              <thead>
                <tr class="text-left text-[12px] text-muted-foreground">
                  <th class="px-5 py-2 font-normal">Vulnerability</th>
                  <th class="px-3 py-2 font-normal">Package</th>
                  <th class="px-3 py-2 font-normal">Where</th>
                  <th class="px-3 py-2 font-normal">Status</th>
                  <th class="px-3 py-2 font-normal">Owner</th>
                  <th class="px-5 py-2 font-normal">Due</th>
                </tr>
              </thead>
              <tbody>
                @for (f of shown(); track f.id) {
                  <tr class="border-t align-top">
                    <td class="px-5 py-2">
                      <span class="flex flex-wrap items-center gap-1.5">
                        <span class="rounded px-1.5 py-0.5 text-[11.5px] font-semibold text-white" [style.background]="colour[f.severity]">
                          {{ f.severity }}{{ f.cvss != null ? ' ' + f.cvss : '' }}
                        </span>
                        @if (f.kev) {
                          <span class="rounded px-1.5 py-0.5 text-[11.5px] font-semibold text-white" style="background: var(--color-overdue)" title="In CISA's Known Exploited Vulnerabilities list">KEV</span>
                        }
                        <button type="button" class="font-medium text-primary hover:underline" (click)="openVuln(f.vulnerabilityId)">{{ f.vulnerabilityId }}</button>
                      </span>
                      @if (f.summary) {
                        <span class="mt-0.5 block max-w-[380px] text-[12px] text-muted-foreground">{{ f.summary }}</span>
                      }
                    </td>
                    <td class="px-3 py-2">
                      <span class="block">{{ f.packageName }} <span class="tabular">{{ f.installedVersion }}</span></span>
                      <span class="block text-[12px]" [style.color]="f.fixedVersion ? 'var(--color-good)' : 'var(--muted-foreground)'">
                        {{ f.fixedVersion ? 'fixed in ' + f.fixedVersion : 'no fix yet' }}
                      </span>
                    </td>
                    <td class="px-3 py-2">
                      <span class="block font-medium">{{ f.service }}</span>
                      <span class="block text-[12px] text-muted-foreground">{{ f.project }} · seen {{ ago(f.firstSeenAt) }}</span>
                    </td>
                    <td class="px-3 py-2">
                      @if (canTriage() && f.status !== 'FIXED') {
                        <select hlmInput class="h-8 w-auto py-0 text-[13px]" [value]="f.status" (change)="triage(f, { status: $any($event.target).value })" [attr.aria-label]="'Status of ' + f.vulnerabilityId">
                          @for (s of triageStatuses; track s) {
                            <option [value]="s">{{ statusLabel[s] }}</option>
                          }
                        </select>
                      } @else {
                        {{ statusLabel[f.status] }}
                      }
                      @if (canTriage() && f.status !== 'FIXED') {
                        <button type="button" class="mt-1 block text-[12px] text-primary hover:underline" (click)="editNote(f)">{{ f.note ? 'Note: ' + f.note.slice(0, 40) : 'Add note' }}</button>
                      } @else if (f.note) {
                        <span class="mt-1 block text-[12px] text-muted-foreground">{{ f.note }}</span>
                      }
                    </td>
                    <td class="px-3 py-2">
                      @if (canTriage() && f.status !== 'FIXED') {
                        <lime-search-select
                          class="min-w-[160px]"
                          [value]="f.ownerId ?? ''"
                          (valueChange)="triage(f, { ownerId: $event || null })"
                          [options]="people()"
                          emptyLabel="No owner"
                          [compact]="true"
                          [label]="'Owner of ' + f.vulnerabilityId"
                        />
                      } @else {
                        {{ f.owner ?? '—' }}
                      }
                    </td>
                    <td class="px-5 py-2">
                      @if (canTriage() && f.status !== 'FIXED') {
                        <input hlmInput type="date" class="h-8 w-[150px] text-[13px]" [value]="f.dueDate ?? ''" (change)="triage(f, { dueDate: $any($event.target).value || null })" [attr.aria-label]="'Due date of ' + f.vulnerabilityId" />
                      } @else {
                        {{ f.dueDate ?? '—' }}
                      }
                      @if (overdue(f)) {
                        <span class="block text-[12px]" style="color: var(--color-overdue)">overdue</span>
                      }
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td colspan="6" class="px-5 py-8 text-center text-muted-foreground">
                      {{ loading() ? 'Loading…' : 'No findings here.' }}
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      }
    }

    @if (vulnId(); as id) {
      <lime-vuln-detail [id]="id" (closed)="go({ vuln: null })" />
    }
  `,
})
export class Security {
  private readonly http = inject(HttpClient);
  private readonly api = inject(Api);
  private readonly feedback = inject(Feedback);
  private readonly session = inject(SessionStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  private readonly store = inject(RegistryStore);

  private readonly params = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  /** The project picked in the top bar. */
  protected readonly projectId = computed(() => {
    const scope = this.store.scope();
    return scope === 'all' ? '' : scope;
  });
  protected readonly projectName = computed(() => this.store.activeProject()?.name ?? '');
  protected readonly tab = computed<Tab>(() => {
    const t = this.params().get('tab');
    return t === 'services' || (t === 'catalog' && this.canAdmin()) ? t : 'findings';
  });
  protected readonly vulnId = computed(() => this.params().get('vuln'));

  protected readonly status = signal<SecurityStatus | null>(null);
  protected readonly overview = signal<ProjectCounts[]>([]);
  protected readonly findings = signal<Finding[]>([]);
  protected readonly loading = signal(false);
  protected readonly running = signal(false);
  protected readonly statusFilter = signal('');
  protected readonly severityFilter = signal('');
  protected readonly textFilter = signal('');
  protected readonly query = signal('');
  protected readonly searching = signal(false);
  protected readonly result = signal<SearchResult | null>(null);

  protected readonly colour = SEVERITY_COLOUR;
  protected readonly statusLabel = STATUS_LABEL;
  protected readonly confidence = CONFIDENCE;
  protected readonly triageStatuses = TRIAGE;
  protected readonly ago = ago;
  protected readonly cron = cronLabel;

  protected readonly canAdmin = computed(() => this.session.can('integration:write'));
  protected readonly canScan = computed(() => this.session.can('integration:write') || this.session.can('estate:write'));
  protected readonly canTriage = computed(
    () => this.session.can('estate:write') || this.session.can('plan:decision') || this.session.can('plan:assess'),
  );

  protected readonly tabs = computed(() => [
    { key: 'findings' as Tab, label: 'Findings' },
    { key: 'services' as Tab, label: 'Services' },
    ...(this.canAdmin() ? [{ key: 'catalog' as Tab, label: 'Catalog' }] : []),
  ]);

  protected readonly people = computed<SearchOption[]>(() =>
    this.api
      .users()
      .filter((u) => u.isActive)
      .map((u) => ({ value: u.id, label: u.name, hint: u.email })),
  );

  protected readonly shown = computed(() => {
    const sev = this.severityFilter();
    const q = this.textFilter().trim().toLowerCase();
    return this.findings().filter(
      (f) =>
        (!sev || f.severity === sev) &&
        (!q || [f.vulnerabilityId, f.packageName, f.service, f.project, f.summary ?? '', f.owner ?? ''].some((v) => v.toLowerCase().includes(q))),
    );
  });

  constructor() {
    this.loadStatus();
    // A link with ?project= (from an alert or the Overview card) switches the top-bar project.
    effect(() => {
      const linked = this.params().get('project');
      if (!linked) return;
      untracked(() => this.openProject(linked));
    });
    effect(() => {
      this.projectId();
      this.loadFindings();
    });
    this.loadOverview();
  }

  reload(): void {
    this.loadStatus();
    this.loadOverview();
    this.loadFindings();
  }

  private loadStatus(): void {
    this.http.get<SecurityStatus>('/api/v1/security/status').subscribe({ next: (s) => this.status.set(s) });
  }

  private loadOverview(): void {
    this.http.get<ProjectCounts[]>('/api/v1/security/overview').subscribe({
      next: (o) => this.overview.set(o),
      error: (err) => this.feedback.failed(err, 'Could not load the overview.'),
    });
  }

  protected loadFindings(): void {
    const params: Record<string, string> = {};
    if (this.projectId()) params['projectId'] = this.projectId();
    if (this.statusFilter()) params['status'] = this.statusFilter();
    this.loading.set(true);
    this.http.get<Finding[]>('/api/v1/security/findings', { params }).subscribe({
      next: (rows) => {
        this.loading.set(false);
        this.findings.set(rows);
      },
      error: (err) => {
        this.loading.set(false);
        this.feedback.failed(err, 'Could not load the findings.');
      },
    });
  }

  protected go(change: { project?: string | null; tab?: Tab; vuln?: string | null }): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: change, queryParamsHandling: 'merge' });
  }

  /** Switches the top-bar project, and drops ?project= from the address. */
  protected openProject(projectId: string, tab?: Tab): void {
    this.store.scope.set(projectId);
    this.go({ project: null, ...(tab ? { tab } : {}) });
  }

  protected openVuln(id: string): void {
    this.go({ vuln: id });
  }

  /** Search as you type: waits for a short pause, and only the latest text's answer is shown. */
  private readonly typing = new Subject<string>();
  private readonly searchStream = this.typing
    .pipe(
      map((q) => q.trim()),
      debounceTime(300),
      distinctUntilChanged(),
      switchMap((q) => {
        if (q.length < 2) {
          this.searching.set(false);
          return of(null);
        }
        this.searching.set(true);
        return this.http.get<SearchResult>('/api/v1/security/search', { params: { q } }).pipe(
          catchError((err) => {
            this.feedback.failed(err, 'The search did not work.');
            return of(null);
          }),
        );
      }),
      takeUntilDestroyed(),
    )
    .subscribe((r) => {
      this.searching.set(false);
      this.result.set(r);
    });

  protected typed(value: string): void {
    this.query.set(value);
    if (!value.trim()) this.result.set(null);
    this.typing.next(value);
  }

  protected triage(f: Finding, change: { status?: string; ownerId?: string | null; dueDate?: string | null; note?: string | null }): void {
    this.http.patch<Finding>(`/api/v1/security/findings/${f.id}`, change).subscribe({
      next: (row) => {
        this.findings.update((list) => list.map((x) => (x.id === f.id ? (row ?? x) : x)));
        this.feedback.success('Saved.');
      },
      error: (err) => this.feedback.failed(err, 'Could not save that.'),
    });
  }

  protected editNote(f: Finding): void {
    const note = window.prompt(`Note for ${f.vulnerabilityId} in ${f.service}`, f.note ?? '');
    if (note === null) return;
    this.triage(f, { note });
  }

  protected overdue(f: Finding): boolean {
    return !!f.dueDate && f.status !== 'FIXED' && f.dueDate < new Date().toISOString().slice(0, 10);
  }

  protected scanAll(): void {
    this.running.set(true);
    this.http.post<RunSummary>('/api/v1/security/scan', {}).subscribe({
      next: (r) => {
        this.running.set(false);
        this.reload();
        this.feedback.success(`Scanned ${r.services} services: ${r.match.opened} new findings, ${r.match.closed} fixed, ${r.alerts.sent} alerts.`);
        if (r.messages.length) this.feedback.error(r.messages[0]);
      },
      error: (err) => {
        this.running.set(false);
        this.feedback.failed(err, 'The scan could not run.');
      },
    });
  }
}
