import { Routes } from '@angular/router';
import { secondBrainRedirect } from './brain/brain-redirect';

export const routes: Routes = [
  {
    path: 'start',
    loadComponent: () =>
      import('./cloud-entry/cloud-start.component').then((m) => m.CloudStartComponent),
  },
  {
    path: '',
    pathMatch: 'full',
    redirectTo: 'home',
  },

  // Lightweight in-app reference fixture for Nostos UI v1. Intentionally not
  // linked from product navigation; it exists for implementation and visual QA.
  {
    path: 'ui-catalogue',
    loadComponent: () =>
      import('./ui/ui-catalogue/ui-catalogue.component').then((m) => m.UiCatalogueComponent),
  },

  // Sort one by one: a whole screen for one unsorted note, outside the dock.
  {
    path: 'brain/unsorted/sort',
    loadComponent: () => import('./brain/brain-sort.page').then((m) => m.BrainSortPage),
  },

  // Dedicated Reader Route (full-screen immersive mode)
  {
    path: 'read/:id',
    loadComponent: () => import('./reader/reader-shell.component').then((m) => m.ReaderShell),
  },

  // Pairing a writing device (WP8). Outside the workspace shell: the QR link
  // opens it, and it works before the person has looked at anything else.
  {
    path: 'pair',
    loadComponent: () => import('./pair/pair.page').then((m) => m.PairPage),
  },
  // The address a Carrel device puts in its QR.
  {
    path: 'approve',
    loadComponent: () =>
      import('./pair/pair-approve-redirect.page').then((m) => m.PairApproveRedirectPage),
  },

  // Wrap ONLY library + brain inside workspace layout. Lazy so the dock, menu
  // and popover (they are ~26 kB brotli of main.js) do not load on routes
  // outside the workspace (reader, pair, start).
  {
    path: '',
    loadComponent: () =>
      import('./layout/workspace-layout/workspace-layout.component').then(
        (m) => m.WorkspaceLayout,
      ),
    children: [
      {
        path: '',
        loadComponent: () =>
          import('./layout/books-shell/books-shell.component').then((m) => m.BooksShell),
        children: [
          {
            path: 'home',
            pathMatch: 'full',
            loadComponent: () => import('./home/home.component').then((m) => m.Home),
          },
          {
            path: 'library',
            pathMatch: 'full',
            loadComponent: () => import('./library/library.component').then((m) => m.Library),
          },
        ],
      },
      // The Brain (docs/brain.md): places, topics and the map.
      {
        path: 'brain',
        loadChildren: () => import('./brain/brain.routes').then((m) => m.BRAIN_ROUTES),
      },
      // The old Brain's address: saved links and history land in the new one.
      { path: 'second-brain', pathMatch: 'full', redirectTo: secondBrainRedirect },
      {
        path: 'studio',
        loadComponent: () =>
          import('./writing-studio/writing-studio.component').then((m) => m.WritingStudio),
      },
      // Books the user wants to read, owned or not yet. Before `library/:id` so
      // the literal segment always wins.
      {
        path: 'library/to-read',
        loadComponent: () =>
          import('./reading-list/reading-list.component').then((m) => m.ReadingList),
      },
      {
        path: 'library/discover',
        loadComponent: () =>
          import('./discover/discover.component').then((m) => m.DiscoverComponent),
      },
      // A suggested book is not in the library: `?title=…&author=…` is its address.
      {
        path: 'library/discover/book',
        loadComponent: () =>
          import('./discover/discover-book.component').then((m) => m.DiscoverBookComponent),
      },
      // A book's address as the API spells it (`/api/books/:id`) opens its page.
      { path: 'books/:id', pathMatch: 'full', redirectTo: 'library/:id' },
      {
        path: 'library/:id',
        loadComponent: () =>
          import('./book-detail/book-detail.component').then((m) => m.BookDetail),
      },
      {
        path: 'settings',
        children: [
          {
            path: 'library',
            data: { manageLibraryPage: true },
            loadComponent: () =>
              import('./settings/settings.component').then((m) => m.SettingsComponent),
          },
          {
            path: '',
            pathMatch: 'full',
            loadComponent: () =>
              import('./settings/settings.component').then((m) => m.SettingsComponent),
          },
        ],
      },
    ],
  },

  // Catch-all: an address that matches nothing says so and offers the Library.
  {
    path: '**',
    loadComponent: () => import('./not-found/not-found.component').then((m) => m.NotFoundComponent),
  },
];
