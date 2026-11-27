import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmInput } from '@spartan-ng/helm/input';
import { Feedback } from '../../core/feedback';
import { CatalogService } from './security.types';

interface Draft {
  id: string | null;
  name: string;
  aliases: string;
  isCore: boolean;
}

/** The services the company builds. A folder whose name is a service or one of its aliases maps to it. */
@Component({
  selector: 'lime-security-catalog',
  imports: [HlmCardImports, HlmButton, HlmInput],
  host: { class: 'block' },
  template: `
    <section hlmCard class="gap-0 py-0">
      <header class="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
        <div>
          <h2 class="m-0 text-base font-semibold">Service catalog</h2>
          <p class="m-0 mt-0.5 text-[13px] text-muted-foreground">
            Auto-discover matches a repository folder to a service by its name or an alias, e.g. the folder <code>gui</code> to <b>web</b>.
          </p>
        </div>
        <button type="button" hlmBtn size="sm" (click)="draft.set({ id: null, name: '', aliases: '', isCore: false })">Add service</button>
      </header>

      <table class="w-full border-collapse text-[13px]">
        <thead>
          <tr class="text-left text-[12px] text-muted-foreground">
            <th class="px-5 py-2 font-normal">Service</th>
            <th class="px-3 py-2 font-normal">Folder aliases</th>
            <th class="px-3 py-2 font-normal">Kind</th>
            <th class="px-3 py-2 font-normal">Mapped in</th>
            <th class="px-5 py-2"></th>
          </tr>
        </thead>
        <tbody>
          @for (s of rows(); track s.id) {
            @if (draft()?.id === s.id) {
              <tr class="border-t bg-muted/30">
                <td class="px-5 py-2"><input hlmInput class="h-8" [value]="draft()!.name" (input)="set('name', $any($event.target).value)" aria-label="Service name" /></td>
                <td class="px-3 py-2"><input hlmInput class="h-8" [value]="draft()!.aliases" (input)="set('aliases', $any($event.target).value)" placeholder="comma separated" aria-label="Aliases" /></td>
                <td class="px-3 py-2">
                  <label class="flex items-center gap-1.5"><input type="checkbox" [checked]="draft()!.isCore" (change)="set('isCore', $any($event.target).checked)" /> Core</label>
                </td>
                <td class="px-3 py-2">{{ s.mappings }}</td>
                <td class="px-5 py-2 text-right whitespace-nowrap">
                  <button type="button" hlmBtn size="sm" [disabled]="saving()" (click)="save()">Save</button>
                  <button type="button" hlmBtn size="sm" variant="ghost" (click)="draft.set(null)">Cancel</button>
                </td>
              </tr>
            } @else {
              <tr class="border-t">
                <td class="px-5 py-2 font-medium">{{ s.name }}</td>
                <td class="px-3 py-2 text-muted-foreground">{{ s.aliases.join(', ') || '—' }}</td>
                <td class="px-3 py-2">{{ s.isCore ? 'Core (every project)' : 'Project-specific' }}</td>
                <td class="px-3 py-2">{{ s.mappings }} project{{ s.mappings === 1 ? '' : 's' }}</td>
                <td class="px-5 py-2 text-right whitespace-nowrap">
                  <button type="button" hlmBtn size="sm" variant="ghost" (click)="edit(s)">Edit</button>
                  <button type="button" hlmBtn size="sm" variant="ghost" class="text-destructive" [disabled]="s.mappings > 0" (click)="remove(s)">Remove</button>
                </td>
              </tr>
            }
          }
          @if (draft(); as d) {
            @if (!d.id) {
              <tr class="border-t bg-muted/30">
                <td class="px-5 py-2"><input hlmInput class="h-8" [value]="d.name" (input)="set('name', $any($event.target).value)" placeholder="e.g. payments" aria-label="Service name" /></td>
                <td class="px-3 py-2"><input hlmInput class="h-8" [value]="d.aliases" (input)="set('aliases', $any($event.target).value)" placeholder="comma separated" aria-label="Aliases" /></td>
                <td class="px-3 py-2">
                  <label class="flex items-center gap-1.5"><input type="checkbox" [checked]="d.isCore" (change)="set('isCore', $any($event.target).checked)" /> Core</label>
                </td>
                <td class="px-3 py-2">—</td>
                <td class="px-5 py-2 text-right whitespace-nowrap">
                  <button type="button" hlmBtn size="sm" [disabled]="saving() || !d.name.trim()" (click)="save()">Add</button>
                  <button type="button" hlmBtn size="sm" variant="ghost" (click)="draft.set(null)">Cancel</button>
                </td>
              </tr>
            }
          }
        </tbody>
      </table>
    </section>
  `,
})
export class SecurityCatalog {
  private readonly http = inject(HttpClient);
  private readonly feedback = inject(Feedback);

  protected readonly rows = signal<CatalogService[]>([]);
  protected readonly draft = signal<Draft | null>(null);
  protected readonly saving = signal(false);

  constructor() {
    this.load();
  }

  private load(): void {
    this.http.get<CatalogService[]>('/api/v1/security/services').subscribe({
      next: (list) => this.rows.set(list),
      error: (err) => this.feedback.failed(err, 'Could not load the service catalog.'),
    });
  }

  protected edit(s: CatalogService): void {
    this.draft.set({ id: s.id, name: s.name, aliases: s.aliases.join(', '), isCore: s.isCore });
  }

  protected set<K extends keyof Draft>(key: K, value: Draft[K]): void {
    this.draft.update((d) => (d ? { ...d, [key]: value } : d));
  }

  protected save(): void {
    const d = this.draft();
    if (!d) return;
    const body = { name: d.name, aliases: d.aliases.split(',').map((a) => a.trim()).filter(Boolean), isCore: d.isCore };
    this.saving.set(true);
    const request = d.id ? this.http.put(`/api/v1/security/services/${d.id}`, body) : this.http.post('/api/v1/security/services', body);
    request.subscribe({
      next: () => {
        this.saving.set(false);
        this.draft.set(null);
        this.load();
        this.feedback.success('Saved.');
      },
      error: (err) => {
        this.saving.set(false);
        this.feedback.failed(err, 'Could not save that service.');
      },
    });
  }

  protected async remove(s: CatalogService): Promise<void> {
    const ok = await this.feedback.confirm({ title: `Remove ${s.name} from the catalog?`, message: 'No project maps it, so nothing else changes.', confirmLabel: 'Remove', destructive: true });
    if (!ok) return;
    this.http.delete(`/api/v1/security/services/${s.id}`).subscribe({
      next: () => this.load(),
      error: (err) => this.feedback.failed(err, 'Could not remove that service.'),
    });
  }
}
