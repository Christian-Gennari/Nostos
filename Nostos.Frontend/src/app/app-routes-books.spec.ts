import { routes } from './app.routes';

describe('the /books/:id address', () => {
  it("redirects to the book's page, not to the Library", () => {
    const layout = routes.find((route) => route.children?.some((child) => child.path === 'books/:id'));
    const route = layout?.children?.find((child) => child.path === 'books/:id');
    expect(route?.redirectTo).toBe('library/:id');
    expect(route?.pathMatch).toBe('full');
  });
});

describe('the root address', () => {
  it('opens Home inside the shared BooksShell frame of the workspace layout', () => {
    const root = routes.find((route) => route.path === '' && route.pathMatch === 'full');
    expect(root?.redirectTo).toBe('home');
    expect(root?.loadComponent).toBeUndefined();

    const layout = routes.find((route) =>
      route.children?.some((child) => child.children?.some((nested) => nested.path === 'home')),
    );
    const booksShell = layout?.children?.find((child) =>
      child.children?.some((nested) => nested.path === 'home'),
    );
    expect(booksShell?.loadComponent).toBeTypeOf('function');

    const home = booksShell?.children?.find((child) => child.path === 'home');
    const library = booksShell?.children?.find((child) => child.path === 'library');
    expect(home?.loadComponent).toBeTypeOf('function');
    expect(library?.loadComponent).toBeTypeOf('function');
  });
});
