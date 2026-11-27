import { HttpClient } from '@angular/common/http';
import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmInput } from '@spartan-ng/helm/input';
import { Feedback } from '../../core/feedback';
import { Modal } from '../../shared/modal';
import { SearchOption, SearchSelect } from '../../shared/search-select';
import {
  ago,
  CatalogService,
  CONFIDENCE,
  Discovery,
  Mapping,
  MappingList,
  PackageRow,
  RunSummary,
  SEVERITY_COLOUR,
} from './security.types';

interface Editor {
  id: string | null;
  serviceId: string;
  repo: string;
  branch: string;
  folder: string;
  imageTag: string;
  enabled: boolean;
}

/** A project's services: where each lives, how trustworthy its SBOM is, and what is in it. */
@Component({
  selector: 'lime-security-services',
  imports: [HlmCardImports, HlmButton, HlmInput, Modal, SearchSelect],
  host: { class: 'block' },
  template: `
    <section hlmCard class="gap-0 py-0">
      <header class="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
        <div class="min-w-0">
          <h2 class="m-0 text-base font-semibold">Services and SBOMs</h2>
          <p class="m-0 mt-0.5 text-[13px] text-muted-foreground">
            Each service is read from its PROD branch. Exact needs all 4 build rules to pass; anything else is reminded weekly.
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          @if (canEdit()) {
            <button type="button" hlmBtn size="sm" variant="outline" (click)="openDiscover()">Auto-discover</button>
            <button type="button" hlmBtn size="sm" variant="outline" (click)="openEditor(null)">Add service</button>
          }
          @if (canScan()) {
            <button type="button" hlmBtn size="sm" [disabled]="scanning() || !list()?.mappings?.length" (click)="scan()">
              {{ scanning() ? 'Scanning…' : 'Scan now' }}
            </button>
          }
          <button type="button" hlmBtn size="sm" variant="ghost" [disabled]="!scanned()" (click)="download('/api/v1/security/projects/' + projectId() + '/cyclonedx')">
            Download project SBOM
          </button>
        </div>
      </header>

      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-[13px]">
          <thead>
            <tr class="text-left text-[12px] text-muted-foreground">
              <th class="px-5 py-2 font-normal">Service</th>
              <th class="px-3 py-2 font-normal">Code</th>
              <th class="px-3 py-2 font-normal">SBOM</th>
              <th class="px-3 py-2 font-normal">Build rules</th>
              <th class="px-3 py-2 font-normal">Open findings</th>
              <th class="px-5 py-2"></th>
            </tr>
          </thead>
          <tbody>
            @for (m of list()?.mappings ?? []; track m.id) {
              <tr class="border-t align-top" [class.opacity-60]="!m.enabled">
                <td class="px-5 py-2.5">
                  <span class="block font-medium">{{ m.service }}</span>
                  <span class="block text-[12px] text-muted-foreground">{{ m.isCore ? 'Core' : 'Project' }}{{ m.enabled ? '' : ' · paused' }}</span>
                </td>
                <td class="px-3 py-2.5 text-[12.5px]">
                  <span class="block">{{ m.repo }}</span>
                  <span class="block text-muted-foreground">{{ m.branch }} · /{{ m.folder }}{{ m.imageTag ? ' · image ' + m.imageTag : '' }}</span>
                  @if (m.snapshot) {
                    <a [href]="m.snapshot.commitUrl" target="_blank" rel="noopener" class="tabular text-primary hover:underline">{{ m.snapshot.sha.slice(0, 7) }}</a>
                    <span class="text-muted-foreground"> · {{ ago(m.lastScanAt) }}</span>
                  }
                </td>
                <td class="px-3 py-2.5">
                  @if (m.snapshot; as s) {
                    <span class="inline-flex items-center gap-1.5 font-medium" [title]="confidence[s.confidence].help">
                      <span class="size-2 rounded-full" [style.background]="confidence[s.confidence].colour"></span>
                      {{ confidence[s.confidence].label }}
                    </span>
                    <button type="button" class="block text-[12.5px] text-primary hover:underline" (click)="openPackages(m)">{{ s.packageCount }} packages</button>
                  } @else {
                    <span class="text-muted-foreground">Not scanned</span>
                  }
                  @if (m.status === 'ERROR' || (m.message && !m.snapshot)) {
                    <span class="mt-0.5 block max-w-[260px] text-[12px]" style="color: var(--color-overdue)">{{ m.message }}</span>
                  }
                </td>
                <td class="px-3 py-2.5">
                  @for (c of m.snapshot?.checks ?? []; track c.key) {
                    <span class="flex max-w-[300px] items-start gap-1.5 text-[12.5px]" [title]="c.detail">
                      <span [style.color]="c.ok ? 'var(--color-good)' : 'var(--color-overdue)'" aria-hidden="true">{{ c.ok ? '✓' : '✗' }}</span>
                      <span [class.text-muted-foreground]="c.ok">{{ c.ok ? c.label : c.detail }}</span>
                    </span>
                  }
                </td>
                <td class="px-3 py-2.5 whitespace-nowrap">
                  @if (m.counts.critical) {
                    <span class="mr-1 rounded px-1.5 py-0.5 text-[12px] font-semibold text-white" [style.background]="colour.CRITICAL">{{ m.counts.critical }} critical</span>
                  }
                  @if (m.counts.high) {
                    <span class="mr-1 rounded px-1.5 py-0.5 text-[12px] font-semibold text-white" [style.background]="colour.HIGH">{{ m.counts.high }} high</span>
                  }
                  @if (m.counts.other) {
                    <span class="text-[12.5px] text-muted-foreground">{{ m.counts.other }} other</span>
                  }
                  @if (m.counts.kev) {
                    <span class="block text-[12px] font-semibold" style="color: var(--color-overdue)">{{ m.counts.kev }} actively exploited</span>
                  }
                  @if (!m.counts.critical && !m.counts.high && !m.counts.other && m.snapshot) {
                    <span class="text-[12.5px]" style="color: var(--color-good)">None</span>
                  }
                </td>
                <td class="px-5 py-2.5 text-right whitespace-nowrap">
                  @if (m.snapshot) {
                    <button type="button" hlmBtn size="sm" variant="ghost" (click)="download('/api/v1/security/mappings/' + m.id + '/cyclonedx')">CycloneDX</button>
                  }
                  @if (canEdit()) {
                    <button type="button" hlmBtn size="sm" variant="ghost" (click)="openEditor(m)">Edit</button>
                  }
                </td>
              </tr>
            } @empty {
              <tr>
                <td colspan="6" class="px-5 py-8 text-center text-muted-foreground">
                  No services mapped yet.{{ canEdit() ? ' Use Auto-discover to find them in the repository.' : '' }}
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </section>

    @if (editor(); as e) {
      <lime-modal [title]="e.id ? 'Edit service' : 'Add a service'" subtitle="Where its code lives on the PROD branch." (dismiss)="editor.set(null)">
        <div class="grid gap-3">
          <label class="grid gap-1 text-[13px]">
            Service
            <lime-search-select [value]="e.serviceId" (valueChange)="setEditor('serviceId', $event)" [options]="serviceOptions()" [disabled]="!!e.id" label="Service" />
          </label>
          <label class="grid gap-1 text-[13px]">
            Repository
            <lime-search-select [value]="e.repo" (valueChange)="pickRepo($event)" [options]="repoOptions()" label="Repository" />
          </label>
          <label class="grid gap-1 text-[13px]">
            PROD branch
            <lime-search-select [value]="e.branch" (valueChange)="setEditor('branch', $event)" [options]="branchOptions()" [disabled]="!e.repo" placeholder="e.g. project-dfcc/master" label="PROD branch" />
          </label>
          <label class="grid gap-1 text-[13px]">
            Folder (blank for the repository root)
            <input hlmInput [value]="e.folder" (input)="setEditor('folder', $any($event.target).value)" placeholder="e.g. citric or services/citric" />
          </label>
          <label class="grid gap-1 text-[13px]">
            Image tag on PROD (optional)
            <input hlmInput [value]="e.imageTag" (input)="setEditor('imageTag', $any($event.target).value)" placeholder="e.g. 2026.11.3" />
          </label>
          <label class="flex items-center gap-2 text-[13px]">
            <input type="checkbox" [checked]="e.enabled" (change)="setEditor('enabled', $any($event.target).checked)" /> Scan it daily
          </label>
          <div class="flex justify-between gap-2 pt-2">
            @if (e.id) {
              <button type="button" hlmBtn variant="ghost" class="text-destructive" (click)="removeMapping(e.id)">Remove</button>
            } @else {
              <span></span>
            }
            <button type="button" hlmBtn [disabled]="saving() || !e.serviceId || !e.repo || !e.branch" (click)="saveEditor()">
              {{ saving() ? 'Saving…' : 'Save' }}
            </button>
          </div>
        </div>
      </lime-modal>
    }

    @if (discoverOpen()) {
      <lime-modal title="Auto-discover services" subtitle="Folders with a package.json, matched to the service catalog by name or alias." [maxWidth]="720" (dismiss)="discoverOpen.set(false)">
        <div class="grid gap-3">
          <div class="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <label class="grid gap-1 text-[13px]">
              Repository
              <lime-search-select [value]="discoverRepo()" (valueChange)="discoverRepo.set($event); loadBranches($event)" [options]="repoOptions()" label="Repository" />
            </label>
            <label class="grid gap-1 text-[13px]">
              PROD branch
              <lime-search-select [value]="discoverBranch()" (valueChange)="discoverBranch.set($event)" [options]="branchesFor(discoverRepo())" [disabled]="!discoverRepo()" label="PROD branch" />
            </label>
            <button type="button" hlmBtn [disabled]="discovering() || !discoverRepo() || !discoverBranch()" (click)="discover()">
              {{ discovering() ? 'Looking…' : 'Look' }}
            </button>
          </div>

          @if (discovery(); as d) {
            <div>
              <h3 class="m-0 mb-1 text-sm font-semibold">Matched · {{ d.matched.length }}</h3>
              @for (m of d.matched; track m.folder) {
                <label class="flex items-center gap-2 py-1 text-[13px]">
                  <input type="checkbox" [checked]="picked().has(m.serviceId)" [disabled]="m.mapped" (change)="toggle(m.serviceId)" />
                  <b>{{ m.service }}</b> <span class="text-muted-foreground">/{{ m.folder }}</span>
                  @if (m.mapped) {
                    <span class="text-[12px] text-muted-foreground">already mapped</span>
                  }
                </label>
              } @empty {
                <p class="m-0 text-[13px] text-muted-foreground">No folder matches a catalog service.</p>
              }
            </div>
            @if (d.unknown.length) {
              <div>
                <h3 class="m-0 mb-1 text-sm font-semibold">Not in the catalog · {{ d.unknown.length }}</h3>
                <p class="m-0 text-[13px] text-muted-foreground">{{ d.unknown.join(' · ') }}</p>
                <p class="m-0 mt-1 text-[12px] text-muted-foreground">Add them to the catalog (or as an alias) on the Catalog tab to map them.</p>
              </div>
            }
            @if (d.skipped.length) {
              <div>
                <h3 class="m-0 mb-1 text-sm font-semibold">Skipped · {{ d.skipped.length }}</h3>
                <p class="m-0 text-[13px] text-muted-foreground">{{ d.skipped.join(' · ') }} (test, docs or example folders)</p>
              </div>
            }
            @if (d.truncated) {
              <p class="m-0 text-[12px]" style="color: var(--color-soon)">The repository is very large; GitHub returned only part of it.</p>
            }
            <div class="flex justify-end">
              <button type="button" hlmBtn [disabled]="saving() || !picked().size" (click)="addPicked()">
                Map {{ picked().size }} service{{ picked().size === 1 ? '' : 's' }}
              </button>
            </div>
          }
        </div>
      </lime-modal>
    }

    @if (packagesOf(); as m) {
      <lime-modal [title]="m.service + ' packages'" [subtitle]="(m.snapshot?.packageCount ?? 0) + ' in the latest SBOM · ' + confidence[m.snapshot?.confidence ?? 'ESTIMATE'].label" [maxWidth]="820" (dismiss)="packagesOf.set(null)">
        <div class="grid gap-3">
          <input hlmInput placeholder="Filter packages…" [value]="packageFilter()" (input)="packageFilter.set($any($event.target).value)" aria-label="Filter packages" />
          <div class="max-h-[55vh] overflow-y-auto">
            <table class="w-full border-collapse text-[13px]">
              <thead class="sticky top-0 bg-popover">
                <tr class="text-left text-[12px] text-muted-foreground">
                  <th class="py-1.5 pr-3 font-normal">Package</th>
                  <th class="py-1.5 pr-3 font-normal">Version</th>
                  <th class="py-1.5 pr-3 font-normal">Pulled in by</th>
                  <th class="py-1.5 font-normal">Vulnerabilities</th>
                </tr>
              </thead>
              <tbody>
                @for (p of shownPackages(); track p.name + p.version) {
                  <tr class="border-t">
                    <td class="py-1.5 pr-3">{{ p.name }}{{ p.ecosystem === 'platform' ? ' (platform)' : '' }}</td>
                    <td class="tabular py-1.5 pr-3">{{ p.version }}</td>
                    <td class="py-1.5 pr-3 text-[12px] text-muted-foreground">{{ p.direct ? 'direct' : p.path }}</td>
                    <td class="py-1.5">
                      @for (v of p.vulnerabilities; track v.id) {
                        <button type="button" class="mr-1 rounded px-1.5 text-[11.5px] font-semibold text-white" [style.background]="colour[v.severity]" (click)="vuln.emit(v.id)">{{ v.id }}</button>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </div>
      </lime-modal>
    }
  `,
})
export class SecurityServices {
  private readonly http = inject(HttpClient);
  private readonly feedback = inject(Feedback);

