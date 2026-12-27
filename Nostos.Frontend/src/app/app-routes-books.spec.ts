import { routes } from './app.routes';

describe('the /books/:id address', () => {
  it("redirects to the book's page, not to the Library", () => {
    const layout = routes.find((route) => route.children?.some((child) => child.path === 'books/:id'));
    const route = layout?.children?.find((child) => child.path === 'books/:id');
    expect(route?.redirectTo).toBe('library/:id');
    expect(route?.pathMatch).toBe('full');
  });
});

describe('the /library/discover address', () => {
  it('loads Discover beside To read, before the book page route', () => {
    const layout = routes.find((route) =>
      route.children?.some((child) => child.path === 'library/discover'),
    );
    const children = layout?.children ?? [];
    const discoverIndex = children.findIndex((child) => child.path === 'library/discover');
    const toReadIndex = children.findIndex((child) => child.path === 'library/to-read');
    const bookIndex = children.findIndex((child) => child.path === 'library/:id');

    expect(discoverIndex).toBeGreaterThanOrEqual(0);
    expect(Math.abs(discoverIndex - toReadIndex)).toBe(1);
    expect(discoverIndex).toBeLessThan(bookIndex);
    expect(children[discoverIndex]?.loadComponent).toBeTypeOf('function');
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
