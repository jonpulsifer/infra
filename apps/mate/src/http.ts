export type Handler = (request: Request) => Response | Promise<Response>;

export class Routes {
  private readonly handlers = new Map<string, Handler>();

  set(path: string, handler: Handler | null): void {
    if (handler) this.handlers.set(path, handler);
    else this.handlers.delete(path);
  }

  fetch(request: Request): Response | Promise<Response> {
    const handler = this.handlers.get(new URL(request.url).pathname);
    return handler
      ? handler(request)
      : new Response('not found', { status: 404 });
  }
}
