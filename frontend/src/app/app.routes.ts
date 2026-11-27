import { Routes } from '@angular/router';
import { canOpenOps, canOpenSettings, canSeePage, signedIn, signedOut } from './core/auth.guard';
import { Shell } from './shell';

export const routes: Routes = [
  {
    path: 'login',
    title: 'Sign in · Lime Lifecycle',
    canActivate: [signedOut],
    loadComponent: () => import('./features/auth/login').then((m) => m.Login),
  },
  {
    path: 'report/:kind/:id',
    title: 'Report · Lime Lifecycle',
    loadComponent: () => import('./features/report/report').then((m) => m.Report),
  },
  {
    path: 'auth/callback',
    title: 'Signing in · Lime Lifecycle',
    loadComponent: () =>
      import('./features/auth/sso-callback').then((m) => m.SsoCallback),
  },

  {
    path: '',
    component: Shell,
    canActivate: [signedIn],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'overview' },
      {
        path: 'overview',
        title: 'Overview · Lime Lifecycle',
        loadComponent: () =>
          import('./features/overview/overview').then((m) => m.Overview),
      },
      {
        path: 'projects',
        canActivate: [canSeePage],
        data: { page: 'projects' },
        title: 'Projects · Lime Lifecycle',
        loadComponent: () =>
          import('./features/projects/projects').then((m) => m.Projects),
      },
      {
        path: 'lifecycle',
        canActivate: [canSeePage],
        data: { page: 'lifecycle' },
        title: 'Lifecycle · Lime Lifecycle',
        loadComponent: () =>
          import('./features/lifecycle/lifecycle-page').then((m) => m.LifecyclePage),
      },
      {
        path: 'plan',
        canActivate: [canSeePage],
        data: { page: 'plan' },
        title: 'Plan · Lime Lifecycle',
        loadComponent: () =>
          import('./features/actions/actions').then((m) => m.Actions),
      },
      {
        path: 'manager',
        canActivate: [canSeePage],
        data: { page: 'manager' },
        title: 'Manager view · Lime Lifecycle',
        loadComponent: () => import('./features/manager/manager').then((m) => m.Manager),
      },
      {
        path: 'calendar',
        canActivate: [canSeePage],
        data: { page: 'calendar' },
        title: 'Calendar · Lime Lifecycle',
        loadComponent: () =>
          import('./features/calendar/calendar').then((m) => m.Calendar),
      },

      {
        path: 'security',
        canActivate: [canSeePage],
        data: { page: 'security' },
        title: 'Security · Lime Lifecycle',
        loadComponent: () => import('./features/security/security').then((m) => m.Security),
      },

      {
        path: 'ops',
        title: 'Operations · Lime Lifecycle',
        canActivate: [canOpenOps],
        loadComponent: () => import('./features/ops/ops').then((m) => m.Ops),
      },

      {
        path: 'settings',
        title: 'Settings · Lime Lifecycle',
        canActivate: [canOpenSettings],
        loadComponent: () => import('./features/settings/settings').then((m) => m.Settings),
      },

      { path: 'environments', redirectTo: 'projects' },
      { path: 'schedule', redirectTo: 'lifecycle' },
      { path: 'registry', redirectTo: 'lifecycle' },
      { path: 'actions', redirectTo: 'plan' },

      { path: '**', redirectTo: 'overview' },
    ],
  },
];