  readonly projectId = input.required<string>();
  readonly canEdit = input(false);
  readonly canScan = input(false);
  readonly vuln = output<string>();
  readonly changed = output<void>();

  protected readonly list = signal<MappingList | null>(null);
  protected readonly catalog = signal<CatalogService[]>([]);
  private readonly repos = signal<{ fullName: string; name: string; defaultBranch: string }[]>([]);
  private readonly branches = signal<Record<string, string[]>>({});
  protected readonly editor = signal<Editor | null>(null);
  protected readonly saving = signal(false);
  protected readonly scanning = signal(false);
  protected readonly discoverOpen = signal(false);
  protected readonly discoverRepo = signal('');
  protected readonly discoverBranch = signal('');
  protected readonly discovering = signal(false);
  protected readonly discovery = signal<Discovery | null>(null);
  protected readonly picked = signal<Set<string>>(new Set());
  protected readonly packagesOf = signal<Mapping | null>(null);
  protected readonly packages = signal<PackageRow[]>([]);
  protected readonly packageFilter = signal('');

  protected readonly confidence = CONFIDENCE;
  protected readonly colour = SEVERITY_COLOUR;
  protected readonly ago = ago;

  protected readonly scanned = computed(() => (this.list()?.mappings ?? []).some((m) => !!m.snapshot));
  protected readonly serviceOptions = computed<SearchOption[]>(() =>
    this.catalog().map((s) => ({ value: s.id, label: s.name, group: s.isCore ? 'Core' : 'Project-specific' })),
  );
  protected readonly repoOptions = computed<SearchOption[]>(() => this.repos().map((r) => ({ value: r.fullName, label: r.name })));
  protected readonly branchOptions = computed<SearchOption[]>(() => this.branchesFor(this.editor()?.repo ?? ''));
  protected readonly shownPackages = computed(() => {
    const q = this.packageFilter().trim().toLowerCase();
    return q ? this.packages().filter((p) => p.name.toLowerCase().includes(q)) : this.packages();
  });

