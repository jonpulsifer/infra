export type Fetcher = (request: Request) => Promise<Response>;

export type TokenProvider = () => string | Promise<string>;

export interface StoreEndpoint {
  readonly baseUrl: string;
  readonly token: TokenProvider;
  readonly fetch?: Fetcher;
}

export class StoreRequestError extends Error {
  override readonly name = 'StoreRequestError';

  constructor(
    readonly method: string,
    readonly url: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`${method} ${url} failed with ${status}: ${body}`);
  }
}

interface RequestOptions {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export class StoreHttp {
  constructor(private readonly endpoint: StoreEndpoint) {}

  async json<Result>(options: RequestOptions): Promise<Result | null> {
    const response = await this.send(options);
    if (response === null) return null;
    return (await response.json()) as Result;
  }

  async send(options: RequestOptions): Promise<Response | null> {
    const url = `${this.endpoint.baseUrl}${options.path}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${await this.endpoint.token()}`,
      ...options.headers,
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const request = new Request(url, {
      method: options.method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });

    const send = this.endpoint.fetch ?? ((input: Request) => fetch(input));
    const response = await send(request);

    if (response.status === 404) return null;
    if (!response.ok) {
      throw new StoreRequestError(
        options.method,
        url,
        response.status,
        await response.text(),
      );
    }
    return response;
  }
}
