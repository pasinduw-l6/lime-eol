import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { SessionStore } from '../../core/session';
import { ProjectCounts, SEVERITY_COLOUR } from './security.types';

/** Overview card: open Critical, High and exploited findings across every project. */
@Component({
  selector: 'lime-security-card',
  imports: [HlmCardImports, RouterLink],
  host: { class: 'block' },
  template: `
    @if (visible() && totals(); as t) {
      <section hlmCard class="mb-5 gap-0 py-0" aria-labelledby="security-card">
        <header class="flex items-center justify-between gap-3 border-b px-5 py-3">
          <h2 id="security-card" class="m-0 text-base font-semibold">Security</h2>
          <a routerLink="/security" class="text-[13px] text-primary hover:underline">Open Security →</a>
        </header>
        <dl class="m-0 grid grid-cols-2 gap-4 px-5 py-4 sm:grid-cols-4">
          <div>
            <dt class="text-xs text-muted-foreground">Critical</dt>
            <dd class="tabular m-0 mt-1 text-2xl font-semibold" [style.color]="t.critical ? colour.CRITICAL : null">{{ t.critical }}</dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">High</dt>
            <dd class="tabular m-0 mt-1 text-2xl font-semibold" [style.color]="t.high ? colour.HIGH : null">{{ t.high }}</dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">Actively exploited (KEV)</dt>
            <dd class="tabular m-0 mt-1 text-2xl font-semibold" [style.color]="t.kev ? colour.CRITICAL : null">{{ t.kev }}</dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">Services with an Exact SBOM</dt>
            <dd class="tabular m-0 mt-1 text-2xl font-semibold">{{ t.exact }} / {{ t.services }}</dd>
          </div>
        </dl>
        @if (t.worst.length) {
          <p class="m-0 border-t px-5 py-2.5 text-[12.5px] text-muted-foreground">
            Most urgent:
            @for (p of t.worst; track p.projectId; let last = $last) {
              <a [routerLink]="'/security'" [queryParams]="{ project: p.projectId }" class="text-primary hover:underline">{{ p.name }}</a>
              ({{ p.critical }} critical, {{ p.high }} high){{ last ? '' : ' · ' }}
            }
          </p>
        }
      </section>
    }
  `,
})
export class SecurityCard {
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionStore);

  protected readonly colour = SEVERITY_COLOUR;
  protected readonly visible = computed(() => this.session.canSee('security'));
  private readonly rows = signal<ProjectCounts[] | null>(null);

  protected readonly totals = computed(() => {
    const rows = this.rows();
    if (!rows || !rows.some((r) => r.services > 0)) return null;
    const sum = (k: 'critical' | 'high' | 'kev' | 'exact' | 'services') => rows.reduce((n, r) => n + r[k], 0);
    return {
      critical: sum('critical'),
      high: sum('high'),
      kev: sum('kev'),
      exact: sum('exact'),
      services: sum('services'),
      worst: [...rows]
        .filter((r) => r.critical || r.high)
        .sort((a, b) => b.kev - a.kev || b.critical - a.critical || b.high - a.high)
        .slice(0, 3),
    };
  });

  constructor() {
    if (this.visible()) {
      this.http.get<ProjectCounts[]>('/api/v1/security/overview').subscribe({ next: (r) => this.rows.set(r), error: () => this.rows.set([]) });
    }
  }
}