  constructor() {
    effect(() => {
      this.projectId();
      this.load();
    });
    this.http.get<CatalogService[]>('/api/v1/security/services').subscribe({ next: (c) => this.catalog.set(c) });
  }

  load(): void {
    this.http.get<MappingList>(`/api/v1/security/projects/${this.projectId()}/mappings`).subscribe({
      next: (l) => this.list.set(l),
      error: (err) => this.feedback.failed(err, 'Could not load the services.'),
    });
  }

  private loadRepos(): void {
    if (this.repos().length) return;
    this.http.get<{ fullName: string; name: string; defaultBranch: string }[]>('/api/v1/source-code/repos').subscribe({
      next: (r) => this.repos.set(r),
      error: (err) => this.feedback.failed(err, 'Could not list the repositories the GitHub App can read.'),
    });
  }

  loadBranches(repo: string): void {
    if (!repo || this.branches()[repo]) return;
    this.http.get<string[]>('/api/v1/source-code/branches', { params: { repo } }).subscribe({
      next: (list) => this.branches.update((all) => ({ ...all, [repo]: list })),
      error: (err) => this.feedback.failed(err, `Could not read the branches of ${repo}.`),
    });
  }

  protected branchesFor(repo: string): SearchOption[] {
    return (this.branches()[repo] ?? []).map((b) => ({ value: b, label: b }));
  }

