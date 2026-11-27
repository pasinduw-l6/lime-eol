import { HttpClient } from '@angular/common/http';
import { Component, effect, inject, input, output, signal } from '@angular/core';
import { Feedback } from '../../core/feedback';
import { Modal } from '../../shared/modal';
import { SEVERITY_COLOUR, STATUS_LABEL, VulnDetail } from './security.types';

/** One CVE: what it is, how bad, and every project and service that has it. */
@Component({
  selector: 'lime-vuln-detail',
  imports: [Modal],
  template: `
    <lime-modal [title]="id()" [subtitle]="detail()?.summary ?? 'Loading…'" [maxWidth]="760" (dismiss)="closed.emit()">
      @if (detail(); as v) {
        <div class="grid gap-4">
          <div class="flex flex-wrap items-center gap-2 text-[13px]">
            <span class="rounded px-2 py-0.5 text-[12px] font-semibold text-white" [style.background]="colour[v.severity]">
              {{ v.severity }}{{ v.cvss != null ? ' · CVSS ' + v.cvss : '' }}
            </span>
            @if (v.kev) {
              <span class="rounded px-2 py-0.5 text-[12px] font-semibold text-white" style="background: var(--color-overdue)">
                Actively exploited (CISA KEV{{ v.kevAddedAt ? ', added ' + v.kevAddedAt : '' }})
              </span>
            }
            @for (a of v.aliases; track a) {
              <span class="rounded border px-2 py-0.5 text-[12px] text-muted-foreground">{{ a }}</span>
            }
          </div>

          @if (v.details) {
            <p class="m-0 max-h-48 overflow-y-auto text-[13px] whitespace-pre-line text-muted-foreground">{{ v.details }}</p>
          }

          <p class="m-0 flex flex-wrap gap-3 text-[13px]">
            <a [href]="v.links.osv" target="_blank" rel="noopener" class="text-primary hover:underline">OSV</a>
            @if (v.links.nvd) {
              <a [href]="v.links.nvd" target="_blank" rel="noopener" class="text-primary hover:underline">NVD</a>
            }
            @for (r of v.references.slice(0, 5); track r.url) {
              <a [href]="r.url" target="_blank" rel="noopener" class="max-w-[260px] truncate text-primary hover:underline">{{ host(r.url) }}</a>
            }
            @if (v.cvssVector) {
              <span class="tabular text-[12px] text-muted-foreground">{{ v.cvssVector }}</span>
            }
          </p>

          <div>
            <h3 class="m-0 mb-2 text-sm font-semibold">Where it is · {{ projects(v) }}</h3>
            <table class="w-full border-collapse text-[13px]">
              <thead>
                <tr class="text-left text-[12px] text-muted-foreground">
                  <th class="py-1.5 pr-3 font-normal">Project</th>
                  <th class="py-1.5 pr-3 font-normal">Service</th>
                  <th class="py-1.5 pr-3 font-normal">Package</th>
                  <th class="py-1.5 pr-3 font-normal">Fixed in</th>
                  <th class="py-1.5 font-normal">Status</th>
                </tr>
              </thead>
              <tbody>
                @for (f of v.findings; track f.id) {
                  <tr class="border-t">
                    <td class="py-1.5 pr-3">{{ f.project }}</td>
                    <td class="py-1.5 pr-3">{{ f.service }}</td>
                    <td class="tabular py-1.5 pr-3">{{ f.packageName }} {{ f.installedVersion }}</td>
                    <td class="tabular py-1.5 pr-3">{{ f.fixedVersion ?? '—' }}</td>
                    <td class="py-1.5">{{ status[f.status] }}{{ f.owner ? ' · ' + f.owner : '' }}</td>
                  </tr>
                } @empty {
                  <tr><td colspan="5" class="py-3 text-muted-foreground">Not in any project you can see.</td></tr>
                }
              </tbody>
            </table>
          </div>
        </div>
      }
    </lime-modal>
  `,
})
export class VulnDetailDialog {
  private readonly http = inject(HttpClient);
  private readonly feedback = inject(Feedback);

  readonly id = input.required<string>();
  readonly closed = output<void>();

  protected readonly detail = signal<VulnDetail | null>(null);
  protected readonly colour = SEVERITY_COLOUR;
  protected readonly status = STATUS_LABEL;

  constructor() {
    effect(() => {
      const id = this.id();
      this.detail.set(null);
      this.http.get<VulnDetail>(`/api/v1/security/vulnerabilities/${encodeURIComponent(id)}`).subscribe({
        next: (v) => this.detail.set(v),
        error: (err) => {
          this.feedback.failed(err, `Could not load ${id}.`);
          this.closed.emit();
        },
      });
    });
  }

  protected projects(v: VulnDetail): string {
    const n = new Set(v.findings.map((f) => f.projectId)).size;
    return `${n} project${n === 1 ? '' : 's'}, ${v.findings.length} service${v.findings.length === 1 ? '' : 's'}`;
  }

  protected host(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  }
}
