export type HttpRequestOptions = {
  headers?: Record<string, string>
}

export type HttpResponse<T = unknown> = {
  status: number
  data: T
}

const request = async <T>(
  url: string,
  init: RequestInit
): Promise<HttpResponse<T>> => {
  const response = await fetch(url, init)
  if (!response.ok) {
    throw new Error(`Request failed with status ${response.status}`)
  }
  const data = (await response.json()) as T
  return { status: response.status, data }
}

const client = {
  get: <T = unknown>(
    url: string,
    options?: HttpRequestOptions
  ): Promise<HttpResponse<T>> =>
    request<T>(url, {
      method: 'GET',
      headers: options?.headers,
    }),
  post: <T = unknown>(
    url: string,
    body?: unknown,
    options?: HttpRequestOptions
  ): Promise<HttpResponse<T>> =>
    request<T>(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...options?.headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
}

export const http = () => client