  protected openEditor(m: Mapping | null): void {
    this.loadRepos();
    const d = this.list()?.defaults;
    const e: Editor = m
      ? { id: m.id, serviceId: m.serviceId, repo: m.repo, branch: m.branch, folder: m.folder, imageTag: m.imageTag ?? '', enabled: m.enabled }
      : { id: null, serviceId: '', repo: d?.repo ?? '', branch: d?.branch ?? '', folder: '', imageTag: '', enabled: true };
    this.loadBranches(e.repo);
    this.editor.set(e);
  }

  protected setEditor<K extends keyof Editor>(key: K, value: Editor[K]): void {
    this.editor.update((e) => (e ? { ...e, [key]: value } : e));
  }

  protected pickRepo(repo: string): void {
    this.setEditor('repo', repo);
    this.setEditor('branch', this.repos().find((r) => r.fullName === repo)?.defaultBranch ?? '');
    this.loadBranches(repo);
  }

  protected saveEditor(): void {
    const e = this.editor();
    if (!e) return;
    this.saving.set(true);
    this.http
      .put(`/api/v1/security/projects/${this.projectId()}/mappings`, {
        serviceId: e.serviceId,
        repo: e.repo,
        branch: e.branch,
        folder: e.folder || null,
        imageTag: e.imageTag || null,
        enabled: e.enabled,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.editor.set(null);
          this.load();
          this.feedback.success('Saved. It is read at the next scan, or press Scan now.');
        },
        error: (err) => {
          this.saving.set(false);
          this.feedback.failed(err, 'Could not save that service.');
        },
      });
  }

  protected async removeMapping(id: string): Promise<void> {
    const ok = await this.feedback.confirm({
      title: 'Stop scanning this service?',
      message: 'Its SBOMs and findings for this project are removed too.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    this.http.delete(`/api/v1/security/mappings/${id}`).subscribe({
      next: () => {
        this.editor.set(null);
        this.load();
        this.changed.emit();
      },
      error: (err) => this.feedback.failed(err, 'Could not remove it.'),
    });
  }

  protected openDiscover(): void {
    this.loadRepos();
    const d = this.list()?.defaults;
    this.discoverRepo.set(d?.repo ?? '');
    this.discoverBranch.set(d?.branch ?? '');
    if (d?.repo) this.loadBranches(d.repo);
    this.discovery.set(null);
    this.picked.set(new Set());
    this.discoverOpen.set(true);
  }

  protected discover(): void {
    this.discovering.set(true);
    this.http
      .post<Discovery>(`/api/v1/security/projects/${this.projectId()}/discover`, { repo: this.discoverRepo(), branch: this.discoverBranch() })
      .subscribe({
        next: (d) => {
          this.discovering.set(false);
          this.discovery.set(d);
          this.picked.set(new Set(d.matched.filter((m) => !m.mapped).map((m) => m.serviceId)));
        },
        error: (err) => {
          this.discovering.set(false);
          this.feedback.failed(err, 'Could not read that repository.');
        },
      });
  }

  protected toggle(serviceId: string): void {
    this.picked.update((set) => {
      const next = new Set(set);
      if (next.has(serviceId)) next.delete(serviceId);
      else next.add(serviceId);
      return next;
    });
  }

  protected addPicked(): void {
    const d = this.discovery();
    if (!d) return;
    const chosen = d.matched.filter((m) => this.picked().has(m.serviceId));
    this.saving.set(true);
    let left = chosen.length;
    for (const m of chosen) {
      this.http
        .put(`/api/v1/security/projects/${this.projectId()}/mappings`, { serviceId: m.serviceId, repo: d.repo, branch: d.branch, folder: m.folder || null })
        .subscribe({
          next: () => done(),
          error: (err) => {
            this.feedback.failed(err, `Could not map ${m.service}.`);
            done();
          },
        });
    }
    const done = () => {
      if (--left > 0) return;
      this.saving.set(false);
      this.discoverOpen.set(false);
      this.load();
      this.feedback.success(`${chosen.length} service${chosen.length === 1 ? '' : 's'} mapped. Press Scan now to read them.`);
    };
  }

  protected scan(): void {
    this.scanning.set(true);
    this.http.post<RunSummary>(`/api/v1/security/projects/${this.projectId()}/scan`, {}).subscribe({
      next: (r) => {
        this.scanning.set(false);
        this.load();
        this.changed.emit();
        const problems = r.failed ? ` · ${r.failed} could not be read` : '';
        this.feedback.success(`Scanned ${r.services} services: ${r.match.opened} new findings, ${r.match.closed} fixed${problems}.`);
        if (r.match.errors.length) this.feedback.error(r.match.errors[0]);
      },
      error: (err) => {
        this.scanning.set(false);
        this.feedback.failed(err, 'The scan could not run.');
      },
    });
  }

  protected openPackages(m: Mapping): void {
    this.packages.set([]);
    this.packageFilter.set('');
    this.packagesOf.set(m);
    this.http.get<PackageRow[]>(`/api/v1/security/mappings/${m.id}/packages`).subscribe({
      next: (rows) => this.packages.set(rows),
      error: (err) => this.feedback.failed(err, 'Could not load the packages.'),
    });
  }

  /** Downloads through HttpClient so the sign-in header goes with it. */
  protected download(url: string): void {
    this.http.get(url, { responseType: 'blob', observe: 'response' }).subscribe({
      next: (res) => {
        const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'sbom.cdx.json';
        const href = URL.createObjectURL(res.body!);
        const a = document.createElement('a');
        a.href = href;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
      },
      error: (err) => this.feedback.failed(err, 'Could not download the SBOM.'),
    });
  }
}
