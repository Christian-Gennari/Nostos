import { Routes } from '@angular/router';

import { BrainListPage } from './brain-list.page';
import { BrainShellComponent } from './brain-shell.component';

/** The Brain's places, inside its shell (sidebar + page). See docs/brain.md. */
export const BRAIN_ROUTES: Routes = [
  {
    path: '',
    component: BrainShellComponent,
    children: [
      { path: '', component: BrainListPage, data: { place: 'all' } },
      { path: 'passages', component: BrainListPage, data: { place: 'passages' } },
      { path: 'unsorted', component: BrainListPage, data: { place: 'unsorted' } },
      { path: 'topics/:topicId', component: BrainListPage, data: { place: 'topic' } },
      // Lazy: a note's own page and Kinds pull note cards and settings popovers the list never needs.
      { path: 'notes/:noteId', loadComponent: () => import('./brain-note.page').then((m) => m.BrainNotePage) },
      { path: 'kinds', loadComponent: () => import('./kinds/brain-kinds.page').then((m) => m.BrainKindsPage) },
      // Lazy: the map pulls in Sigma and graphology (~570 kB), which the rest of the Brain never needs.
      { path: 'map', loadComponent: () => import('./brain-map.page').then((m) => m.BrainMapPage) },
    ],
  },
];
