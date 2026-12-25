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
  it('opens Home, inside the workspace layout with a lazy Home route', () => {
    const root = routes.find((route) => route.path === '' && route.pathMatch === 'full');
    expect(root?.redirectTo).toBe('home');
    expect(root?.loadComponent).toBeUndefined();

    const layout = routes.find((route) => route.children?.some((child) => child.path === 'home'));
    const home = layout?.children?.find((child) => child.path === 'home');
    expect(home?.loadComponent).toBeTypeOf('function');
  });
});
